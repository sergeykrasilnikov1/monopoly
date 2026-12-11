import json
import math
from random import choice, randint, sample, shuffle
from threading import RLock
from time import time

from django.db import transaction

from .board import BOARD, GROUPS, OIL_RENTS, UTILITY_MULTIPLIERS, branch_cost
from .engine.ai_laws import (
    LAW_COST,
    LawsMixin,
    generate_law_draft,
    implement_law_patch,
    plan_law_draft,
)
from .engine.cards import (
    DECK_LABELS,
    DECKS,
    GOSUSLUGI_CARDS,
    INVENTORY_KEYS,
    NEWS_CARDS,
    CardsMixin,
)
from .engine.economy import EconomyMixin
from .engine.sandbox import build_patched_game_class
from .engine.utils import (
    ALLOWED_TIMEOUTS,
    LOAN_AMOUNTS,
    LOAN_INTEREST_PERCENT,
    LOAN_ROUNDS,
    GameError,
    amount,
    create_board_cells,
    fmt,
    require,
)
from .models import Room, User

from contextlib import contextmanager
import logging
from time import monotonic

logger = logging.getLogger(__name__)

# Legacy global lock kept for cross-room operations (e.g. rematch creating a new room).
game_lock = RLock()
_room_locks_guard = RLock()
_room_locks = {}
SLOW_LOCK_THRESHOLD = 0.25


def _get_room_lock(room_id):
    with _room_locks_guard:
        lock = _room_locks.get(room_id)
        if lock is None:
            lock = RLock()
            _room_locks[room_id] = lock
        return lock


@contextmanager
def room_lock(room_id):
    """Per-room RLock with wait/hold duration warning for SQLite contention monitoring."""
    lock = _get_room_lock(room_id)
    t0 = monotonic()
    lock.acquire()
    wait_s = monotonic() - t0
    hold_start = monotonic()
    try:
        yield
    finally:
        hold_s = monotonic() - hold_start
        lock.release()
        if wait_s >= SLOW_LOCK_THRESHOLD or hold_s >= SLOW_LOCK_THRESHOLD:
            logger.warning("Room %s lock slow: wait=%.3fs hold=%.3fs", room_id, wait_s, hold_s)


def game_patch_namespace():
    """Safe game symbols exposed to AI-generated `class Law:` game patches."""
    return {
        "BOARD": BOARD,
        "GROUPS": GROUPS,
        "OIL_RENTS": OIL_RENTS,
        "UTILITY_MULTIPLIERS": UTILITY_MULTIPLIERS,
        "branch_cost": branch_cost,
        "LOAN_AMOUNTS": LOAN_AMOUNTS,
        "LOAN_INTEREST_PERCENT": LOAN_INTEREST_PERCENT,
        "LOAN_ROUNDS": LOAN_ROUNDS,
        "GameError": GameError,
        "require": require,
        "fmt": fmt,
        "amount": amount,
        "randint": randint,
        "choice": choice,
        "shuffle": shuffle,
        "sample": sample,
        "math": math,
        "time": time,
    }


