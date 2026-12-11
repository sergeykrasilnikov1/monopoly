import json

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.contrib.auth import login
from django.contrib.auth.decorators import login_required
from django.contrib.auth.mixins import LoginRequiredMixin
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.http import JsonResponse
from django.shortcuts import redirect, render
from django.urls import reverse, reverse_lazy
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_POST
from django.views.generic import CreateView, DetailView, ListView
from django_filters.rest_framework import DjangoFilterBackend
from rest_framework import mixins, viewsets
from rest_framework.exceptions import PermissionDenied
from rest_framework.filters import OrderingFilter
from rest_framework.permissions import IsAuthenticated

from .board import BOARD
from .engine.cards import card_guide
from .filter import CellFilter, PlayerFilter
from .forms import ProfileUpdateForm, RoomCreateForm, UserRegistrationForm
from .game import (
    Game,
    GameError,
    change_game,
    complete_law_implementation,
    create_board_cells,
    enforce_timeout,
    game_lock,
    leave_current_room,
    open_game,
    plan_law_draft,
    room_lock,
)
from .models import Cell, Room, User
from .serializers import CellSerializer, PlayerSerializer, RoomSerializer


class RoomlListView(ListView):
    queryset = Room.objects.none()
    template_name = "index.html"
    context_object_name = "rooms"

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        finished_q = Q(game_state__phase="finished") | (
            Q(game_state__winner__isnull=False) & ~Q(game_state__winner="")
        )
        not_finished_q = (
            (Q(game_state__phase__isnull=True) | ~Q(game_state__phase="finished"))
            & (Q(game_state__winner__isnull=True) | Q(game_state__winner=""))
        )
        base = Room.objects.order_by("-creation_datetime").prefetch_related("user_set")
        context["open_rooms"] = list(base.filter(not_finished_q, start_game=False))
        context["active_rooms"] = list(base.filter(not_finished_q, start_game=True))
        context["finished_rooms"] = list(base.filter(finished_q)[:20])
        return context


@method_decorator(ensure_csrf_cookie, name="dispatch")
class RoomDetailView(LoginRequiredMixin, DetailView):
    model = Room
    template_name = "room.html"
    slug_field = slug_url_kwarg = "name"

    def get_context_data(self, **kwargs):
        return super().get_context_data(
            board=list(BOARD.values()),
            card_guide=card_guide(),
            timer_choices=Room.TIMER_CHOICES,
            **kwargs,
        )


class PlayerViewSet(mixins.UpdateModelMixin, viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = PlayerSerializer
    filter_backends = [DjangoFilterBackend, OrderingFilter]
    ordering_fields = ["username", "color"]
    filterset_class = PlayerFilter
    lookup_field = "username"
    lookup_value_regex = "[^/]+"

    def get_queryset(self):
        user = self.request.user
        if not user.is_authenticated:
            return User.objects.none()
        visible = Q(pk=user.pk)
        if user.room_id:
            visible |= Q(room_id=user.room_id)
        return User.objects.filter(visible)

    def perform_update(self, serializer):
        if serializer.instance.pk != self.request.user.pk:
            raise PermissionDenied()
        serializer.save()


class RoomViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsAuthenticated]
    queryset = Room.objects.all()
    serializer_class = RoomSerializer
    lookup_field = "name"
    lookup_value_regex = "[^/]+"


class CellViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Cell.objects.all()
    serializer_class = CellSerializer
    filter_backends = [DjangoFilterBackend]
    filterset_class = CellFilter


class UserRegistrationView(CreateView):
    model = User
    form_class = UserRegistrationForm
    template_name = "register.html"
    success_url = reverse_lazy("index")

    def form_valid(self, form):
        response = super().form_valid(form)
        login(self.request, self.object)
        return response


