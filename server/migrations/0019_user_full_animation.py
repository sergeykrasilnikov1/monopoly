from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('server', '0018_room_game_state')]
    operations = [migrations.AddField(
        model_name='user', name='full_animation',
        field=models.BooleanField(default=True, verbose_name='Полная анимация', help_text='3D-бросок кубиков и плавное движение фишки. Если выключить, анимация будет сокращённой.'),
    )]
