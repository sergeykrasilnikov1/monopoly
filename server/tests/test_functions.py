from unittest.mock import patch

from django.test import TestCase
from django.urls import reverse

from server.board import BOARD
from server.game import GameError, open_game
from server.models import Cell, Room, User


class GameTests(TestCase):
    def setUp(self):
        self.room = Room.objects.create(name="Партия", players_count=3)
        Cell.objects.bulk_create(
            Cell(room=self.room, name=f"cell{pos}", pos=pos, title=entry["title"],
                 category=entry["category"], buy_cost=entry.get("cost", 0), current_cost=entry.get("cost", 0))
            for pos, entry in BOARD.items()
        )
        self.players = [User.objects.create_user(username=name) for name in ("Анна", "Борис", "Вера")]
        for player in self.players:
            self.state = open_game(self.room.pk, player.pk, join=True)
            player.refresh_from_db()
        self.url = reverse("game_action", args=[self.room.pk])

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
        self.assertEqual([player["id"] for player in lobby["players"]], seated)
        arrivals[0].refresh_from_db()
        self.assertIsNone(arrivals[0].room_id)

    def test_auction_survives_reload_and_charges_highest_bidder_once(self):
        self.roll(0, [1, 2])
        self.send(0, "start_auction")
        self.send(0, "bid", status=409)
        self.send(1, "bid")
        self.send(2, "bid")
        self.assertEqual(open_game(self.room.pk, self.players[2].pk, join=True), self.state)
        self.send(0, "pass_bid")
        self.send(1, "pass_bid")
        self.assertEqual(self.room.cell_set.get(pos=3).owner, self.players[2])
        self.assertEqual(self.state["players"][2]["cash"], 19300)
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
        with patch("server.game.randint", side_effect=[1, 1, 1]):
            self.send(0, "roll")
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

    def test_deal_requires_recipient_and_recalculates_both_groups(self):
        self.own(0, 1, 3)
        self.own(1, 6, 8)
        self.own(0, 9)
        self.room.cell_set.filter(pos__in=(1, 3)).update(monopoly=True, current_cost=120)
        self.send(0, "deal", target=1, give_cells=[3, 9], take_cash=2000)
        self.send(2, "accept_trade", status=409)
        self.send(0, "accept_trade", status=409)
        self.send(1, "accept_trade")
        self.assertEqual(self.state["players"][0]["cash"], 22000)
        self.assertEqual(self.state["players"][1]["cash"], 18000)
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
        with patch('server.game.choice', return_value=('Штраф ГИБДД', 'пришёл штраф ГИБДД', 'оплатил штраф ГИБДД')):
            self.roll(0, [1, 1, 1])
        self.assertEqual(self.state['pending']['amount'], 1000)
        self.assertEqual(self.state['pending']['event_title'], 'Штраф ГИБДД')
        self.assertTrue(any('пришёл штраф ГИБДД' in line for line in self.state['log']))
        self.send(0, 'pay_rent')
        self.assertEqual(self.state['players'][0]['cash'], 19000)
        self.assertTrue(any('оплатил штраф ГИБДД' in line for line in self.state['log']))

    def test_gosuslugi_insurance_payout(self):
        with patch('server.game.choice', return_value=('Страховое возмещение', 'одобрена выплата по страховке', 'получил страховое возмещение')):
            self.roll(0, [1, 1, 0])
        self.assertEqual(self.state['pending']['amount'], -1000)
        self.send(0, 'pay_rent')
        self.assertEqual(self.state['players'][0]['cash'], 21000)
        self.assertTrue(any('получил страховое возмещение' in line for line in self.state['log']))
        for entry in BOARD.values():
            if entry['kind'] == 'chance':
                self.assertEqual(entry['title'], 'Госуслуги')
                self.assertTrue(entry['image'].endswith('gosuslugi.svg'))
