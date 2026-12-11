from server.board import BOARD
from server.models import Cell, Room

ALLOWED_TIMEOUTS = frozenset(choice_val for choice_val, _ in Room.TIMER_CHOICES)
LOAN_AMOUNTS = (1000, 2000, 3000, 5000)
LOAN_INTEREST_PERCENT = 20
LOAN_ROUNDS = 5


class GameError(ValueError):
    """Domain error raised when a player action violates game rules."""


def require(condition, message):
    if not condition:
        raise GameError(message)


def amount(value, maximum=1_000_000_000):
    require(type(value) is int and 0 <= value <= maximum, "Введите допустимое целое число.")
    return value


def fmt(value):
    return f"{value:,}".replace(",", " ")


def create_board_cells(room):
    """Populate all 40 board Cell records for a newly created Room."""
    return Cell.objects.bulk_create([
        Cell(
            room=room,
            name=f"cell{pos}",
            pos=pos,
            title=entry["title"],
            category=entry["category"],
            buy_cost=entry.get("cost", 0),
            current_cost=entry.get("cost", 0),
        )
        for pos, entry in BOARD.items()
    ])
