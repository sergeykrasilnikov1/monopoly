from random import choice, random, sample

from django.db import transaction

from server.board import BOARD, GROUPS, branch_cost
from server.engine.utils import LOAN_AMOUNTS, GameError
from server.models import Room, User

BOT_NAMES = (
    "Бот Валера",
    "Бот Зина",
    "Бот Гоша",
    "Бот Клара",
    "Бот Семён",
    "Бот Люся",
)


def get_or_create_free_bot(exclude_pks=()):
    """Return an idle bot User (not currently seated in any room), creating one if needed."""
    free_bot = (
        User.objects.filter(room__isnull=True, username__startswith="Бот ")
        .exclude(pk__in=exclude_pks)
        .order_by("pk")
        .first()
    )
    if free_bot is not None:
        return free_bot
    existing = set(User.objects.filter(username__startswith="Бот ").values_list("username", flat=True))
    for name in BOT_NAMES:
        if name not in existing:
            return User.objects.create_user(username=name)
    idx = 1
    while f"Бот #{idx}" in existing:
        idx += 1
    return User.objects.create_user(username=f"Бот #{idx}")


def state_needs_bot(state):
    """Return True if the given room snapshot currently expects an action from a bot."""
    if not state or not state.get("started") or state.get("phase") == "finished":
        return False
    bot_ids = set(state.get("bots") or [])
    if not bot_ids:
        return False
    players_by_color = {p["color"]: p for p in state.get("players", [])}
    phase = state.get("phase")
    pending = state.get("pending") or {}

    if pending.get("kind") == "law_implementing":
        return False
    if pending.get("kind") == "law_vote":
        votes = pending.get("votes") or {}
        return any(
            not p["lost"] and p["id"] in bot_ids and str(p["color"]) not in votes
            for p in players_by_color.values()
        )
    if phase == "auction":
        bidder = players_by_color.get(pending.get("bidder"))
        return bool(bidder and bidder["id"] in bot_ids)
    trade = state.get("trade")
    if trade:
        recipient = players_by_color.get(trade.get("to"))
        return bool(recipient and recipient["id"] in bot_ids)
    current = players_by_color.get(state.get("turn"))
    return bool(current and not current["lost"] and current["id"] in bot_ids)


def _raise_cash(game, target_amount):
    """Try to raise cash for game.me via bank loan, selling branches, or pawning properties."""
    me = game.me
    # 1. Take a bank loan if no active loan yet
    if me.active < target_amount and str(me.color) not in game.state.get("loans", {}):
        needed = target_amount - me.active
        for loan_amt in LOAN_AMOUNTS:
            if loan_amt >= needed or loan_amt == LOAN_AMOUNTS[-1]:
                try:
                    game.take_loan(loan_amt)
                except GameError:
                    pass
                break

    # 2. Sell branches from highest-star groups
    while me.active < target_amount:
        candidates = [
            c for c in game.cells.values()
            if c.owner_id == me.pk and c.stars > 0
        ]
        if not candidates:
            break
        candidates.sort(key=lambda c: (-c.stars, game.branch_price(c.pos)))
        sold = False
        for cell in candidates:
            try:
                game.manage_company("sell", cell.pos)
                sold = True
                break
            except GameError:
                continue
        if not sold:
            break

    # 3. Pawn unmortgaged properties (lowest value first)
    while me.active < target_amount:
        candidates = [
            c for c in game.cells.values()
            if c.owner_id == me.pk and not c.pawn_rounds_remaining and c.stars == 0
        ]
        if not candidates:
            break
        candidates.sort(key=lambda c: c.buy_cost)
        pawned = False
        for cell in candidates:
            try:
                game.manage_company("pawn", cell.pos)
                pawned = True
                break
            except GameError:
                continue
        if not pawned:
            break