def game_action(request, room_id=None, action=None):
    if request.method != "POST":
        return JsonResponse({"error": "Используйте POST."}, status=405, headers={"Allow": "POST"})
    if not request.user.is_authenticated:
        return JsonResponse({"error": "Войдите в аккаунт."}, status=403)
    try:
        data = json.loads(request.body)
        if not isinstance(data, dict):
            raise ValueError
        if action is None:
            action = data.get("action")
        if not isinstance(action, str):
            raise ValueError
    except (ValueError, UnicodeDecodeError):
        return JsonResponse({"error": "Некорректный запрос."}, status=400)
    try:
        if room_id is None:
            room_name = data.get("room_name")
            if not isinstance(room_name, str):
                raise GameError("Укажите комнату.")
            room_id = Room.objects.values_list("pk", flat=True).get(name=room_name)
        if action == "timeout":
            snapshot = enforce_timeout(room_id)
            if snapshot is None:
                snapshot = open_game(room_id, request.user.pk)
                return JsonResponse({"state": snapshot})
        else:
            snapshot = change_game(room_id, request.user.pk, action, data)
    except Room.DoesNotExist:
        return JsonResponse({"error": "Комната не найдена."}, status=404)
    except GameError as error:
        return JsonResponse({"error": str(error)}, status=409)
    event = {"type": "room.state", "state": snapshot}
    if action == "leave":
        event["left"] = request.user.pk
    channel_layer = get_channel_layer()
    async_to_sync(channel_layer.group_send)(f"room_{room_id}", event)
    if (snapshot.get("pending") or {}).get("kind") == "law_implementing":
        from threading import Thread
        from django.db import close_old_connections
        from .engine.ai_laws import _has_external_llm

        if _has_external_llm():
            def _bg_implement():
                close_old_connections()
                try:
                    final_snapshot = complete_law_implementation(room_id)
                    if final_snapshot is not None:
                        async_to_sync(get_channel_layer().group_send)(
                            f"room_{room_id}", {"type": "room.state", "state": final_snapshot},
                        )
                finally:
                    close_old_connections()

            Thread(target=_bg_implement, daemon=True).start()
        else:
            final_snapshot = complete_law_implementation(room_id)
            if final_snapshot is not None:
                snapshot = final_snapshot
                async_to_sync(channel_layer.group_send)(
                    f"room_{room_id}", {"type": "room.state", "state": snapshot},
                )
    return JsonResponse({"state": snapshot})


@login_required
def game_state(request, room_id):
    try:
        snapshot = open_game(room_id, request.user.pk)
    except Room.DoesNotExist:
        return JsonResponse({"error": "Комната не найдена."}, status=404)
    except GameError as error:
        return JsonResponse({"error": str(error)}, status=403)
    return JsonResponse({"state": snapshot})


@login_required
def profile_update(request):
    if request.method == "POST":
        form = ProfileUpdateForm(request.POST, request.FILES, instance=request.user)
        if form.is_valid():
            form.save()
            return redirect("index")
    else:
        form = ProfileUpdateForm(instance=request.user)
    return render(request, "profile_update.html", {"form": form})


@login_required
@require_POST
def leave_room(request):
    room_id, snapshot = leave_current_room(request.user.pk)
    if room_id and snapshot:
        channel_layer = get_channel_layer()
        async_to_sync(channel_layer.group_send)(
            f"room_{room_id}",
            {"type": "room.state", "state": snapshot, "left": request.user.pk},
        )
    return redirect("index")


@login_required
def create_room(request):
    form = RoomCreateForm(request.POST or None)
    if request.method == "POST" and form.is_valid():
        try:
            with transaction.atomic():
                room = form.save(commit=False)
                room.creator = request.user
                room.save()
                create_board_cells(room)
        except IntegrityError:
            form.add_error("name", "Комната с таким названием уже существует.")
        else:
            return redirect("room", name=room.name)
    return render(request, "room_create.html", {"form": form})


def _next_rematch_name(original_name):
    base = original_name.split(" · реванш")[0][:85]
    candidate = f"{base} · реванш"
    suffix = 2
    while Room.objects.filter(name=candidate).exists():
        candidate = f"{base} · реванш {suffix}"
        suffix += 1
    return candidate


