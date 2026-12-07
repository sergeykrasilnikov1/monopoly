"use strict";

const game = document.querySelector(".game");
const board = JSON.parse(document.getElementById("board-data").textContent);
const me = Number(game.dataset.user);
const fullAnimations = game.dataset.fullAnimation !== "false";

const colors = ["#ffb1be", "#8cffc3", "#b6ffff", "#deb6ff", "#ffe4b6"];
const money = new Intl.NumberFormat("ru");
const tiles = [...document.querySelectorAll(".tile")];
const connection = document.querySelector("#connection");
const errorBox = document.querySelector("#error");
const area = document.querySelector("#action-area");
const diceLayer = document.querySelector("#dice");
const property = document.querySelector("#property-dialog");
const tradeDialog = document.querySelector("#trade-dialog");
const tradeForm = document.querySelector("#trade-form");
const chatForm = document.querySelector("#chat-form");
const chatField = document.querySelector("#message-input");
let state;
let selected;
let connected = false;
let sending = false;
let retry = 500;
let renderKey;
let diceTimer;
let rollSequence = 0;
let rolling = false;
let moving = false;
let movementAnimation;
const positions = new Map();
const pawnLayer = document.querySelector("#pawn-layer");

function node(tag, text = "", className) {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
}

function text(id, value) {
    document.getElementById(id).textContent = value;
}

function error(message) {
    errorBox.textContent = message;
    errorBox.hidden = !message;
}

function control(label, callback, options = {}) {
    const button = node("button", label, options.secondary ? "secondary" : "");
    button.type = "button";
    button.disabled = Boolean(options.disabled);
    if (!options.disabled) button.dataset.command = "";
    button.addEventListener("click", callback);
    return button;
}

function action(label, name, data = {}, options) {
    return control(label, () => command(name, data), options);
}

function syncControls() {
    for (const button of game.querySelectorAll("[data-command]")) {
        button.disabled = !connected || sending || rolling || moving;
    }
    chatField.disabled = !connected;
    const submitTrade = tradeForm.querySelector("button[type=submit]");
    if (submitTrade) submitTrade.disabled = !connected || sending || rolling || moving;
}

async function command(name, data = {}) {
    if (!connected || !state || sending || ((rolling || moving) && name !== "chat")) return false;
    sending = true;
    syncControls();
    error("");
    const rollButton = name === "roll" ? area.querySelector(".roll-button") : null;
    rollButton?.setAttribute("aria-busy", "true");
    try {
        const response = await fetch(game.dataset.action, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-CSRFToken": decodeURIComponent(document.cookie.match(/(?:^|; )csrftoken=([^;]+)/)?.[1] || ""),
            },
            body: JSON.stringify({ ...data, action: name, revision: state.revision }),
        });
        if (response.status === 403) throw new Error("Сессия истекла. Обновите страницу и войдите в аккаунт.");
        const payload = await response.json();
        if (!response.ok) {
            if (response.status === 409) {
                const latest = await fetch(game.dataset.state).then(result => result.json());
                if (latest.state) update(latest.state);
            }
            throw new Error(payload.error);
        }
        update(payload.state);
        if (name === "leave") location.assign(game.dataset.lobby);
        return true;
    } catch (problem) {
        error(problem instanceof TypeError ? "Сеть недоступна. Повторите действие." : problem.message);
        // Keep feedback available when an action came from an open dialog.
        const dialog = game.querySelector("dialog[open]");
        if (dialog) {
            let alert = dialog.querySelector(".dialog-error");
            if (!alert) {
                alert = node("p", "", "dialog-error errorlist");
                alert.setAttribute("role", "alert");
                dialog.prepend(alert);
            }
            alert.textContent = errorBox.textContent;
        }
        return false;
    } finally {
        rollButton?.removeAttribute("aria-busy");
        sending = false;
        syncControls();
    }
}

