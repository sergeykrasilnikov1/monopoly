import { applyHighlights, eligibleCardTargets } from "./board.js";
import { formatLawCode } from "./laws_runtime.js";
import { action, command, syncControls } from "./network.js";
import {
    assetImage,
    board,
    closeCenterPanel,
    control,
    ctx,
    dom,
    getViewer,
    me,
    money,
    node,
    openCenterPanel,
    propertyRow,
} from "./state.js";

export function showProperty() {
    if (ctx.selected == null) return;
    const info = board[ctx.selected];
    const currentCell = ctx.state?.cells.find(cell => cell.pos === ctx.selected);
    openCenterPanel("property", info.title);
    const details = dom.centerPanelBody;
    details.replaceChildren(node("p", info.category, "panel-subtitle"));
    const special = {
        start: "Получите 2 000, когда пройдёте Старт.",
        tax: "Заплатите 2 000 в банк.",
        visit: "Посещение тюрьмы не задерживает игрока.",
        casino: "Взнос 1 000. Можно угадать до трёх граней кубика или отказаться.",
        prison: "Перейдите на клетку тюрьмы и передайте ход.",
        taxi: "Заплатите 1 000 в банк.",
        chance: info.deck === "news"
            ? "Колода «Срочные новости»: глобальные события на круг, перелёт, обмен местами, приватизация, проверки и рискованные сделки."
            : "Колода «Госуслуги»: штрафы, выплаты, прогрессивный налог, УДО, налоговые каникулы, субсидии и льготный выкуп.",
    };
    if (info.kind !== "company") {
        details.append(node("p", special[info.kind]));
        return;
    }
    const viewer = getViewer();
    const owner = ctx.state?.players.find(player => player.color === currentCell?.owner);
    const cost = currentCell?.cost ?? info.cost;
    const build = currentCell?.branch_cost ?? info.branch_cost;
    const isStreet = info.company_type === "street";
    const unpawnCost = currentCell?.unpawn_cost ?? Math.floor(cost * .6);
    const cheapUnpawnCost = Math.floor(cost * .3);
    const summary = node("dl", "", "property-summary");
    propertyRow(summary, "Цена покупки", money.format(cost));
    propertyRow(summary, "Владелец", owner?.name || "Банк");
    if (info.company_type === "oil") {
        propertyRow(summary, "Аренда", owner ? money.format(currentCell.rent) : "250 / 500 / 1 000 / 2 000");
        propertyRow(summary, "Особенность", "Зависит от числа нефтегазовых компаний (без филиалов)");
    } else if (info.company_type === "utility") {
        propertyRow(summary, "Аренда", owner ? "Кубики × " + currentCell.rent : "Кубики × 100 (× 250 за обе)");
        propertyRow(summary, "Особенность", "Зависит от суммы на кубиках (без филиалов)");
    } else {
        propertyRow(summary, "Аренда", money.format(owner ? currentCell.rent : Math.floor(cost / 10)));
        propertyRow(summary, "Филиалы", String(currentCell?.stars || 0));
        propertyRow(summary, "Постройка / продажа", money.format(build) + " / " + money.format(build / 2));
    }
    propertyRow(summary, "Залог / выкуп", money.format(Math.floor(cost / 2)) + " / " + money.format(unpawnCost));
    if (currentCell?.monopoly) propertyRow(summary, "Группа", "Собрана");
    if (currentCell?.pawn) propertyRow(summary, "До истечения залога", currentCell.pawn + " кр.");
    if (currentCell?.inspected) propertyRow(summary, "Проверка", "Закрыта на " + currentCell.inspected + " кр.");
    details.append(summary);

    const myTurn = viewer && viewer.color === ctx.state.turn && ctx.state.started
        && !["auction", "finished", "order"].includes(ctx.state.phase);
    if (!myTurn) return;
    const data = { cell: ctx.selected };
    if (owner && owner.id !== me) {
        if ((viewer.cards?.inspection || 0) > 0 && !currentCell.pawn) {
            const buttons = node("div", "", "actions");
            buttons.append(action("Роспотребнадзор (2 кр.)", "use_inspection", data));
            details.append(buttons);
            syncControls();
        }
        return;
    }
    if (owner?.id !== me) return;
    const group = ctx.state.cells.filter(cell => board[cell.pos].group === info.group);
    const highest = Math.max(...group.map(cell => cell.stars));
    const lowest = Math.min(...group.map(cell => cell.stars));
    const buttons = node("div", "", "actions");
    if (isStreet) {
        buttons.append(
            action("Строить", "build", data, {
                disabled: !owner.build || !currentCell.monopoly || currentCell.stars >= 5
                    || currentCell.stars !== lowest || group.some(cell => cell.pawn) || owner.cash < build,
            }),
            action("Продать филиал", "sell", data, { disabled: !currentCell.stars || currentCell.stars !== highest }),
        );
        if ((owner.cards?.subsidy_branch || 0) > 0) {
            buttons.append(action("Построить по субсидии (0 ₽)", "use_subsidy", data, {
                secondary: true,
                disabled: !currentCell.monopoly || currentCell.stars >= 5
                    || currentCell.stars !== lowest || group.some(cell => cell.pawn),
            }));
        }
    }
    buttons.append(
        action("Заложить", "pawn", data, { disabled: currentCell.pawn || highest > 0 }),
        action("Выкупить", "unpawn", data, { disabled: !currentCell.pawn || owner.cash < unpawnCost }),
    );
    if (currentCell.pawn && (owner.cards?.cheap_unpawn || 0) > 0) {
        buttons.append(action("Льготный выкуп (" + money.format(cheapUnpawnCost) + ")", "use_cheap_unpawn", data, {
            secondary: true,
            disabled: owner.cash < cheapUnpawnCost,
        }));
    }
    details.append(buttons);
    syncControls();
}

