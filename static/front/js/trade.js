import { applyHighlights } from "./board.js";
import { command, syncControls } from "./network.js";
import {
    assetImage,
    board,
    closeCenterPanel,
    colors,
    control,
    ctx,
    dom,
    game,
    me,
    money,
    node,
    openCenterPanel,
} from "./state.js";

export function tradeActions(isSender, close = false) {
    const buttons = node("div", "", "actions");
    const add = (label, name, secondary) => buttons.append(control(label, async () => {
        if (await command(name) && close) closeCenterPanel();
    }, { secondary }));
    if (isSender) {
        add("Отменить сделку", "cancel_trade", true);
    } else {
        add("Принять", "accept_trade");
        add("Отклонить", "reject_trade", true);
    }
    return buttons;
}

const TRADE_CARD_LABELS = [
    ["rent_immunity", "🛡 Каникулы"],
    ["subsidy_branch", "🏗 Субсидия"],
    ["cheap_unpawn", "🔓 Выкуп 30%"],
    ["inspection", "🕵️ Проверка"],
];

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
    if (!terms) {
        Object.assign(cash, {
            type: "number", name: side + "_cash", min: 0, max: player.cash, value: 0, required: true,
            inputMode: "numeric",
        });
        cash.setAttribute("aria-label", caption + " · деньги");
    }
    cashLabel.append(cashIcon, cash);

    const cards = node("ul", "", "trade-assets");
    const total = node("output", "", "trade-total");
    total.setAttribute("aria-label", "Общая стоимость · " + player.name);
    const elements = [header, cashLabel];

    const cardRows = [];
    const jailQty = terms ? (terms.jail_cards || 0) : (player.jail_cards || 0);
    if (jailQty > 0) {
        const row = node("label", "", "trade-card-row");
        row.append(node("span", "🗝 УДО"));
        if (terms) {
            row.append(node("strong", "×" + jailQty));
        } else {
            const input = node("input");
            Object.assign(input, {
                type: "number", name: side + "_jail_cards", min: 0, max: jailQty, value: 0, inputMode: "numeric",
            });
            row.append(input);
        }
        cardRows.push(row);
    }
    const ownedMap = player.cards || {};
    const termCards = terms?.cards || {};
    for (const [key, labelText] of TRADE_CARD_LABELS) {
        const qty = terms ? (termCards[key] || 0) : (ownedMap[key] || 0);
        if (qty <= 0) continue;
        const row = node("label", "", "trade-card-row");
        row.append(node("span", labelText));
        if (terms) {
            row.append(node("strong", "×" + qty));
        } else {
            const input = node("input");
            Object.assign(input, {
                type: "number", name: side + "_card_" + key, min: 0, max: qty, value: 0, inputMode: "numeric",
            });
            row.append(input);
        }
        cardRows.push(row);
    }
    if (cardRows.length) {
        const cardsBox = node("div", "", "trade-cards");
        cardsBox.append(...cardRows);
        elements.push(cardsBox);
    }

    elements.push(cards, total);
    field.append(...elements);
    const chosen = new Set(terms?.cells || []);

    function countCards() {
        if (terms) {
            const inv = Object.values(terms.cards || {}).reduce((s, n) => s + (Number(n) || 0), 0);
            return (terms.jail_cards || 0) + inv;
        }
        return [...field.querySelectorAll(".trade-card-row input")].reduce((s, inp) => s + (Number(inp.value) || 0), 0);
    }

    function renderAssets() {
        const list = [...chosen].map(pos => {
            const info = board[pos];
            const cellState = ctx.state.cells.find(entry => entry.pos === pos);
            const card = node("li", "", "trade-asset");
            const detail = node("span", info.title + (cellState?.pawn ? " (залог)" : ""));
            detail.append(node("small", money.format(cellState?.cost ?? info.cost) + " ₽"));
            card.append(assetImage(pos), detail);
            if (!terms) {
                const input = node("input");
                Object.assign(input, { type: "hidden", name: side + "_cells", value: pos });
                const remove = node("button", "×", "trade-remove");
                remove.type = "button";
                remove.setAttribute("aria-label", "Убрать " + info.title);
                remove.addEventListener("click", () => toggle(pos));
                card.append(input, remove);
            }
            return card;
        });
        cards.replaceChildren(...(list.length ? list : [node("li", "Нажимайте на клетки поля", "trade-empty")]));
        const sum = [...chosen].reduce((subtotal, pos) => subtotal + board[pos].cost, 0);
        const cardTotal = countCards();
        total.textContent = "Всего " + money.format(sum + (terms?.cash ?? (Number(cash.value) || 0))) + " ₽"
            + (cardTotal > 0 ? ` · +${cardTotal} карт.` : "");
    }

    function toggle(pos) {
        if (chosen.has(pos)) chosen.delete(pos);
        else chosen.add(pos);
        renderAssets();
        field.dispatchEvent(new Event("trade-selection", { bubbles: true }));
    }

    if (!terms) {
        cash.addEventListener("input", renderAssets);
        for (const inp of field.querySelectorAll(".trade-card-row input")) {
            inp.addEventListener("input", renderAssets);
        }
    }
    renderAssets();
    return { field, player, chosen, toggle };
}

