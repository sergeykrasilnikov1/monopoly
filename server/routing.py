from django.urls import path

from .consumers import PresenceConsumer, RoomConsumer

websocket_urlpatterns = [
    path("ws/room/<int:room_id>/", RoomConsumer.as_asgi()),
    path("ws/presence/", PresenceConsumer.as_asgi()),
]
