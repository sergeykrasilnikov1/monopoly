from django.contrib.auth.views import LoginView, LogoutView
from django.urls import include, path
from django.views.decorators.http import require_POST
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("players", views.PlayerViewSet, basename="player")
router.register("rooms", views.RoomViewSet, basename="room")
router.register("cells", views.CellViewSet, basename="cell")

urlpatterns = [
    path("", views.RoomlListView.as_view(), name="index"),
    path("profile/", views.profile_update, name="profile_update"),
    path("create-room/", views.create_room, name="create_room"),
    path("leave-room/", views.leave_room, name="leave_room"),
    path("game/<int:room_id>/action/", views.game_action, name="game_action"),
    path("game/<int:room_id>/state/", views.game_state, name="game_state"),
    path("game/<int:room_id>/rematch/", views.rematch_room, name="rematch_room"),
    path("game/<int:room_id>/propose-law/", views.propose_law, name="propose_law"),
    path("game/<str:name>/", views.RoomDetailView.as_view(), name="room"),
    path("api/", include(router.urls)),
    path("login/", LoginView.as_view(template_name="login.html"), name="login"),
    path("logout/", require_POST(LogoutView.as_view()), name="logout"),
    path("register/", views.UserRegistrationView.as_view(), name="register"),
]

for action in ("bankrupt", "buy_company", "build", "sell", "pay_rent", "pawn", "unpawn", "end_round", "deal"):
    urlpatterns.insert(0, path(f"game/{action}/", views.game_action, {"action": action}, name=action))
