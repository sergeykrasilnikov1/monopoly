from time import time
from unittest.mock import patch

from django.test import TestCase
from django.urls import reverse

from server.board import BOARD
from server.game import GameError, create_board_cells, enforce_timeout, open_game
from server.models import Room, User


class GameTests(TestCase):
    def setUp(self):
        self.players = [User.objects.create_user(username=name) for name in ("Анна", "Борис", "Вера")]
        self.room = Room.objects.create(name="Партия", players_count=3, creator=self.players[0])
        create_board_cells(self.room)
        for player in self.players:
            self.state = open_game(self.room.pk, player.pk, join=True)
            player.refresh_from_db()
        self.url = reverse("game_action", args=[self.room.pk])
        # Resolve initial dice roll-off so player 0 goes first in standard gameplay tests.
        self.resolve_order([6, 3, 1])

    def resolve_order(self, rolls):
        for player, die in enumerate(rolls):
            with patch("server.game.randint", return_value=die):
                self.send(player, "roll")

    def send(self, actor, action, status=200, **details):
        self.client.force_login(self.players[actor])
        payload = {"revision": self.state["revision"], "action": action, **details}
        response = self.client.post(self.url, payload, content_type="application/json")
        self.assertEqual(response.status_code, status, response.content)
        if response.status_code == 200:
            self.state = response.json()["state"]
        return self.state

    def roll(self, player, dice):
        with patch("server.game.randint", side_effect=dice):
            return self.send(player, "roll")

    def position(self, player, pos):
        User.objects.filter(pk=self.players[player].pk).update(pos=pos)

    def own(self, player, *positions):
        self.room.cell_set.filter(pos__in=positions).update(owner=self.players[player], color=player)

    def test_order_roll_off_and_tiebreaker(self):
        room = Room.objects.create(name="Жребий", players_count=3)
        create_board_cells(room)
        users = [User.objects.create_user(username=f"ord{i}") for i in range(3)]
        for u in users:
            state = open_game(room.pk, u.pk, join=True)
        self.assertEqual(state["phase"], "order")
        self.assertEqual(state["round"], 0)
        url = reverse("game_action", args=[room.pk])

        def post(idx, action, die=None, status=200):
            nonlocal state
            self.client.force_login(users[idx])
            payload = {"revision": state["revision"], "action": action}
            if die is not None:
                with patch("server.game.randint", return_value=die):
                    resp = self.client.post(url, payload, content_type="application/json")
            else:
                resp = self.client.post(url, payload, content_type="application/json")
            self.assertEqual(resp.status_code, status, resp.content)
            if resp.status_code == 200:
                state = resp.json()["state"]
            return state

        # Cannot bankrupt during order roll-off.
        post(0, "bankrupt", status=409)
        # Tie between player 0 and player 2 (both roll 5).
        post(0, "roll", die=5)
        post(1, "roll", die=2)
        post(2, "roll", die=5)
        self.assertEqual(state["phase"], "order")
        self.assertEqual(state["order"]["candidates"], [0, 2])
        self.assertEqual(state["turn"], 0)
        # Tie-breaker: player 2 wins with 6.
        post(0, "roll", die=3)
        post(2, "roll", die=6)
        self.assertEqual(state["phase"], "roll")
        self.assertEqual(state["round"], 1)
        self.assertEqual(state["turn"], 2)

    def test_unique_seats_reload_and_revision(self):
        self.assertTrue(self.state["started"])
        repeated = open_game(self.room.pk, self.players[0].pk, join=True)
        self.assertEqual(repeated, self.state)
        self.assertEqual(self.room.user_set.count(), 3)
        with self.assertRaises(GameError):
            open_game(self.room.pk, User.objects.create_user(username="guest").pk, join=True)
        self.send(1, "roll", status=409)
        before = self.state["revision"]
        self.roll(0, [1, 2])
        self.assertEqual(self.state["pending"]["kind"], "purchase")
        self.send(0, "buy_company", status=409, revision=before)
        self.send(0, "buy_company", price=-500, player=2)
        self.players[0].refresh_from_db()
        self.assertEqual(self.players[0].active, 19400)
        self.assertEqual(self.room.cell_set.get(pos=3).owner, self.players[0])
        self.assertEqual(self.state["turn"], 1)

    def test_identical_rolls_get_distinct_animation_ids(self):
        self.position(0, 36)
        first = self.roll(0, [2, 2])
        self.send(1, "chat", message="Привет")
        self.assertEqual(self.state["roll_id"], first["roll_id"])
        second = self.roll(0, [2, 2])
        self.assertEqual(first["dice"], second["dice"])
        self.assertGreater(second["roll_id"], first["roll_id"])
        self.assertEqual(first["roll_path"], [36, 37, 38, 39, 0])
        self.assertEqual(second["roll_path"], [0, 1, 2, 3, 4])
        self.assertEqual(first["roll_player"], self.players[0].pk)

    def test_chat_does_not_invalidate_a_game_command(self):
        revision = self.state["revision"]
        version = self.state["version"]
        self.send(1, "chat", message="Привет")
        self.assertGreater(self.state["version"], version)
        self.assertEqual(self.state["revision"], revision)
        with patch("server.game.randint", side_effect=[1, 2]):
            self.send(0, "roll", revision=revision)
        self.assertGreater(self.state["revision"], revision)

    def test_five_seats_and_last_socket_leave_in_lobby(self):
        waiting = Room.objects.create(name="Лобби", players_count=5)
        arrivals = [User.objects.create_user(username=f"arrival{index}") for index in range(6)]
        seated = []
        open_game(waiting.pk, arrivals[0].pk, join=True, connected=set())
        for player in arrivals[1:]:
            lobby = open_game(waiting.pk, player.pk, join=True, connected=set(seated))
            seated.append(player.pk)
        self.assertTrue(lobby["started"])
        self.assertEqual(lobby["phase"], "order")
        self.assertEqual([player["id"] for player in lobby["players"]], seated)
        arrivals[0].refresh_from_db()
        self.assertIsNone(arrivals[0].room_id)

    def test_auction_starts_at_half_price_survives_reload_and_charges_highest_bidder_once(self):
        self.roll(0, [1, 2])
        self.send(0, "start_auction")
        # Cell 3 costs 600 -> auction starts at 300 (50%).
        self.assertEqual(self.state["pending"]["price"], 300)
        self.send(0, "bid", status=409)
        self.send(1, "bid")  # bids 300 -> next price 400
        self.send(2, "bid")  # bids 400 -> next price 500
        self.assertEqual(open_game(self.room.pk, self.players[2].pk, join=True), self.state)
        self.send(0, "pass_bid")
        self.send(1, "pass_bid")
        self.assertEqual(self.room.cell_set.get(pos=3).owner, self.players[2])
        self.assertEqual(self.state["players"][2]["cash"], 19600)
        self.assertEqual(self.state["turn"], 1)

    def test_auction_with_no_bids_returns_company_to_bank(self):
        self.roll(0, [1, 2])
        self.send(0, "start_auction")
        for player in (1, 2, 0):
            self.send(player, "pass_bid")
        self.assertIsNone(self.room.cell_set.get(pos=3).owner)
        self.assertEqual(self.state["turn"], 1)

    def test_third_double_jail_fine_and_crossing_start(self):
        self.position(0, 38)
        self.roll(0, [1, 1])
        self.assertEqual(self.state["players"][0]["pos"], 0)
        self.assertEqual(self.state["players"][0]["cash"], 22000)
        card = {"effect": "cash", "amount": 1000, "title": "Штраф ГИБДД", "received": "пришёл штраф ГИБДД", "settled": "оплатил штраф ГИБДД"}
        with patch("server.game.Game.draw_card", return_value=card):
            self.roll(0, [1, 1])
        self.send(0, "pay_rent")
        self.assertEqual(self.state["turn"], 0)
        self.roll(0, [2, 2])
        self.assertTrue(self.state["players"][0]["prison"])
        self.assertEqual(self.state["players"][0]["pos"], 10)
        self.room.refresh_from_db()
        self.room.current_player = 0
        self.room.save(update_fields=["current_player"])
        self.send(0, "bail")
        self.assertFalse(self.state["players"][0]["prison"])
        self.assertEqual(self.state["players"][0]["cash"], 20000)

    def test_third_failed_prison_roll_charges_mandatory_fine(self):
        User.objects.filter(pk=self.players[0].pk).update(pos=10, in_prison=True, count_roll_in_prison=2, active=5000)
        self.roll(0, [1, 2])  # 3rd failed roll -> pays 1000, exits prison, moves to pos 13
        self.assertFalse(self.state["players"][0]["prison"])
        self.assertEqual(self.state["players"][0]["pos"], 13)
        self.assertEqual(self.state["players"][0]["cash"], 4000)

    def test_third_failed_prison_roll_with_low_cash_prompts_prison_fine(self):
        User.objects.filter(pk=self.players[0].pk).update(pos=10, in_prison=True, count_roll_in_prison=2, active=500)
        self.own(0, 1)  # Can pawn pos 1 for 300? Need 1000, give pos 6 (1000 -> pawn 500)
        self.own(0, 6)
        self.roll(0, [1, 2])
        self.assertEqual(self.state["pending"]["kind"], "prison_fine")
        self.assertTrue(self.state["players"][0]["prison"])
        self.send(0, "pawn", cell=6)  # +500 -> cash 1000
        self.send(0, "pay_rent")
        self.assertFalse(self.state["players"][0]["prison"])
        self.assertEqual(self.state["players"][0]["pos"], 13)
        self.assertEqual(self.state["players"][0]["cash"], 0)

    def test_bankruptcy_skips_player_and_records_winner(self):
        self.own(0, 1, 3)
        self.send(0, "bankrupt")
        self.assertEqual(self.state["turn"], 1)
        self.assertFalse(self.room.cell_set.filter(owner=self.players[0]).exists())
        self.send(1, "bankrupt")
        self.assertEqual(self.state["phase"], "finished")
        self.assertEqual(self.state["winner"], self.players[2].username)
        self.send(2, "leave")
        self.players[2].refresh_from_db()
        self.assertIsNone(self.players[2].room)
        self.assertEqual(len(self.state["players"]), 3)

    def test_bankruptcy_to_creditor_transfers_assets_cash_and_jail_cards(self):
        self.own(1, 3)
        self.room.cell_set.filter(pos=3).update(current_cost=600)
        self.own(0, 1, 6)
        self.room.cell_set.filter(pos=6).update(pawn_rounds_remaining=7)
        User.objects.filter(pk=self.players[0].pk).update(active=400, jail_cards=1)
        self.roll(0, [1, 2])  # lands on pos 3 (owned by player 1, rent 600)
        self.assertEqual(self.state["pending"]["kind"], "rent")
        self.send(0, "bankrupt")
        self.players[1].refresh_from_db()
        self.assertEqual(self.players[1].active, 20400)
        self.assertEqual(self.players[1].jail_cards, 1)
        self.assertEqual(self.room.cell_set.get(pos=1).owner, self.players[1])
        cell6 = self.room.cell_set.get(pos=6)
        self.assertEqual(cell6.owner, self.players[1])
        self.assertEqual(cell6.pawn_rounds_remaining, 7)

    def test_oil_and_utility_rent_and_no_branches(self):
        # Player 0 buys pos 5 (oil) -> rent 250, cannot build branches.
        self.position(0, 2)
        self.roll(0, [1, 2])  # pos 5
        self.send(0, "buy_company")
        self.assertEqual(self.room.cell_set.get(pos=5).current_cost, 250)
        # Player 1 buys pos 12 (utility) -> multiplier 100.
        self.position(1, 6)
        self.roll(1, [2, 4])  # pos 12
        self.send(1, "buy_company")
        self.assertEqual(self.room.cell_set.get(pos=12).current_cost, 100)
        # Player 2 lands on pos 12 with dice sum 7 -> rent 700.
        self.position(2, 5)
        self.roll(2, [3, 4])  # pos 12
        self.assertEqual(self.state["pending"]["kind"], "rent")
        self.assertEqual(self.state["pending"]["amount"], 700)
        self.send(2, "pay_rent")
        self.assertEqual(self.state["players"][2]["cash"], 19300)
        # Back to Player 0: cannot build on oil, buys second oil (pos 15) -> rent becomes 500.
        self.send(0, "build", cell=5, status=409)
        self.position(0, 10)
        self.roll(0, [2, 3])  # pos 15
        self.send(0, "buy_company")
        self.assertEqual(self.room.cell_set.get(pos=5).current_cost, 500)
        self.assertEqual(self.room.cell_set.get(pos=15).current_cost, 500)

    def test_build_rent_and_mortgage_prices_and_ownership(self):
        self.own(0, 1, 3)
        self.position(0, 4)
        self.room.cell_set.filter(pos__in=(1, 3)).update(monopoly=True, current_cost=120)
        self.send(0, "build", cell=6, status=409)
        self.send(0, "build", cell=3)
        self.assertEqual(self.room.cell_set.get(pos=3).current_cost, 240)
        self.send(0, "build", cell=1, status=409)
        self.send(0, "pawn", cell=1, status=409)
        self.send(0, "sell", cell=3)
        self.send(0, "pawn", cell=3)
        self.send(0, "pawn", cell=3, status=409)
        self.assertEqual(self.room.cell_set.get(pos=3).current_cost, 0)
        self.send(0, "unpawn", cell=3)
        self.assertEqual(self.room.cell_set.get(pos=3).current_cost, 120)
        self.roll(0, [1, 5])  # Visit jail.
        self.roll(1, [1, 2])
        self.send(1, "pay_rent", enemy=2)
        self.assertEqual(self.state["players"][1]["cash"], 19880)
        self.assertEqual(self.state["players"][2]["cash"], 20000)

    def test_mortgage_expires_only_at_round_boundary(self):
        self.own(0, 1, 3)
        self.room.cell_set.filter(pos=1).update(pawn_rounds_remaining=1)
        for player in (0, 1, 2):
            self.position(player, 4)
            self.roll(player, [2, 4])
            if player != 2:
                self.assertEqual(self.room.cell_set.get(pos=1).pawn_rounds_remaining, 1)
        cell = self.room.cell_set.get(pos=1)
        self.assertIsNone(cell.owner)
        self.assertEqual(cell.current_cost, cell.buy_cost)
        self.assertEqual(self.room.cell_set.get(pos=3).current_cost, 60)

    def test_deal_supports_mortgaged_companies_and_jail_cards(self):
        self.own(0, 1, 3)
        self.own(1, 6, 8)
        self.own(0, 9)
        self.room.cell_set.filter(pos=9).update(pawn_rounds_remaining=10)
        User.objects.filter(pk=self.players[0].pk).update(jail_cards=1)
        self.room.cell_set.filter(pos__in=(1, 3)).update(monopoly=True, current_cost=120)
        self.send(0, "deal", target=1, give_cells=[3, 9], give_jail_cards=1, take_cash=2000)
        self.send(2, "accept_trade", status=409)
        self.send(0, "accept_trade", status=409)
        self.send(1, "accept_trade")
        self.assertEqual(self.state["players"][0]["cash"], 22000)
        self.assertEqual(self.state["players"][1]["cash"], 18000)
        self.assertEqual(self.state["players"][0]["jail_cards"], 0)
        self.assertEqual(self.state["players"][1]["jail_cards"], 1)
        self.assertEqual(self.room.cell_set.get(pos=9).owner, self.players[1])
        self.assertEqual(self.room.cell_set.get(pos=9).pawn_rounds_remaining, 10)
        self.assertEqual(self.room.cell_set.get(pos=1).current_cost, 60)
        self.assertEqual(self.room.cell_set.get(pos=6).current_cost, 200)

    def test_casino_choices_and_balance(self):
        self.position(0, 15)
        self.roll(0, [2, 3])
        self.send(0, "casino", picks=[2, 2], status=409)
        with patch("server.game.randint", return_value=2):
            self.send(0, "casino", picks=[2, 3])
        self.assertEqual(self.state["players"][0]["cash"], 22000)
        self.assertEqual(self.state["turn"], 1)

    def test_gosuslugi_fine_event_and_payment(self):
        card = {"effect": "cash", "amount": 1000, "title": "Штраф ГИБДД", "received": "пришёл штраф ГИБДД", "settled": "оплатил штраф ГИБДД"}
        with patch("server.game.Game.draw_card", return_value=card):
            self.roll(0, [1, 1])
        self.assertEqual(self.state["pending"]["amount"], 1000)
        self.assertEqual(self.state["pending"]["event_title"], "Штраф ГИБДД")
        self.assertEqual(self.state["last_event"]["title"], "Штраф ГИБДД")
        self.assertTrue(any("пришёл штраф ГИБДД" in line for line in self.state["log"]))
        self.send(0, "pay_rent")
        self.assertEqual(self.state["players"][0]["cash"], 19000)
        self.assertTrue(any("оплатил штраф ГИБДД" in line for line in self.state["log"]))

    def test_gosuslugi_jail_card_repair_and_board_decks(self):
        jail_card = {"effect": "jail_free", "title": "УДО через Госуслуги", "received": "одобрена карточка освобождения из тюрьмы"}
        with patch("server.game.Game.draw_card", return_value=jail_card):
            self.roll(0, [1, 1])  # pos 2 (Gosuslugi)
        self.assertEqual(self.state["players"][0]["jail_cards"], 1)
        User.objects.filter(pk=self.players[0].pk).update(in_prison=True, pos=10)
        self.send(0, "use_jail_card")
        self.assertFalse(self.state["players"][0]["prison"])
        self.assertEqual(self.state["players"][0]["jail_cards"], 0)
        self.own(0, 1, 3)
        self.room.cell_set.filter(pos=1).update(stars=2)
        self.position(0, 0)
        repair_card = {"effect": "repair", "per_star": 300, "title": "Проверка МЧС", "received": "сбор 300 за филиал", "settled": "оплатил капремонт"}
        with patch("server.game.Game.draw_card", return_value=repair_card):
            self.roll(0, [1, 1])  # pos 2
        self.assertEqual(self.state["pending"]["amount"], 600)
        self.send(0, "pay_rent")
        self.assertEqual(self.state["players"][0]["cash"], 19400)
        for pos, entry in BOARD.items():
            if entry["kind"] == "chance":
                if entry["deck"] == "news":
                    self.assertEqual(entry["title"], "Срочные новости")
                    self.assertTrue(entry["image"].endswith("pochta_rossii.svg"))
                else:
                    self.assertEqual(entry["title"], "Госуслуги")
                    self.assertTrue(entry["image"].endswith("gosuslugi-official.png"))

    def test_gosuslugi_collect_all_and_move_oil(self):
        self.position(0, 5)
        collect_card = {"effect": "collect_all", "per_player": 500, "title": "Коллективный иск", "received": "каждый переводит 500", "settled": "получил выплату"}
        with patch("server.game.Game.draw_card", return_value=collect_card):
            self.roll(0, [1, 1])  # pos 7
        self.send(0, "pay_rent")
        self.assertEqual(self.state["players"][0]["cash"], 21000)
        self.assertEqual(self.state["players"][1]["cash"], 19500)
        self.assertEqual(self.state["players"][2]["cash"], 19500)
        move_oil = {"effect": "move_oil", "title": "Командировка", "received": "к ближайшей нефтегазовой"}
        self.position(0, 5)
        with patch("server.game.Game.draw_card", return_value=move_oil):
            self.roll(0, [1, 1])  # pos 7 -> moves to pos 15 (Rosneft)
        self.assertEqual(self.state["players"][0]["pos"], 15)
        self.assertEqual(self.state["pending"]["kind"], "purchase")
        self.assertEqual(self.state["pending"]["cell"], 15)

    def test_shuffled_decks_exhaust_without_repeats(self):
        from server.game import DECKS, Game
        self.room.refresh_from_db()
        game = Game(self.room, self.players[0].pk)
        for deck_name, cards in DECKS.items():
            drawn = [game.draw_card(deck_name)["title"] for _ in range(len(cards))]
            self.assertEqual(len(set(drawn)), len(cards))
            # Next draw reshuffles a fresh deck.
            extra = game.draw_card(deck_name)
            self.assertIn(extra["title"], {c["title"] for c in cards})

    def test_inventory_cards_rent_immunity_subsidy_cheap_unpawn_and_inspection(self):
        # Give player 0 all 4 inventory cards via state and verify each action.
        self.own(0, 1, 3)
        self.room.cell_set.filter(pos__in=(1, 3)).update(monopoly=True, current_cost=120)
        self.own(1, 6)
        self.room.cell_set.filter(pos=6).update(current_cost=100)
        self.room.refresh_from_db()
        self.room.game_state["cards"] = {
            "0": {"rent_immunity": 1, "subsidy_branch": 1, "cheap_unpawn": 1, "inspection": 1},
        }
        self.room.save(update_fields=["game_state"])
        self.state = open_game(self.room.pk, self.players[0].pk)
        # 1. Subsidy builds branch for free without consuming build_allowed.
        self.send(0, "use_subsidy", cell=1)
        self.assertEqual(self.room.cell_set.get(pos=1).stars, 1)
        self.assertEqual(self.state["players"][0]["cash"], 20000)
        self.assertTrue(self.state["players"][0]["build"])
        # 2. Inspection closes opponent's cell 6 for 2 rounds.
        self.send(0, "use_inspection", cell=6)
        self.assertEqual(self.state["cells"][6]["inspected"], 2)
        # 3. Cheap unpawn unpawns a mortgaged cell for 30% instead of 60%.
        self.own(0, 8)
        self.room.cell_set.filter(pos=8).update(pawn_rounds_remaining=10)
        self.send(0, "use_cheap_unpawn", cell=8)
        self.assertEqual(self.room.cell_set.get(pos=8).pawn_rounds_remaining, 0)
        self.assertEqual(self.state["players"][0]["cash"], 19700)  # 1000 * 30% = 300
        # 4. Landing on inspected cell 6 charges no rent.
        self.position(0, 2)
        self.roll(0, [2, 2])  # pos 6 (inspected) -> no rent, extra roll from double
        self.assertEqual(self.state["phase"], "roll")
        self.assertEqual(self.state["players"][0]["cash"], 19700)
        # 5. Landing on opponent's uninspected cell 9 -> rent_immunity skips rent.
        self.own(1, 9)
        self.room.cell_set.filter(pos=9).update(current_cost=200)
        self.roll(0, [1, 2])  # pos 9 -> rent pending
        self.assertEqual(self.state["pending"]["kind"], "rent")
        self.send(0, "use_rent_immunity")
        self.assertEqual(self.state["players"][0]["cash"], 19700)
        self.assertEqual(self.state["turn"], 1)

    def test_global_modifiers_and_fssp_freeze(self):
        # Rent surge (+50% rent)
        surge = {"effect": "global_mod", "mod": "rent_surge", "rounds": 1, "mod_title": "Ключевая ставка (+50%)", "title": "Ключевая ставка", "received": "+50% аренда"}
        self.position(0, 5)
        with patch("server.game.Game.draw_card", return_value=surge):
            self.roll(0, [1, 1])  # pos 7 (news), double
        self.assertEqual(len(self.state["modifiers"]), 1)
        self.own(1, 9)
        self.room.cell_set.filter(pos=9).update(current_cost=200)
        self.roll(0, [1, 1])  # pos 9 -> rent 200 * 1.5 = 300
        self.assertEqual(self.state["pending"]["amount"], 300)
        self.send(0, "pay_rent")
        # Black Friday (-25% purchase)
        bf = {"effect": "global_mod", "mod": "black_friday", "rounds": 1, "mod_title": "Чёрная пятница", "title": "Чёрная пятница", "received": "-25%"}
        self.room.refresh_from_db()
        self.room.count_doubles = 0
        self.room.save(update_fields=["count_doubles"])
        self.position(0, 19)
        with patch("server.game.Game.draw_card", return_value=bf):
            self.roll(0, [1, 2])  # pos 22 (news)
        # Player 1 lands on pos 3 (cost 600 -> 450 on Black Friday)
        self.roll(1, [1, 2])
        self.assertEqual(self.state["pending"]["amount"], 450)
        self.send(1, "buy_company")
        self.assertEqual(self.state["players"][1]["cash"], 19850)  # 20000 + 300 rent - 450

    def test_interactive_news_cards_risk_flight_swap_and_privatization(self):
        # 1. Risk choice (risk -> roll 5 -> +2000)
        risk = {"effect": "risk_choice", "safe_cost": 500, "risk_amount": 2000, "title": "Рискованная сделка", "received": "выбор"}
        self.position(0, 5)
        with patch("server.game.Game.draw_card", return_value=risk):
            self.roll(0, [1, 1])  # pos 7, double
        self.assertEqual(self.state["pending"]["kind"], "risk_choice")
        with patch("server.game.randint", return_value=5):
            self.send(0, "risk_choice", choice="risk")
        self.assertEqual(self.state["players"][0]["cash"], 22000)
        # 2. Flight choice -> fly to pos 3 (purchase)
        flight = {"effect": "flight_choice", "title": "Авиабилет", "received": "выберите клетку"}
        self.position(0, 5)
        with patch("server.game.Game.draw_card", return_value=flight):
            self.roll(0, [1, 1])  # pos 7, 2nd double
        self.assertEqual(self.state["pending"]["kind"], "flight_choice")
        self.send(0, "choose_flight", cell=3)  # clockwise wraps around Start (+2000)
        self.assertEqual(self.state["players"][0]["pos"], 3)
        self.assertEqual(self.state["players"][0]["cash"], 24000)
        self.assertEqual(self.state["pending"]["kind"], "purchase")
        self.send(0, "buy_company")  # -600 -> 23400
        # 3. Swap choice with player 1 at pos 15
        self.room.refresh_from_db()
        self.room.count_doubles = 0
        self.room.save(update_fields=["count_doubles"])
        self.position(1, 15)
        swap = {"effect": "swap_choice", "title": "Обмен местами", "received": "выберите соперника"}
        self.position(0, 4)
        with patch("server.game.Game.draw_card", return_value=swap):
            self.roll(0, [1, 2])  # pos 7
        self.assertEqual(self.state["pending"]["kind"], "swap_choice")
        self.send(0, "choose_swap", target=1)
        self.assertEqual(self.state["players"][0]["pos"], 15)
        self.assertEqual(self.state["players"][1]["pos"], 7)
        self.assertEqual(self.state["pending"]["kind"], "purchase")
        self.assertEqual(self.state["pending"]["cell"], 15)

    def test_gosuslugi_progressive_tax_small_business_and_amnesty(self):
        # Progressive tax (10% of 20000 = 2000)
        ptax = {"effect": "progressive_tax", "percent": 10, "title": "Прогрессивный налог", "received": "10%", "settled": "оплатил"}
        with patch("server.game.Game.draw_card", return_value=ptax):
            self.roll(0, [1, 1])  # pos 2
        self.assertEqual(self.state["pending"]["amount"], 2000)
        self.send(0, "pay_rent")
        self.assertEqual(self.state["players"][0]["cash"], 18000)
        # Small business grant -> player 0 is now poorest (18000 < 20000), gets +1500
        sb = {"effect": "small_business", "amount": 1500, "title": "Поддержка малого бизнеса", "received": "грант"}
        self.position(0, 0)
        with patch("server.game.Game.draw_card", return_value=sb):
            self.roll(0, [1, 1])  # pos 2
        self.assertEqual(self.state["players"][0]["cash"], 19500)
        # Mortgage amnesty extends pawn_rounds_remaining by +5
        self.room.refresh_from_db()
        self.room.count_doubles = 0
        self.room.save(update_fields=["count_doubles"])
        self.own(0, 1)
        self.room.cell_set.filter(pos=1).update(pawn_rounds_remaining=4)
        amnesty = {"effect": "mortgage_amnesty", "bonus_rounds": 5, "fallback_cash": 500, "title": "Амнистия", "received": "+5 кругов"}
        self.position(0, 0)
        with patch("server.game.Game.draw_card", return_value=amnesty):
            self.roll(0, [1, 1])
        self.assertEqual(self.room.cell_set.get(pos=1).pawn_rounds_remaining, 9)

    def test_creator_can_change_timer_and_timeout_auto_acts(self):
        # Non-creator cannot change timer.
        self.send(1, "set_timer", timeout=60, status=409)
        # Creator enables 30s timer during game.
        self.send(0, "set_timer", timeout=30)
        self.assertEqual(self.state["turn_timeout"], 30)
        self.assertIsNotNone(self.state["turn_deadline"])
        # Expire deadline manually and trigger timeout enforcement.
        self.room.refresh_from_db()
        self.room.game_state["turn_deadline"] = time() - 5
        self.room.save(update_fields=["game_state"])
        with patch("server.game.randint", side_effect=[1, 2]):
            updated = enforce_timeout(self.room.pk)
        self.assertIsNotNone(updated)
        self.assertEqual(updated["pending"]["kind"], "purchase")
        self.assertEqual(updated["pending"]["cell"], 3)
        # Expire purchase deadline -> automatically starts auction.
        self.room.refresh_from_db()
        self.room.game_state["turn_deadline"] = time() - 5
        self.room.save(update_fields=["game_state"])
        self.send(1, "timeout")
        self.assertEqual(self.state["phase"], "auction")
        # Creator disables timer.
        self.send(0, "set_timer", timeout=0)
        self.assertEqual(self.state["turn_timeout"], 0)
        self.assertIsNone(self.state["turn_deadline"])

    def test_bank_loan_take_repay_and_due_enforcement(self):
        # Player 0 takes a 2000 loan -> +2000 cash, 2400 debt, 5 rounds.
        self.send(0, "take_loan", amount=2000)
        self.assertEqual(self.state["players"][0]["cash"], 22000)
        self.assertEqual(self.state["players"][0]["loan"], {"principal": 2000, "debt": 2400, "rounds": 5})
        # Cannot take a second active loan.
        self.send(0, "take_loan", amount=1000, status=409)
        # Early repayment clears loan.
        self.send(0, "repay_loan")
        self.assertEqual(self.state["players"][0]["cash"], 19600)
        self.assertIsNone(self.state["players"][0]["loan"])
        # Take 1000 loan (1200 debt), simulate 1 round left -> expires at next round boundary.
        self.send(0, "take_loan", amount=1000)
        self.room.refresh_from_db()
        self.room.game_state["loans"]["0"]["rounds"] = 1
        self.room.save(update_fields=["game_state"])
        for player in (0, 1, 2):
            self.position(player, 4)
            self.roll(player, [2, 4])  # pos 10 (visit jail)
        # Back to player 0 -> loan_repay is pending!
        self.assertEqual(self.state["turn"], 0)
        self.assertEqual(self.state["phase"], "resolve")
        self.assertEqual(self.state["pending"]["kind"], "loan_repay")
        self.assertEqual(self.state["pending"]["amount"], 1200)
        self.send(0, "pay_rent")
        self.assertEqual(self.state["phase"], "roll")
        self.assertIsNone(self.state["players"][0]["loan"])
        self.assertEqual(self.state["players"][0]["cash"], 19400)
