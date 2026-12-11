import { formatLawCode } from "./laws_runtime.js";
import { openDeck, openLaws, openLoan } from "./modals.js";
import { action, command } from "./network.js";
import { board, colors, control, ctx, dom, game, me, money, node } from "./state.js";
import { openTrade, openTradeReview, tradeActions } from "./trade.js";

let countdownInterval;
let eventBannerTimer;

function addPlayerActions(row, player, items) {
    const details = node("details", "", "player-menu");
    details.setAttribute("name", "player-actions");
    const trigger = node("summary");
    trigger.setAttribute("aria-label", "Действия · " + player.name);
    const popup = node("div", "", "player-popup");
    for (const item of items) {
        const button = node("button", "", item.danger ? "player-menu-item player-danger" : "player-menu-item");
        button.type = "button";
        button.append(node("span", item.icon || "", "menu-icon"), node("span", item.label));
        button.addEventListener("click", () => {
            details.open = false;
            item.handle();
        });
        popup.append(button);
    }
    details.append(trigger, popup);
    row.append(details);
    row.addEventListener("pointerenter", event => {
        if (event.pointerType === "mouse") details.open = true;
    });
    row.addEventListener("pointerleave", event => {
        if (event.pointerType === "mouse" && !details.querySelector(":focus-visible")) details.open = false;
    });
}

export function renderPlayers(viewer, current) {
    const canAct = viewer && !viewer.lost && viewer.id === current?.id &&
        ctx.state.started && !["finished", "auction", "order"].includes(ctx.state.phase);
    const canTrade = canAct && ctx.state.phase === "roll" && !ctx.state.trade && ctx.state.offers < 3;
    dom.playersList.replaceChildren(...ctx.state.players.map(player => {
        const row = node("li", "", "player");
        row.dataset.color = String(player.color);
        row.dataset.userId = String(player.id);
        row.dataset.self = String(player.id === me);
        row.style.setProperty("--pawn", colors[player.color]);
        row.toggleAttribute("data-current", ctx.state.started && ctx.state.phase !== "finished" && player.color === ctx.state.turn);
        const avatar = node("img", "", "avatar");
        avatar.src = player.image || game.dataset.avatar;
        avatar.alt = "";
        avatar.addEventListener("error", () => { avatar.src = game.dataset.avatar; }, { once: true });
        const label = node("span", player.name + (player.id === me ? " · вы" : ""), "player-name");
        const statusParts = [];
        if (player.lost) statusParts.push("Банкрот");
        else if (player.prison) statusParts.push("В тюрьме");
        else if (player.color === current?.color && ctx.state.started && ctx.state.phase !== "finished") {
            statusParts.push(ctx.state.phase === "order" ? "Жребий" : "Ходит");
        }
        if (!player.lost && player.frozen) statusParts.push("ФССП");
        if (!player.lost && player.loan) statusParts.push("Долг " + money.format(player.loan.debt));
        const c = player.cards || {};
        const cardDetails = [];
        if (player.jail_cards) cardDetails.push("УДО ×" + player.jail_cards);
        if (c.rent_immunity) cardDetails.push("Каникулы ×" + c.rent_immunity);
        if (c.subsidy_branch) cardDetails.push("Субсидия ×" + c.subsidy_branch);
        if (c.cheap_unpawn) cardDetails.push("Выкуп 30% ×" + c.cheap_unpawn);
        if (c.inspection) cardDetails.push("Проверка ×" + c.inspection);
        const totalCards = (player.jail_cards || 0) + (c.rent_immunity || 0) + (c.subsidy_branch || 0) + (c.cheap_unpawn || 0) + (c.inspection || 0);
        if (!player.lost && totalCards) statusParts.push("🃏" + totalCards);
        const status = statusParts.join(" · ");
        label.title = player.name + (status ? " · " + status : "") + (cardDetails.length ? " (" + cardDetails.join(", ") + ")" : "");
        if (status) label.append(node("small", status, "player-status"));
        const balance = node("span", money.format(player.cash), "player-balance");
        balance.append(node("small", "Активы " + money.format(player.assets)));
        const info = node("div", "", "player-info");
        info.append(label, balance);
        row.append(avatar, info);
        if (player.id === me && ctx.state.started && !player.lost && ctx.state.phase !== "finished") {
            const items = [
                { label: totalCards ? "Колода · " + totalCards : "Колода", icon: "🃏", handle: openDeck },
                { label: player.loan ? "Кредит (" + player.loan.rounds + " кр.)" : "Кредит", icon: "💳", handle: openLoan },
            ];
            if (ctx.state.ai_laws_enabled) {
                const lawsCount = (ctx.state.laws || []).length;
                items.push({ label: lawsCount ? "Законы · " + lawsCount : "Законы (ИИ)", icon: "⚖️", handle: openLaws });
            }
            if (canAct) {
                const toCreditor = ctx.state.phase === "resolve" && ctx.state.pending?.kind === "rent";
                items.push({
                    label: "Банкротство",
                    icon: "✕",
                    danger: true,
                    handle: () => {
                        const msg = toCreditor
                            ? "Объявить банкротство? Все активы и деньги перейдут кредитору."
                            : "Объявить банкротство? Компании вернутся в банк.";
                        if (window.confirm(msg)) command("bankrupt");
                    },
                });
            }
            addPlayerActions(row, player, items);
        } else if (canTrade && !player.lost) {
            addPlayerActions(row, player, [{ label: "Сделка", icon: "⇄", handle: () => openTrade(viewer, player.color) }]);
        }
        return row;
    }));
}