function connect() {
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(scheme + "//" + location.host + "/ws/room/" + game.dataset.room + "/");
    socket.addEventListener("message", event => {
        const payload = JSON.parse(event.data);
        if (payload.error) {
            error(payload.error);
            return;
        }
        connected = true;
        retry = 500;
        connection.textContent = "";
        update(payload.state);
        syncControls();
    });
    socket.addEventListener("close", event => {
        connected = false;
        connection.textContent = event.code === 4403 ? "Вход в комнату недоступен." : "Связь потеряна. Переподключение…";
        syncControls();
        if (event.code !== 4403) {
            setTimeout(connect, retry);
            retry = Math.min(retry * 2, 8000);
        }
    });
}

function coordinates(pos) {
    if (pos <= 10) return [1, pos + 1];
    if (pos <= 20) return [pos - 9, 11];
    if (pos <= 30) return [11, 31 - pos];
    return [41 - pos, 1];
}

for (const tile of tiles) {
    const pos = Number(tile.dataset.pos);
    const [row, column] = coordinates(pos);
    tile.style.gridArea = row + " / " + column;
    tile.dataset.edge = row === 1 ? "top" : row === 11 ? "bottom" : column === 1 ? "left" : "right";
    tile.addEventListener("click", () => {
        selected = pos;
        property.querySelector(".dialog-error")?.remove();
        showProperty();
        property.showModal();
    });
}

function renderBoard() {
    for (const tile of tiles) {
        const pos = Number(tile.dataset.pos);
        const cell = state.cells.find(entry => entry.pos === pos);
        const tag = tile.querySelector(".tile-tag");
        const price = tile.querySelector(".tile-price");
        if (price) price.textContent = (cell?.owner != null ? cell.rent : board[pos].cost) + "₽";
        tag.textContent = "";
        tile.toggleAttribute("data-owner", cell?.owner != null);
        tile.toggleAttribute("data-pawn", Boolean(cell?.pawn));
        if (cell?.owner != null) tile.style.setProperty("--owner", colors[cell.owner]);
        if (cell?.stars) tag.textContent = "★" + cell.stars;
        let mortgage = tile.querySelector(".mortgage-time");
        if (cell?.pawn) {
            if (!mortgage) {
                mortgage = node("span", "", "mortgage-time");
                tile.append(mortgage);
            }
            mortgage.textContent = cell.pawn + " кр.";
            mortgage.title = "До истечения залога: " + cell.pawn + " кругов";
        } else {
            mortgage?.remove();
        }
        tile.title = board[pos].title + (cell?.pawn ? " · залог, осталось " + cell.pawn + " кругов" : "");
        const pawns = state.players.filter(player => !player.lost && player.pos === pos);
        tile.setAttribute("aria-label", tile.title + (pawns.length ? " · " + pawns.map(p => p.name).join(", ") : ""));
    }
    renderPawns();
}

function renderPawns() {
    const field = document.querySelector("#board").getBoundingClientRect();
    const living = state.players.filter(player => !player.lost);
    const travellingId = pawnLayer.querySelector(".pawn-moving")?.dataset.player;
    for (const pawn of pawnLayer.children) {
        if (!living.some(player => String(player.id) === pawn.dataset.player)) pawn.remove();
    }
    for (const player of living) {
        const pos = positions.get(player.id) ?? player.pos;
        const group = living.filter(other => (positions.get(other.id) ?? other.pos) === pos &&
            (other.id === player.id || String(other.id) !== travellingId));
        const index = group.findIndex(other => other.id === player.id);
        const cell = tiles[pos].getBoundingClientRect();
        let pawn = pawnLayer.querySelector('[data-player="' + player.id + '"]');
        if (!pawn) {
            pawn = node("span", "", "pawn");
            pawn.dataset.player = player.id;
            pawn.style.setProperty("--pawn", colors[player.color]);
            pawnLayer.append(pawn);
        }
        const radius = group.length === 1 ? 0 : Math.min(cell.width, cell.height) * .25;
        const angle = -Math.PI / 2 + index * 2 * Math.PI / group.length;
        pawn.style.left = (cell.left - field.left + cell.width / 2 + Math.cos(angle) * radius) + "px";
        pawn.style.top = (cell.top - field.top + cell.height / 2 + Math.sin(angle) * radius) + "px";
    }
}