def _completed_monopolies(owner_by_pos, player_id):
    """Return set of street group IDs completely owned by player_id."""
    completed = set()
    for group_id, positions in enumerate(GROUPS):
        if not positions:
            continue
        if BOARD[positions[0]]["company_type"] != "street":
            continue
        if all(owner_by_pos.get(pos) == player_id for pos in positions):
            completed.add(group_id)
    return completed


def _eval_trade_terms(game, terms, owner_by_pos=None, receiver_id=None, giver_id=None):
    val = int(terms.get("cash", 0))
    for pos in terms.get("cells", []):
        cell = game.cells.get(pos)
        info = BOARD[pos]
        base = game.purchase_price(cell) if cell and info["kind"] == "company" else info.get("cost", 0)
        mult = 0.55 if (cell and cell.pawn_rounds_remaining) else 1.15
        group = info.get("group")
        if owner_by_pos is not None and group is not None and info.get("company_type") == "street":
            members = GROUPS[group]
            if receiver_id is not None:
                recv_owned = sum(1 for p in members if owner_by_pos.get(p) == receiver_id and p != pos)
                if recv_owned > 0:
                    mult += 0.3
            if giver_id is not None:
                giver_owned = sum(1 for p in members if owner_by_pos.get(p) == giver_id and p != pos)
                if giver_owned > 0:
                    mult += 0.25
        val += int(base * mult)
    val += int(terms.get("jail_cards", 0)) * 900
    val += sum(int(v) for v in (terms.get("cards") or {}).values()) * 700
    return val


def _should_accept_trade(game, trade):
    """Decide whether the bot (game.me) should accept an incoming trade offer."""
    give = trade.get("give") or {}
    take = trade.get("take") or {}
    sender = game.players.get(trade.get("from"))
    bot = game.me
    if not sender or not bot:
        return False

    give_cells = set(give.get("cells") or [])
    take_cells = set(take.get("cells") or [])
    before_owners = {pos: c.owner_id for pos, c in game.cells.items()}
    after_owners = dict(before_owners)
    for pos in give_cells:
        after_owners[pos] = bot.pk
    for pos in take_cells:
        after_owners[pos] = sender.pk

    bot_mono_before = _completed_monopolies(before_owners, bot.pk)
    bot_mono_after = _completed_monopolies(after_owners, bot.pk)
    sender_mono_before = _completed_monopolies(before_owners, sender.pk)
    sender_mono_after = _completed_monopolies(after_owners, sender.pk)

    bot_breaks_mono = bool(bot_mono_before - bot_mono_after)
    bot_gains_mono = bool(bot_mono_after - bot_mono_before)
    sender_gains_mono = bool(sender_mono_after - sender_mono_before)

    incoming_val = _eval_trade_terms(game, give, before_owners, receiver_id=bot.pk, giver_id=sender.pk)
    outgoing_val = _eval_trade_terms(game, take, before_owners, receiver_id=sender.pk, giver_id=bot.pk)

    # Pure gift to bot (nothing requested in return)
    if outgoing_val == 0:
        return incoming_val > 0
    if incoming_val == 0:
        return False

    # Do not drain bot's cash reserve below safety cushion unless gaining a monopoly
    take_cash = int(take.get("cash", 0))
    give_cash = int(give.get("cash", 0))
    if not bot_gains_mono and (bot.active - take_cash + give_cash) < 1200 and take_cash > 0:
        return False

    # Never break own monopoly without gaining a new monopoly (or huge overpayment)
    if bot_breaks_mono and not bot_gains_mono:
        return incoming_val >= outgoing_val * 2.6 + 4000

    # Giving opponent a completed monopoly
    if sender_gains_mono and not bot_gains_mono:
        # Without gaining a monopoly of our own, reject unless opponent pays an extreme premium
        if not give_cells:
            return incoming_val >= outgoing_val * 2.5 + 5000
        return incoming_val >= outgoing_val * 2.1 + 3500

    # Mutual monopoly swap: fair strategic exchange
    if bot_gains_mono and sender_gains_mono:
        return incoming_val >= outgoing_val * 0.96

    # Bot completes a monopoly without giving opponent one
    if bot_gains_mono:
        return incoming_val + 2000 >= outgoing_val * 0.95

    # Standard trade: require roughly equal or slightly favorable value
    return incoming_val >= outgoing_val * 1.02


