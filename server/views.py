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
from django.urls import reverse_lazy
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.generic import CreateView, DetailView, ListView
from django_filters.rest_framework import DjangoFilterBackend
from rest_framework import mixins, viewsets
from rest_framework.exceptions import PermissionDenied
from rest_framework.filters import OrderingFilter
from rest_framework.permissions import IsAuthenticated

from .board import BOARD
from .filter import CellFilter, PlayerFilter
from .forms import ProfileUpdateForm, RoomCreateForm, UserRegistrationForm
from .game import GameError, change_game, open_game
from .models import Cell, Room, User
from .serializers import CellSerializer, PlayerSerializer, RoomSerializer


class RoomlListView(ListView):
    queryset = Room.objects.order_by("-creation_datetime").prefetch_related("user_set")
    template_name = "index.html"
    context_object_name = "rooms"


@method_decorator(ensure_csrf_cookie, name="dispatch")
class RoomDetailView(LoginRequiredMixin, DetailView):
    model = Room
    template_name = "room.html"
    slug_field = slug_url_kwarg = "name"

    def get_context_data(self, **kwargs):
        return super().get_context_data(board=list(BOARD.values()), **kwargs)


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
        snapshot = change_game(room_id, request.user.pk, action, data)
    except Room.DoesNotExist:
        return JsonResponse({"error": "Комната не найдена."}, status=404)
    except GameError as error:
        return JsonResponse({"error": str(error)}, status=409)
    event = {"type": "room.state", "state": snapshot}
    if action == "leave":
        event["left"] = request.user.pk
    async_to_sync(get_channel_layer().group_send)(f"room_{room_id}", event)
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
def create_room(request):
    form = RoomCreateForm(request.POST or None)
    if request.method == "POST" and form.is_valid():
        try:
            with transaction.atomic():
                room = form.save()
                Cell.objects.bulk_create([
                    Cell(room=room, name=f"cell{pos}", pos=pos, title=entry["title"],
                         category=entry["category"], buy_cost=entry.get("cost", 0),
                         current_cost=entry.get("cost", 0))
                    for pos, entry in BOARD.items()
                ])
        except IntegrityError:
            form.add_error("name", "Комната с таким названием уже существует.")
        else:
            return redirect("room", name=room.name)
    return render(request, "room_create.html", {"form": form})
