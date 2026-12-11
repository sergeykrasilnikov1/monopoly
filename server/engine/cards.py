from random import shuffle
from time import time

from server.board import BOARD, OIL_POSITIONS, branch_cost
from .utils import fmt, require

GOSUSLUGI_CARDS = (
    {"effect": "cash", "amount": 1000, "title": "Штраф ГИБДД", "received": "пришёл штраф ГИБДД", "settled": "оплатил штраф ГИБДД"},
    {"effect": "cash", "amount": 500, "title": "Госпошлина", "received": "пришло уведомление об оплате госпошлины", "settled": "оплатил госпошлину"},
    {"effect": "cash", "amount": 1500, "title": "Налог на имущество", "received": "пришло начисление налога на имущество", "settled": "оплатил налог на имущество"},
    {"effect": "cash", "amount": -1000, "title": "Социальная выплата", "received": "одобрена социальная выплата", "settled": "получил социальную выплату"},
    {"effect": "cash", "amount": -1500, "title": "Налоговый вычет", "received": "одобрен налоговый вычет", "settled": "получил налоговый вычет"},
    {"effect": "progressive_tax", "percent": 10, "title": "Прогрессивный налог", "received": "начислен налог 10% от наличных", "settled": "оплатил прогрессивный налог"},
    {"effect": "small_business", "amount": 1500, "title": "Поддержка малого бизнеса", "received": "игрок с наименьшим капиталом получает 1 500"},
    {"effect": "repair", "per_star": 300, "title": "Проверка МЧС и капремонт", "received": "начислен сбор по 300 за каждый филиал", "settled": "оплатил капремонт филиалов"},
    {"effect": "jail_free", "title": "УДО через Госуслуги", "received": "одобрена карточка освобождения из тюрьмы"},
    {"effect": "inventory_card", "card": "rent_immunity", "title": "Налоговые каникулы", "received": "получена карточка иммунитета к аренде (1 раз бесплатно)"},
    {"effect": "inventory_card", "card": "subsidy_branch", "title": "Госсубсидия на расширение", "received": "получена карточка бесплатной постройки 1 филиала"},
    {"effect": "inventory_card", "card": "cheap_unpawn", "title": "Льготный выкуп", "received": "получена карточка выкупа из залога за 30%"},
    {"effect": "mortgage_amnesty", "bonus_rounds": 5, "fallback_cash": 500, "title": "Налоговая амнистия", "received": "срок всех залогов продлён на +5 кругов"},
    {"effect": "collect_all", "per_player": 500, "title": "Коллективный иск", "received": "каждый игрок переводит по 500", "settled": "получил выплату от игроков"},
    {"effect": "pay_all", "per_player": 500, "title": "Премия партнёрам", "received": "необходимо перевести по 500 каждому игроку", "settled": "перевёл премию игрокам"},
    {"effect": "move_start", "title": "Грант на развитие", "received": "переход на Старт и получение 2 000"},
)

NEWS_CARDS = (
    {"effect": "global_mod", "mod": "rent_surge", "rounds": 1, "mod_title": "Ключевая ставка (+50% аренда)", "title": "Ключевая ставка вверх", "received": "на 1 круг вся аренда на поле увеличена на 50%"},
    {"effect": "global_mod", "mod": "black_friday", "rounds": 1, "mod_title": "Чёрная пятница (-25% покупка/выкуп)", "title": "Чёрная пятница", "received": "на 1 круг покупка компаний и выкуп из залога дешевле на 25%"},
    {"effect": "global_mod", "mod": "credit_holiday", "rounds": 2, "mod_title": "Кредитные каникулы (залог заморожен)", "title": "Кредитные каникулы", "received": "на 2 круга счётчики залога не уменьшаются"},
    {"effect": "freeze_rent", "title": "Заморозка счетов (ФССП)", "received": "счета заморожены: аренда не начисляется до следующего хода"},
    {"effect": "inventory_card", "card": "inspection", "title": "Проверка Роспотребнадзора", "received": "получена карточка проверки: можно закрыть чужую компанию на 2 круга"},
    {"effect": "flight_choice", "title": "Авиабилет", "received": "выберите любую клетку на поле для перелёта"},
    {"effect": "risk_choice", "safe_cost": 500, "risk_amount": 2000, "title": "Рискованная сделка", "received": "заплатите 500 или рискните на ±2 000 (кубик 4–6 — выигрыш)"},
    {"effect": "privatization", "title": "Приватизация", "received": "случайная свободная компания выставляется на аукцион от 50% цены"},
    {"effect": "swap_choice", "title": "Обмен местами", "received": "выберите соперника, чтобы поменяться с ним позициями на поле"},
    {"effect": "relocation", "steps": 20, "title": "Релокация", "received": "перенос на противоположную сторону поля (+20 клеток)"},
    {"effect": "move_oil", "title": "Командировка на месторождение", "received": "переход к ближайшей нефтегазовой компании"},
    {"effect": "move_back", "steps": 3, "title": "Пересмотр дела", "received": "переход на 3 клетки назад"},
    {"effect": "move_prison", "title": "Повестка в суд", "received": "немедленная отправка в тюрьму"},
)