def _pre_roll_management(game):
    """Build branches or unpawn properties when bot has comfortable cash reserves."""
    me = game.me
    cards = game.player_cards(me.color)

    # Use free branch subsidy if eligible
    if cards.get("subsidy_branch", 0) > 0:
        for cell in game.cells.values():
            if cell.owner_id == me.pk and cell.monopoly and cell.stars < 5 and BOARD[cell.pos]["company_type"] == "street":
                try:
                    game.manage_company("use_subsidy", cell.pos)
                    break
                except GameError:
                    continue

    # Build a branch if cash reserve stays healthy
    if me.build_allowed:
        buildable = [
            c for c in game.cells.values()
            if c.owner_id == me.pk and c.monopoly and c.stars < 5 and BOARD[c.pos]["company_type"] == "street"
        ]
        buildable.sort(key=lambda c: (c.stars, game.branch_price(c.pos)))
        for cell in buildable:
            if me.active - game.branch_price(cell.pos) >= 2500:
                try:
                    game.manage_company("build", cell.pos)
                    break
                except GameError:
                    continue

    # Unpawn mortgaged companies if cash reserve stays healthy
    for cell in sorted(game.cells.values(), key=lambda c: c.buy_cost):
        if cell.owner_id == me.pk and cell.pawn_rounds_remaining:
            if cards.get("cheap_unpawn", 0) > 0 and me.active - game.unpawn_price(cell, cheap=True) >= 2000:
                try:
                    game.manage_company("use_cheap_unpawn", cell.pos)
                    break
                except GameError:
                    continue
            elif me.active - game.unpawn_price(cell) >= 3500:
                try:
                    game.manage_company("unpawn", cell.pos)
                    break
                except GameError:
                    continue


def _choose_flight_target(game):
    me = game.me
    owned_groups = {
        BOARD[c.pos]["group"] for c in game.cells.values()
        if c.owner_id == me.pk and BOARD[c.pos].get("group") is not None
    }
    best_pos = 0 if me.pos != 0 else 10
    best_score = -1
    for pos, info in BOARD.items():
        if pos == me.pos or info["kind"] != "company":
            continue
        cell = game.cells[pos]
        if not cell.owner_id and me.active >= game.purchase_price(cell) + 1000:
            score = info.get("cost", 0) + (3000 if info.get("group") in owned_groups else 0)
            if score > best_score:
                best_score = score
                best_pos = pos
    return best_pos


