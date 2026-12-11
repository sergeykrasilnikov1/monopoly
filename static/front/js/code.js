import { animateRoll, applyHighlights, initTiles, renderBoard, renderPawns } from "./board.js";
import {
    initHud,
    renderActions,
    renderChat,
    renderModifiers,
    renderPlayers,
    renderTimer,
    showEventBanner,
} from "./hud.js";
import { syncClientLaws } from "./laws_runtime.js";
import { openProperty, renderDeckContent, renderLawsContent, renderLoanContent, showProperty } from "./modals.js";
import { connect, registerUpdater, syncControls } from "./network.js";
import { ctx, dom, getViewer, me, registerPanelClose, text } from "./state.js";

const prevKeys = {
    turn: null,
    timer: null,
    modifiers: null,
    cells: null,
    pawns: null,
    players: null,
    actions: null,
    highlights: null,
    laws: null,
};

function changed(name, value) {
    const serialized = JSON.stringify(value);
    if (prevKeys[name] === serialized) return false;
    prevKeys[name] = serialized;
    return true;
}

function update(snapshot) {
    if (ctx.state && snapshot.version <= ctx.state.version) return;
    if (snapshot.server_time) ctx.clockOffset = snapshot.server_time - Date.now() / 1000;
    const hadState = Boolean(ctx.state);
    const newRoll = snapshot.roll_id && (
        ctx.state ? snapshot.roll_id !== ctx.state.roll_id : Math.abs(Date.now() / 1000 - snapshot.roll_at) < 5
    );
    const fastMode = Boolean(snapshot.fast_mode);
    if (newRoll) {
        ctx.movementAnimation?.cancel();
        dom.pawnLayer.querySelector(".pawn-moving")?.classList.remove("pawn-moving");
        ctx.moving = false;
        ctx.positions.clear();
        if (!fastMode && snapshot.roll_path?.length) ctx.positions.set(snapshot.roll_player, snapshot.roll_path[0]);
    }
    if (fastMode) {
        ctx.rolling = false;
    }
    dom.boardEl.toggleAttribute("data-fast-mode", fastMode);
    renderChat(snapshot);
    ctx.state = snapshot;
    if (!hadState && ctx.state.last_event) ctx.lastEventId = ctx.state.last_event.id;
    else if (ctx.state.last_event) showEventBanner(ctx.state.last_event);

    const player = getViewer();
    const current = ctx.state.players.find(candidate => candidate.color === ctx.state.turn);

    if (changed("turn", [ctx.state.winner, ctx.state.started, ctx.state.phase, ctx.state.round, ctx.state.turn, ctx.state.players.length, ctx.state.capacity, ctx.state.pending?.kind])) {
        if (ctx.state.winner) text("turn", "Победитель · " + ctx.state.winner);
        else if (!ctx.state.started) text("turn", "Ожидаем игроков · " + ctx.state.players.length + " / " + ctx.state.capacity);
        else if (ctx.state.pending?.kind === "law_implementing") text("turn", "🤖 ИИ пишет код закона…");
        else if (ctx.state.phase === "order") text("turn", "Жребий · " + (current?.id === me ? "ваш бросок" : current?.name || ""));
        else text("turn", "Круг " + ctx.state.round + " · " + (current?.id === me ? "ваш ход" : current?.name || ""));
    }

    if (changed("timer", [ctx.state.creator_id, ctx.state.phase, ctx.state.started, ctx.state.turn_timeout, ctx.state.turn_deadline, fastMode])) {
        if (dom.timerControl && dom.timerSelect) {
            const isCreator = ctx.state.creator_id === me && ctx.state.phase !== "finished";
            dom.timerControl.hidden = !isCreator;
            if (isCreator) {
                dom.timerSelect.value = String(ctx.state.turn_timeout || 0);
                if (dom.fastModeCheckbox) dom.fastModeCheckbox.checked = fastMode;
            }
        }
        renderTimer();
    }

    if (changed("modifiers", [ctx.state.modifiers, ctx.state.laws])) {
        renderModifiers();
    }

    const pawnSig = ctx.state.players.map(p => [p.id, p.pos, p.lost, p.color]);
    const cellsChanged = changed("cells", [ctx.state.cells, pawnSig]);
    if (cellsChanged) renderBoard();

    if (changed("pawns", [pawnSig, newRoll ? ctx.state.roll_id : 0])) {
        renderPawns();
    }

    const highlightsChanged = changed("highlights", [ctx.state.started, ctx.state.phase, ctx.state.turn, ctx.state.pending?.kind, ctx.state.trade]);
    if (highlightsChanged || cellsChanged) applyHighlights();

    const playersChanged = changed("players", [ctx.state.players, ctx.state.turn, ctx.state.started, ctx.state.phase, ctx.state.offers, ctx.state.ai_laws_enabled, ctx.state.laws?.length || 0]);
    if (playersChanged) renderPlayers(player, current);

    const actionsChanged = changed("actions", [
        ctx.state.started, ctx.state.phase, ctx.state.turn, ctx.state.order, ctx.state.pending,
        ctx.state.trade, ctx.state.winner, ctx.state.players, ctx.state.laws?.length || 0,
        ctx.state.bail_cost, ctx.state.casino_bet, ctx.state.casino_payouts, ctx.state.loan_options,
    ]);
    if (actionsChanged) renderActions(player, current);

    if (ctx.activePanel === "property" && (cellsChanged || playersChanged)) showProperty();
    else if (ctx.activePanel === "deck" && playersChanged) renderDeckContent();
    else if (ctx.activePanel === "loan" && (playersChanged || actionsChanged)) renderLoanContent();
    else if (ctx.activePanel === "laws" && (playersChanged || actionsChanged)) renderLawsContent();

    const lawsChanged = changed("laws", [ctx.state.laws, ctx.state.law_data, ctx.state.roll_id]);
    if (lawsChanged || cellsChanged || playersChanged || actionsChanged) {
        syncClientLaws(ctx.state);
        if (lawsChanged) renderPawns();
    }

    if (newRoll) animateRoll(ctx.state.dice, fastMode);
    syncControls();
}

registerUpdater(update);
registerPanelClose(applyHighlights);
initTiles(openProperty);
initHud();
syncControls();
connect();
