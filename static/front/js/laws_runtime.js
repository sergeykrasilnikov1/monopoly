import { command } from "./network.js";
import { me } from "./state.js";

const mounted = new Map();

function lawKey(law) {
    return [
        law.id || "",
        law.title || "",
        (law.code || "").length,
        (law.client_css || "").length,
        (law.client_js || "").length,
        law.prompt || "",
    ].join("|");
}

function mountLaw(key, law, state) {
    const cleanups = [];
    const styles = [];
    const addStyle = cssText => {
        if (!cssText) return null;
        const style = document.createElement("style");
        style.dataset.aiLaw = key;
        style.textContent = cssText;
        document.head.append(style);
        styles.push(style);
        return style;
    };
    const onCleanup = fn => {
        if (typeof fn === "function") cleanups.push(fn);
    };

    if (law.client_css) addStyle(law.client_css);

    let onRender = null;
    const intervalIds = [];
    const timeoutIds = [];
    const safeSetInterval = (cb, ms, ...args) => {
        const id = window.setInterval(() => {
            try { cb(...args); } catch (err) { console.warn("AI law interval error:", law.title, err); }
        }, Math.max(200, Number(ms) || 200));
        intervalIds.push(id);
        return id;
    };
    const safeSetTimeout = (cb, ms, ...args) => {
        const id = window.setTimeout(() => {
            try { cb(...args); } catch (err) { console.warn("AI law timeout error:", law.title, err); }
        }, Math.max(0, Number(ms) || 0));
        timeoutIds.push(id);
        return id;
    };

    const centerEl = document.querySelector(".board-center");
    let overlayEl = null;
    const hideOverlay = () => {
        if (overlayEl) {
            overlayEl.remove();
            overlayEl = null;
        }
    };
    const showOverlay = content => {
        if (!centerEl) return null;
        if (!overlayEl) {
            overlayEl = document.createElement("div");
            overlayEl.className = "law-overlay";
            overlayEl.dataset.aiLaw = key;
            centerEl.append(overlayEl);
        }
        if (content !== undefined) {
            overlayEl.replaceChildren();
            if (Array.isArray(content)) overlayEl.append(...content);
            else if (content instanceof Node) overlayEl.append(content);
            else overlayEl.textContent = String(content);
        }
        return overlayEl;
    };
    onCleanup(hideOverlay);

    if (law.client_js) {
        try {
            const api = {
                me,
                root: document.querySelector(".game"),
                boardEl: document.getElementById("board"),
                centerEl,
                actionsEl: document.getElementById("action-area"),
                tiles: () => [...document.querySelectorAll(".tile")],
                pawns: () => [...document.querySelectorAll("#pawn-layer .pawn")],
                command: (action, data = {}) => command(action, data),
                lawAction: (name, payload = {}) => command("law_action", { name, payload }),
                showOverlay,
                hideOverlay,
                addStyle,
                onCleanup,
            };
            const fn = new Function("state", "api", "setInterval", "setTimeout", law.client_js);
            const result = fn(state, api, safeSetInterval, safeSetTimeout);
            if (typeof result === "function") {
                onCleanup(result);
            } else if (result && typeof result === "object") {
                if (typeof result.onRender === "function") onRender = result.onRender;
                if (typeof result.cleanup === "function") onCleanup(result.cleanup);
            }
        } catch (err) {
            console.warn("AI law client_js mount error:", law.title, err);
        }
    }

    const entry = {
        onRender,
        unmount() {
            for (const id of intervalIds) window.clearInterval(id);
            for (const id of timeoutIds) window.clearTimeout(id);
            for (const fn of cleanups) {
                try {
                    fn();
                } catch (err) {
                    console.warn("AI law cleanup error:", law.title, err);
                }
            }
            for (const style of styles) style.remove();
        },
    };
    mounted.set(key, entry);
    return entry;
}

export function syncClientLaws(state) {
    const laws = state?.laws || [];
    const activeKeys = new Set();

    for (const law of laws) {
        if (!law.client_css && !law.client_js) continue;
        const key = lawKey(law);
        activeKeys.add(key);
        let entry = mounted.get(key);
        if (!entry) entry = mountLaw(key, law, state);
        if (entry.onRender) {
            try {
                entry.onRender(state);
            } catch (err) {
                console.warn("AI law onRender error:", law.title, err);
            }
        }
    }

    for (const [key, entry] of mounted.entries()) {
        if (!activeKeys.has(key)) {
            entry.unmount();
            mounted.delete(key);
        }
    }
}

export function formatLawCode(law) {
    const parts = [];
    if (law.code) parts.push("# Python (бэкенд)\n" + law.code);
    if (law.client_css) parts.push("/* CSS (фронт) */\n" + law.client_css);
    if (law.client_js) parts.push("// JS (фронт)\n" + law.client_js);
    return parts.join("\n\n");
}