DECKS = {
    "gosuslugi": GOSUSLUGI_CARDS,
    "news": NEWS_CARDS,
}
DECK_LABELS = {
    "gosuslugi": "Госуслуги",
    "news": "Срочные новости",
}
INVENTORY_KEYS = ("rent_immunity", "subsidy_branch", "cheap_unpawn", "inspection")


def card_guide():
    def describe(card):
        effect = card["effect"]
        if effect == "cash":
            payment = card["amount"]
            action = "Заплатите" if payment > 0 else "Получите"
            return f"{action} {fmt(abs(payment))} ₽."
        if effect == "mortgage_amnesty":
            return (
                f"Срок ваших залогов продлевается на {card['bonus_rounds']} кругов. "
                f"Если залогов нет, получите {fmt(card['fallback_cash'])} ₽."
            )
        if effect == "jail_free":
            return "Сохраните карту, чтобы бесплатно выйти из тюрьмы в свой ход."
        if effect == "privatization":
            return (
                "Случайная свободная компания выставляется на аукцион за половину цены. "
                "Если свободных компаний нет, получите 500 ₽."
            )
        description = card["received"]
        return description[0].upper() + description[1:] + "."

    return [
        {
            "key": deck,
            "title": DECK_LABELS[deck],
            "cards": [
                {
                    "title": card["title"],
                    "description": describe(card),
                    "inventory_key": "jail_cards" if card["effect"] == "jail_free" else card.get("card"),
                }
                for card in cards
            ],
        }
        for deck, cards in DECKS.items()
    ]