class Game(CardsMixin, EconomyMixin, LawsMixin):
    """Core turn lifecycle, dice movement, settlement, and action dispatch."""

    def __new__(cls, room, user_id):
        if cls is Game and room.ai_laws_enabled:
            laws = (room.game_state or {}).get("laws") or []
            if any("class Law" in (law.get("code") or "") for law in laws):
                patched_cls = build_patched_game_class(cls, laws, game_patch_namespace())
                return super().__new__(patched_cls)
        return super().__new__(cls)

    def __init__(self, room, user_id):
        self.room = room
        self.players = {player.color: player for player in room.user_set.order_by("color", "pk")}
        self.me = next((player for player in self.players.values() if player.pk == user_id), None)
        self.cells = {cell.pos: cell for cell in room.cell_set.order_by("pos", "pk")}
        self.state = room.game_state
        self.revision = self.state.get("revision", room.version)
        self.phase = self.state.get("phase", "roll")
        self.notes = []

    @staticmethod
    def rand_int(low, high):
        return randint(low, high)

    @staticmethod
    def rand_choice(seq):
        return choice(seq)

    @property
    def living(self):
        return [color for color, player in self.players.items() if not player.lose]

    @property
    def is_bot(self):
        return self.me is not None and self.me.pk in (self.state.get("bots") or [])

    def reset_deadline(self):
        if self.room.turn_timeout and self.room.start_game and self.phase != "finished":
            self.state["turn_deadline"] = time() + self.room.turn_timeout
        else:
            self.state.pop("turn_deadline", None)

    def record_roll(self, dice, path):
        self.state["dice"] = dice
        self.state["roll_id"] = self.room.version + 1
        self.state["roll_at"] = time()
        self.state["roll_player"] = self.me.pk
        self.state["roll_path"] = path

    def snapshot(self):
        inspected = self.state.get("inspected", {})
        frozen = set(self.state.get("frozen", []))
        loans = self.state.get("loans", {})
        active_player = self.players.get(self.room.current_player) or self.me
        return {
            "version": self.room.version,
            "revision": self.revision,
            "creator_id": self.room.creator_id,
            "turn_timeout": self.room.turn_timeout,
            "fast_mode": bool(self.state.get("fast_mode", False)),
            "ai_laws_enabled": self.room.ai_laws_enabled,
            "bots": self.state.get("bots", []),
            "law_cost": LAW_COST,
            "bail_cost": self.bail_cost(active_player) if active_player else 1000,
            "casino_bet": self.casino_bet(),
            "casino_payouts": {
                str(n): self.casino_payout(n)
                for n in (1, 2, 3)
            },
            "loan_options": [
                {"amount": principal, "debt": self.loan_debt(principal)}
                for principal in LOAN_AMOUNTS
            ],
            "laws": self.state.get("laws", []),
            "law_data": self.state.get("law_data", {}),
            "law_cooldowns": self.state.get("law_cooldowns", {}),
            "turn_deadline": self.state.get("turn_deadline"),
            "server_time": time() if self.state.get("turn_deadline") else None,
            "started": self.room.start_game,
            "capacity": self.room.players_count,
            "turn": self.room.current_player,
            "round": self.room.round if self.room.start_game else 0,
            "phase": self.phase,
            "order": self.state.get("order"),
            "pending": self.state.get("pending"),
            "trade": self.state.get("trade"),
            "modifiers": self.state.get("modifiers", []),
            "last_event": self.state.get("last_event"),
            "dice": self.state.get("dice"),
            "roll_id": self.state.get("roll_id"),
            "roll_at": self.state.get("roll_at"),
            "roll_player": self.state.get("roll_player"),
            "roll_path": self.state.get("roll_path", []),
            "winner": self.state.get("winner"),
            "offers": self.room.count_deals,
            "players": self.state.get("final_players") or [
                {
                    "id": p.pk,
                    "name": p.username,
                    "color": p.color,
                    "cash": p.active,
                    "assets": self.player_assets(p),
                    "pos": p.pos,
                    "prison": p.in_prison,
                    "jail_cards": p.jail_cards,
                    "cards": self.player_cards(p.color),
                    "veto_tokens": self.veto_tokens(p.color),
                    "loan": loans.get(str(p.color)),
                    "frozen": p.color in frozen,
                    "lost": p.lose,
                    "build": p.build_allowed,
                    "image": p.image.url if p.image else None,
                }
                for p in self.players.values()
            ],
            "cells": [
                {
                    "pos": c.pos,
                    "owner": c.color if c.owner_id else None,
                    "cost": self.purchase_price(c) if BOARD[c.pos]["kind"] == "company" else 0,
                    "branch_cost": self.branch_price(c.pos) if BOARD[c.pos]["kind"] == "company" else 0,
                    "unpawn_cost": self.unpawn_price(c) if BOARD[c.pos]["kind"] == "company" else 0,
                    "rent": (
                        (c.current_cost if BOARD[c.pos]["company_type"] == "utility" else self.calc_rent(c))
                        if c.owner_id and BOARD[c.pos]["kind"] == "company" and not c.pawn_rounds_remaining
                        else 0
                    ),
                    "stars": c.stars,
                    "monopoly": c.monopoly,
                    "pawn": c.pawn_rounds_remaining,
                    "inspected": int(inspected.get(str(c.pos), 0)),
                }
                for c in self.cells.values()
            ],
            "log": self.state.get("log", []),
        }

    def note(self, message):
        self.notes.append(message)

    def refresh_patch_class(self):
        if self.room.ai_laws_enabled:
            laws = self.state.get("laws") or []
            self.__class__ = build_patched_game_class(Game, laws, game_patch_namespace())
        elif self.__class__ is not Game:
            self.__class__ = Game

    def finish_if_winner(self):
        """Finish an active game immediately whenever <= 1 living player remains (e.g., after AI law elimination)."""
        if not self.room.start_game or self.phase == "finished":
            return False
        living = self.living
        if len(living) > 1:
            return self.finish_if_no_humans()
        winner = self.players[living[0]] if living else None
        if "final_players" not in self.state:
            self.state["final_players"] = self.snapshot()["players"]
        self.phase = "finished"
        self.state["winner"] = winner.username if winner else "Ничья"
        self.state.pop("pending", None)
        self.state.pop("trade", None)
        self.state.pop("order", None)
        self.state.pop("turn_deadline", None)
        if winner:
            self.note(f"Побеждает {winner.username}.")
        else:
            self.note("Партия завершена: не осталось активных игроков.")
        bot_ids = set(self.state.get("bots") or [])
        for color, player in list(self.players.items()):
            if player.pk in bot_ids:
                player.room = None
                player.save(update_fields=["room"])
                del self.players[color]
        return True

    def commit(self, advance_revision=True):
        self.finish_if_winner()
        self.room.version += 1
        if advance_revision:
            self.revision += 1
        self.state["revision"] = self.revision
        self.state["phase"] = self.phase
        if self.notes:
            self.state["log"] = (self.state.get("log", []) + [str(n) for n in self.notes])[-40:]
        try:
            json.dumps(self.state, allow_nan=False)
        except (TypeError, ValueError) as exc:
            logger.warning("Non-JSON game_state detected in room %s: %s", self.room.pk, exc)
            laws = self.state.get("laws") or []
            self.state.pop("law_data", None)
            if laws:
                removed = laws.pop()
                self.state["log"] = (
                    self.state.get("log", [])
                    + [f"⚖️ Закон «{removed.get('title', 'Закон')}» записал некорректные данные и был отменён."]
                )[-40:]
            try:
                json.dumps(self.state, allow_nan=False)
            except (TypeError, ValueError):
                self.state.pop("pending", None)
                self.state["phase"] = self.phase = "roll"
        self.refresh_patch_class()
        self.room.save()
        return self.snapshot()

    def join(self, user_id, connected):
        if not self.room.start_game and connected is not None:
            bot_ids = set(self.state.get("bots") or [])
            for color, player in list(self.players.items()):
                if player.pk != user_id and player.pk not in connected and player.pk not in bot_ids:
                    player.room = None
                    player.save(update_fields=["room"])
                    del self.players[color]
                    self.note(f"{player.username} покидает комнату.")
        if self.me:
            return self.commit() if self.notes else self.snapshot()
        require(not self.room.start_game and len(self.players) < self.room.players_count,
                "Партия уже началась или комната заполнена.")
        user = User.objects.select_for_update().get(pk=user_id)
        require(not user.room_id, "Сначала покиньте другую комнату.")
        user.room = self.room
        user.color = next(color for color in range(self.room.players_count) if color not in self.players)
        user.active = user.passive = 20000
        user.pos = user.count_roll_in_prison = user.jail_cards = 0
        user.in_prison = user.lose = user.build_allowed = False
        user.monopoly = ""
        user.save()
        self.players[user.color] = user
        self.players = dict(sorted(self.players.items()))
        self.note(f"{user.username} входит в комнату.")
        if len(self.players) == self.room.players_count:
            self.room.start_game = True
            self.room.round = 0
            order_colors = list(self.players.keys())
            self.phase = "order"
            self.state["order"] = {
                "candidates": order_colors,
                "pending": list(order_colors),
                "rolls": {},
            }
            self.room.current_player = order_colors[0]
            self.reset_deadline()
            self.note("Все игроки в сборе! Бросаем кубик для определения первого хода.")
        return self.commit()

    def finish_if_no_humans(self):
        """Finish an active game immediately if bots are present and no living human remains."""
        bot_ids = set(self.state.get("bots") or [])
        if not bot_ids or not self.room.start_game or self.phase == "finished":
            return False
        living_humans = [p for p in self.players.values() if not p.lose and p.pk not in bot_ids]
        if living_humans:
            return False
        living_players = [self.players[c] for c in self.living]
        winner = max(living_players, key=lambda p: p.active + self.player_assets(p), default=None)
        if "final_players" not in self.state:
            self.state["final_players"] = self.snapshot()["players"]
        self.phase = "finished"
        self.state["winner"] = winner.username if winner else "Ничья"
        self.state.pop("pending", None)
        self.state.pop("trade", None)
        self.state.pop("turn_deadline", None)
        self.note(
            f"В партии не осталось активных игроков. Побеждает {self.state['winner']}."
            if winner else "В партии не осталось активных игроков. Партия завершена."
        )
        for color, player in list(self.players.items()):
            if player.pk in bot_ids:
                player.room = None
                player.save(update_fields=["room"])
                del self.players[color]
        return True

    def leave(self):
        require(not self.room.start_game or self.phase == "finished" or self.me.lose,
                "Покинуть начатую партию можно после банкротства или завершения игры.")
        if self.phase == "finished" and "final_players" not in self.state:
            self.state["final_players"] = self.snapshot()["players"]
        self.me.room = None
        self.me.save(update_fields=["room"])
        del self.players[self.me.color]
        self.note(f"{self.me.username} покидает комнату.")
        bot_ids = set(self.state.get("bots") or [])
        if bot_ids and not self.room.start_game:
            humans_left = [p for p in self.players.values() if p.pk not in bot_ids]
            if not humans_left:
                for color, player in list(self.players.items()):
                    if player.pk in bot_ids:
                        player.room = None
                        player.save(update_fields=["room"])
                        del self.players[color]
        else:
            self.finish_if_no_humans()

    def need_phase(self, phase):
        require(self.phase == phase, "Это действие недоступно на текущем этапе хода.")

    def advance_round(self):
        """End of one turn cycle (every player took 1 turn), NOT passing Start (use start_bonus/move_forward for laps)."""
        from .models import Cell
        self.room.round = max(self.room.round, 1) + 1
        if not self.has_modifier("credit_holiday"):
            expired = False
            dirty = []
            for cell in self.cells.values():
                if cell.pawn_rounds_remaining:
                    cell.pawn_rounds_remaining -= 1
                    if not cell.pawn_rounds_remaining:
                        self.release(cell)
                        expired = True
                        self.note(f"Срок залога истёк. {BOARD[cell.pos]['title']} возвращается в банк.")
                    dirty.append(cell)
            if dirty:
                Cell.objects.bulk_update(
                    dirty, ["owner", "color", "current_cost", "stars", "monopoly", "pawn_rounds_remaining"],
                )
            if expired:
                self.refresh_groups()
        if self.state.get("modifiers"):
            remaining_mods = []
            for mod in self.state["modifiers"]:
                mod["rounds"] -= 1
                if mod["rounds"] > 0:
                    remaining_mods.append(mod)
                else:
                    self.note(f"Событие завершено: {mod['title']}.")
            self.state["modifiers"] = remaining_mods
        if self.state.get("inspected"):
            next_inspected = {}
            for pos_str, rounds_left in self.state["inspected"].items():
                if rounds_left - 1 > 0:
                    next_inspected[pos_str] = rounds_left - 1
                else:
                    self.note(f"Проверка завершена: «{BOARD[int(pos_str)]['title']}» снова принимает аренду.")
            self.state["inspected"] = next_inspected
        for loan in self.state.get("loans", {}).values():
            if loan.get("rounds", 0) > 0:
                loan["rounds"] -= 1
        if self.state.get("laws"):
            self.run_law_hooks("on_round_end")
            remaining_laws = []
            expired_law = False
            for law in self.state["laws"]:
                law["rounds"] -= 1
                if law["rounds"] > 0:
                    remaining_laws.append(law)
                else:
                    expired_law = True
                    self.note(f"Госдума · Закон «{law['title']}» утратил силу.")
            self.state["laws"] = remaining_laws
            if not remaining_laws:
                self.state.pop("law_data", None)
            if expired_law:
                self.refresh_patch_class()
                self.refresh_groups()

    def next_turn(self):
        colors = self.living
        current = self.room.current_player
        following = next((color for color in colors if color > current), colors[0])
        if following <= current:
            self.advance_round()
        if following in self.state.get("frozen", []):
            self.state["frozen"] = [c for c in self.state["frozen"] if c != following]
        self.room.current_player = following
        self.room.count_doubles = self.room.count_deals = 0
        player = self.players[following]
        player.build_allowed = True
        player.save(update_fields=["build_allowed"])
        self.state.pop("pending", None)
        self.state.pop("trade", None)
        due_loan = self.state.get("loans", {}).get(str(following))
        if due_loan and due_loan.get("rounds", 0) <= 0:
            self.set_pending("loan_repay", amount=due_loan["debt"])
            self.note(f"Ходит {player.username}. Срок кредита истёк — необходимо вернуть банку {fmt(due_loan['debt'])}.")
        else:
            self.phase = "roll"
            self.reset_deadline()
            self.note(f"Ходит {player.username}.")

    def finish_landing(self):
        self.state.pop("pending", None)
        if self.room.count_doubles:
            self.phase = "roll"
            self.reset_deadline()
        else:
            self.next_turn()

    def send_to_prison(self):
        self.state.setdefault("roll_path", [self.me.pos]).append(10)
        self.me.pos = 10
        self.me.in_prison = True
        self.me.count_roll_in_prison = 0
        self.me.save(update_fields=["pos", "in_prison", "count_roll_in_prison"])
        self.note(f"{self.me.username} отправляется в тюрьму.")
        self.next_turn()

    def roll_order(self):
        self.need_phase("order")
        order = self.state["order"]
        require(self.me.color in order["pending"], "Вы уже бросали кубик в этом раунде.")
        die = randint(1, 6)
        self.record_roll([die], [])
        order["rolls"][str(self.me.color)] = die
        order["pending"] = [c for c in order["pending"] if c != self.me.color]
        self.note(f"{self.me.username} бросает кубик на первый ход: {die}.")
        if order["pending"]:
            self.room.current_player = order["pending"][0]
            self.reset_deadline()
            return
        best = max(order["rolls"].values())
        winners = [c for c in order["candidates"] if order["rolls"][str(c)] == best]
        if len(winners) > 1:
            names = ", ".join(self.players[c].username for c in winners)
            self.note(f"Ничья ({best})! Переброс: {names}.")
            self.state["order"] = {"candidates": winners, "pending": list(winners), "rolls": {}}
            self.room.current_player = winners[0]
            self.reset_deadline()
            return
        first_color = winners[0]
        self.room.current_player = first_color
        self.room.round = 1
        self.phase = "roll"
        self.state.pop("order", None)
        first = self.players[first_color]
        first.build_allowed = True
        first.save(update_fields=["build_allowed"])
        self.reset_deadline()
        self.note(f"Партия началась! Первым ходит {first.username} (выпало {best}).")

    def tile_coords(self, pos):
        """Return (row 1..11 top->bottom, col 1..11 left->right, edge) for a board position."""
        info = BOARD[pos]
        return info["row"], info["col"], info["edge"]

    def start_bonus(self, player):
        """Cash delta for a single player completing a lap past Start (pos 0); can be positive or negative."""
        return 2000

    def bail_cost(self, player):
        return 1000

    def tax_amount(self, kind):
        return {"tax": 2000, "taxi": 1000}[kind]

    def casino_bet(self):
        return 1000

    def casino_payout(self, picks_count):
        return 6000 // picks_count

    def calc_rent(self, cell, dice_sum=None):
        info = BOARD[cell.pos]
        if info["company_type"] == "utility":
            roll_total = dice_sum if dice_sum is not None else sum(self.state.get("dice") or [0])
            rent_amount = cell.current_cost * roll_total
        else:
            rent_amount = cell.current_cost
        if self.has_modifier("rent_surge"):
            rent_amount = rent_amount * 3 // 2
        law_mult = self.run_law_hooks("on_rent", rent=rent_amount, category=info["category"])
        if law_mult != 1.0:
            rent_amount = max(0, round(rent_amount * law_mult))
        return rent_amount

    def move_forward(self, player, steps):
        self.state.setdefault("roll_path", [player.pos]).extend(
            (player.pos + step) % len(BOARD) for step in range(1, steps + 1)
        )
        position = player.pos + steps
        passed_start = position >= len(BOARD)
        if passed_start:
            bonus = self.start_bonus(player)
            player.active += bonus
            if bonus >= 0:
                self.note(f"{player.username} получает {fmt(bonus)} за круг.")
            else:
                self.note(f"{player.username} платит {fmt(abs(bonus))} за круг.")
        player.pos = position % len(BOARD)
        player.save()
        if passed_start:
            self.run_law_hooks("on_pass_start")

    def roll(self):
        if self.phase == "order":
            self.roll_order()
            return
        self.need_phase("roll")
        require(not self.state.get("trade"), "Сначала завершите или отмените сделку.")
        player = self.me
        dice = [randint(1, 6), randint(1, 6)]
        double = dice[0] == dice[1]
        self.record_roll(dice, [player.pos])
        self.note(f"{player.username} бросает кубики: {dice[0]} и {dice[1]}.")
        self.run_law_hooks("on_roll")
        if player.in_prison:
            player.count_roll_in_prison += 1
            if not double and player.count_roll_in_prison < 3:
                player.save(update_fields=["count_roll_in_prison"])
                self.note(f"{player.username} остаётся в тюрьме.")
                self.next_turn()
                return
            if not double:
                fine = self.bail_cost(player)
                if player.active >= fine:
                    player.active -= fine
                    player.in_prison = False
                    player.count_roll_in_prison = 0
                    self.note(f"{player.username} не выбросил дубль на 3-й попытке, платит штраф {fmt(fine)} и выходит из тюрьмы.")
                else:
                    player.save(update_fields=["count_roll_in_prison"])
                    self.note(f"{player.username} обязан оплатить штраф {fmt(fine)} для выхода из тюрьмы.")
                    self.set_pending("prison_fine", amount=fine, dice_sum=sum(dice))
                    return
            else:
                player.in_prison = False
                player.count_roll_in_prison = 0
                self.note(f"{player.username} выбрасывает дубль и выходит из тюрьмы.")
        elif double:
            self.room.count_doubles += 1
            if self.room.count_doubles == 3:
                self.send_to_prison()
                return
            self.run_law_hooks("on_double")
        else:
            self.room.count_doubles = 0
        self.move_forward(player, sum(dice))
        self.land(dice_sum=sum(dice))

    def land(self, dice_sum=None):
        pos = self.me.pos
        info = BOARD[pos]
        kind = info["kind"]
        cell = self.cells[pos]
        self.note(f"{self.me.username} на клетке «{info['title']}».")
        self.run_law_hooks("on_land", category=info["category"])
        if kind == "prison":
            self.send_to_prison()
        elif kind == "company" and not cell.owner_id:
            self.set_pending("purchase", cell=pos, amount=self.purchase_price(cell))
        elif kind == "company" and cell.owner_id != self.me.pk and not cell.pawn_rounds_remaining:
            if self.state.get("inspected", {}).get(str(pos), 0) > 0:
                self.note(f"«{info['title']}» закрыта на проверку Роспотребнадзора — аренда не взимается.")
                self.finish_landing()
                return
            if cell.color in self.state.get("frozen", []):
                owner = self.players[cell.color]
                self.note(f"Счета {owner.username} заморожены ФССП — аренда не взимается.")
                self.finish_landing()
                return
            self.set_pending("rent", cell=pos, amount=self.calc_rent(cell, dice_sum=dice_sum))
        elif kind == "casino":
            self.set_pending("casino")
        elif kind in {"tax", "taxi"}:
            self.set_pending(kind, amount=self.tax_amount(kind))
        elif kind == "chance":
            self.trigger_card(info["deck"], dice_sum=dice_sum)
        else:
            self.finish_landing()

    def set_pending(self, kind, **details):
        self.phase = "resolve"
        self.state["pending"] = {"kind": kind, **details}
        self.reset_deadline()

    def pending(self, *kinds):
        self.need_phase("resolve")
        pending = self.state["pending"]
        require(pending["kind"] in kinds, "Текущая клетка требует другого действия.")
        return pending

    def settle(self):
        pending = self.pending("rent", "chance", "tax", "taxi", "prison_fine", "loan_repay")
        kind = pending["kind"]
        if kind == "loan_repay":
            self.charge(self.me, pending["amount"])
            self.state.get("loans", {}).pop(str(self.me.color), None)
            self.note(f"{self.me.username} погашает банковский кредит: {fmt(pending['amount'])}.")
            self.state.pop("pending", None)
            self.phase = "roll"
            self.reset_deadline()
            return
        if kind == "prison_fine":
            self.charge(self.me, pending["amount"])
            self.me.in_prison = False
            self.me.count_roll_in_prison = 0
            self.me.save(update_fields=["in_prison", "count_roll_in_prison"])
            self.note(f"{self.me.username} оплачивает штраф {fmt(pending['amount'])} и выходит из тюрьмы.")
            self.state.pop("pending", None)
            self.state["roll_path"] = [self.me.pos]
            self.move_forward(self.me, pending["dice_sum"])
            self.land(dice_sum=pending["dice_sum"])
            return
        if kind == "chance" and pending.get("effect") in {"collect_all", "pay_all"}:
            per_player = pending["per_player"]
            others = [p for c, p in self.players.items() if c != self.me.color and not p.lose]
            if pending["effect"] == "collect_all":
                total = 0
                for other in others:
                    paid = max(0, min(other.active, per_player))
                    if paid:
                        other.active -= paid
                        other.save(update_fields=["active"])
                        total += paid
                self.me.active += total
                self.me.save(update_fields=["active"])
            else:
                total = len(others) * per_player
                self.charge(self.me, total)
                for other in others:
                    other.active += per_player
                    other.save(update_fields=["active"])
            label = DECK_LABELS.get(pending.get("deck", "gosuslugi"), "Госуслуги")
            self.note(f"{label} · {self.me.username}: {pending['event_settled']} — {fmt(total)}.")
            self.finish_landing()
            return
        cost = pending["amount"]
        self.charge(self.me, cost)
        if kind == "rent":
            owner = self.players[self.cells[pending["cell"]].color]
            owner.active += cost
            owner.save(update_fields=["active"])
        verb = "платит" if cost >= 0 else "получает"
        if kind == "chance":
            label = DECK_LABELS.get(pending.get("deck", "gosuslugi"), "Госуслуги")
            event = pending.get("event_settled", "оплатил начисление" if cost >= 0 else "получил выплату")
            self.note(f"{label} · {self.me.username}: {event} — {fmt(abs(cost))}.")
        else:
            self.note(f"{self.me.username} {verb} {fmt(abs(cost))}.")
        self.finish_landing()

    def casino(self, picks):
        self.pending("casino")
        require(type(picks) is list and len(picks) <= 3, "Выберите до трёх разных чисел от 1 до 6.")
        if picks:
            require(all(type(pick) is int and 1 <= pick <= 6 for pick in picks)
                    and len(set(picks)) == len(picks), "Выберите разные числа от 1 до 6.")
            self.charge(self.me, self.casino_bet())
            die = randint(1, 6)
            won = self.casino_payout(len(picks)) if die in picks else 0
            self.me.active += won
            self.me.save(update_fields=["active"])
            self.note(f"Казино: выпало {die}. Выплата для {self.me.username}: {won}.")
        else:
            self.note(f"{self.me.username} пропускает казино.")
        self.finish_landing()

    def set_timer(self, timeout):
        require(self.room.creator_id == self.me.pk, "Изменять таймер может только создатель комнаты.")
        require(self.phase != "finished", "Партия уже завершена.")
        require(type(timeout) is int and timeout in ALLOWED_TIMEOUTS, "Выберите допустимое значение таймера.")
        self.room.turn_timeout = timeout
        self.reset_deadline()
        if timeout == 0:
            self.note(f"{self.me.username} отключил таймер хода.")
        else:
            self.note(f"{self.me.username} установил таймер хода: {timeout} сек.")

    def set_fast_mode(self, enabled):
        require(self.room.creator_id == self.me.pk, "Изменять быстрый режим может только создатель комнаты.")
        require(self.phase != "finished", "Партия уже завершена.")
        require(type(enabled) is bool, "Некорректное значение быстрого режима.")
        self.state["fast_mode"] = enabled
        self.note(f"{self.me.username} {'включил' if enabled else 'отключил'} быстрый режим.")

    def add_bot(self):
        from .engine.bot import get_or_create_free_bot
        require(not self.room.start_game, "Ботов можно добавлять только до начала партии.")
        require(self.room.creator_id == self.me.pk, "Добавлять ботов может только создатель комнаты.")
        require(len(self.players) < self.room.players_count, "В комнате нет свободных мест.")
        existing_pks = [p.pk for p in self.players.values()]
        bot = get_or_create_free_bot(exclude_pks=existing_pks)
        bots = self.state.setdefault("bots", [])
        if bot.pk not in bots:
            bots.append(bot.pk)
        return Game(self.room, bot.pk).join(bot.pk, None)

    def act(self, action, data):
        require(self.me is not None, "Войдите в комнату.")
        if action == "chat":
            message = data.get("message")
            require(type(message) is str and 0 < len(message.strip()) <= 500, "Введите сообщение до 500 символов.")
            self.note(f"{self.me.username}: {message.strip()}")
            return self.commit(advance_revision=False)
        if action == "set_timer":
            self.set_timer(data.get("timeout"))
            return self.commit(advance_revision=False)
        if action == "set_fast_mode":
            self.set_fast_mode(data.get("enabled"))
            return self.commit(advance_revision=False)
        if action == "add_bot":
            return self.add_bot()
        require(type(data.get("revision")) is int and data["revision"] == self.revision,
                "Состояние партии обновилось. Повторите действие.")
        if action == "leave":
            self.leave()
        else:
            self.play(action, data)
        return self.commit(advance_revision=True)

    def law_action(self, name, payload):
        raise GameError("Неизвестное действие закона.")

    def play(self, action, data):
        require(self.room.start_game and self.phase != "finished" and not self.me.lose,
                "Действие доступно участникам текущей партии.")
        if action in {"accept_trade", "reject_trade", "cancel_trade"}:
            self.answer_trade(action)
            return
        if action in {"bid", "pass_bid"}:
            self.auction(action == "bid")
            return
        if action == "vote_law":
            self.vote_law(data.get("vote"))
            return
        if action == "law_action":
            name = data.get("name")
            require(type(name) is str and 0 < len(name) <= 64, "Некорректное действие закона.")
            payload = data.get("payload")
            self.law_action(name, payload if isinstance(payload, dict) else {})
            return
        require(self.me.color == self.room.current_player, "Сейчас ход другого игрока.")
        require(self.phase != "auction", "Сначала завершите аукцион.")
        if action == "roll":
            self.roll()
            return
        require(self.phase != "order", "Сначала завершите бросок на первый ход.")
        if action == "bail":
            self.need_phase("roll")
            require(self.me.in_prison, "Игрок не в тюрьме.")
            cost = self.bail_cost(self.me)
            self.charge(self.me, cost)
            self.me.in_prison = False
            self.me.count_roll_in_prison = 0
            self.me.save(update_fields=["in_prison", "count_roll_in_prison"])
            self.note(f"{self.me.username} выходит из тюрьмы за {fmt(cost)}.")
        elif action == "use_jail_card":
            self.need_phase("roll")
            require(self.me.in_prison, "Игрок не в тюрьме.")
            require(self.me.jail_cards > 0, "У вас нет карточки освобождения.")
            self.me.jail_cards -= 1
            self.me.in_prison = False
            self.me.count_roll_in_prison = 0
            self.me.save(update_fields=["jail_cards", "in_prison", "count_roll_in_prison"])
            self.note(f"{self.me.username} использует карточку УДО и выходит из тюрьмы.")
        elif action == "use_rent_immunity":
            self.pending("rent")
            require(self.player_cards(self.me.color)["rent_immunity"] > 0, "У вас нет карточки налоговых каникул.")
            self.add_card(self.me.color, "rent_immunity", -1)
            self.note(f"{self.me.username} использует «Налоговые каникулы» и не платит аренду.")
            self.finish_landing()
        elif action == "take_loan":
            self.take_loan(data.get("amount"))
        elif action == "repay_loan":
            self.repay_loan()
        elif action == "buy_company":
            pending = self.pending("purchase")
            self.buy(self.me, self.cells[pending["cell"]], pending["amount"])
            self.finish_landing()
        elif action == "start_auction":
            self.start_auction()
        elif action == "pay_rent":
            self.settle()
        elif action == "risk_choice":
            self.resolve_risk(data.get("choice"))
        elif action == "choose_flight":
            self.resolve_flight(data.get("cell"))
        elif action == "choose_swap":
            self.resolve_swap(data.get("target"))
        elif action == "casino":
            self.casino(data.get("picks", []))
        elif action in {"build", "sell", "pawn", "unpawn", "use_subsidy", "use_cheap_unpawn", "use_inspection"}:
            self.manage_company(action, data.get("cell"))
        elif action == "deal":
            self.offer_trade(data)
        elif action == "bankrupt":
            self.bankrupt()
        else:
            raise GameError("Неизвестное действие.")