export function openProperty() {
    showProperty();
}

function enterTargetMode(mode) {
    ctx.cardTargetMode = mode;
    closeCenterPanel();
    applyHighlights();
}

const DECK_CATALOG = [
    {
        key: "jail_cards",
        source: "player",
        title: "УДО через Госуслуги",
        icon: "🗝",
        accent: "#60a5fa",
        desc: "Бесплатный выход из тюрьмы в свой ход. Можно передавать в сделках.",
        actionLabel: "Выйти из тюрьмы",
        canUse: (p, myTurn) => myTurn && ctx.state.phase === "roll" && p.prison,
        use: () => command("use_jail_card").then(ok => { if (ok) closeCenterPanel(); }),
    },
    {
        key: "rent_immunity",
        source: "cards",
        title: "Налоговые каникулы",
        icon: "🛡",
        accent: "#34d399",
        desc: "Позволяет 1 раз не платить аренду на чужой клетке.",
        actionLabel: "Применить (0 ₽)",
        canUse: (p, myTurn) => myTurn && ctx.state.phase === "resolve" && ctx.state.pending?.kind === "rent",
        use: () => command("use_rent_immunity").then(ok => { if (ok) closeCenterPanel(); }),
    },
    {
        key: "subsidy_branch",
        source: "cards",
        title: "Госсубсидия",
        icon: "🏗",
        accent: "#fbbf24",
        desc: "Бесплатная постройка 1 филиала в собранной монополии (не тратит лимит хода).",
        actionLabel: "Выбрать компанию",
        canUse: (p, myTurn) => myTurn && !["auction", "order", "finished"].includes(ctx.state.phase)
            && eligibleCardTargets("use_subsidy", p).size > 0,
        use: () => enterTargetMode("use_subsidy"),
    },
    {
        key: "cheap_unpawn",
        source: "cards",
        title: "Льготный выкуп",
        icon: "🏷",
        accent: "#a78bfa",
        desc: "Выкуп заложенной компании за 30% стоимости вместо 60%.",
        actionLabel: "Выбрать залог",
        canUse: (p, myTurn) => myTurn && !["auction", "order", "finished"].includes(ctx.state.phase)
            && eligibleCardTargets("use_cheap_unpawn", p).size > 0,
        use: () => enterTargetMode("use_cheap_unpawn"),
    },
    {
        key: "inspection",
        source: "cards",
        title: "Роспотребнадзор",
        icon: "⛔",
        accent: "#f87171",
        desc: "Закрывает чужую незаложенную компанию на 2 круга — аренда не взимается.",
        actionLabel: "Выбрать цель",
        canUse: (p, myTurn) => myTurn && !["auction", "order", "finished"].includes(ctx.state.phase)
            && eligibleCardTargets("use_inspection", p).size > 0,
        use: () => enterTargetMode("use_inspection"),
    },
];

function deckNavigation(label, callback) {
    const button = node("button", label, "secondary deck-navigation");
    button.type = "button";
    button.addEventListener("click", callback);
    return button;
}

function openCardGuide() {
    const decks = JSON.parse(document.getElementById("card-guide-data").textContent);
    const back = deckNavigation("К вашим картам", () => {
        openDeck();
        dom.centerPanelBody.querySelector(".deck-navigation")?.focus();
    });
    openCenterPanel("card-guide", "Все карты");
    dom.centerPanelBody.replaceChildren(back);
    for (const deck of decks) {
        const section = node("section", "", "card-guide");
        const heading = node("h3", "", "card-guide-heading");
        const tile = Object.values(board).find(cell => cell.deck === deck.key);
        if (tile) heading.append(assetImage(tile.position));
        heading.append(node("span", deck.title + " · " + deck.cards.length));
        const list = node("dl");
        for (const card of deck.cards) {
            const entry = node("div");
            const title = node("dt");
            const inventoryCard = DECK_CATALOG.find(item => item.key === card.inventory_key);
            if (inventoryCard) {
                const icon = node("span", inventoryCard.icon, "hand-card-icon");
                icon.setAttribute("aria-hidden", "true");
                title.append(icon);
            }
            title.append(node("span", card.title));
            entry.append(title, node("dd", card.description));
            list.append(entry);
        }
        section.append(heading, list);
        dom.centerPanelBody.append(section);
    }
    back.focus();
}

