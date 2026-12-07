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
