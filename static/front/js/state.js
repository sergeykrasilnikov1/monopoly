export const game = document.querySelector(".game");
export const board = JSON.parse(document.getElementById("board-data").textContent);
export const me = Number(game.dataset.user);
export const fullAnimations = game.dataset.fullAnimation !== "false";

export const colors = ["#ffb1be", "#8cffc3", "#b6ffff", "#deb6ff", "#ffe4b6"];
export const money = new Intl.NumberFormat("ru");

export const dom = {
    tiles: [...document.querySelectorAll(".tile")],
    boardEl: document.querySelector("#board"),
    pawnLayer: document.querySelector("#pawn-layer"),
    connection: document.querySelector("#connection"),
    errorBox: document.querySelector("#error"),
    area: document.querySelector("#action-area"),
    diceLayer: document.querySelector("#dice"),
    turnTimer: document.querySelector("#turn-timer"),
    timerControl: document.querySelector("#timer-control"),
    timerSelect: document.querySelector("#timer-select"),
    fastModeCheckbox: document.querySelector("#fast-mode-checkbox"),
    modifiers: document.querySelector("#modifiers"),
    eventBanner: document.querySelector("#event-banner"),
    playersList: document.querySelector("#players"),
    messageOutput: document.querySelector("#message-output"),
    centerPanel: document.querySelector("#center-panel"),
    centerPanelTitle: document.querySelector("#center-panel-title"),
    centerPanelBody: document.querySelector("#center-panel-body"),
    centerPanelClose: document.querySelector("#center-panel-close"),
    chatForm: document.querySelector("#chat-form"),
    chatField: document.querySelector("#message-input"),
};

export const ctx = {
    state: null,
    selected: null,
    activePanel: null,
    activeTrade: null,
    highlightedGroup: null,
    tradeHighlightMap: new Map(),
    cardTargetMode: null,
    connected: false,
    sending: false,
    rolling: false,
    moving: false,
    movementAnimation: null,
    positions: new Map(),
    clockOffset: 0,
    expiredDeadline: null,
    lastEventId: null,
};

let onPanelClose = () => {};

export function registerPanelClose(callback) {
    onPanelClose = callback;
}

export function openCenterPanel(kind, title) {
    if (ctx.activePanel !== kind) {
        ctx.activeTrade = null;
        if (kind !== "property") ctx.highlightedGroup = null;
        if (kind !== "trade" && kind !== "trade-review") ctx.tradeHighlightMap.clear();
    }
    ctx.activePanel = kind;
    dom.centerPanelTitle.textContent = title;
    dom.centerPanel.hidden = false;
}

export function closeCenterPanel() {
    if (!ctx.activePanel && dom.centerPanel.hidden) return;
    ctx.activePanel = null;
    ctx.activeTrade = null;
    ctx.highlightedGroup = null;
    ctx.tradeHighlightMap.clear();
    dom.centerPanel.hidden = true;
    dom.centerPanelBody.replaceChildren();
    onPanelClose();
}

export function node(tag, textContent = "", className = "") {
    const element = document.createElement(tag);
    element.textContent = textContent;
    if (className) element.className = className;
    return element;
}

export function text(id, value) {
    document.getElementById(id).textContent = value;
}

export function error(message) {
    dom.errorBox.textContent = message;
    dom.errorBox.hidden = !message;
}

export function control(label, callback, options = {}) {
    const button = node("button", label, options.secondary ? "secondary" : "");
    button.type = "button";
    button.disabled = Boolean(options.disabled);
    if (!options.disabled) button.dataset.command = "";
    button.addEventListener("click", callback);
    return button;
}

export function propertyRow(list, label, value) {
    const row = node("div");
    row.append(node("dt", label), node("dd", value));
    list.append(row);
}

export function coordinates(pos) {
    if (pos <= 10) return [1, pos + 1];
    if (pos <= 20) return [pos - 9, 11];
    if (pos <= 30) return [11, 31 - pos];
    return [41 - pos, 1];
}

export function assetImage(pos) {
    const image = node("img");
    image.src = dom.tiles[pos].querySelector("img").src;
    image.alt = "";
    return image;
}

export function getViewer() {
    return ctx.state?.players.find(candidate => candidate.id === me) || null;
}

dom.centerPanelClose?.addEventListener("click", closeCenterPanel);
document.addEventListener("keydown", event => {
    if (event.key === "Escape" && ctx.activePanel) closeCenterPanel();
});