new ResizeObserver(() => { if (state) renderPawns(); }).observe(document.querySelector("#board"));

function walkPlayer(playerId, path) {
    movementAnimation?.cancel();
    const pawn = pawnLayer.querySelector('[data-player="' + playerId + '"]');
    if (!pawn || !path.length) return;
    moving = true;
    const field = document.querySelector("#board").getBoundingClientRect();
    const frames = [{ left: getComputedStyle(pawn).left, top: getComputedStyle(pawn).top }];
    for (const pos of path) {
        const cell = tiles[pos].getBoundingClientRect();
        frames.push({
            left: cell.left - field.left + cell.width / 2 + "px",
            top: cell.top - field.top + cell.height / 2 + "px",
        });
    }
    positions.delete(playerId);
    pawn.classList.add("pawn-moving");
    renderPawns();
    frames[frames.length - 1] = { left: pawn.style.left, top: pawn.style.top };
    const distances = [0];
    for (let index = 1; index < frames.length; index++) {
        const distance = Math.hypot(parseFloat(frames[index].left) - parseFloat(frames[index - 1].left),
            parseFloat(frames[index].top) - parseFloat(frames[index - 1].top));
        distances.push(distances[index - 1] + distance);
    }
    const length = distances.at(-1);
    frames.forEach((frame, index) => { frame.offset = length ? distances[index] / length : index / (frames.length - 1); });
    const reduced = !fullAnimations;
    movementAnimation = pawn.animate(frames, {
        duration: reduced ? 350 : Math.max(450, path.length * 240),
        easing: "linear",
        fill: "both",
    });
    movementAnimation.onfinish = () => {
        movementAnimation.cancel();
        pawn.classList.remove("pawn-moving");
        moving = false;
        renderPawns();
        syncControls();
    };
}

const dieFaces = [
    { x: 0, y: 0, pips: [4] },
    { x: 0, y: 90, pips: [0, 8] },
    { x: 90, y: 0, pips: [0, 4, 8] },
    { x: -90, y: 0, pips: [0, 2, 6, 8] },
    { x: 0, y: -90, pips: [0, 2, 4, 6, 8] },
    { x: 0, y: 180, pips: [0, 2, 3, 5, 6, 8] },
];

function makeDie() {
    const cube = node("div", "", "die");
    for (const { x, y, pips } of dieFaces) {
        const face = node("span", "", "die-face");
        face.style.transform = "rotateX(" + x + "deg) rotateY(" + y + "deg) translateZ(var(--die-depth))";
        for (const index of pips) {
            const pip = node("i", "", "die-pip");
            pip.style.gridArea = (Math.floor(index / 3) + 1) + " / " + (index % 3 + 1);
            face.append(pip);
        }
        cube.append(face);
    }
    return cube;
}