def open_game(room_id, user_id, join=False, connected=None):
    if not join:
        room = Room.objects.get(pk=room_id)
        game = Game(room, user_id)
        require(game.me is not None, "Войдите в комнату.")
        return game.snapshot()
    with room_lock(room_id), transaction.atomic():
        room = Room.objects.select_for_update().get(pk=room_id)
        game = Game(room, user_id)
        return game.join(user_id, connected)


def change_game(room_id, user_id, action, data):
    with room_lock(room_id), transaction.atomic():
        room = Room.objects.select_for_update().get(pk=room_id)
        return Game(room, user_id).act(action, data)


def enforce_timeout(room_id):
    with room_lock(room_id), transaction.atomic():
        room = Room.objects.select_for_update().filter(pk=room_id).first()
        if not room or not room.start_game or not room.turn_timeout:
            return None
        state = room.game_state
        phase = state.get("phase", "roll")
        if phase == "finished":
            return None
        deadline = state.get("turn_deadline")
        if not deadline or time() < deadline:
            return None
        if phase == "auction":
            actor_color = state["pending"]["bidder"]
        elif state.get("trade"):
            actor_color = state["trade"]["to"]
        else:
            actor_color = room.current_player
        actor = room.user_set.filter(color=actor_color).first()
        if not actor:
            return None
        game = Game(room, actor.pk)
        if game.phase == "order":
            game.note(f"Время вышло · автобросок за {game.me.username}.")
            game.roll_order()
        elif game.phase == "auction":
            game.note(f"Время вышло · {game.me.username} автоматически пасует.")
            game.auction(False)
        elif game.state.get("trade"):
            game.note("Время вышло · сделка автоматически отклонена.")
            game.answer_trade("reject_trade")
        elif game.phase == "roll":
            game.note(f"Время вышло · автобросок за {game.me.username}.")
            game.roll()
        elif game.phase == "resolve":
            pending = game.state["pending"]
            kind = pending["kind"]
            if kind == "purchase":
                game.note("Время вышло · компания выставляется на аукцион.")
                game.start_auction()
            elif kind == "casino":
                game.note(f"Время вышло · {game.me.username} пропускает казино.")
                game.casino([])
            elif kind == "risk_choice":
                game.resolve_risk("safe" if game.me.active >= pending["safe_cost"] else "risk")
            elif kind == "flight_choice":
                game.resolve_flight(0 if game.me.pos != 0 else 10)
            elif kind == "swap_choice":
                game.note(f"Время вышло · {game.me.username} пропускает обмен местами.")
                game.finish_landing()
            elif kind == "law_vote":
                game.note("Время голосования истекло · подводим итоги.")
                game.finalize_law_vote()
            elif kind == "law_implementing":
                from .engine.ai_laws import MAX_ESTIMATED_SECONDS
                started_at = pending.get("started_at", 0)
                if started_at and time() - started_at < MAX_ESTIMATED_SECONDS + 30:
                    game.state["turn_deadline"] = time() + 15
                    return game.commit(advance_revision=False)
                game.fail_law_implementation("превышено время ожидания генерации")
            elif kind in {"rent", "chance", "tax", "taxi", "prison_fine", "loan_repay"}:
                if game.me.active >= pending["amount"]:
                    game.note(f"Время вышло · автоматический расчёт за {game.me.username}.")
                    game.settle()
                else:
                    game.note(f"Время вышло и недостаточно средств · автоматическое банкротство {game.me.username}.")
                    game.bankrupt()
            else:
                game.note(f"Время вышло · {game.me.username} пропускает особое действие закона.")
                game.finish_landing()
        else:
            game.note("Время вышло · переход хода.")
            game.next_turn()
        return game.commit()