function casino(container, myTurn) {
    const bet = ctx.state?.casino_bet ?? 1000;
    const payouts = ctx.state?.casino_payouts || {};
    const choices = node("fieldset", "", "choices");
    choices.append(node("legend", "Выберите от одного до трёх чисел. Взнос " + money.format(bet) + "."));
    for (let value = 1; value <= 6; value++) {
        const label = node("label");
        const input = node("input");
        input.type = "checkbox";
        input.value = value;
        label.append(input, String(value));
        choices.append(label);
    }
    const picks = () => [...choices.querySelectorAll("input:checked")].map(input => Number(input.value));
    const button = control("Сыграть", () => command("casino", { picks: picks() }), { disabled: true });
    choices.addEventListener("change", event => {
        if (picks().length > 3) event.target.checked = false;
        const count = picks().length;
        const payout = payouts[String(count)] ?? Math.floor(6000 / Math.max(1, count));
        button.textContent = count ? "Выплата " + money.format(payout) : "Сыграть";
        button.toggleAttribute("data-command", count > 0 && myTurn.cash >= bet);
        button.disabled = !button.hasAttribute("data-command") || !ctx.connected || ctx.sending || ctx.rolling || ctx.moving;
    });
    container.append(choices, button, action("Пропустить", "casino", { picks: [] }, { secondary: true }));
}

async function startRematch() {
    const csrf = decodeURIComponent(document.cookie.match(/(?:^|; )csrftoken=([^;]+)/)?.[1] || "");
    const response = await fetch(game.dataset.rematch, {
        method: "POST",
        headers: { "X-CSRFToken": csrf },
    });
    const payload = await response.json();
    if (response.ok && payload.url) {
        location.assign(payload.url);
    } else if (payload.error) {
        dom.errorBox.textContent = payload.error;
        dom.errorBox.hidden = false;
    }
}

