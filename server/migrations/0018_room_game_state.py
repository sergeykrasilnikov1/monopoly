from django.db import migrations, models
from django.db.models import F


def convert_positions(apps, schema_editor):
    user = apps.get_model("server", "User")
    user.objects.filter(room__isnull=False, pos__gt=0).update(pos=F("pos") - 1)


def restore_positions(apps, schema_editor):
    user = apps.get_model("server", "User")
    user.objects.filter(room__isnull=False).update(pos=F("pos") + 1)


class Migration(migrations.Migration):
    dependencies = [("server", "0017_alter_user_image")]

    operations = [
        migrations.AlterField(
            model_name="room", name="name", field=models.CharField(max_length=100, unique=True),
        ),
        migrations.AddField(
            model_name="room", name="game_state", field=models.JSONField(default=dict, blank=True),
        ),
        migrations.AddField(
            model_name="room", name="version", field=models.PositiveIntegerField(default=0),
        ),
        migrations.RunPython(convert_positions, restore_positions),
    ]