def rematch_room(request, room_id):
    if request.method != "POST":
        return JsonResponse({"error": "Используйте POST."}, status=405, headers={"Allow": "POST"})
    if not request.user.is_authenticated:
        return JsonResponse({"error": "Войдите в аккаунт."}, status=403)
    try:
        with game_lock, transaction.atomic():
            room = Room.objects.select_for_update().get(pk=room_id)
            if room.game_state.get("phase") != "finished":
                raise GameError("Реванш доступен после завершения партии.")
            user = User.objects.select_for_update().get(pk=request.user.pk)
            if user.room_id and user.room_id != room.pk:
                raise GameError("Сначала покиньте другую комнату.")
            if user.room_id == room.pk:
                game = Game(room, user.pk)
                if game.me:
                    game.leave()
                    game.commit()
            existing_name = room.game_state.get("rematch_room_name")
            rematch = Room.objects.filter(name=existing_name, start_game=False).first() if existing_name else None
            if not rematch:
                rematch = Room.objects.create(
                    name=_next_rematch_name(room.name),
                    creator=user,
                    players_count=room.players_count,
                    turn_timeout=room.turn_timeout,
                    ai_laws_enabled=room.ai_laws_enabled,
                )
                create_board_cells(rematch)
                room.game_state["rematch_room_name"] = rematch.name
                room.save(update_fields=["game_state"])
    except Room.DoesNotExist:
        return JsonResponse({"error": "Комната не найдена."}, status=404)
    except GameError as error:
        return JsonResponse({"error": str(error)}, status=409)
    return JsonResponse({"url": reverse("room", args=[rematch.name]), "name": rematch.name})


def propose_law(request, room_id):
    if request.method != "POST":
        return JsonResponse({"error": "Используйте POST."}, status=405, headers={"Allow": "POST"})
    if not request.user.is_authenticated:
        return JsonResponse({"error": "Войдите в аккаунт."}, status=403)
    try:
        data = json.loads(request.body)
        if not isinstance(data, dict):
            raise ValueError
        prompt = data.get("prompt")
        if not isinstance(prompt, str) or not (4 <= len(prompt.strip()) <= 480):
            raise GameError("Опишите идею закона (от 4 до 480 символов).")
        prompt = prompt.strip()
        revision = data.get("revision")
    except (ValueError, UnicodeDecodeError):
        return JsonResponse({"error": "Некорректный запрос."}, status=400)
    except GameError as error:
        return JsonResponse({"error": str(error)}, status=409)

    # 1. Validate eligibility before calling LLM (fast lock).
    try:
        with room_lock(room_id), transaction.atomic():
            room = Room.objects.select_for_update().get(pk=room_id)
            game = Game(room, request.user.pk)
            if game.me is None:
                raise GameError("Войдите в комнату.")
            if type(revision) is not int or revision != game.revision:
                raise GameError("Состояние партии обновилось. Повторите действие.")
            game.check_can_propose_law()
            context_text = f"Круг {room.round}, живых игроков: {len(game.living)}."
    except Room.DoesNotExist:
        return JsonResponse({"error": "Комната не найдена."}, status=404)
    except GameError as error:
        return JsonResponse({"error": str(error)}, status=409)

    # 2. Phase 1: safety + complexity check + concise bill formulation OUTSIDE room_lock (no code yet).
    try:
        draft = plan_law_draft(prompt, context_text)
    except GameError as error:
        return JsonResponse({"error": str(error)}, status=409)
    except Exception as exc:
        return JsonResponse({"error": f"Не удалось сформулировать закон: {exc}"}, status=502)

    # 3. Re-acquire lock, charge fee, and open law_vote.
    try:
        with room_lock(room_id), transaction.atomic():
            room = Room.objects.select_for_update().get(pk=room_id)
            game = Game(room, request.user.pk)
            if type(revision) is not int or revision != game.revision:
                raise GameError("Состояние партии обновилось. Повторите действие.")
            game.start_law_vote(draft)
            snapshot = game.commit(advance_revision=True)
    except GameError as error:
        return JsonResponse({"error": str(error)}, status=409)

    async_to_sync(get_channel_layer().group_send)(
        f"room_{room_id}", {"type": "room.state", "state": snapshot},
    )
    return JsonResponse({"state": snapshot})