export function renderDeckContent() {
    if (!ctx.state) return;
    const player = getViewer();
    if (!player) return;
    const myTurn = player.color === ctx.state.turn && ctx.state.started && ctx.state.phase !== "finished";
    const cards = DECK_CATALOG
        .map(spec => ({ ...spec, count: spec.source === "player" ? (player[spec.key] || 0) : (player.cards?.[spec.key] || 0) }))
        .filter(item => item.count > 0);
    const guide = deckNavigation("Все карты", openCardGuide);
    if (!cards.length) {
        dom.centerPanelBody.replaceChildren(
            guide,
            node("p", "У вас пока нет активных карт. Они выпадают на клетках «Госуслуги» и «Срочные новости».", "deck-empty"),
        );
        return;
    }
    const grid = node("div", "", "deck-grid");
    for (const item of cards) {
        const card = node("article", "", "hand-card");
        card.style.setProperty("--card-accent", item.accent);
        const head = node("div", "", "hand-card-head");
        head.append(node("span", item.icon, "hand-card-icon"), node("strong", item.title), node("span", "×" + item.count, "hand-card-count"));
        card.append(head, node("p", item.desc, "hand-card-desc"));
        if (item.canUse(player, myTurn)) {
            card.append(control(item.actionLabel, item.use));
        } else {
            card.append(node("span", myTurn ? "Нет подходящей цели сейчас" : "Доступно в ваш ход", "hand-card-hint"));
        }
        grid.append(card);
    }
    dom.centerPanelBody.replaceChildren(guide, grid);
    syncControls();
}

export function openDeck() {
    openCenterPanel("deck", "Ваши карты");
    renderDeckContent();
}

export function renderLoanContent() {
    if (!ctx.state) return;
    const player = getViewer();
    if (!player) return;
    const myTurn = player.color === ctx.state.turn && ctx.state.started
        && !["auction", "order", "finished"].includes(ctx.state.phase);
    dom.centerPanelBody.replaceChildren();
    if (player.loan) {
        const box = node("div", "", "loan-active");
        const summary = node("dl", "", "property-summary");
        propertyRow(summary, "Сумма кредита", money.format(player.loan.principal) + " ₽");
        propertyRow(summary, "К возврату (+20%)", money.format(player.loan.debt) + " ₽");
        propertyRow(summary, "Осталось кругов", player.loan.rounds > 0 ? String(player.loan.rounds) : "Срок истёк!");
        box.append(summary);
        box.append(control("Погасить " + money.format(player.loan.debt) + " ₽", async () => {
            if (await command("repay_loan")) closeCenterPanel();
        }, { disabled: !myTurn || player.cash < player.loan.debt }));
        if (!myTurn) box.append(node("p", "Погасить кредит можно в свой ход.", "helptext"));
        dom.centerPanelBody.append(box);
        syncControls();
        return;
    }
    const options = ctx.state?.loan_options || [1000, 2000, 3000, 5000].map(a => ({ amount: a, debt: Math.floor(a * 1.2) }));
    dom.centerPanelBody.append(node("p", "Срок возврата — 5 кругов. Доступен один активный кредит.", "helptext"));
    const grid = node("div", "", "loan-grid");
    for (const opt of options) {
        const principal = opt.amount;
        const debt = opt.debt;
        const btn = control("", async () => {
            if (await command("take_loan", { amount: principal })) closeCenterPanel();
        }, { disabled: !myTurn });
        btn.className = "loan-option";
        btn.replaceChildren(node("strong", "+" + money.format(principal) + " ₽"), node("small", "Вернуть " + money.format(debt) + " ₽"));
        grid.append(btn);
    }
    dom.centerPanelBody.append(grid);
    if (!myTurn) dom.centerPanelBody.append(node("p", "Взять кредит можно в свой ход.", "helptext"));
    syncControls();
}

export function openLoan() {
    openCenterPanel("loan", "Кредит в банке");
    renderLoanContent();
}

