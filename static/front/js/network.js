import { control, ctx, dom, error, game } from "./state.js";

let retry = 500;
let onUpdate = () => {};

export function registerUpdater(callback) {
    onUpdate = callback;
}

export function syncControls() {
    const locked = !ctx.connected || ctx.sending || ctx.rolling || ctx.moving;
    for (const button of game.querySelectorAll("[data-command]")) {
        button.disabled = locked;
    }
    dom.chatField.disabled = !ctx.connected;
    if (dom.timerSelect) dom.timerSelect.disabled = !ctx.connected || ctx.sending;
    if (dom.fastModeCheckbox) dom.fastModeCheckbox.disabled = !ctx.connected || ctx.sending;
    const submitBtn = dom.centerPanelBody?.querySelector("button[type=submit]");
    if (submitBtn) submitBtn.disabled = locked || submitBtn.dataset.blocked === "1";
}

export async function command(name, data = {}) {
    const background = name === "chat" || name === "set_timer" || name === "set_fast_mode" || name === "timeout";
    if (!ctx.connected || !ctx.state || ctx.sending || ((ctx.rolling || ctx.moving) && !background)) {
        return false;
    }
    ctx.sending = true;
    syncControls();
    if (name !== "timeout") error("");
    const rollButton = name === "roll" ? dom.area.querySelector(".roll-button") : null;
    rollButton?.setAttribute("aria-busy", "true");
    try {
        const csrf = decodeURIComponent(document.cookie.match(/(?:^|; )csrftoken=([^;]+)/)?.[1] || "");
        const response = await fetch(game.dataset.action, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-CSRFToken": csrf },
            body: JSON.stringify({ ...data, action: name, revision: ctx.state.revision }),
        });
        if (response.status === 403) throw new Error("Сессия истекла. Обновите страницу и войдите в аккаунт.");
        const payload = await response.json();
        if (!response.ok) {
            if (response.status === 409) {
                const latest = await fetch(game.dataset.state).then(result => result.json());
                if (latest.state) onUpdate(latest.state);
            }
            throw new Error(payload.error);
        }
        onUpdate(payload.state);
        if (name === "leave") location.assign(game.dataset.lobby);
        return true;
    } catch (problem) {
        error(problem instanceof TypeError ? "Сеть недоступна. Повторите действие." : problem.message);
        return false;
    } finally {
        rollButton?.removeAttribute("aria-busy");
        ctx.sending = false;
        syncControls();
    }
}

export function action(label, name, data = {}, options) {
    return control(label, () => command(name, data), options);
}

let pingTimer;

function setHeaderStatus(state, pingMs = null) {
    const onlineEl = document.getElementById("header-online");
    const pingEl = document.getElementById("header-ping");
    const pingVal = document.getElementById("header-ping-val");
    if (onlineEl) {
        onlineEl.dataset.state = state;
        onlineEl.textContent = state === "online" ? "● Онлайн" : state === "offline" ? "● Офлайн" : "● Подключение";
    }
    if (pingEl && pingVal) {
        if (pingMs == null || state !== "online") {
            pingEl.hidden = true;
        } else {
            pingEl.hidden = false;
            pingVal.textContent = Math.max(1, Math.round(pingMs)) + " ms";
            pingEl.dataset.quality = pingMs < 80 ? "good" : pingMs < 180 ? "warn" : "bad";
        }
    }
}

export function connect() {
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(scheme + "//" + location.host + "/ws/room/" + game.dataset.room + "/");
    const sendPing = () => {
        if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "ping", ts: performance.now() }));
        }
    };
    socket.addEventListener("open", () => {
        setHeaderStatus("online");
        sendPing();
        clearInterval(pingTimer);
        pingTimer = setInterval(sendPing, 5000);
    });
    socket.addEventListener("message", event => {
        const payload = JSON.parse(event.data);
        if (payload.type === "pong" && typeof payload.ts === "number") {
            setHeaderStatus("online", performance.now() - payload.ts);
            return;
        }
        if (payload.error) {
            error(payload.error);
            return;
        }
        ctx.connected = true;
        retry = 500;
        dom.connection.textContent = "";
        setHeaderStatus("online");
        onUpdate(payload.state);
        syncControls();
    });
    socket.addEventListener("close", event => {
        clearInterval(pingTimer);
        ctx.connected = false;
        setHeaderStatus("offline");
        dom.connection.textContent = event.code === 4403 ? "Вход в комнату недоступен." : "Связь потеряна. Переподключение…";
        syncControls();
        if (event.code !== 4403) {
            setTimeout(connect, retry);
            retry = Math.min(retry * 2, 8000);
        }
    });
}
