from django.urls import reverse
from rest_framework.test import APITestCase

from server.models import Cell, Room, User


class ApiTests(APITestCase):
    def setUp(self):
        self.player = User.objects.create_user(username="test.user")
        self.other = User.objects.create_user(username="outside")
        self.room = Room.objects.create(name="test room", players_count=2)
        self.client.force_login(self.player)

    def test_api_allows_own_profile_changes_without_exposing_credentials_or_game_writes(self):
        response = self.client.patch(
            reverse("player-detail", args=[self.player.username]),
            {"first_name": "Updated", "active": 100000, "is_superuser": True},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("password", response.data)
        self.player.refresh_from_db()
        self.assertEqual(self.player.first_name, "Updated")
        self.assertEqual(self.player.active, 20000)
        self.assertFalse(self.player.is_superuser)
        self.assertEqual(self.client.get(reverse("player-detail", args=[self.other.username])).status_code, 404)

    def test_room_and_cells_are_read_only(self):
        room_url = reverse("room-detail", args=[self.room.name])
        self.assertEqual(self.client.patch(room_url, {"players_count": 3}, format="json").status_code, 405)
        cell = Cell.objects.create(name="cell1", room=self.room, buy_cost=100, pos=1)
        cell_url = reverse("cell-detail", args=[cell.pk])
        self.assertEqual(self.client.patch(cell_url, {"buy_cost": 1}, format="json").status_code, 405)
        self.assertEqual(self.client.get(cell_url).data["name"], "cell1")

    def test_create_room_validates_capacity_and_builds_board(self):
        url = reverse("create_room")
        for count in (1, 6):
            response = self.client.post(url, {"name": "Новая партия", "players_count": count})
            self.assertIn("players_count", response.context["form"].errors)
        self.assertFalse(Room.objects.filter(name="Новая партия").exists())
        response = self.client.post(url, {"name": "Новая партия", "players_count": 5, "turn_timeout": 60})
        self.assertRedirects(response, reverse("room", args=["Новая партия"]))
        room = Room.objects.get(name="Новая партия")
        self.assertEqual(room.creator, self.player)
        self.assertEqual(room.turn_timeout, 60)
        self.assertEqual(room.cell_set.count(), 40)
        self.assertEqual(room.cell_set.get(pos=2).buy_cost, 0)
