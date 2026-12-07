from asyncio import Lock

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer

from .game import GameError, depart_lobby, open_game
from .models import Room


class RoomConsumer(AsyncJsonWebsocketConsumer):
    connections = {}
    seat_lock = Lock()

    async def connect(self):
        self.subscribed = False
        self.user_id = self.scope["user"].pk
        if self.user_id is None:
            await self.close(code=4403)
            return
        self.room_id = self.scope["url_route"]["kwargs"]["room_id"]
        self.group = f"room_{self.room_id}"
        await self.accept()
        async with self.seat_lock:
            connected = self.connections.setdefault(self.room_id, {})
            try:
                await self.channel_layer.group_add(self.group, self.channel_name)
                self.subscribed = True
                state = await database_sync_to_async(open_game)(
                    self.room_id, self.user_id, join=True, connected=set(connected.values()),
                )
            except (Room.DoesNotExist, GameError) as error:
                message = str(error) if isinstance(error, GameError) else "Комната не найдена."
                await self.send_json({"error": message})
                await self.close(code=4403)
                return
            connected[self.channel_name] = self.user_id
            await self.channel_layer.group_send(self.group, {"type": "room.state", "state": state})

    async def disconnect(self, close_code):
        if not self.subscribed:
            return
        async with self.seat_lock:
            await self.channel_layer.group_discard(self.group, self.channel_name)
            connected = self.connections.get(self.room_id, {})
            removed = connected.pop(self.channel_name, None)
            if not connected:
                self.connections.pop(self.room_id, None)
            if removed is not None and self.user_id not in connected.values():
                state = await database_sync_to_async(depart_lobby)(self.room_id, self.user_id)
                if state:
                    await self.channel_layer.group_send(self.group, {"type": "room.state", "state": state})

    async def receive(self, text_data=None, bytes_data=None, **kwargs):
        # Game commands use the CSRF-protected HTTP endpoint.
        return

    async def room_state(self, event):
        await self.send_json({"state": event["state"]})
        if event.get("left") == self.user_id:
            await self.close(code=4403)


class PresenceConsumer(AsyncJsonWebsocketConsumer):
    users = {}

    async def connect(self):
        user = self.scope["user"]
        if not user.is_authenticated:
            await self.close(code=4403)
            return
        await self.accept()
        await self.channel_layer.group_add("lobby", self.channel_name)
        self.users[self.channel_name] = user.username
        await self.broadcast()

    async def disconnect(self, close_code):
        if self.users.pop(self.channel_name, None) is not None:
            await self.channel_layer.group_discard("lobby", self.channel_name)
            await self.broadcast()

    async def receive(self, text_data=None, bytes_data=None, **kwargs):
        return

    async def broadcast(self):
        await self.channel_layer.group_send(
            "lobby", {"type": "lobby.presence", "users": sorted(set(self.users.values()))},
        )

    async def lobby_presence(self, event):
        await self.send_json({"users": event["users"]})
