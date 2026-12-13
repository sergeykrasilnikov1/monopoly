import { useEffect, useRef } from "react";
import { validLawActionName, validLawPayload, type LawRecord } from "@govnopoly/shared";
import { fireConfetti, playSound } from "../lib/fx";
import type { WidgetProps } from "./LawWidgets";
import runtime from "virtual:widget-runtime";
import palette from "../widgets.css?inline";

// Only trusted local assets enter srcdoc. Law data travels via the private port.
const shell = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">
<style>${palette} body{margin:0;color:white;font:14px system-ui}*{box-sizing:border-box}#widget{display:flow-root}</style>
<div id="widget"></div><script>${runtime.replace(/<\/script/gi, "<\\/script")}</script>`;

type Props = WidgetProps & { law: LawRecord };

function snapshot({ state, me, law, clockOffsetSec }: Props) {
  return { state: { ...state, log: [], laws: state.laws.map(({ code, uiCompiled, uiCode, css, ...fields }) => fields) },
    law, me, offset: Math.round((clockOffsetSec ?? 0) * 1000) };
}

export default function WidgetFrame(props: Props) {
  const { law, slot } = props;
  const port = useRef<MessagePort | null>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
    port.current?.postMessage(snapshot(props));
  }, [props]);
  useEffect(() => () => port.current?.close(), []);

  const decorative = slot === "board" || slot === "overlay";
  const floating = slot === "viewport";
  function connect(frame: HTMLIFrameElement) {
    if (port.current || !frame.contentWindow) return;
    const { port1, port2 } = new MessageChannel();
    port.current = port1;
    let lastAction = -Infinity;
    let lastFx = -Infinity;
    port1.onmessage = ({ data }) => {
      if (typeof data !== "string" || data.length > 8192) return;
      try {
        const msg = JSON.parse(data);
        if (msg.kind === "size" && Number.isFinite(msg.height) && !decorative) {
          frame.style.height = Math.max(0, Math.min(360, Math.ceil(msg.height))) + "px";
        } else if (msg.kind === "action" && Number.isSafeInteger(msg.seq)) {
          const done = () => port1.postMessage({ done: msg.seq });
          if (!validLawActionName(msg.name) || !validLawPayload(msg.payload) || performance.now() - lastAction < 150) return done();
          lastAction = performance.now();
          void latest.current.onLawAction(law.id, msg.name, msg.payload).then(done, done);
        } else if (msg.kind === "fx" && performance.now() - lastFx >= 300) {
          lastFx = performance.now();
          const p = msg.payload;
          if (msg.type === "confetti") fireConfetti(p?.big === true);
          if (msg.type === "shake") latest.current.onShake();
          if (msg.type === "sound" && ["coin", "dice", "law", "win", "alarm", "click"].includes(p?.kind)) playSound(p.kind);
          if (msg.type === "toast" && typeof p?.title === "string") {
            latest.current.onToast?.(p.title.slice(0, 80), typeof p.text === "string" ? p.text.slice(0, 240) : undefined);
          }
        }
      } catch { /* Drop malformed widget messages. */ }
    };
    frame.contentWindow.postMessage("connect", "*", [port2]);
    port1.postMessage(snapshot(latest.current));
  }

  return <iframe title={law.title} sandbox="allow-scripts" referrerPolicy="no-referrer"
    className={decorative ? "pointer-events-none absolute inset-0 h-full w-full" :
      floating ? "fixed right-2 bottom-2 z-30 w-80 max-w-full" : "block w-full"}
    srcDoc={shell} onLoad={event => connect(event.currentTarget)} />;
}