function syncTradeHighlights(giveCells, takeCells, giveColor, takeColor) {
    ctx.tradeHighlightMap.clear();
    for (const pos of giveCells) ctx.tradeHighlightMap.set(pos, { side: "give", color: giveColor });
    for (const pos of takeCells) ctx.tradeHighlightMap.set(pos, { side: "take", color: takeColor });
    applyHighlights();
}

export function openTrade(player, targetColor) {
    openCenterPanel("trade", "Предложить сделку");
    const recipient = ctx.state.players.find(candidate => candidate.color === targetColor);
    const giveColor = colors[player.color];
    const takeColor = colors[recipient.color];
    const form = node("form", "", "trade-form");
    const target = node("input");
    Object.assign(target, { type: "hidden", name: "target", value: targetColor });

    const fields = node("div", "", "trade-fields trade-review");
    const give = tradeSide("give", player, "Вы отдаёте");
    const take = tradeSide("take", recipient, "Вы получаете");
    fields.append(give.field, take.field);

    const builtGroups = new Set(ctx.state.cells.filter(cell => cell.stars).map(cell => board[cell.pos].group));
    const sideForPos = pos => {
        const info = board[pos];
        if (info.kind !== "company" || builtGroups.has(info.group)) return null;
        const cell = ctx.state.cells.find(entry => entry.pos === pos);
        if (!cell) return null;
        if (cell.owner === give.player.color) return "give";
        if (cell.owner === take.player.color) return "take";
        return null;
    };

    ctx.activeTrade = {
        giveColor,
        takeColor,
        sideForPos,
        togglePos(pos) {
            const side = sideForPos(pos);
            if (side === "give") give.toggle(pos);
            else if (side === "take") take.toggle(pos);
        },
    };

    fields.addEventListener("trade-selection", () => syncTradeHighlights(give.chosen, take.chosen, giveColor, takeColor));
    syncTradeHighlights(give.chosen, take.chosen, giveColor, takeColor);

    const hint = node("p", "Нажимайте прямо на подсвеченные клетки поля, чтобы добавить их в сделку.", "helptext");
    const submit = node("button", "Отправить предложение");
    submit.type = "submit";
    form.append(target, hint, fields, submit);
    form.addEventListener("submit", async event => {
        event.preventDefault();
        const data = new FormData(form);
        const offer = { target: Number(data.get("target")) };
        for (const side of ["give", "take"]) {
            offer[side + "_cash"] = Number(data.get(side + "_cash"));
            offer[side + "_cells"] = data.getAll(side + "_cells").map(Number);
            offer[side + "_jail_cards"] = Number(data.get(side + "_jail_cards") || 0);
            const sideCards = {};
            for (const [key] of TRADE_CARD_LABELS) {
                const qty = Number(data.get(side + "_card_" + key) || 0);
                if (qty > 0) sideCards[key] = qty;
            }
            offer[side + "_cards"] = sideCards;
        }
        if (await command("deal", offer)) closeCenterPanel();
    });
    dom.centerPanelBody.replaceChildren(form);
    syncControls();
}

export function openTradeReview(offer, sender, recipient) {
    openCenterPanel("trade-review", "Условия сделки");
    const fields = node("div", "", "trade-fields trade-review");
    fields.append(
        tradeSide("give", sender, "Предлагает", offer.give).field,
        tradeSide("take", recipient, "Запрашивает", offer.take).field,
    );
    syncTradeHighlights(offer.give.cells || [], offer.take.cells || [], colors[sender.color], colors[recipient.color]);
    dom.centerPanelBody.replaceChildren(fields, tradeActions(sender.id === me, true));
    syncControls();
}

export function initTradeForm() {
    // Trade forms are created inline inside #center-panel on openTrade.
}