export function renderActions(player, current) {
    dom.area.replaceChildren();
    if (!player) return;
    if (!ctx.state.started || player.lost || ctx.state.phase === "finished") {
        const buttons = node("div", "", "actions");
        if (!ctx.state.started && ctx.state.creator_id === me && ctx.state.players.length < ctx.state.capacity) {
            buttons.append(action("🤖 Добавить бота", "add_bot"));
        }
        if (ctx.state.phase === "finished") {
            buttons.append(control("Реванш", startRematch));
        }
        buttons.append(action("Покинуть комнату", "leave", {}, { secondary: true }));
        dom.area.append(buttons);
        return;
    }
    const myTurn = current?.id === me;
    if (ctx.state.phase === "order") {
        const rolls = ctx.state.order?.rolls || {};
        const rolled = Object.entries(rolls).map(([color, val]) => {
            const p = ctx.state.players.find(candidate => candidate.color === Number(color));
            return (p?.name || "") + ": " + val;
        });
        dom.area.append(node("p", "Бросок кубика на право первого хода" + (rolled.length ? " (" + rolled.join(", ") + ")" : "")));
        if (myTurn) {
            const buttons = node("div", "", "actions");
            const roll = action("Бросить кубик", "roll");
            roll.classList.add("roll-button");
            buttons.append(roll);
            dom.area.append(buttons);
        }
        return;
    }
    const pending = ctx.state.pending;
    if (ctx.state.phase === "auction") {
        const bidder = ctx.state.players.find(candidate => candidate.color === pending.bidder);
        dom.area.append(node("p", "Аукцион · " + board[pending.cell].title + ". Ставка игрока " + bidder.name + "."));
        if (bidder.id === me) {
            const buttons = node("div", "", "actions");
            buttons.append(
                action("Ставка " + money.format(pending.price), "bid", {}, { disabled: player.cash < pending.price }),
                action("Пас", "pass_bid", {}, { secondary: true }),
            );
            dom.area.append(buttons);
        }
        return;
    }
    if (pending?.kind === "law_implementing") {
        const law = pending.law;
        const box = node("div", "", "law-vote-box");
        box.append(
            node("strong", `⚖️ Закон «${law.title}» одобрен`),
            node("p", law.summary, "hand-card-desc"),
            node("div", "🤖 ИИ начал работу: пишет и проверяет код закона…", "law-impl-status"),
        );
        dom.area.append(box);
        return;
    }
    if (pending?.kind === "law_vote") {
        const law = pending.law;
        const votes = pending.votes || {};
        const yes = Object.values(votes).filter(v => v === "yes").length;
        const no = Object.values(votes).filter(v => v === "no").length;
        const box = node("div", "", "law-vote-box");
        box.append(
            node("strong", `⚖️ Голосование: «${law.title}» (${law.rounds} кр.)`),
            node("p", law.summary, "hand-card-desc"),
        );
        if (law.drawback) {
            box.append(node("p", "Обезьянья лапа: " + law.drawback, "law-drawback"));
        }
        box.append(node("small", `Голоса: За ${yes} · Против ${no}`));
        const codeText = formatLawCode(law);
        if (codeText) {
            const details = node("details", "", "law-code-details");
            details.append(node("summary", "Показать патч кода игры"));
            const pre = node("pre", "", "law-code");
            pre.append(node("code", codeText));
            details.append(pre);
            box.append(details);
        }
        dom.area.append(box);
        if (!votes[String(player.color)]) {
            const buttons = node("div", "", "actions");
            buttons.append(
                action("За", "vote_law", { vote: "yes" }),
                action("Против", "vote_law", { vote: "no" }, { secondary: true }),
            );
            if ((player.veto_tokens ?? 0) > 0) {
                buttons.append(action(`ВЕТО (${player.veto_tokens})`, "vote_law", { vote: "veto" }, { secondary: true }));
            }
            dom.area.append(buttons);
        } else {
            dom.area.append(node("p", "Вы проголосовали. Ожидаем остальных игроков…", "helptext"));
        }
        return;
    }
    if (ctx.state.trade && [ctx.state.trade.from, ctx.state.trade.to].includes(player.color)) {
        const offer = ctx.state.trade;
        const sender = ctx.state.players.find(candidate => candidate.color === offer.from);
        const recipient = ctx.state.players.find(candidate => candidate.color === offer.to);
        dom.area.append(node("p", "Сделка " + sender.name + " → " + recipient.name));
        const buttons = tradeActions(player.color === offer.from);
        buttons.prepend(control("Посмотреть условия", () => openTradeReview(offer, sender, recipient), { secondary: true }));
        dom.area.append(buttons);
    }
    if (!myTurn) {
        appendQuickBar(player);
        return;
    }
    const buttons = node("div", "", "actions");
    if (ctx.state.phase === "roll" && !ctx.state.trade) {
        const roll = action("Бросить кубики", "roll");
        roll.classList.add("roll-button");
        buttons.append(roll);
        if (player.prison) {
            const bailCost = ctx.state?.bail_cost ?? 1000;
            if (player.jail_cards > 0) buttons.append(action("Использовать УДО", "use_jail_card", {}, { secondary: true }));
            buttons.append(action("Выйти за " + money.format(bailCost), "bail", {}, { secondary: true, disabled: player.cash < bailCost }));
        }
    } else if (pending?.kind === "purchase") {
        dom.area.append(node("p", board[pending.cell].title));
        buttons.append(
            action("Купить за " + money.format(pending.amount), "buy_company", {}, { disabled: player.cash < pending.amount }),
            action("Аукцион", "start_auction", {}, { secondary: true }),
        );
    } else if (pending?.kind === "casino") {
        casino(buttons, player);
    } else if (pending?.kind === "risk_choice") {
        dom.area.append(node("p", pending.event_title || "Рискованная сделка"));
        buttons.append(
            action("Заплатить " + money.format(pending.safe_cost), "risk_choice", { choice: "safe" }, { disabled: player.cash < pending.safe_cost }),
            action("Рискнуть (кубик ±" + money.format(pending.risk_amount) + ")", "risk_choice", { choice: "risk" }, { secondary: true }),
        );
    } else if (pending?.kind === "flight_choice") {
        dom.area.append(node("p", "Авиабилет · нажмите на любую клетку поля для перелёта."));
    } else if (pending?.kind === "swap_choice") {
        dom.area.append(node("p", "Обмен местами · выберите соперника:"));
        for (const color of pending.targets || []) {
            const target = ctx.state.players.find(candidate => candidate.color === color);
            if (target) buttons.append(action("Поменяться с " + target.name, "choose_swap", { target: color }));
        }
    } else if (pending) {
        const titles = {
            rent: "Аренда",
            chance: pending.deck === "news" ? "Срочные новости" : "Госуслуги",
            tax: "Налог",
            taxi: "Такси",
            prison_fine: "Штраф за выход из тюрьмы",
            loan_repay: "Погашение банковского кредита",
        };
        if (pending.kind in titles) {
            dom.area.append(node("p", titles[pending.kind]));
            if (pending.kind === "chance" && pending.event_title) dom.area.append(node("p", pending.event_title));
            if (typeof pending.amount === "number") {
                const label = (pending.amount < 0 ? "Получить " : "Оплатить ") + money.format(Math.abs(pending.amount));
                buttons.append(action(label, "pay_rent", {}, { disabled: player.cash < pending.amount }));
            }
            if (pending.kind === "rent" && (player.cards?.rent_immunity || 0) > 0) {
                buttons.append(action("Налоговые каникулы (0 ₽)", "use_rent_immunity", {}, { secondary: true }));
            }
        } else {
            dom.area.append(node("p", pending.title || pending.event_title || "Действие закона"));
        }
    }
    dom.area.append(buttons);
    appendQuickBar(player);
}