function animateRoll(values) {
    clearTimeout(diceTimer);
    const sequence = ++rollSequence;
    diceLayer.hidden = false;
    diceLayer.replaceChildren();
    rolling = true;
    const reduced = !fullAnimations;
    const duration = reduced ? 700 : 1650;
    const size = Math.max(24, Math.min(74, diceLayer.closest(".board").clientWidth * .11));
    diceLayer.style.setProperty("--die-size", size + "px");
    const playerId = state.roll_player;
    const path = state.roll_path || [];
    const dice = values.map((value, index) => {
        const track = node("div", "", "die-track");
        const cube = makeDie();
        track.dataset.value = value;
        track.append(cube);
        diceLayer.append(track);
        const maxX = Math.max(0, diceLayer.clientWidth - size);
        const maxY = Math.max(0, diceLayer.clientHeight - size);
        const endX = maxX * (index ? .58 + Math.random() * .32 : .08 + Math.random() * .28);
        const endY = maxY * (.2 + Math.random() * .5);
        const face = dieFaces[value - 1];
        for (const [key, val] of Object.entries({
            "--end-x": endX + "px", "--end-y": endY + "px",
            "--face-x": -face.x + "deg", "--face-y": -face.y + "deg",
            "--die-depth": size / 2 + "px",
        })) track.style.setProperty(key, val);
        return { track, cube, face, maxX, maxY, endX, endY, index };
    });
    syncControls();
    // Start the clock after the new 3D layers have been painted, not while
    // the phone is still laying out the board. Movement waits for completion.
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (sequence !== rollSequence) return;
        const animations = [];
        for (const { track, cube, face, maxX, maxY, endX, endY, index } of dice) {
            const timing = { duration, delay: index * 70, easing: "cubic-bezier(.15,.55,.3,1)", fill: "both" };
            if (reduced) {
                animations.push(track.animate([{ opacity: 0 }, { opacity: 1 }], timing));
            } else {
                animations.push(track.animate([
                    { transform: `translate(${maxX * .5}px, ${maxY * .85}px) scale(.65)`, offset: 0 },
                    { transform: `translate(${(maxX * .5 + endX) / 2}px, ${Math.max(0, endY - 35)}px) scale(1.16)`, offset: .45 },
                    { transform: `translate(${endX}px, ${endY + 10}px) scale(.92)`, offset: .72 },
                    { transform: `translate(${endX}px, ${endY}px) scale(1)`, offset: 1 },
                ], timing));
                animations.push(cube.animate([
                    { transform: "rotateX(15deg) rotateY(25deg) rotateZ(-30deg)" },
                    { transform: `rotateX(${1080 - face.x}deg) rotateY(${1440 - face.y}deg) rotateZ(720deg)` },
                ], timing));
            }
        }
        for (const animation of animations) animation.playbackRate = 1;
        Promise.all(animations.map(animation => animation.finished.catch(() => {}))).then(() => {
            if (sequence !== rollSequence) return;
            rolling = false;
            if (path.length > 1) walkPlayer(playerId, path.slice(1));
            else { positions.delete(playerId); renderPawns(); }
            syncControls();
            diceTimer = setTimeout(() => {
                if (sequence !== rollSequence) return;
                diceLayer.hidden = true;
                diceLayer.replaceChildren();
            }, 5000);
        });
    }));
}

function renderPlayers(viewer, current) {
    const canAct = viewer && !viewer.lost && viewer.id === current?.id &&
        state.started && !["finished", "auction"].includes(state.phase);
    const canTrade = canAct && state.phase === "roll" && !state.trade && state.offers < 3;
    document.querySelector("#players").replaceChildren(...state.players.map(player => {
        const row = node("li", "", "player");
        row.style.setProperty("--pawn", colors[player.color]);
        row.toggleAttribute("data-current", state.started && state.phase !== "finished" && player.color === state.turn);
        const avatar = node("img", "", "avatar");
        avatar.src = player.image || game.dataset.avatar;
        avatar.alt = "";
        avatar.addEventListener("error", () => { avatar.src = game.dataset.avatar; }, { once: true });
        const label = node("span", player.name + (player.id === me ? " · вы" : ""), "player-name");
        const status = player.lost ? "Банкрот" : player.prison ? "В тюрьме" : player.color === current?.color && state.started && state.phase !== "finished" ? "Ходит" : "";
        label.title = player.name + (status ? " · " + status : "");
        if (status) label.append(node("small", status, "player-status"));
        const balance = node("span", money.format(player.cash), "player-balance");
        balance.append(node("small", "Активы " + money.format(player.assets)));
        row.append(avatar, label, balance);
        if (canAct && player.id === me) {
            addPlayerAction(row, player, "Банкротство", () => {
                if (window.confirm("Объявить банкротство? Компании вернутся в банк.")) command("bankrupt");
            });
        } else if (canTrade && !player.lost) {
            addPlayerAction(row, player, "Сделка", () => openTrade(viewer, player.color));
        }
        return row;
    }));
}

function addPlayerAction(row, player, label, handle) {
    const details = node("details", "", "player-menu");
    details.setAttribute("name", "player-actions");
    const trigger = node("summary");
    trigger.setAttribute("aria-label", "Действия · " + player.name);
    const popup = node("div", "", "player-popup");
    const button = control(label, () => {
        details.open = false;
        handle();
    });
    button.classList.toggle("player-danger", player.id === me);
    popup.append(button);
    details.append(trigger, popup);
    row.append(details);
    row.addEventListener("pointerenter", event => {
        if (event.pointerType === "mouse") details.open = true;
    });
    row.addEventListener("pointerleave", event => {
        if (event.pointerType === "mouse" && !details.querySelector(":focus-visible")) details.open = false;
    });
}

