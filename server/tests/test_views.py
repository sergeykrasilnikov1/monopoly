from django.test import TestCase, Client
from django.urls import reverse
from django.contrib.auth import get_user_model
from server.models import Room, Cell

User = get_user_model()

class RoomListViewTest(TestCase):
    def setUp(self):
        self.client = Client()
        Room.objects.create(name="test_room")

    def test_room_list_view(self):
        response = self.client.get("")
        self.assertEqual(response.status_code, 200)
        self.assertTemplateUsed(response, 'index.html')

# class RoomDetailViewTest(TestCase):
#     def setUp(self):
#         self.client = Client()
#         self.room = Room.objects.create(name="test_room")
#
#     def test_room_detail_view(self):
#         response = self.client.get(reverse('room_detail', args=[self.room.name]))
#         self.assertEqual(response.status_code, 200)
#         self.assertTemplateUsed(response, 'room.html')
#         self.assertContains(response, 'test_room')
#
class UserLoginViewTest(TestCase):
    def setUp(self):
        self.client = Client()
        self.user = User.objects.create_user(username='testuser', password='12345')

    def test_login_view(self):
        response = self.client.post(reverse('login'), {'username': 'testuser', 'password': '12345'})
        self.assertEqual(response.status_code, 302)  # Redirects after successful login

class UserRegistrationViewTest(TestCase):
    def setUp(self):
        self.client = Client()

    def test_registration_signs_in_and_redirects_to_lobby(self):
        response = self.client.post(reverse('register'), {
            'username': 'newuser',
            'email': "test@bk.ru",
            'password1': 'testpassword',
            'password2': 'testpassword',
        })
        self.assertEqual(response.status_code, 302)  # Redirects after successful registration
        self.assertTrue(User.objects.filter(username='newuser').exists())

class ProfileAnimationTest(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='animationuser', password='test-password')
        self.client.force_login(self.user)

    def test_profile_saves_animation_preference(self):
        response = self.client.get(reverse('profile_update'))
        self.assertContains(response, 'name="full_animation"')
        self.assertTrue(self.user.full_animation)
        response = self.client.post(reverse('profile_update'), {'username': self.user.username})
        self.assertEqual(response.status_code, 302)
        self.user.refresh_from_db()
        self.assertFalse(self.user.full_animation)
        response = self.client.post(reverse('profile_update'), {'username': self.user.username, 'full_animation': 'on'})
        self.assertEqual(response.status_code, 302)
        self.user.refresh_from_db()
        self.assertTrue(self.user.full_animation)

    def test_game_reads_preference_without_showing_toggle(self):
        room = Room.objects.create(name='animation-room')
        self.user.full_animation = False
        self.user.save(update_fields=['full_animation'])
        response = self.client.get(reverse('room', args=[room.name]))
        self.assertContains(response, 'data-full-animation="false"')
        self.assertNotContains(response, 'id="full-animation"')


class LobbyGroupingAndRematchTest(TestCase):
    def setUp(self):
        self.p1 = User.objects.create_user(username="lobby_p1", password="test-password")
        self.p2 = User.objects.create_user(username="lobby_p2", password="test-password")

    def test_lobby_groups_rooms_into_open_active_and_finished(self):
        open_room = Room.objects.create(name="Открытая", players_count=2)
        active_room = Room.objects.create(name="Активная", players_count=2, start_game=True)
        finished_room = Room.objects.create(
            name="Завершённая", players_count=2, start_game=True,
            game_state={"phase": "finished", "winner": "lobby_p1"},
        )
        self.client.force_login(self.p1)
        response = self.client.get(reverse("index"))
        self.assertEqual(list(response.context["open_rooms"]), [open_room])
        self.assertEqual(list(response.context["active_rooms"]), [active_room])
        self.assertEqual(list(response.context["finished_rooms"]), [finished_room])
        self.assertContains(response, "Открытые комнаты")
        self.assertContains(response, "Идут сейчас")
        self.assertContains(response, "Завершённые партии")

    def test_rematch_creates_shared_room_with_same_settings(self):
        room = Room.objects.create(
            name="Финал", players_count=2, turn_timeout=60, start_game=True,
            game_state={"phase": "roll"},
        )
        self.client.force_login(self.p1)
        url = reverse("rematch_room", args=[room.pk])
        # Unfinished room cannot create rematch.
        self.assertEqual(self.client.post(url).status_code, 409)
        room.game_state = {"phase": "finished", "winner": "lobby_p1"}
        room.save(update_fields=["game_state"])
        self.p1.room = room
        self.p1.save(update_fields=["room"])
        resp1 = self.client.post(url)
        self.assertEqual(resp1.status_code, 200)
        data1 = resp1.json()
        rematch = Room.objects.get(name=data1["name"])
        self.assertEqual(rematch.players_count, 2)
        self.assertEqual(rematch.turn_timeout, 60)
        self.assertEqual(rematch.cell_set.count(), 40)
        self.p1.refresh_from_db()
        self.assertIsNone(self.p1.room)
        # Second player clicking rematch gets redirected to the exact same room.
        self.client.force_login(self.p2)
        resp2 = self.client.post(url)
        self.assertEqual(resp2.status_code, 200)
        self.assertEqual(resp2.json()["name"], data1["name"])

    def test_leave_room_from_main_menu_forfeits_active_match(self):
        from server.game import create_board_cells, open_game

        room = Room.objects.create(name="LobbyExit", players_count=2, creator=self.p1)
        create_board_cells(room)
        open_game(room.pk, self.p1.pk, join=True)
        open_game(room.pk, self.p2.pk, join=True)
        self.client.force_login(self.p1)
        # Banner is visible in main menu
        home = self.client.get(reverse("index"))
        self.assertContains(home, "LobbyExit")
        self.assertContains(home, "Сдаться и выйти")
        # Leaving from main menu forfeits and frees player
        resp = self.client.post(reverse("leave_room"))
        self.assertRedirects(resp, reverse("index"))
        self.p1.refresh_from_db()
        room.refresh_from_db()
        self.assertIsNone(self.p1.room)
        self.assertEqual(room.game_state["phase"], "finished")
        self.assertEqual(room.game_state["winner"], self.p2.username)
