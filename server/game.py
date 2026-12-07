from random import choice, randint
from threading import RLock
from time import time

from django.db import transaction

from .board import BOARD, GROUPS, branch_cost
from .models import Room, User


GOSUSLUGI_EVENTS = {
    "payment": (
        ("Штраф ГИБДД", "пришёл штраф ГИБДД", "оплатил штраф ГИБДД"),
        ("Страховой полис", "пришло уведомление об оплате страховки", "оплатил страховку"),
        ("Госпошлина", "пришло уведомление об оплате госпошлины", "оплатил госпошлину"),
        ("Налог на имущество", "пришло начисление налога на имущество", "оплатил налог на имущество"),
    ),
    "payout": (
        ("Социальная выплата", "одобрена социальная выплата", "получил социальную выплату"),
        ("Страховое возмещение", "одобрена выплата по страховке", "получил страховое возмещение"),
        ("Налоговый вычет", "одобрен налоговый вычет", "получил налоговый вычет"),
        ("Возврат переплаты", "найдена переплата по налогам", "получил возврат переплаты"),
    ),
}


class GameError(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise GameError(message)


def amount(value, maximum=1_000_000_000):
    require(type(value) is int and 0 <= value <= maximum, "Введите допустимое целое число.")
    return value


# SQLite does not acquire row locks for SELECT FOR UPDATE.
game_lock = RLock()


class Game:
    def __init__(self, room, user_id):
        self.room = room
        self.players = {player.color: player for player in room.user_set.order_by("color", "pk")}
        self.me = next((player for player in self.players.values() if player.pk == user_id), None)
        self.cells = {cell.pos: cell for cell in room.cell_set.order_by("pos", "pk")}
        self.state = room.game_state
        self.revision = self.state.get("revision", room.version)
        self.phase = self.state.get("phase", "roll")
        self.notes = []

    @property
    def living(self):
        return [color for color, player in self.players.items() if not player.lose]

    def snapshot(self):
        return {
            "version": self.room.version,
            "revision": self.revision,
            "started": self.room.start_game,
            "capacity": self.room.players_count,
            "turn": self.room.current_player,
            "round": max(1, self.room.round) if self.room.start_game else 0,
            "phase": self.phase,
            "pending": self.state.get("pending"),
            "trade": self.state.get("trade"),
            "dice": self.state.get("dice"),
            "roll_id": self.state.get("roll_id"),
            "roll_at": self.state.get("roll_at"),
            "roll_player": self.state.get("roll_player"),
            "roll_path": self.state.get("roll_path", []),
            "winner": self.state.get("winner"),
            "offers": self.room.count_deals,
            "players": self.state.get("final_players") or [
                {"id": p.pk, "name": p.username, "color": p.color, "cash": p.active,
                 "assets": sum(c.buy_cost + c.stars * branch_cost(c.pos)
                               for c in self.cells.values() if c.owner_id == p.pk),
                 "pos": p.pos, "prison": p.in_prison, "lost": p.lose,
                 "build": p.build_allowed, "image": p.image.url if p.image else None}
                for p in self.players.values()
            ],
            "cells": [
                {"pos": c.pos, "owner": c.color if c.owner_id else None,
                 "rent": c.current_cost if c.owner_id else 0, "stars": c.stars,
                 "monopoly": c.monopoly, "pawn": c.pawn_rounds_remaining}
                for c in self.cells.values()
            ],
            "log": self.state.get("log", []),
        }

    def note(self, message):
        self.notes.append(message)

    def commit(self, advance_revision=True):
        self.room.version += 1
        if advance_revision:
            self.revision += 1
        self.state["revision"] = self.revision
        self.state["phase"] = self.phase
        if self.notes:
            self.state["log"] = (self.state.get("log", []) + self.notes)[-40:]
        self.room.save()
        return self.snapshot()

    def join(self, user_id, connected):
        if not self.room.start_game and connected is not None:
            for color, player in list(self.players.items()):
                if player.pk != user_id and player.pk not in connected:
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
        user.pos = user.count_roll_in_prison = 0
        user.in_prison = user.lose = user.build_allowed = False
        user.monopoly = ""
        user.save()
        self.players[user.color] = user
        self.players = dict(sorted(self.players.items()))
        self.note(f"{user.username} входит в комнату.")
        if len(self.players) == self.room.players_count:
            self.room.start_game = True
            self.room.current_player = min(self.players)
            self.room.round = 1
            first = self.players[self.room.current_player]
            first.build_allowed = True
            first.save(update_fields=["build_allowed"])
            self.note(f"Партия началась. Первый ход у {first.username}.")
        return self.commit()

    def leave(self):
        require(not self.room.start_game or self.phase == "finished" or self.me.lose,
                "Покинуть начатую партию можно после банкротства или завершения игры.")
        # Keep the final scoreboard while allowing participants to join another room.
        if self.phase == "finished" and "final_players" not in self.state:
            self.state["final_players"] = self.snapshot()["players"]
        self.me.room = None
        self.me.save(update_fields=["room"])
        del self.players[self.me.color]
        self.note(f"{self.me.username} покидает комнату.")

    def need_phase(self, phase):
        require(self.phase == phase, "Это действие недоступно на текущем этапе хода.")

    def next_turn(self):
        colors = self.living
        current = self.room.current_player
        following = next((color for color in colors if color > current), colors[0])
        if following <= current:
            self.room.round = max(self.room.round, 1) + 1
            expired = False
            for cell in self.cells.values():
                if cell.pawn_rounds_remaining:
                    cell.pawn_rounds_remaining -= 1
                    if not cell.pawn_rounds_remaining:
                        self.release(cell)
                        expired = True
                        self.note(f"Срок залога истёк. {BOARD[cell.pos]['title']} возвращается в банк.")
                    cell.save()
            if expired:
                self.refresh_groups()
        self.room.current_player = following
        self.room.count_doubles = self.room.count_deals = 0
        player = self.players[following]
        player.build_allowed = True
        player.save(update_fields=["build_allowed"])
        self.phase = "roll"
        self.state.pop("pending", None)
        self.state.pop("trade", None)
        self.note(f"Ходит {player.username}.")

    def finish_landing(self):
        self.state.pop("pending", None)
        if self.room.count_doubles:
            self.phase = "roll"
        else:
            self.next_turn()

    def send_to_prison(self):
        self.state["roll_path"].append(10)
        self.me.pos = 10
        self.me.in_prison = True
        self.me.count_roll_in_prison = 0
        self.me.save()
        self.note(f"{self.me.username} отправляется в тюрьму.")
        self.next_turn()

    def roll(self):
        self.need_phase("roll")
        require(not self.state.get("trade"), "Сначала завершите или отмените сделку.")
        player = self.me
        dice = [randint(1, 6), randint(1, 6)]
        double = dice[0] == dice[1]
        self.state["dice"] = dice
        self.state["roll_id"] = self.room.version + 1
        self.state["roll_at"] = time()
        self.state["roll_player"] = player.pk
        self.state["roll_path"] = [player.pos]
        self.note(f"{player.username} бросает кубики: {dice[0]} и {dice[1]}.")
        if player.in_prison:
            player.count_roll_in_prison += 1
            if not double and player.count_roll_in_prison < 3:
                player.save(update_fields=["count_roll_in_prison"])
                self.note(f"{player.username} остаётся в тюрьме.")
                self.next_turn()
                return
            player.in_prison = False
            player.count_roll_in_prison = 0
            self.note(f"{player.username} выходит из тюрьмы.")
        elif double:
            self.room.count_doubles += 1
            if self.room.count_doubles == 3:
                self.send_to_prison()
                return
        else:
            self.room.count_doubles = 0
        self.state["roll_path"].extend((player.pos + step) % len(BOARD) for step in range(1, sum(dice) + 1))
        position = player.pos + sum(dice)
        if position >= len(BOARD):
            player.active += 2000
            self.note(f"{player.username} получает 2 000 за круг.")
        player.pos = position % len(BOARD)
        player.save()
        self.land()

    def land(self):
        pos = self.me.pos
        kind = BOARD[pos]["kind"]
        cell = self.cells[pos]
        self.note(f"{self.me.username} на клетке «{BOARD[pos]['title']}».")
        if kind == "prison":
            self.send_to_prison()
        elif kind == "company" and not cell.owner_id:
            self.set_pending("purchase", cell=pos, amount=cell.buy_cost)
        elif kind == "company" and cell.owner_id != self.me.pk and not cell.pawn_rounds_remaining:
            self.set_pending("rent", cell=pos, amount=cell.current_cost)
        elif kind == "casino":
            self.set_pending("casino")
        elif kind in {"tax", "taxi", "chance"}:
            payment = [-1000, 1000][randint(0, 1)] if kind == "chance" else {"tax": 2000, "taxi": 1000}[kind]
            if kind == "chance":
                title, received, settled = choice(GOSUSLUGI_EVENTS["payment" if payment > 0 else "payout"])
                self.set_pending(kind, amount=payment, event_title=title, event_received=received, event_settled=settled)
                self.note(f"Госуслуги · {self.me.username}: {received}. Сумма: {abs(payment):,}.".replace(",", " "))
            else:
                self.set_pending(kind, amount=payment)
        else:
            self.finish_landing()

    def set_pending(self, kind, **details):
        self.phase = "resolve"
        self.state["pending"] = {"kind": kind, **details}

    def pending(self, *kinds):
        self.need_phase("resolve")
        pending = self.state["pending"]
        require(pending["kind"] in kinds, "Текущая клетка требует другого действия.")
        return pending

    def charge(self, player, cost):
        require(player.active >= cost, "Недостаточно денег.")
        player.active -= cost
        player.save(update_fields=["active"])

    def settle(self):
        pending = self.pending("rent", "chance", "tax", "taxi")
        cost = pending["amount"]
        self.charge(self.me, cost)
        if pending["kind"] == "rent":
            owner = self.players[self.cells[pending["cell"]].color]
            owner.active += cost
            owner.save(update_fields=["active"])
        verb = "платит" if cost >= 0 else "получает"
        if pending["kind"] == "chance":
            event = pending.get("event_settled", "оплатил начисление" if cost >= 0 else "получил выплату")
            self.note(f"Госуслуги · {self.me.username}: {event} — {abs(cost):,}.".replace(",", " "))
        else:
            self.note(f"{self.me.username} {verb} {abs(cost):,}.".replace(",", " "))
        self.finish_landing()

    def casino(self, picks):
        self.pending("casino")
        require(type(picks) is list and len(picks) <= 3, "Выберите до трёх разных чисел от 1 до 6.")
        if picks:
            require(all(type(pick) is int and 1 <= pick <= 6 for pick in picks)
                    and len(set(picks)) == len(picks), "Выберите разные числа от 1 до 6.")
            self.charge(self.me, 1000)
            die = randint(1, 6)
            won = 6000 // len(picks) if die in picks else 0
            self.me.active += won
            self.me.save(update_fields=["active"])
            self.note(f"Казино: выпало {die}. Выплата для {self.me.username}: {won}.")
        else:
            self.note(f"{self.me.username} пропускает казино.")
        self.finish_landing()

    def buy(self, player, cell, price):
        self.charge(player, price)
        cell.owner = player
        cell.color = player.color
        cell.save()
        self.refresh_groups()
        self.note(f"{player.username} покупает «{BOARD[cell.pos]['title']}» за {price}.")

    def start_auction(self):
        pending = self.pending("purchase")
        colors = self.living
        turn = self.room.current_player
        index = colors.index(turn) + 1
        players = colors[index:] + colors[:index]
        self.phase = "auction"
        self.state["pending"] = {
            "kind": "auction", "cell": pending["cell"], "price": pending["amount"],
            "bidder": players[0], "remaining": players[1:], "leader": None,
        }
        self.note(f"Аукцион за «{BOARD[pending['cell']]['title']}».")

    def auction(self, bid):
        self.need_phase("auction")
        auction = self.state["pending"]
        require(self.me.color == auction["bidder"], "Сейчас ставка другого игрока.")
        if bid:
            require(self.me.active >= auction["price"], "Недостаточно денег для ставки.")
            if auction["leader"] is not None:
                auction["remaining"].append(auction["leader"])
            auction["leader"] = self.me.color
            auction["price"] += 100
        if auction["remaining"]:
            auction["bidder"] = auction["remaining"].pop(0)
        else:
            leader = auction["leader"]
            if leader is None:
                self.note("Аукцион завершился без ставок.")
            else:
                self.buy(self.players[leader], self.cells[auction["cell"]], auction["price"] - 100)
            self.finish_landing()

    @staticmethod
    def release(cell):
        cell.owner = None
        cell.color = None
        cell.current_cost = cell.buy_cost
        cell.stars = 0
        cell.monopoly = False
        cell.pawn_rounds_remaining = 0

    def refresh_groups(self):
        for group in GROUPS:
            cells = [self.cells[pos] for pos in group if pos in self.cells]
            owners = {cell.owner_id for cell in cells}
            monopoly = len(cells) == len(group) and len(owners) == 1 and None not in owners
            for cell in cells:
                rent = cell.buy_cost
                if cell.owner_id:
                    rent = 0 if cell.pawn_rounds_remaining else (cell.buy_cost // 10) * 2 ** (cell.stars + monopoly)
                if (cell.monopoly, cell.current_cost) != (monopoly, rent):
                    cell.monopoly = monopoly
                    cell.current_cost = rent
                    cell.save(update_fields=["monopoly", "current_cost"])

    def manage_company(self, action, pos):
        require(type(pos) is int and pos in self.cells and BOARD[pos]["kind"] == "company",
                "Выберите компанию.")
        cell = self.cells[pos]
        require(cell.owner_id == self.me.pk, "Эта компания вам не принадлежит.")
        group = [self.cells[member] for member in GROUPS[BOARD[pos]["group"]] if member in self.cells]
        if action == "build":
            require(self.me.build_allowed and cell.monopoly and cell.stars < 5
                    and not any(member.pawn_rounds_remaining for member in group)
                    and cell.stars == min(member.stars for member in group),
                    "Нужна полная группа без залогов. Стройте равномерно, раз за ход, до пяти филиалов.")
            self.charge(self.me, branch_cost(pos))
            self.me.build_allowed = False
            self.me.save(update_fields=["build_allowed"])
            cell.stars += 1
        elif action == "sell":
            require(cell.stars > 0 and cell.stars == max(member.stars for member in group),
                    "Сначала продайте филиал в компании с наибольшим числом филиалов.")
            self.charge(self.me, -(branch_cost(pos) // 2))
            cell.stars -= 1
        elif action == "pawn":
            require(not cell.pawn_rounds_remaining and not any(member.stars for member in group),
                    "Для залога продайте все филиалы группы. Повторный залог недоступен.")
            self.charge(self.me, -(cell.buy_cost // 2))
            cell.pawn_rounds_remaining = 15
        else:
            require(cell.pawn_rounds_remaining, "Эта компания не заложена.")
            self.charge(self.me, cell.buy_cost * 3 // 5)
            cell.pawn_rounds_remaining = 0
        cell.save()
        self.refresh_groups()
        verbs = {"build": "строит филиал", "sell": "продаёт филиал", "pawn": "закладывает", "unpawn": "выкупает"}
        self.note(f"{self.me.username} {verbs[action]} · {BOARD[pos]['title']}.")

    def trade_terms(self, player, money, positions):
        money = amount(money)
        require(player.active >= money, "У участника сделки недостаточно денег.")
        require(type(positions) is list and len(positions) <= len(BOARD)
                and all(type(pos) is int and pos in self.cells for pos in positions)
                and len(set(positions)) == len(positions), "Некорректный список компаний.")
        for pos in positions:
            cell = self.cells[pos]
            require(cell.owner_id == player.pk and not cell.pawn_rounds_remaining
                    and BOARD[pos]["kind"] == "company"
                    and not any(self.cells[member].stars for member in GROUPS[BOARD[pos]["group"]]
                                if member in self.cells),
                    "В сделку входят только свои компании без залога и филиалов в группе.")
        return {"cash": money, "cells": positions}

    def offer_trade(self, data):
        self.need_phase("roll")
        require(not self.state.get("trade") and self.room.count_deals < 3,
                "Завершите текущую сделку. За ход можно предложить до трёх сделок.")
        target = self.players.get(amount(data.get("target"), 4))
        require(target and target.pk != self.me.pk and not target.lose, "Выберите другого участника.")
        give = self.trade_terms(self.me, data.get("give_cash", 0), data.get("give_cells", []))
        take = self.trade_terms(target, data.get("take_cash", 0), data.get("take_cells", []))
        require(any(give.values()) or any(take.values()), "Добавьте деньги или компании.")
        self.state["trade"] = {"from": self.me.color, "to": target.color, "give": give, "take": take}
        self.room.count_deals += 1
        self.note(f"{self.me.username} предлагает сделку игроку {target.username}.")

    def answer_trade(self, action):
        trade = self.state.get("trade")
        require(trade and self.me.color == trade["from" if action == "cancel_trade" else "to"],
                "Эта сделка вам недоступна.")
        if action == "accept_trade":
            sender, receiver = self.players[trade["from"]], self.me
            give = self.trade_terms(sender, trade["give"]["cash"], trade["give"]["cells"])
            take = self.trade_terms(receiver, trade["take"]["cash"], trade["take"]["cells"])
            for source, target, terms in ((sender, receiver, give), (receiver, sender, take)):
                source.active -= terms["cash"]
                target.active += terms["cash"]
                for pos in terms["cells"]:
                    cell = self.cells[pos]
                    cell.owner, cell.color = target, target.color
                    cell.save()
            sender.save(update_fields=["active"])
            receiver.save(update_fields=["active"])
            self.refresh_groups()
        verbs = {"accept_trade": "принимает", "reject_trade": "отклоняет", "cancel_trade": "отменяет"}
        self.note(f"{self.me.username} {verbs[action]} сделку.")
        self.state.pop("trade")

    def bankrupt(self):
        self.me.lose = True
        self.me.save(update_fields=["lose"])
        for cell in self.cells.values():
            if cell.owner_id == self.me.pk:
                self.release(cell)
                cell.save()
        self.refresh_groups()
        self.note(f"{self.me.username} объявляет о банкротстве.")
        if len(self.living) == 1:
            winner = self.players[self.living[0]]
            self.phase = "finished"
            self.state["winner"] = winner.username
            self.state.pop("pending", None)
            self.state.pop("trade", None)
            self.note(f"Побеждает {winner.username}.")
        else:
            self.next_turn()

    def act(self, action, data):
        require(self.me is not None, "Войдите в комнату.")
        if action == "chat":
            message = data.get("message")
            require(type(message) is str and 0 < len(message.strip()) <= 500, "Введите сообщение до 500 символов.")
            self.note(f"{self.me.username}: {message.strip()}")
        else:
            require(type(data.get("revision")) is int and data["revision"] == self.revision,
                    "Состояние партии обновилось. Повторите действие.")
            if action == "leave":
                self.leave()
            else:
                self.play(action, data)
        return self.commit(advance_revision=action != "chat")

    def play(self, action, data):
        require(self.room.start_game and self.phase != "finished" and not self.me.lose,
                "Действие доступно участникам текущей партии.")
        if action in {"accept_trade", "reject_trade", "cancel_trade"}:
            self.answer_trade(action)
            return
        if action in {"bid", "pass_bid"}:
            self.auction(action == "bid")
            return
        require(self.me.color == self.room.current_player, "Сейчас ход другого игрока.")
        require(self.phase != "auction", "Сначала завершите аукцион.")
        if action == "roll":
            self.roll()
        elif action == "bail":
            self.need_phase("roll")
            require(self.me.in_prison, "Игрок не в тюрьме.")
            self.charge(self.me, 1000)
            self.me.in_prison = False
            self.me.count_roll_in_prison = 0
            self.me.save()
            self.note(f"{self.me.username} выходит из тюрьмы за 1 000.")
        elif action == "buy_company":
            pending = self.pending("purchase")
            cell = self.cells[pending["cell"]]
            self.buy(self.me, cell, cell.buy_cost)
            self.finish_landing()
        elif action == "start_auction":
            self.start_auction()
        elif action == "pay_rent":
            self.settle()
        elif action == "casino":
            self.casino(data.get("picks", []))
        elif action in {"build", "sell", "pawn", "unpawn"}:
            self.manage_company(action, data.get("cell"))
        elif action == "deal":
            self.offer_trade(data)
        elif action == "bankrupt":
            self.bankrupt()
        else:
            raise GameError("Неизвестное действие.")


def open_game(room_id, user_id, join=False, connected=None):
    with game_lock, transaction.atomic():
        room = Room.objects.select_for_update().get(pk=room_id)
        game = Game(room, user_id)
        if join:
            return game.join(user_id, connected)
        require(game.me is not None, "Войдите в комнату.")
        return game.snapshot()


def change_game(room_id, user_id, action, data):
    with game_lock, transaction.atomic():
        room = Room.objects.select_for_update().get(pk=room_id)
        return Game(room, user_id).act(action, data)

def depart_lobby(room_id, user_id):
    with game_lock, transaction.atomic():
        room = Room.objects.select_for_update().filter(pk=room_id, start_game=False).first()
        if room:
            game = Game(room, user_id)
            if game.me:
                game.leave()
                return game.commit()
    return None