function appendQuickBar(player) {
    if (!player || player.lost || !ctx.state.started || ctx.state.phase === "finished") return;
    const c = player.cards || {};
    const totalCards = (player.jail_cards || 0)
        + (c.rent_immunity || 0) + (c.subsidy_branch || 0) + (c.cheap_unpawn || 0) + (c.inspection || 0);
    const bar = node("div", "", "quick-bar");
    bar.append(
        control(totalCards ? `🃏 Колода · ${totalCards}` : "🃏 Колода", openDeck, { secondary: true }),
        control(player.loan ? `💳 Кредит (${player.loan.rounds} кр.)` : "💳 Кредит", openLoan, { secondary: true }),
    );
    if (ctx.state.ai_laws_enabled) {
        const lawsCount = (ctx.state.laws || []).length;
        bar.append(control(lawsCount ? `⚖️ ИИ-законы · ${lawsCount}` : "⚖️ ИИ-законы", openLaws, { secondary: true }));
    }
    dom.area.append(bar);
}

function formatCountdown(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return mins ? mins + ":" + String(secs).padStart(2, "0") : secs + "с";
}

export function renderTimer() {
    if (!dom.turnTimer) return;
    const active = ctx.state && ctx.state.started && ctx.state.phase !== "finished" && ctx.state.turn_deadline;
    if (!active) {
        dom.turnTimer.hidden = true;
        dom.turnTimer.classList.remove("urgent");
        clearInterval(countdownInterval);
        countdownInterval = null;
        return;
    }
    const tick = () => {
        if (!ctx.state || !ctx.state.turn_deadline || ctx.state.phase === "finished") {
            dom.turnTimer.hidden = true;
            clearInterval(countdownInterval);
            countdownInterval = null;
            return;
        }
        const now = Date.now() / 1000 + ctx.clockOffset;
        const remaining = Math.max(0, Math.ceil(ctx.state.turn_deadline - now));
        dom.turnTimer.hidden = false;
        dom.turnTimer.textContent = "⏱ " + formatCountdown(remaining);
        dom.turnTimer.classList.toggle("urgent", remaining <= 10);
    };
    tick();
    if (!countdownInterval) countdownInterval = setInterval(tick, 250);
}