def complete_law_implementation(room_id):
    """Phase 2 runner: generate & validate code for an approved law outside room_lock, then activate."""
    with room_lock(room_id), transaction.atomic():
        room = Room.objects.select_for_update().filter(pk=room_id).first()
        if not room:
            return None
        pending = (room.game_state or {}).get("pending") or {}
        if pending.get("kind") != "law_implementing":
            return None
        law_plan = dict(pending["law"])
        game = Game(room, None)
        context_text = f"Круг {room.round}, живых игроков: {len(game.living)}."

    implemented = None
    error_text = None
    try:
        implemented = implement_law_patch(
            law_plan, context_text, game_cls=Game, patch_extras=game_patch_namespace(),
        )
    except Exception as exc:
        error_text = str(exc)

    with room_lock(room_id), transaction.atomic():
        room = Room.objects.select_for_update().filter(pk=room_id).first()
        if not room:
            return None
        pending = (room.game_state or {}).get("pending") or {}
        if pending.get("kind") != "law_implementing":
            return None
        game = Game(room, None)
        if implemented is not None:
            game.activate_implemented_law(implemented)
        else:
            game.fail_law_implementation(error_text or "ошибка генерации")
        return game.commit(advance_revision=True)


def depart_lobby(room_id, user_id):
    with room_lock(room_id), transaction.atomic():
        room = Room.objects.select_for_update().filter(pk=room_id, start_game=False).first()
        if room:
            game = Game(room, user_id)
            if game.me:
                game.leave()
                return game.commit()
    return None


