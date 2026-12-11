from unittest.mock import patch

from django.test import TestCase
from django.urls import reverse

from server.engine.bot import run_bot_step, state_needs_bot
from server.game import create_board_cells, open_game
from server.models import Room, User


class BotPlayerTests(TestCase):
    def setUp(self):
        self.human = User.objects.create_user(username="Сергей")
        self.room = Room.objects.create(name="Соло", players_count=2, creator=self.human, ai_laws_enabled=True)
        create_board_cells(self.room)
        self.state = open_game(self.room.pk, self.human.pk, join=True)
        self.action_url = reverse("game_action", args=[self.room.pk])

    def test_creator_adds_bot_and_bot_plays_order_roll_and_purchase(self):
        self.client.force_login(self.human)
        resp = self.client.post(
            self.action_url,
            {"action": "add_bot", "revision": self.state["revision"]},
            content_type="application/json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.state = resp.json()["state"]
        self.assertTrue(self.state["started"])
        self.assertEqual(len(self.state["bots"]), 1)
        self.assertEqual(self.state["phase"], "order")

        # Human rolls 1, bot rolls 6 -> bot wins first turn!
        with patch("server.game.randint", return_value=1):
            resp = self.client.post(
                self.action_url,
                {"action": "roll", "revision": self.state["revision"]},
                content_type="application/json",
            )
        self.state = resp.json()["state"]
        self.assertTrue(state_needs_bot(self.state))

        with patch("server.game.randint", return_value=6):
            self.state = run_bot_step(self.room.pk)
        self.assertEqual(self.state["phase"], "roll")
        self.assertEqual(self.state["turn"], 1)  # bot color

        # Bot rolls [1, 2] -> lands on pos 3 (company), then buys it on next bot step!
        with patch("server.game.randint", side_effect=[1, 2]):
            self.state = run_bot_step(self.room.pk)
        self.assertEqual(self.state["pending"]["kind"], "purchase")
        self.assertTrue(state_needs_bot(self.state))

        self.state = run_bot_step(self.room.pk)
        self.assertEqual(self.state["turn"], 0)  # turn passed to human
        self.assertFalse(state_needs_bot(self.state))
        cell3 = next(c for c in self.state["cells"] if c["pos"] == 3)
        self.assertEqual(cell3["owner"], 1)

    def test_bot_answers_trade_and_votes_on_law(self):
        self.client.force_login(self.human)
        resp = self.client.post(
            self.action_url, {"action": "add_bot", "revision": self.state["revision"]}, content_type="application/json",
        )
        self.state = resp.json()["state"]
        with patch("server.game.randint", return_value=6):
            resp = self.client.post(
                self.action_url, {"action": "roll", "revision": self.state["revision"]}, content_type="application/json",
            )
        self.state = resp.json()["state"]
        with patch("server.game.randint", return_value=1):
            self.state = run_bot_step(self.room.pk)
        self.assertEqual(self.state["turn"], 0)  # human turn

        # Offer generous cash trade to bot -> bot accepts!
        resp = self.client.post(
            self.action_url,
            {
                "action": "deal",
                "revision": self.state["revision"],
                "target": 1,
                "give_cash": 500,
                "give_cells": [],
                "take_cash": 0,
                "take_cells": [],
            },
            content_type="application/json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.state = resp.json()["state"]
        self.assertTrue(state_needs_bot(self.state))
        self.state = run_bot_step(self.room.pk)
        self.assertIsNone(self.state["trade"])
        self.assertEqual(self.state["players"][1]["cash"], 20500)

    def test_game_finishes_when_no_living_human_remains(self):
        solo = User.objects.create_user(username="Одиночка")
        room = Room.objects.create(name="BotFinish", players_count=3, creator=solo)
        create_board_cells(room)
        state = open_game(room.pk, solo.pk, join=True)
        action_url = reverse("game_action", args=[room.pk])
        self.client.force_login(solo)
        for _ in range(2):
            resp = self.client.post(
                action_url, {"action": "add_bot", "revision": state["revision"]}, content_type="application/json",
            )
            self.assertEqual(resp.status_code, 200)
            state = resp.json()["state"]
        # Finish order phase with human winning first turn
        with patch("server.game.randint", return_value=6):
            state = self.client.post(
                action_url, {"action": "roll", "revision": state["revision"]}, content_type="application/json",
            ).json()["state"]
        with patch("server.game.randint", return_value=1):
            state = run_bot_step(room.pk)
            state = run_bot_step(room.pk)
        self.assertEqual(state["phase"], "roll")
        self.assertEqual(state["turn"], 0)
        # Human declares bankruptcy -> 2 bots remain, game must finish immediately
        resp = self.client.post(
            action_url, {"action": "bankrupt", "revision": state["revision"]}, content_type="application/json",
        )
        self.assertEqual(resp.status_code, 200)
        state = resp.json()["state"]
        self.assertEqual(state["phase"], "finished")
        self.assertTrue(state["winner"])
        self.assertFalse(state_needs_bot(state))
        self.assertEqual(room.user_set.filter(pk__in=state["bots"]).count(), 0)

    def test_bot_protects_monopolies_and_accepts_fair_swap(self):
        from server.engine.bot import _should_accept_trade
        from server.game import Game

        self.client.force_login(self.human)
        resp = self.client.post(
            self.action_url, {"action": "add_bot", "revision": self.state["revision"]}, content_type="application/json",
        )
        self.state = resp.json()["state"]
        bot = self.room.user_set.exclude(pk=self.human.pk).first()
        game = Game(self.room, bot.pk)
        # Group 0: pos 1 (Пятёрочка, 600) & pos 3 (Магнит, 600)
        # Group 9: pos 37 (КПРФ, 3500) & pos 39 (Единая Россия, 4000)
        for pos, owner in ((1, self.human), (3, bot), (37, bot), (39, self.human)):
            c = game.cells[pos]
            c.owner = owner
            c.color = owner.color
            c.save()

        # 1. Human tries to buy bot's pos 3 (completing human's Group 0 monopoly) for 1000 cash -> REJECT
        self.assertFalse(_should_accept_trade(game, {
            "from": self.human.color,
            "to": bot.color,
            "give": {"cash": 1000, "cells": []},
            "take": {"cash": 0, "cells": [3]},
        }))

        # 2. Fair mutual monopoly swap: human gives pos 39 (4000) for bot's pos 3 (600) + 2500 cash -> ACCEPT
        self.assertTrue(_should_accept_trade(game, {
            "from": self.human.color,
            "to": bot.color,
            "give": {"cash": 0, "cells": [39]},
            "take": {"cash": 2500, "cells": [3]},
        }))

        # 3. Bot owns full Group 0 (1 & 3) and human offers 1500 cash to break it -> REJECT
        c1 = game.cells[1]
        c1.owner = bot
        c1.color = bot.color
        c1.save()
        self.assertFalse(_should_accept_trade(game, {
            "from": self.human.color,
            "to": bot.color,
            "give": {"cash": 1500, "cells": []},
            "take": {"cash": 0, "cells": [1]},
        }))
