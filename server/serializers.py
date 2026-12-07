from rest_framework import serializers

from .models import Cell, Room, User


class PlayerSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = (
            "id", "username", "first_name", "last_name", "room", "image",
            "active", "passive", "color", "pos", "in_prison", "count_roll_in_prison",
            "monopoly", "lose", "build_allowed",
        )
        read_only_fields = tuple(field for field in fields if field not in ("first_name", "last_name"))


class RoomSerializer(serializers.ModelSerializer):
    class Meta:
        model = Room
        exclude = ("game_state",)


class CellSerializer(serializers.ModelSerializer):
    class Meta:
        model = Cell
        fields = "__all__"