def leave_current_room(user_id):
    """Leave the user's current room from the lobby; forfeits cleanly if an active match is running."""
    user = User.objects.filter(pk=user_id).only("room_id").first()
    if not user or not user.room_id:
        return None, None
    room_id = user.room_id
    with room_lock(room_id), transaction.atomic():
        room = Room.objects.select_for_update().filter(pk=room_id).first()
        if not room:
            User.objects.filter(pk=user_id).update(room=None)
            return None, None
        game = Game(room, user_id)
        if not game.me:
            User.objects.filter(pk=user_id).update(room=None)
            return None, None
        if room.start_game and game.phase != "finished" and not game.me.lose:
            trade = game.state.get("trade")
            if trade and game.me.color in (trade.get("from"), trade.get("to")):
                game.state.pop("trade", None)
            if game.phase == "order":
                order = game.state.get("order") or {}
                order["candidates"] = [c for c in order.get("candidates", []) if c != game.me.color]
                order["pending"] = [c for c in order.get("pending", []) if c != game.me.color]
                game.me.lose = True
                game.me.save(update_fields=["lose"])
                game.note(f"{game.me.username} сдаётся и покидает партию.")
                if len(game.living) == 1:
                    winner = game.players[game.living[0]]
                    game.phase = "finished"
                    game.state["winner"] = winner.username
                    game.state.pop("order", None)
                    game.state.pop("turn_deadline", None)
                    game.note(f"Побеждает {winner.username}.")
                elif not game.finish_if_no_humans() and order["pending"]:
                    game.room.current_player = order["pending"][0]
                    game.reset_deadline()
            else:
                if game.phase == "auction":
                    pending = game.state.get("pending") or {}
                    if game.me.color in (pending.get("active") or []):
                        pending["active"] = [c for c in pending["active"] if c != game.me.color]
                        if pending.get("bidder") == game.me.color and pending["active"]:
                            pending["bidder"] = pending["active"][0]
                game.bankrupt()
        game.leave()
        return room_id, game.commit(advance_revision=True)
