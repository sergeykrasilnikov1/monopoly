import React from "react";
import { createRoot } from "react-dom/client";
import { PLAYER_COLORS, fmtMoney, type PublicGameState, type LawRecord, type PlayerState } from "@govnopoly/shared";
import { LawIcons, LawUI } from "./components/LawUIKit";

interface CompiledWidgetEntry {
  Component: React.ComponentType<{
    state: PublicGameState;
    me: PlayerState | null;
    law: LawRecord;
    storage: Record<string, unknown>;
    api: {
      lawAction: (name: string, payload?: Record<string, unknown>) => Promise<void>;
      fx: (type: "confetti" | "shake" | "sound" | "toast", payload?: Record<string, unknown>) => void;
      now: () => number;
      fmt: (n: number) => string;
      colors: readonly string[];
    };
  }>;
}

function compile(law: LawRecord): CompiledWidgetEntry["Component"] {
    const factory = new Function(
      "React",
      "h",
      "Fragment",
      "Icons",
      "UI",
      "useState",
      "useEffect",
      "useMemo",
      "useRef",
      "useCallback",
      law.uiCompiled,
    );
    const produced = factory(
      React,
      React.createElement,
      React.Fragment,
      LawIcons,
      LawUI,
      React.useState,
      React.useEffect,
      React.useMemo,
      React.useRef,
      React.useCallback,
    );
    return typeof produced === "function" ? produced : produced.Component;
}

// Tailwind cannot see class names returned by a model at build time.
function watchPalette(host: HTMLElement) {
  const sheet = document.head.appendChild(document.createElement("style")).sheet!;
  const added = new Set<string>();
  const properties = { bg: "background-color", text: "color", border: "border-color", from: "--tw-gradient-from", to: "--tw-gradient-to" };
  function scan(node: Element) {
    for (const token of node.classList) {
      if (added.has(token) || added.size >= 512) continue;
      const match = /^(bg|text|border|from|to)-([a-z]+-\d{2,3})\/(\d{1,3})$/.exec(token);
      if (!match) continue;
      const [, prefix, color, alpha] = match;
      const prop = properties[prefix as keyof typeof properties];
      const value = `color-mix(in oklab, var(--color-${color}) ${Math.min(100, Number(alpha))}%, transparent)`;
      sheet.insertRule(`.${CSS.escape(token)} { ${prop}: ${value} }`);
      added.add(token);
    }
  }
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes") scan(record.target as Element);
      for (const node of record.addedNodes) if (node instanceof Element) {
        scan(node);
        node.querySelectorAll("[class]").forEach(scan);
      }
    }
  }).observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
}

window.addEventListener("message", event => {
  if (event.source !== parent || !event.ports[0]) return;
  const port = event.ports[0];
  const send = (message: unknown) => port.postMessage(JSON.stringify(message));
  const host = document.getElementById("widget")!;
  watchPalette(host);
  const root = createRoot(host);
  const style = document.createElement("style");
  document.head.appendChild(style);
  let Component: CompiledWidgetEntry["Component"];
  const pending = new Map<number, () => void>();
  let seq = 0;
  port.onmessage = ({ data }) => {
    if (data.done) {
      pending.get(data.done)?.();
      pending.delete(data.done);
      return;
    }
    const { state, me, law, offset } = data;
    style.textContent = law.css;
    Component ??= compile(law);
    const api = {
      lawAction: (name: string, payload = {}) => new Promise<void>(resolve => {
        pending.set(++seq, resolve);
        send({ kind: "action", name, payload, seq });
      }),
      fx: (type: string, payload = {}) => send({ kind: "fx", type, payload }),
      now: () => Date.now() + offset,
      fmt: fmtMoney, colors: PLAYER_COLORS,
    };
    root.render(<Component state={state} me={me} law={law} storage={law.storage} api={api} />);
  };
  new ResizeObserver(() => send({ kind: "size", height: host.scrollHeight })).observe(host);
}, { once: true });
