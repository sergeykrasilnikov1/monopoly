import asyncio
from asyncio import Lock
import logging
from time import time

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer

from .engine.bot import run_bot_step, state_needs_bot
from .game import GameError, complete_law_implementation, depart_lobby, enforce_timeout, open_game
from .models import Room

logger = logging.getLogger(__name__)


class RoomConsumer(AsyncJsonWebsocketConsumer):
    connections = {}
    timer_tasks = {}
    timer_deadlines = {}
    bot_tasks = {}
    timers_restored = False
    seat_lock = Lock()

    @classmethod
    def schedule_bot_turn(cls, room_id, state, channel_layer):
        if not state_needs_bot(state):
            return
        existing = cls.bot_tasks.get(room_id)
        if existing and not existing.done():
            return

        async def _bot_step():
            fast = bool(state.get("fast_mode"))
            try:
                while True:
                    await asyncio.sleep(0.15 if fast else 3.0)
                    try:
                        updated = await database_sync_to_async(run_bot_step)(room_id)
                    except Exception as exc:
                        logger.warning("Bot step failed in room %s: %s", room_id, exc)
                        break
                    if not updated:
                        break
                    fast = bool(updated.get("fast_mode"))
                    await channel_layer.group_send(
                        f"room_{room_id}", {"type": "room.state", "state": updated},
                    )
                    if (updated.get("pending") or {}).get("kind") == "law_implementing":
                        await asyncio.sleep(0.05)
                        final_state = await database_sync_to_async(complete_law_implementation)(room_id)
                        if final_state:
                            updated = final_state
                            fast = bool(updated.get("fast_mode"))
                            await channel_layer.group_send(
                                f"room_{room_id}", {"type": "room.state", "state": updated},
                            )
                    if not state_needs_bot(updated):
                        break
            except asyncio.CancelledError:
                return
            finally:
                if cls.bot_tasks.get(room_id) is asyncio.current_task():
                    cls.bot_tasks.pop(room_id, None)

        cls.bot_tasks[room_id] = asyncio.create_task(_bot_step())

    @classmethod
    def schedule_timer(cls, room_id, state, channel_layer):
        deadline = state.get("turn_deadline") if state else None
        active = bool(deadline and state.get("started") and state.get("phase") != "finished")
        if not active:
            existing = cls.timer_tasks.pop(room_id, None)
            cls.timer_deadlines.pop(room_id, None)
            if existing and not existing.done():
                existing.cancel()
            return
        existing = cls.timer_tasks.get(room_id)
        if cls.timer_deadlines.get(room_id) == deadline and existing and not existing.done():
            return
        if existing and not existing.done():
            existing.cancel()
        cls.timer_deadlines[room_id] = deadline
        delay = max(0.05, deadline - time())

        async def _watch():
            try:
                await asyncio.sleep(delay)
                cls.timer_deadlines.pop(room_id, None)
                try:
                    updated = await database_sync_to_async(enforce_timeout)(room_id)
                except Exception as exc:
                    logger.warning("Timer enforcement failed in room %s: %s", room_id, exc)
                    return
                if updated:
                    await channel_layer.group_send(
                        f"room_{room_id}", {"type": "room.state", "state": updated},
                    )
                    if (updated.get("pending") or {}).get("kind") == "law_implementing":
                        final_state = await database_sync_to_async(complete_law_implementation)(room_id)
                        if final_state:
                            await channel_layer.group_send(
                                f"room_{room_id}", {"type": "room.state", "state": final_state},
                            )
            except asyncio.CancelledError:
                return

        cls.timer_tasks[room_id] = asyncio.create_task(_watch())

    @classmethod
    async def restore_active_timers(cls, channel_layer):
        if cls.timers_restored:
            return
        cls.timers_restored = True
        rooms = await database_sync_to_async(
            lambda: list(Room.objects.filter(start_game=True, turn_timeout__gt=0).only("pk", "game_state"))
        )()
        for room in rooms:
            state = room.game_state or {}
            if state.get("phase") != "finished" and state.get("turn_deadline"):
                cls.schedule_timer(
                    room.pk,
                    {"started": True, "phase": state.get("phase", "roll"), "turn_deadline": state["turn_deadline"]},
                    channel_layer,
                )

    async def connect(self):
        self.subscribed = False
        self.user_id = self.scope["user"].pk
        if self.user_id is None:
            await self.close(code=4403)
            return
        await self.restore_active_timers(self.channel_layer)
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
            self.schedule_timer(self.room_id, state, self.channel_layer)
            self.schedule_bot_turn(self.room_id, state, self.channel_layer)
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
        if text_data:
            try:
                import json
                data = json.loads(text_data)
                if isinstance(data, dict) and data.get("type") == "ping":
                    await self.send_json({"type": "pong", "ts": data.get("ts")})
            except ValueError:
                pass
        return

    async def room_state(self, event):
        self.schedule_timer(self.room_id, event["state"], self.channel_layer)
        self.schedule_bot_turn(self.room_id, event["state"], self.channel_layer)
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
