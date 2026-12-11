from django import forms
from django.contrib.auth.forms import UserCreationForm, UserChangeForm
from .models import Room
from django.contrib.auth import get_user_model
User = get_user_model()



class RoomCreateForm(forms.ModelForm):
    name = forms.CharField(label="Название", max_length=100)
    players_count = forms.IntegerField(label="Количество игроков", min_value=2, max_value=5, initial=2)
    turn_timeout = forms.TypedChoiceField(
        label="Таймер хода",
        choices=Room.TIMER_CHOICES,
        coerce=int,
        required=False,
        initial=0,
    )
    ai_laws_enabled = forms.BooleanField(
        label="ИИ-законы (Госдума с песочницей)",
        required=False,
        initial=False,
    )

    def clean_turn_timeout(self):
        value = self.cleaned_data.get("turn_timeout")
        return 0 if value in (None, "") else int(value)

    def clean_name(self):
        name = self.cleaned_data["name"]
        if "/" in name or "\\" in name or name in {".", ".."}:
            raise forms.ValidationError("Укажите название без косых черт.")
        if name in {"bankrupt", "buy_company", "build", "sell", "pay_rent", "pawn", "unpawn", "end_round", "deal"}:
            raise forms.ValidationError("Это название зарезервировано.")
        return name

    class Meta:
        model = Room
        fields = ['name', 'players_count', 'turn_timeout', 'ai_laws_enabled']

class LoginForm(forms.Form):
    username = forms.CharField(max_length=65)
    password = forms.CharField(max_length=65, widget=forms.PasswordInput)


class UserRegistrationForm(UserCreationForm):
    username = forms.CharField(widget=forms.TextInput(attrs={
        'class': 'form-control py-4', 'placeholder': 'Введите имя пользователя'}))
    email = forms.CharField(widget=forms.EmailInput(attrs={
        'class': 'form-control py-4', 'placeholder': 'Введите адрес эл. почты'}))
    password1 = forms.CharField(widget=forms.PasswordInput(attrs={
        'class': 'form-control py-4', 'placeholder': 'Введите пароль'}))
    password2 = forms.CharField(widget=forms.PasswordInput(attrs={
        'class': 'form-control py-4', 'placeholder': 'Подтвердите пароль'}))

    class Meta:
        model = User
        fields = ( 'username', 'email', 'password1', 'password2')



class UserProfileForm(UserChangeForm):
    first_name = forms.CharField(widget=forms.TextInput(attrs={'class': 'form-control py-4'}))
    last_name = forms.CharField(widget=forms.TextInput(attrs={'class': 'form-control py-4'}))
    image = forms.ImageField(widget=forms.FileInput(attrs={'class': 'custom-file-input'}), required=False)
    username = forms.CharField(widget=forms.TextInput(attrs={'class': 'form-control py-4', 'readonly': True}))
    email = forms.CharField(widget=forms.TextInput(attrs={'class': 'form-control py-4', 'readonly': True}))

    class Meta:
        model = User
        fields = ('first_name', 'last_name', 'image', 'username', 'email')



class ProfileUpdateForm(forms.ModelForm):
    class Meta:
        model = User
        fields = ['username', 'image', 'full_animation']

    def __init__(self, *args, **kwargs):
        super(ProfileUpdateForm, self).__init__(*args, **kwargs)
        self.fields['username'].required = True
        self.fields['image'].required = False