function casino(container, myTurn) {
    const choices = node("fieldset", "", "choices");
    choices.append(node("legend", "Выберите от одного до трёх чисел. Взнос 1 000."));
    for (let value = 1; value <= 6; value++) {
        const label = node("label");
        const input = node("input");
        input.type = "checkbox";
        input.value = value;
        label.append(input, String(value));
        choices.append(label);
    }
    const button = control("Сыграть", () => command("casino", { picks: picks() }), { disabled: true });
    const picks = () => [...choices.querySelectorAll("input:checked")].map(input => Number(input.value));
    choices.addEventListener("change", event => {
        if (picks().length > 3) event.target.checked = false;
        const count = picks().length;
        button.textContent = count ? "Выплата " + money.format(6000 / count) : "Сыграть";
        button.toggleAttribute("data-command", count > 0 && myTurn.cash >= 1000);
        button.disabled = !button.hasAttribute("data-command") || !connected || sending || rolling || moving;
    });
    container.append(choices, button, action("Пропустить", "casino", { picks: [] }, { secondary: true }));
}

function renderActions(player, current) {
    area.replaceChildren();
    if (!player) return;
    if (!state.started || player.lost || state.phase === "finished") {
        area.append(action("Покинуть комнату", "leave", {}, { secondary: true }));
        return;
    }
    const myTurn = current?.id === me;
    const pending = state.pending;
    if (state.phase === "auction") {
        const bidder = state.players.find(candidate => candidate.color === pending.bidder);
        area.append(node("p", "Аукцион · " + board[pending.cell].title + ". Ставка игрока " + bidder.name + "."));
        if (bidder.id === me) {
            const buttons = node("div", "", "actions");
            buttons.append(
                action("Ставка " + money.format(pending.price), "bid", {}, { disabled: player.cash < pending.price }),
                action("Пас", "pass_bid", {}, { secondary: true }),
            );
            area.append(buttons);
        }
        return;
    }
    if (state.trade && [state.trade.from, state.trade.to].includes(player.color)) {
        const offer = state.trade;
        const sender = state.players.find(candidate => candidate.color === offer.from);
        const recipient = state.players.find(candidate => candidate.color === offer.to);
        area.append(node("p", "Сделка " + sender.name + " → " + recipient.name));
        const buttons = tradeActions(player.color === offer.from);
        buttons.prepend(control("Посмотреть условия", () => openTradeReview(offer, sender, recipient), { secondary: true }));
        area.append(buttons);
    }
    if (!myTurn) return;
    const buttons = node("div", "", "actions");
    if (state.phase === "roll" && !state.trade) {
        const roll = action("Бросить кубики", "roll");
        roll.classList.add("roll-button");
        buttons.append(roll);
        if (player.prison) {
            buttons.append(action("Выйти за 1 000", "bail", {}, { secondary: true, disabled: player.cash < 1000 }));
        }
    } else if (pending?.kind === "purchase") {
        area.append(node("p", board[pending.cell].title));
        buttons.append(
            action("Купить за " + money.format(pending.amount), "buy_company", {}, { disabled: player.cash < pending.amount }),
            action("Аукцион", "start_auction", {}, { secondary: true }),
        );
    } else if (pending?.kind === "casino") {
        casino(buttons, player);
    } else if (pending) {
        const titles = { rent: "Аренда", chance: "Госуслуги", tax: "Налог", taxi: "Такси" };
        area.append(node("p", titles[pending.kind]));
        if (pending.kind === "chance" && pending.event_title) area.append(node("p", pending.event_title));
        const label = (pending.amount < 0 ? "Получить " : "Оплатить ") + money.format(Math.abs(pending.amount));
        buttons.append(action(label, "pay_rent", {}, { disabled: player.cash < pending.amount }));
    }
    area.append(buttons);
}