class CardsMixin:
    """Card deck management, inventory cards, global modifiers, and interactive card resolution."""

    def player_cards(self, color):
        bucket = self.state.setdefault("cards", {}).setdefault(str(color), {})
        return {key: int(bucket.get(key, 0)) for key in INVENTORY_KEYS}

    def add_card(self, color, card_key, delta=1):
        bucket = self.state.setdefault("cards", {}).setdefault(str(color), {})
        bucket[card_key] = max(0, int(bucket.get(card_key, 0)) + delta)

    def has_modifier(self, mod_id):
        return any(m["id"] == mod_id and m.get("rounds", 0) > 0 for m in self.state.get("modifiers", []))

    def add_modifier(self, mod_id, title, rounds):
        mods = self.state.setdefault("modifiers", [])
        for existing in mods:
            if existing["id"] == mod_id:
                existing["rounds"] = max(existing["rounds"], rounds)
                return
        mods.append({"id": mod_id, "title": title, "rounds": rounds})

    def draw_card(self, deck_name):
        cards = DECKS[deck_name]
        decks = self.state.setdefault("decks", {})
        queue = decks.get(deck_name)
        if not queue:
            queue = list(range(len(cards)))
            shuffle(queue)
        idx = queue.pop(0)
        decks[deck_name] = queue
        return cards[idx]

    def record_event(self, deck_name, title, text):
        self.state["last_event"] = {
            "id": self.room.version + 1,
            "deck": deck_name,
            "deck_label": DECK_LABELS[deck_name],
            "title": title,
            "text": text,
            "player": self.me.username,
            "color": self.me.color,
        }

    def trigger_card(self, deck_name, dice_sum=None):
        card = self.draw_card(deck_name)
        effect = card["effect"]
        label = DECK_LABELS[deck_name]
        self.record_event(deck_name, card["title"], card["received"])

        if effect == "cash":
            payment = card["amount"]
            self.set_pending(
                "chance", effect="cash", deck=deck_name, amount=payment,
                event_title=card["title"], event_received=card["received"], event_settled=card["settled"],
            )
            self.note(f"{label} · {self.me.username}: {card['received']}. Сумма: {fmt(abs(payment))}.")
        elif effect == "progressive_tax":
            payment = (max(0, self.me.active) * card["percent"] // 100 // 100) * 100
            if payment == 0:
                self.note(f"{label} · {self.me.username}: {card['received']} (0 ₽ — оплата не требуется).")
                self.finish_landing()
            else:
                self.set_pending(
                    "chance", effect="cash", deck=deck_name, amount=payment,
                    event_title=card["title"], event_received=card["received"], event_settled=card["settled"],
                )
                self.note(f"{label} · {self.me.username}: {card['received']}. Сумма: {fmt(payment)}.")
        elif effect == "small_business":
            living_players = [self.players[c] for c in self.living]
            poorest = min(living_players, key=lambda p: (self.net_worth(p), p.color != self.me.color, p.color))
            poorest.active += card["amount"]
            poorest.save(update_fields=["active"])
            self.note(f"{label} · {card['title']}: {poorest.username} получает {fmt(card['amount'])}.")
            self.finish_landing()
        elif effect == "jail_free":
            self.me.jail_cards += 1
            self.me.save(update_fields=["jail_cards"])
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            self.finish_landing()
        elif effect == "inventory_card":
            self.add_card(self.me.color, card["card"], 1)
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            self.finish_landing()
        elif effect == "mortgage_amnesty":
            mortgaged = [c for c in self.cells.values() if c.owner_id == self.me.pk and c.pawn_rounds_remaining]
            if mortgaged:
                for cell in mortgaged:
                    cell.pawn_rounds_remaining += card["bonus_rounds"]
                    cell.save(update_fields=["pawn_rounds_remaining"])
                self.note(f"{label} · {self.me.username}: {card['received']}.")
            else:
                self.me.active += card["fallback_cash"]
                self.me.save(update_fields=["active"])
                self.note(f"{label} · {self.me.username}: залогов нет — компенсация {fmt(card['fallback_cash'])}.")
            self.finish_landing()
        elif effect == "global_mod":
            self.add_modifier(card["mod"], card["mod_title"], card["rounds"])
            self.note(f"{label} · {card['title']}: {card['received']}.")
            self.finish_landing()
        elif effect == "freeze_rent":
            frozen = self.state.setdefault("frozen", [])
            if self.me.color not in frozen:
                frozen.append(self.me.color)
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            self.finish_landing()
        elif effect == "flight_choice":
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            self.set_pending("flight_choice", event_title=card["title"])
        elif effect == "risk_choice":
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            self.set_pending(
                "risk_choice",
                safe_cost=card["safe_cost"],
                risk_amount=card["risk_amount"],
                event_title=card["title"],
            )
        elif effect == "privatization":
            free_companies = [
                c.pos for c in self.cells.values()
                if BOARD[c.pos]["kind"] == "company" and not c.owner_id
            ]
            if not free_companies:
                self.me.active += 500
                self.me.save(update_fields=["active"])
                self.note(f"{label} · Приватизация: свободных компаний нет, {self.me.username} получает 500.")
                self.finish_landing()
                return
            target_pos = self.rand_choice(free_companies)
            target_cell = self.cells[target_pos]
            self.note(f"{label} · Приватизация: «{BOARD[target_pos]['title']}» выставляется на аукцион!")
            self.set_pending("purchase", cell=target_pos, amount=target_cell.buy_cost)
            self.start_auction()
        elif effect == "swap_choice":
            others = [c for c in self.living if c != self.me.color]
            if not others:
                self.finish_landing()
                return
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            self.set_pending("swap_choice", targets=others, event_title=card["title"])
        elif effect == "relocation":
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            self.move_forward(self.me, card["steps"])
            self.land(dice_sum=dice_sum)
        elif effect == "move_start":
            steps = (len(BOARD) - self.me.pos) % len(BOARD) or len(BOARD)
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            self.move_forward(self.me, steps)
            self.finish_landing()
        elif effect == "move_prison":
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            self.send_to_prison()
        elif effect == "move_back":
            steps = card["steps"]
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            for step in range(1, steps + 1):
                self.state.setdefault("roll_path", [self.me.pos]).append((self.me.pos - step) % len(BOARD))
            self.me.pos = (self.me.pos - steps) % len(BOARD)
            self.me.save(update_fields=["pos"])
            self.land(dice_sum=dice_sum)
        elif effect == "move_oil":
            target = next((p for p in OIL_POSITIONS if p > self.me.pos), OIL_POSITIONS[0])
            steps = (target - self.me.pos) % len(BOARD)
            self.note(f"{label} · {self.me.username}: {card['received']}.")
            self.move_forward(self.me, steps)
            self.land(dice_sum=dice_sum)
        elif effect == "repair":
            stars = sum(c.stars for c in self.cells.values() if c.owner_id == self.me.pk)
            cost = stars * card["per_star"]
            if cost == 0:
                self.note(f"{label} · {self.me.username}: {card['received']} (филиалов нет — оплата не требуется).")
                self.finish_landing()
            else:
                self.set_pending(
                    "chance", effect="repair", deck=deck_name, amount=cost,
                    event_title=card["title"], event_received=card["received"], event_settled=card["settled"],
                )
                self.note(f"{label} · {self.me.username}: {card['received']}. Сумма: {fmt(cost)}.")
        elif effect in {"collect_all", "pay_all"}:
            per_player = card["per_player"]
            others = [p for c, p in self.players.items() if c != self.me.color and not p.lose]
            total = (
                sum(min(other.active, per_player) for other in others)
                if effect == "collect_all"
                else len(others) * per_player
            )
            signed_amount = -total if effect == "collect_all" else total
            self.set_pending(
                "chance", effect=effect, deck=deck_name, amount=signed_amount, per_player=per_player,
                event_title=card["title"], event_received=card["received"], event_settled=card["settled"],
            )
            self.note(f"{label} · {self.me.username}: {card['received']}. Сумма: {fmt(total)}.")

    def resolve_risk(self, decision):
        pending = self.pending("risk_choice")
        require(decision in {"safe", "risk"}, "Выберите вариант действия.")
        if decision == "safe":
            self.charge(self.me, pending["safe_cost"])
            self.note(f"{self.me.username} выбирает безопасный вариант и платит {fmt(pending['safe_cost'])}.")
            self.finish_landing()
            return
        die = self.rand_int(1, 6)
        self.record_roll([die], [])
        risk_amount = pending["risk_amount"]
        if die >= 4:
            self.me.active += risk_amount
            self.me.save(update_fields=["active"])
            self.note(f"Рискованная сделка: выпало {die}! {self.me.username} выигрывает {fmt(risk_amount)}.")
            self.finish_landing()
        else:
            self.note(f"Рискованная сделка: выпало {die}. {self.me.username} должен оплатить {fmt(risk_amount)}.")
            self.set_pending(
                "chance", effect="cash", deck="news", amount=risk_amount,
                event_title="Рискованная сделка не удалась",
                event_received=f"выпало {die}",
                event_settled="оплатил проигрыш в рискованной сделке",
            )

    def resolve_flight(self, pos):
        self.pending("flight_choice")
        require(type(pos) is int and pos in self.cells and pos != self.me.pos,
                "Выберите другую клетку на поле.")
        steps = (pos - self.me.pos) % len(BOARD)
        self.state["roll_path"] = [self.me.pos]
        self.note(f"{self.me.username} перелетает на клетку «{BOARD[pos]['title']}».")
        self.move_forward(self.me, steps)
        self.land()

    def resolve_swap(self, target_color):
        pending = self.pending("swap_choice")
        require(type(target_color) is int and target_color in pending["targets"],
                "Выберите соперника для обмена местами.")
        target = self.players[target_color]
        old_pos, new_pos = self.me.pos, target.pos
        self.me.pos, target.pos = new_pos, old_pos
        self.me.save(update_fields=["pos"])
        target.save(update_fields=["pos"])
        self.state["roll_path"] = [old_pos, new_pos]
        self.note(f"{self.me.username} меняется местами с игроком {target.username}.")
        self.land()