def run_bot_step(room_id):
    """Execute one heuristic decision for whichever bot currently needs to act in room_id."""
    from server.game import Game, room_lock

    with room_lock(room_id), transaction.atomic():
        room = Room.objects.select_for_update().filter(pk=room_id).first()
        if not room or not room.start_game:
            return None
        state = room.game_state or {}
        if state.get("phase") == "finished":
            return None
        bot_ids = set(state.get("bots") or [])
        if not bot_ids:
            return None

        players = {p.color: p for p in room.user_set.order_by("color", "pk")}
        phase = state.get("phase", "roll")
        pending = state.get("pending") or {}

        if not any(not p.lose and p.pk not in bot_ids for p in players.values()):
            game = Game(room, None)
            if game.finish_if_no_humans():
                return game.commit(advance_revision=True)
            return None

        if pending.get("kind") == "law_implementing":
            return None

        # 1. Vote on pending AI law
        if pending.get("kind") == "law_vote":
            votes = pending.get("votes") or {}
            voter = next(
                (p for p in players.values() if not p.lose and p.pk in bot_ids and str(p.color) not in votes),
                None,
            )
            if not voter:
                return None
            game = Game(room, voter.pk)
            game.vote_law("yes" if random() < 0.78 else "no")
            return game.commit(advance_revision=True)

        # 2. Auction bid / pass
        if phase == "auction":
            bidder = players.get(pending.get("bidder"))
            if not bidder or bidder.pk not in bot_ids:
                return None
            game = Game(room, bidder.pk)
            cell = game.cells[pending["cell"]]
            group = BOARD[cell.pos].get("group")
            owns_same_group = group is not None and any(
                game.cells[pos].owner_id == bidder.pk for pos in GROUPS[group] if pos in game.cells
            )
            max_willing = int(game.purchase_price(cell) * (1.35 if owns_same_group else 1.0))
            should_bid = bidder.active >= pending["price"] + 1500 and pending["price"] <= max_willing
            try:
                game.auction(should_bid)
            except GameError:
                if should_bid:
                    game.auction(False)
                else:
                    raise
            return game.commit(advance_revision=True)

        # 3. Incoming trade offer to a bot
        trade = state.get("trade")
        if trade:
            recipient = players.get(trade.get("to"))
            if not recipient or recipient.pk not in bot_ids:
                return None
            game = Game(room, recipient.pk)
            decision = "accept_trade" if _should_accept_trade(game, trade) else "reject_trade"
            try:
                game.answer_trade(decision)
            except GameError:
                game.answer_trade("reject_trade")
            return game.commit(advance_revision=True)

        # 4. Active turn belongs to a bot
        actor = players.get(room.current_player)
        if not actor or actor.lose or actor.pk not in bot_ids:
            return None
        game = Game(room, actor.pk)

        if game.phase == "order":
            game.roll_order()
            return game.commit(advance_revision=True)

        if game.phase == "roll":
            _pre_roll_management(game)
            if game.me.in_prison:
                bail = game.bail_cost(game.me)
                try:
                    if game.me.jail_cards > 0:
                        game.play("use_jail_card", {})
                    elif game.me.active >= max(4000, bail):
                        game.play("bail", {})
                except GameError:
                    pass
            if game.phase == "roll":
                game.roll()
            return game.commit(advance_revision=True)

        if game.phase == "resolve":
            kind = pending.get("kind")
            if kind == "purchase":
                cell = game.cells[pending["cell"]]
                group = BOARD[cell.pos].get("group")
                owns_group = group is not None and any(
                    game.cells[pos].owner_id == game.me.pk for pos in GROUPS[group] if pos in game.cells
                )
                price = pending["amount"]
                if game.me.active >= price and (game.me.active - price >= 1000 or owns_group):
                    try:
                        game.buy(game.me, cell, price)
                        game.finish_landing()
                    except GameError:
                        game.start_auction()
                else:
                    game.start_auction()
            elif kind == "casino":
                bet = game.casino_bet()
                if game.me.active >= max(4500, bet):
                    try:
                        game.casino(sample(range(1, 7), 2))
                    except GameError:
                        game.casino([])
                else:
                    game.casino([])
            elif kind == "risk_choice":
                safe_cost = pending["safe_cost"]
                game.resolve_risk("safe" if game.me.active >= safe_cost + 2000 else "risk")
            elif kind == "flight_choice":
                game.resolve_flight(_choose_flight_target(game))
            elif kind == "swap_choice":
                others = [c for c in game.living if c != game.me.color]
                if others:
                    game.resolve_swap(choice(others))
                else:
                    game.finish_landing()
            elif kind in {"rent", "chance", "tax", "taxi", "prison_fine", "loan_repay"}:
                cost = pending.get("amount", 0)
                if kind == "rent" and cost >= 600 and game.player_cards(game.me.color).get("rent_immunity", 0) > 0:
                    game.play("use_rent_immunity", {})
                else:
                    if cost > 0 and game.me.active < cost:
                        _raise_cash(game, cost)
                    if game.me.active >= cost:
                        game.settle()
                    else:
                        game.bankrupt()
            else:
                game.note(f"{game.me.username} пропускает особое действие закона.")
                game.finish_landing()
            return game.commit(advance_revision=True)

        return None