function propertyRow(list, label, value) {
    const row = node("div");
    row.append(node("dt", label), node("dd", value));
    list.append(row);
}

function showProperty() {
    const info = board[selected];
    const currentCell = state?.cells.find(cell => cell.pos === selected);
    const details = document.querySelector("#property-details");
    text("property-title", info.title);
    details.replaceChildren(node("p", info.category));
    const special = {
        start: "Получите 2 000, когда пройдёте Старт.",
        tax: "Заплатите 2 000 в банк.",
        visit: "Посещение тюрьмы не задерживает игрока.",
        casino: "Взнос 1 000. Можно угадать до трёх граней кубика или отказаться.",
        prison: "Перейдите на клетку тюрьмы и передайте ход.",
        taxi: "Заплатите 1 000 в банк.",
        chance: "Уведомление Госуслуг: штраф, госпошлина, выплата или страховое возмещение. Получите или заплатите 1 000.",
    };
    if (info.kind !== "company") {
        details.append(node("p", special[info.kind]));
        return;
    }
    const owner = state?.players.find(player => player.color === currentCell?.owner);
    const cost = info.cost;
    const build = info.branch_cost;
    const summary = node("dl", "", "property-summary");
    propertyRow(summary, "Цена покупки", money.format(cost));
    propertyRow(summary, "Владелец", owner?.name || "Банк");
    propertyRow(summary, "Аренда", money.format(owner ? currentCell.rent : Math.floor(cost / 10)));
    propertyRow(summary, "Филиалы", String(currentCell?.stars || 0));
    propertyRow(summary, "Постройка / продажа филиала", money.format(build) + " / " + money.format(build / 2));
    propertyRow(summary, "Залог / выкуп", money.format(Math.floor(cost / 2)) + " / " + money.format(Math.floor(cost * .6)));
    if (currentCell?.monopoly) propertyRow(summary, "Группа", "Собрана");
    if (currentCell?.pawn) propertyRow(summary, "До истечения залога", currentCell.pawn + " кр.");
    details.append(summary);
    if (owner?.id !== me || owner.color !== state.turn || !state.started || ["auction", "finished"].includes(state.phase)) return;
    const group = state.cells.filter(cell => board[cell.pos].group === info.group);
    const highest = Math.max(...group.map(cell => cell.stars));
    const lowest = Math.min(...group.map(cell => cell.stars));
    const buttons = node("div", "", "actions");
    const data = { cell: selected };
    buttons.append(
        action("Строить", "build", data, { disabled: !owner.build || !currentCell.monopoly || currentCell.stars >= 5 ||
            currentCell.stars !== lowest || group.some(cell => cell.pawn) || owner.cash < build }),
        action("Продать филиал", "sell", data, { disabled: !currentCell.stars || currentCell.stars !== highest }),
        action("Заложить", "pawn", data, { disabled: currentCell.pawn || highest > 0 }),
        action("Выкупить", "unpawn", data, { disabled: !currentCell.pawn || owner.cash < Math.floor(cost * .6) }),
    );
    details.append(buttons);
    syncControls();
}

function tradeActions(isSender, close = false) {
    const buttons = node("div", "", "actions");
    const add = (label, name, secondary) => buttons.append(control(label, async () => {
        if (await command(name) && close) tradeDialog.close();
    }, { secondary }));
    if (isSender) {
        add("Отменить сделку", "cancel_trade", true);
    } else {
        add("Принять", "accept_trade");
        add("Отклонить", "reject_trade", true);
    }
    return buttons;
}

function assetImage(pos) {
    const image = node("img");
    image.src = tiles[pos].querySelector("img").src;
    image.alt = "";
    return image;
}

