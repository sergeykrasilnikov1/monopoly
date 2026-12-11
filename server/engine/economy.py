from server.board import BOARD, GROUPS, OIL_RENTS, UTILITY_MULTIPLIERS, branch_cost
from .utils import LOAN_AMOUNTS, LOAN_INTEREST_PERCENT, LOAN_ROUNDS, amount, fmt, require


class EconomyMixin:
    """Property pricing, auctions, group rent recalculation, trades, bank loans, and bankruptcy."""

    def player_assets(self, player):
        return sum(
            c.buy_cost + c.stars * self.branch_price(c.pos)
            for c in self.cells.values()
            if c.owner_id == player.pk
        )

    def net_worth(self, player):
        return player.active + self.player_assets(player)

    def purchase_price(self, cell):
        price = cell.buy_cost
        return price * 3 // 4 if self.has_modifier("black_friday") else price

    def unpawn_price(self, cell, cheap=False):
        if cheap:
            return cell.buy_cost * 3 // 10
        price = cell.buy_cost * 3 // 5
        return price * 3 // 4 if self.has_modifier("black_friday") else price

    def charge(self, player, cost):
        require(player.active >= cost, "Недостаточно денег.")
        player.active -= cost
        player.save(update_fields=["active"])

    def branch_price(self, pos):
        return branch_cost(pos)

    def auction_start_price(self, purchase_amount):
        return max(100, purchase_amount // 2)

    def loan_debt(self, principal):
        return principal * (100 + LOAN_INTEREST_PERCENT) // 100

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
        index = colors.index(self.room.current_player) + 1
        players = colors[index:] + colors[:index]
        start_price = self.auction_start_price(pending["amount"])
        self.phase = "auction"
        self.state["pending"] = {
            "kind": "auction",
            "cell": pending["cell"],
            "price": start_price,
            "bidder": players[0],
            "remaining": players[1:],
            "leader": None,
        }
        self.reset_deadline()
        self.note(f"Аукцион за «{BOARD[pending['cell']]['title']}» со стартовой ценой {fmt(start_price)}.")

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
            self.reset_deadline()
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
        from server.models import Cell
        dirty = []
        for group in GROUPS:
            cells = [self.cells[pos] for pos in group if pos in self.cells]
            owners = {cell.owner_id for cell in cells}
            monopoly = len(cells) == len(group) and len(owners) == 1 and None not in owners
            for cell in cells:
                ctype = BOARD[cell.pos]["company_type"]
                rent = cell.buy_cost
                if cell.owner_id:
                    if cell.pawn_rounds_remaining:
                        rent = 0
                    elif ctype == "oil":
                        owned = sum(1 for member in cells if member.owner_id == cell.owner_id)
                        rent = OIL_RENTS[owned]
                    elif ctype == "utility":
                        owned = sum(1 for member in cells if member.owner_id == cell.owner_id)
                        rent = UTILITY_MULTIPLIERS[owned]
                    else:
                        rent = (cell.buy_cost // 10) * 2 ** (cell.stars + monopoly)
                if (cell.monopoly, cell.current_cost) != (monopoly, rent):
                    cell.monopoly = monopoly
                    cell.current_cost = rent
                    dirty.append(cell)
        if dirty:
            Cell.objects.bulk_update(dirty, ["monopoly", "current_cost"])

    def manage_company(self, action, pos):
        require(type(pos) is int and pos in self.cells and BOARD[pos]["kind"] == "company",
                "Выберите компанию.")
        cell = self.cells[pos]
        info = BOARD[pos]
        if action == "use_inspection":
            require(self.player_cards(self.me.color)["inspection"] > 0, "У вас нет карточки проверки.")
            require(cell.owner_id and cell.owner_id != self.me.pk and not cell.pawn_rounds_remaining,
                    "Выберите чужую незаложенную компанию.")
            self.add_card(self.me.color, "inspection", -1)
            self.state.setdefault("inspected", {})[str(pos)] = 2
            self.note(f"{self.me.username} вызывает Роспотребнадзор в «{info['title']}» — аренда заморожена на 2 круга.")
            return
        require(cell.owner_id == self.me.pk, "Эта компания вам не принадлежит.")
        group = [self.cells[member] for member in GROUPS[info["group"]] if member in self.cells]
        if action == "build":
            require(info["company_type"] == "street", "На этой компании нельзя строить филиалы.")
            require(self.me.build_allowed and cell.monopoly and cell.stars < 5
                    and not any(member.pawn_rounds_remaining for member in group)
                    and cell.stars == min(member.stars for member in group),
                    "Нужна полная группа без залогов. Стройте равномерно, раз за ход, до пяти филиалов.")
            self.charge(self.me, self.branch_price(pos))
            self.me.build_allowed = False
            self.me.save(update_fields=["build_allowed"])
            cell.stars += 1
        elif action == "use_subsidy":
            require(info["company_type"] == "street", "На этой компании нельзя строить филиалы.")
            require(self.player_cards(self.me.color)["subsidy_branch"] > 0, "У вас нет карточки субсидии.")
            require(cell.monopoly and cell.stars < 5
                    and not any(member.pawn_rounds_remaining for member in group)
                    and cell.stars == min(member.stars for member in group),
                    "Нужна полная группа без залогов. Стройте равномерно, до пяти филиалов.")
            self.add_card(self.me.color, "subsidy_branch", -1)
            cell.stars += 1
        elif action == "sell":
            require(info["company_type"] == "street", "У этой компании нет филиалов.")
            require(cell.stars > 0 and cell.stars == max(member.stars for member in group),
                    "Сначала продайте филиал в компании с наибольшим числом филиалов.")
            self.charge(self.me, -(self.branch_price(pos) // 2))
            cell.stars -= 1
        elif action == "pawn":
            require(not cell.pawn_rounds_remaining and not any(member.stars for member in group),
                    "Для залога продайте все филиалы группы. Повторный залог недоступен.")
            self.charge(self.me, -(cell.buy_cost // 2))
            cell.pawn_rounds_remaining = 15
        elif action == "use_cheap_unpawn":
            require(self.player_cards(self.me.color)["cheap_unpawn"] > 0, "У вас нет карточки льготного выкупа.")
            require(cell.pawn_rounds_remaining, "Эта компания не заложена.")
            self.charge(self.me, self.unpawn_price(cell, cheap=True))
            self.add_card(self.me.color, "cheap_unpawn", -1)
            cell.pawn_rounds_remaining = 0
        else:
            require(cell.pawn_rounds_remaining, "Эта компания не заложена.")
            self.charge(self.me, self.unpawn_price(cell))
            cell.pawn_rounds_remaining = 0
        cell.save()
        self.refresh_groups()
        verbs = {
            "build": "строит филиал",
            "use_subsidy": "строит филиал по субсидии",
            "sell": "продаёт филиал",
            "pawn": "закладывает",
            "unpawn": "выкупает",
            "use_cheap_unpawn": "выкупает по льготе",
        }
        self.note(f"{self.me.username} {verbs[action]} · {info['title']}.")

    def trade_terms(self, player, money, positions, jail_cards=0, cards=None):
        from .cards import INVENTORY_KEYS
        money = amount(money)
        jail_cards = amount(jail_cards, 20)
        require(player.active >= money, "У участника сделки недостаточно денег.")
        require(player.jail_cards >= jail_cards, "У участника сделки недостаточно карточек УДО.")
        require(type(positions) is list and len(positions) <= len(BOARD)
                and all(type(pos) is int and pos in self.cells for pos in positions)
                and len(set(positions)) == len(positions), "Некорректный список компаний.")
        for pos in positions:
            cell = self.cells[pos]
            require(cell.owner_id == player.pk
                    and BOARD[pos]["kind"] == "company"
                    and not any(self.cells[member].stars for member in GROUPS[BOARD[pos]["group"]]
                                if member in self.cells),
                    "В сделку входят только свои компании без филиалов в группе.")
        cards_in = cards if isinstance(cards, dict) else {}
        owned_cards = self.player_cards(player.color)
        clean_cards = {}
        for key, qty in cards_in.items():
            require(key in INVENTORY_KEYS, "Некорректный тип карточки.")
            qty = amount(qty, 20)
            if qty:
                require(owned_cards.get(key, 0) >= qty, "У участника сделки недостаточно карточек.")
                clean_cards[key] = qty
        return {"cash": money, "cells": positions, "jail_cards": jail_cards, "cards": clean_cards}

    def offer_trade(self, data):
        self.need_phase("roll")
        require(not self.state.get("trade") and self.room.count_deals < 3,
                "Завершите текущую сделку. За ход можно предложить до трёх сделок.")
        target = self.players.get(amount(data.get("target"), 4))
        require(target and target.pk != self.me.pk and not target.lose, "Выберите другого участника.")
        give = self.trade_terms(
            self.me, data.get("give_cash", 0), data.get("give_cells", []),
            data.get("give_jail_cards", 0), data.get("give_cards", {}),
        )
        take = self.trade_terms(
            target, data.get("take_cash", 0), data.get("take_cells", []),
            data.get("take_jail_cards", 0), data.get("take_cards", {}),
        )
        has_any = lambda t: bool(t["cash"] or t["cells"] or t["jail_cards"] or t["cards"])
        require(has_any(give) or has_any(take), "Добавьте деньги, компании или карточки.")
        self.state["trade"] = {"from": self.me.color, "to": target.color, "give": give, "take": take}
        self.room.count_deals += 1
        self.reset_deadline()
        self.note(f"{self.me.username} предлагает сделку игроку {target.username}.")

    def answer_trade(self, action):
        trade = self.state.get("trade")
        require(trade and self.me.color == trade["from" if action == "cancel_trade" else "to"],
                "Эта сделка вам недоступна.")
        if action == "accept_trade":
            sender, receiver = self.players[trade["from"]], self.me
            give = self.trade_terms(
                sender, trade["give"]["cash"], trade["give"]["cells"],
                trade["give"].get("jail_cards", 0), trade["give"].get("cards", {}),
            )
            take = self.trade_terms(
                receiver, trade["take"]["cash"], trade["take"]["cells"],
                trade["take"].get("jail_cards", 0), trade["take"].get("cards", {}),
            )
            for source, target, terms in ((sender, receiver, give), (receiver, sender, take)):
                source.active -= terms["cash"]
                target.active += terms["cash"]
                source.jail_cards -= terms["jail_cards"]
                target.jail_cards += terms["jail_cards"]
                for key, qty in terms.get("cards", {}).items():
                    self.add_card(source.color, key, -qty)
                    self.add_card(target.color, key, qty)
                for pos in terms["cells"]:
                    cell = self.cells[pos]
                    cell.owner, cell.color = target, target.color
                    cell.save()
            sender.save(update_fields=["active", "jail_cards"])
            receiver.save(update_fields=["active", "jail_cards"])
            self.refresh_groups()
        verbs = {"accept_trade": "принимает", "reject_trade": "отклоняет", "cancel_trade": "отменяет"}
        self.note(f"{self.me.username} {verbs[action]} сделку.")
        self.state.pop("trade")
        self.reset_deadline()

    def take_loan(self, principal):
        loans = self.state.setdefault("loans", {})
        require(str(self.me.color) not in loans, "У вас уже есть непогашенный кредит.")
        require(type(principal) is int and principal in LOAN_AMOUNTS, "Выберите допустимую сумму кредита.")
        debt = self.loan_debt(principal)
        self.me.active += principal
        self.me.save(update_fields=["active"])
        loans[str(self.me.color)] = {"principal": principal, "debt": debt, "rounds": LOAN_ROUNDS}
        self.note(f"{self.me.username} берёт кредит {fmt(principal)} (к возврату {fmt(debt)} за {LOAN_ROUNDS} кр.).")

    def repay_loan(self):
        loans = self.state.get("loans", {})
        loan = loans.get(str(self.me.color))
        require(loan is not None, "У вас нет активного кредита.")
        debt = loan["debt"]
        self.charge(self.me, debt)
        loans.pop(str(self.me.color), None)
        self.note(f"{self.me.username} погашает банковский кредит: {fmt(debt)}.")
        if self.phase == "resolve" and self.state.get("pending", {}).get("kind") == "loan_repay":
            self.state.pop("pending", None)
            self.phase = "roll"
            self.reset_deadline()

    def bankrupt(self):
        pending = self.state.get("pending") if self.phase == "resolve" else None
        creditor = None
        if pending and pending.get("kind") == "rent":
            cell = self.cells.get(pending["cell"])
            if cell and cell.owner_id and cell.owner_id != self.me.pk:
                creditor = self.players.get(cell.color)
        self.me.lose = True
        self.state.get("loans", {}).pop(str(self.me.color), None)
        my_cards = self.player_cards(self.me.color)
        if creditor and not creditor.lose:
            liquidated = 0
            for cell in self.cells.values():
                if cell.owner_id == self.me.pk:
                    if cell.stars:
                        liquidated += cell.stars * (self.branch_price(cell.pos) // 2)
                        cell.stars = 0
                    cell.owner = creditor
                    cell.color = creditor.color
                    cell.save()
            transferred_cash = max(0, self.me.active) + liquidated
            creditor.active += transferred_cash
            creditor.jail_cards += self.me.jail_cards
            creditor.save(update_fields=["active", "jail_cards"])
            for key, count in my_cards.items():
                if count:
                    self.add_card(creditor.color, key, count)
            self.state.get("cards", {}).pop(str(self.me.color), None)
            self.me.active = 0
            self.me.jail_cards = 0
            self.me.save(update_fields=["lose", "active", "jail_cards"])
            self.note(
                f"{self.me.username} объявляет о банкротстве. "
                f"Активы и {fmt(transferred_cash)} переходят игроку {creditor.username}."
            )
        else:
            self.state.get("cards", {}).pop(str(self.me.color), None)
            self.me.active = 0
            self.me.jail_cards = 0
            self.me.save(update_fields=["lose", "active", "jail_cards"])
            for cell in self.cells.values():
                if cell.owner_id == self.me.pk:
                    self.release(cell)
                    cell.save()
            self.note(f"{self.me.username} объявляет о банкротстве.")
        self.refresh_groups()
        if len(self.living) == 1:
            winner = self.players[self.living[0]]
            self.phase = "finished"
            self.state["winner"] = winner.username
            self.state.pop("pending", None)
            self.state.pop("trade", None)
            self.state.pop("turn_deadline", None)
            self.note(f"Побеждает {winner.username}.")
        elif self.finish_if_no_humans():
            return
        elif self.room.current_player == self.me.color:
            self.next_turn()