export function renderModifiers() {
    if (!dom.modifiers) return;
    const mods = ctx.state.modifiers || [];
    const laws = ctx.state.laws || [];
    dom.modifiers.hidden = !mods.length && !laws.length;
    const chips = mods.map(mod => node("span", mod.title + " (" + mod.rounds + " кр.)", "modifier-chip"));
    for (const law of laws) {
        const chip = node("button", "⚖️ " + law.title + " (" + law.rounds + " кр.)", "modifier-chip modifier-chip-law");
        chip.type = "button";
        chip.addEventListener("click", openLaws);
        chips.push(chip);
    }
    dom.modifiers.replaceChildren(...chips);
}

export function showEventBanner(ev) {
    if (!dom.eventBanner || !ev) return;
    if (ctx.lastEventId === null) {
        ctx.lastEventId = ev.id;
        return;
    }
    if (ev.id === ctx.lastEventId) return;
    ctx.lastEventId = ev.id;
    clearTimeout(eventBannerTimer);
    dom.eventBanner.dataset.deck = ev.deck || "gosuslugi";
    dom.eventBanner.replaceChildren(
        node("small", (ev.deck_label || "Событие") + " · " + ev.player),
        node("strong", ev.title),
        node("span", ev.text),
    );
    dom.eventBanner.hidden = false;
    eventBannerTimer = setTimeout(() => { dom.eventBanner.hidden = true; }, 5000);
}

function scrollChatToBottom() {
    dom.messageOutput.scrollTop = dom.messageOutput.scrollHeight;
    requestAnimationFrame(() => { dom.messageOutput.scrollTop = dom.messageOutput.scrollHeight; });
}

let renderedLog = [];

function buildChatLine(message, players) {
    const line = node("div");
    const author = players.find(player =>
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
}

export function renderChat(snapshot) {
    const log = snapshot.log || [];
    const samePrefix = log.length >= renderedLog.length
        && renderedLog.every((msg, idx) => log[idx] === msg);
    if (samePrefix) {
        if (log.length === renderedLog.length) return;
        const fragment = document.createDocumentFragment();
        for (let i = renderedLog.length; i < log.length; i++) {
            fragment.append(buildChatLine(log[i], snapshot.players));
        }
        dom.messageOutput.append(fragment);
    } else {
        dom.messageOutput.replaceChildren(...log.map(msg => buildChatLine(msg, snapshot.players)));
    }
    renderedLog = log.slice();
    scrollChatToBottom();
}

export function initHud() {
    dom.chatForm.addEventListener("submit", async event => {
        event.preventDefault();
        const message = dom.chatField.value.trim();
        if (message && await command("chat", { message }) && dom.chatField.value.trim() === message) {
            dom.chatField.value = "";
        }
    });
    dom.timerSelect?.addEventListener("change", () => {
        if (ctx.state) command("set_timer", { timeout: Number(dom.timerSelect.value) });
    });
    dom.fastModeCheckbox?.addEventListener("change", () => {
        if (ctx.state) command("set_fast_mode", { enabled: dom.fastModeCheckbox.checked });
    });
    dom.eventBanner?.addEventListener("click", () => {
        dom.eventBanner.hidden = true;
        clearTimeout(eventBannerTimer);
    });
    dom.chatField.addEventListener("focus", scrollChatToBottom);
    window.visualViewport?.addEventListener("resize", scrollChatToBottom);
}