function tradeSide(side, player, caption, terms) {
    const field = node("fieldset", "", "trade-side");
    field.dataset.side = side;
    field.append(node("legend", caption));

    const header = node("div", "", "trade-person");
    header.style.setProperty("--pawn", colors[player.color]);
    const avatar = node("img");
    avatar.src = player.image || game.dataset.avatar;
    avatar.alt = "";
    avatar.addEventListener("error", () => { avatar.src = game.dataset.avatar; }, { once: true });
    header.append(avatar, node("strong", player.name));

    const cashLabel = node("label", "", "trade-cash");
    const cashIcon = node("img");
    cashIcon.src = game.dataset.cashIcon;
    cashIcon.alt = "";
    const cash = terms ? node("span", money.format(terms.cash) + " ₽") : node("input");
    if (!terms) Object.assign(cash, {
        type: "number", name: side + "_cash", min: 0, max: player.cash, value: 0, required: true,
        inputMode: "numeric",
    });
    if (!terms) cash.setAttribute("aria-label", caption + " · деньги");
    cashLabel.append(cashIcon, cash);

    const cards = node("ul", "", "trade-assets");
    const total = node("output", "", "trade-total");
    total.setAttribute("aria-label", "Общая стоимость · " + player.name);
    field.append(header, cashLabel, cards, total);
    const chosen = new Set(terms?.cells || []);

    function renderAssets() {
        const list = [...chosen].map(pos => {
            const info = board[pos];
            const card = node("li", "", "trade-asset");
            const logo = assetImage(pos);
            const detail = node("span", info.title);
            detail.append(node("small", money.format(info.cost) + " ₽"));
            card.append(logo, detail);
            if (!terms) {
                const input = node("input");
                Object.assign(input, { type: "hidden", name: side + "_cells", value: pos });
                const remove = node("button", "×", "trade-remove");
                remove.type = "button";
                remove.setAttribute("aria-label", "Убрать " + info.title);
                remove.addEventListener("click", () => {
                    toggle(pos);
                    tradeForm.querySelector('.trade-tile[data-pos="' + pos + '"]')?.focus();
                });
                card.append(input, remove);
            }
            return card;
        });
        cards.replaceChildren(...(list.length ? list : [node("li", "Компании не выбраны", "trade-empty")]));
        const sum = [...chosen].reduce((subtotal, pos) => subtotal + board[pos].cost, 0);
        total.textContent = "Всего " + money.format(sum + (terms?.cash ?? (Number(cash.value) || 0))) + " ₽";
    }

    function toggle(pos) {
        if (chosen.has(pos)) chosen.delete(pos);
        else chosen.add(pos);
        renderAssets();
        field.dispatchEvent(new Event("trade-selection", { bubbles: true }));
    }

    if (!terms) cash.addEventListener("input", renderAssets);
    renderAssets();
    return { field, player, chosen, toggle };
}

function tradeBoard(give, take) {
    const map = node("div", "", "trade-board");
    map.setAttribute("aria-label", "Игровое поле для выбора компаний");
    const caption = node("p", "Нажмите на подсвеченное поле, чтобы добавить компанию в сделку.", "trade-board-caption");
    map.append(caption);
    const builtGroups = new Set(state.cells.filter(cell => cell.stars).map(cell => board[cell.pos].group));
    for (const cell of state.cells) {
        const info = board[cell.pos];
        const side = [give, take].find(option => option.player.color === cell.owner);
        const allowed = side && info.kind === "company" && !cell.pawn && !builtGroups.has(info.group);
        const tile = node(allowed ? "button" : "span", "", "trade-tile");
        const [row, column] = coordinates(cell.pos);
        tile.style.gridArea = row + " / " + column;
        tile.append(assetImage(cell.pos));
        if (allowed) {
            tile.type = "button";
            tile.dataset.pos = cell.pos;
            tile.style.setProperty("--pawn", colors[side.player.color]);
            tile.title = info.title;
            tile.setAttribute("aria-label", info.title + " · " + side.player.name);
            tile.setAttribute("aria-pressed", String(side.chosen.has(cell.pos)));
            tile.addEventListener("click", () => side.toggle(cell.pos));
        }
        map.append(tile);
    }
    return map;
}

