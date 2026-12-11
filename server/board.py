import json
from pathlib import Path

GROUPS = (
    (1, 3), (12, 28), (5, 15, 25, 35), (6, 8, 9), (11, 13, 14),
    (16, 18, 19), (21, 23, 24), (26, 27, 29), (31, 32, 34), (37, 39),
)
UTILITY_POSITIONS = frozenset((12, 28))
OIL_POSITIONS = (5, 15, 25, 35)
NEWS_POSITIONS = frozenset((7, 22, 38))
OIL_RENTS = (0, 250, 500, 1000, 2000)
UTILITY_MULTIPLIERS = (0, 100, 250)
GROUP_BY_POSITION = {pos: index for index, group in enumerate(GROUPS) for pos in group}
SPECIAL = {
    0: ("Старт", "start"), 4: ("ФНС", "tax"), 10: ("Тюрьма", "visit"),
    20: ("Казино", "casino"), 30: ("В тюрьму", "prison"), 36: ("Такси", "taxi"),
}
IMAGES = (
    "rospil.png", "5ka.png", "container_flip.png", "magnit rotated.png", "fns.png",
    "tatneft.png", "tinc rotated.png", "container_flip.png", "Alfabank_logo rotated.png", "sber-logo rotated.png",
    "zek.png", "RuTube_2022.png", "mundfish.png", "vk.png", "dzen.png",
    "rosneft.png", "baltika.png", "container.png", "stariy_melnic.png", "juguli.png",
    "cazino.jpg", "s7.png", "container_flip.png", "russia.png", "aeroflot.png",
    "lukoil.png", "terem.png", "ebidoebi.png", "wargaming.png", "dodo.png",
    "police.webp", "citylink.png", "mvideo.png", "container.png", "dns.png",
    "gaz_prom.png", "1C.png", "kprf.png", "container.png", "edinaya_russia.png",
)

with (Path(__file__).resolve().parent.parent / "data_cells.json").open(encoding="utf-8") as source:
    BOARD = {entry["position"]: entry for entry in json.load(source)}

for pos, entry in BOARD.items():
    group = GROUP_BY_POSITION.get(pos)
    if entry["title"] == "Haineken":
        entry["title"] = "Старый мельник"
    default_chance = ("Срочные новости", "chance") if pos in NEWS_POSITIONS else ("Госуслуги", "chance")
    title, kind = SPECIAL.get(pos, (entry["title"], "company") if group is not None else default_chance)
    if kind == "company":
        if pos in OIL_POSITIONS:
            company_type = "oil"
        elif pos in UTILITY_POSITIONS:
            company_type = "utility"
        else:
            company_type = "street"
    else:
        company_type = None
    deck = ("news" if pos in NEWS_POSITIONS else "gosuslugi") if kind == "chance" else None
    b_cost = round(250 * pos / 300) * 100 if company_type == "street" else 0
    if pos <= 10:
        row, col, edge = 1, pos + 1, "top"
    elif pos <= 20:
        row, col, edge = pos - 9, 11, "right" if pos < 20 else "bottom"
    elif pos <= 30:
        row, col, edge = 11, 31 - pos, "bottom"
    else:
        row, col, edge = 41 - pos, 1, "left"
    entry.update(
        title=title, kind=kind, company_type=company_type, deck=deck, group=group,
        image="front/images/" + IMAGES[pos], branch_cost=b_cost,
        row=row, col=col, edge=edge,
    )
    if kind == "chance":
        entry["image"] = "front/images/pochta_rossii.svg" if deck == "news" else "front/images/gosuslugi-official.png"
    if kind != "company":
        entry.update(cost=0, category="Особая клетка")


def branch_cost(pos):
    return BOARD[pos]["branch_cost"]