export function renderLawsContent() {
    if (!ctx.state) return;
    const player = getViewer();
    if (!player) return;
    const myTurn = player.color === ctx.state.turn && ctx.state.started && ctx.state.phase === "roll" && !ctx.state.trade;
    const cost = ctx.state.law_cost || 2000;
    const lastRound = ctx.state.law_cooldowns?.[String(player.color)];
    const cooldownLeft = lastRound != null ? Math.max(0, 3 - (ctx.state.round - lastRound)) : 0;
    const elements = [];

    const toolbar = node("div", "", "law-toolbar");
    const meta = node("div", "", "law-meta");
    meta.append(
        node("span", `${money.format(cost)} ₽`, "law-pill"),
        node("span", `Вето: ${player.veto_tokens ?? 1}`, "law-pill"),
    );
    if (cooldownLeft > 0) meta.append(node("span", `КД: ${cooldownLeft} кр.`, "law-pill law-pill-warn"));

    const rulesBox = node("ul", "", "law-rules");
    rulesBox.hidden = true;
    for (const item of [
        "Можно менять логику игры (бэкенд) и внешний вид/эффекты (фронт).",
        "Закон действует на всех по общему правилу (2–4 круга, до 3 законов сразу).",
        `Вносится в свой ход до броска кубиков (${money.format(cost)} ₽, КД 3 круга).`,
        "Игроки голосуют За / Против; у каждого есть 1 жетон ВЕТО на партию.",
        "Слишком сложные идеи (> 3 мин.) отклоняются без списания денег.",
    ]) {
        rulesBox.append(node("li", item));
    }
    const rulesBtn = node("button", "? Правила", "secondary law-rules-btn");
    rulesBtn.type = "button";
    rulesBtn.addEventListener("click", () => {
        rulesBox.hidden = !rulesBox.hidden;
        rulesBtn.setAttribute("aria-expanded", String(!rulesBox.hidden));
    });
    rulesBtn.setAttribute("aria-expanded", "false");
    toolbar.append(meta, rulesBtn);
    elements.push(toolbar, rulesBox);

    const form = node("form", "", "law-form");
    const textarea = node("textarea", "", "law-input");
    textarea.name = "prompt";
    textarea.rows = 2;
    textarea.maxLength = 480;
    textarea.required = true;
    textarea.placeholder = "Опишите закон (правило, визуал или эффект)…";

    let submitLabel = `Внести закон · ${money.format(cost)} ₽`;
    if (cooldownLeft > 0) submitLabel = `Перезарядка · ${cooldownLeft} кр.`;
    else if (!myTurn) submitLabel = "Доступно в ваш ход";
    else if (player.cash < cost) submitLabel = `Нужно ${money.format(cost)} ₽`;

    const submit = node("button", submitLabel);
    submit.type = "submit";
    const blocked = !myTurn || player.cash < cost || cooldownLeft > 0;
    submit.dataset.blocked = blocked ? "1" : "";
    submit.disabled = blocked || !ctx.connected || ctx.sending;
    if (!blocked) submit.dataset.command = "";
    form.append(textarea, submit);

    form.addEventListener("submit", async event => {
        event.preventDefault();
        const promptText = textarea.value.trim();
        if (promptText.length < 4 || ctx.sending) return;
        ctx.sending = true;
        submit.disabled = true;
        submit.textContent = "ИИ формулирует закон…";
        syncControls();
        try {
            const csrf = decodeURIComponent(document.cookie.match(/(?:^|; )csrftoken=([^;]+)/)?.[1] || "");
            const response = await fetch(document.querySelector(".game").dataset.proposeLaw, {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-CSRFToken": csrf },
                body: JSON.stringify({ prompt: promptText, revision: ctx.state.revision }),
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || "Ошибка генерации закона.");
            closeCenterPanel();
        } catch (err) {
            dom.errorBox.textContent = err.message;
            dom.errorBox.hidden = false;
            submit.textContent = submitLabel;
        } finally {
            ctx.sending = false;
            syncControls();
        }
    });
    elements.push(form);

    const laws = ctx.state.laws || [];
    if (laws.length) {
        const list = node("div", "", "law-list");
        for (const law of laws) {
            const card = node("article", "", "law-card");
            const head = node("div", "", "hand-card-head");
            head.append(node("strong", "⚖️ " + law.title), node("span", law.rounds + " кр.", "hand-card-count"));
            const details = node("details", "", "law-code-details");
            details.append(node("summary", "Код"));
            const pre = node("pre", "", "law-code");
            pre.append(node("code", formatLawCode(law)));
            details.append(pre);
            card.append(head, node("p", law.summary, "hand-card-desc"));
            if (law.drawback) {
                card.append(node("p", "Обезьянья лапа: " + law.drawback, "law-drawback"));
            }
            card.append(details);
            list.append(card);
        }
        elements.push(list);
    }

    dom.centerPanelBody.replaceChildren(...elements);
    syncControls();
}

export function openLaws() {
    openCenterPanel("laws", "ИИ-законы");
    renderLawsContent();
}