function openTrade(player, targetColor) {
    tradeDialog.querySelector(".dialog-error")?.remove();
    text("trade-title", "Предложить сделку");
    const target = node("input");
    Object.assign(target, { type: "hidden", name: "target", value: targetColor });
    const recipient = state.players.find(candidate => candidate.color === targetColor);
    const fields = node("div", "", "trade-fields");
    const give = tradeSide("give", player, "Вы отдаёте");
    const take = tradeSide("take", recipient, "Вы получаете");
    fields.append(give.field, tradeBoard(give, take), take.field);
    fields.addEventListener("trade-selection", () => {
        for (const tile of fields.querySelectorAll("button.trade-tile")) {
            const pos = Number(tile.dataset.pos);
            tile.setAttribute("aria-pressed", String(give.chosen.has(pos) || take.chosen.has(pos)));
        }
    });
    const submit = node("button", "Отправить предложение");
    submit.type = "submit";
    tradeForm.replaceChildren(target, fields, submit);
    syncControls();
    tradeDialog.showModal();
}

function openTradeReview(offer, sender, recipient) {
    tradeDialog.querySelector(".dialog-error")?.remove();
    text("trade-title", "Условия сделки");
    const fields = node("div", "", "trade-fields trade-review");
    fields.append(tradeSide("give", sender, "Предлагает", offer.give).field,
        tradeSide("take", recipient, "Запрашивает", offer.take).field);
    tradeForm.replaceChildren(fields, tradeActions(sender.id === me, true));
    syncControls();
    tradeDialog.showModal();
}

tradeForm.addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(tradeForm);
    const offer = { target: Number(data.get("target")) };
    for (const side of ["give", "take"]) {
        offer[side + "_cash"] = Number(data.get(side + "_cash"));
        offer[side + "_cells"] = data.getAll(side + "_cells").map(Number);
    }
    if (await command("deal", offer)) tradeDialog.close();
});

chatForm.addEventListener("submit", async event => {
    event.preventDefault();
    const message = chatField.value.trim();
    if (message && await command("chat", { message }) && chatField.value.trim() === message) chatField.value = "";
});

function scrollChatToBottom() {
    const log = document.querySelector("#message-output");
    log.scrollTop = log.scrollHeight;
    requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
}

chatField.addEventListener("focus", scrollChatToBottom);
window.visualViewport?.addEventListener("resize", scrollChatToBottom);

function renderChat(snapshot) {
    const log = document.querySelector("#message-output");
    log.replaceChildren(...snapshot.log.map(message => {
        const line = node("div");
        const author = snapshot.players.find(player =>
            message.startsWith(player.name + " ") || message.startsWith(player.name + ": "));
        if (!author) {
            line.textContent = message;
        } else {
            const name = node("span", author.name + " ");
            name.style.color = colors[author.color];
            const offset = message.startsWith(author.name + ": ") ? 2 : 1;
            line.append(name, message.slice(author.name.length + offset));
        }
        return line;
    }));
    scrollChatToBottom();
}

function update(snapshot) {
    if (state && snapshot.version <= state.version) return;
    const newRoll = snapshot.roll_id && (state ? snapshot.roll_id !== state.roll_id : Math.abs(Date.now() / 1000 - snapshot.roll_at) < 5);
    if (newRoll) {
        movementAnimation?.cancel();
        pawnLayer.querySelector(".pawn-moving")?.classList.remove("pawn-moving");
        moving = false;
        positions.clear();
        if (snapshot.roll_path?.length) positions.set(snapshot.roll_player, snapshot.roll_path[0]);
    }
    if (JSON.stringify(state?.log) !== JSON.stringify(snapshot.log)) renderChat(snapshot);
    state = snapshot;
    const { version, log: messages, ...gameState } = state;
    const key = JSON.stringify(gameState);
    if (key === renderKey) return;
    renderKey = key;
    const player = state.players.find(candidate => candidate.id === me);
    const current = state.players.find(candidate => candidate.color === state.turn);
    if (state.winner) text("turn", "Победитель · " + state.winner);
    else if (!state.started) text("turn", "Ожидаем игроков · " + state.players.length + " / " + state.capacity);
    else text("turn", "Круг " + state.round + " · " + (current?.id === me ? "ваш ход" : current?.name || ""));
    renderBoard();
    renderPlayers(player, current);
    renderActions(player, current);
    if (property.open) showProperty();
    if (newRoll) animateRoll(state.dice);
    syncControls();
}

syncControls();
connect();
