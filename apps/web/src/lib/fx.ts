import confetti from "canvas-confetti";

let audioCtx: AudioContext | null = null;

function getAudio(): AudioContext | null {
  try {
    if (!audioCtx && typeof window !== "undefined") {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctor) audioCtx = new Ctor();
    }
    if (audioCtx?.state === "suspended") {
      void audioCtx.resume();
    }
    return audioCtx;
  } catch {
    return null;
  }
}

export function playSound(kind: "coin" | "dice" | "law" | "win" | "alarm" | "click" = "click"): void {
  const ctx = getAudio();
  if (!ctx) return;
  const now = ctx.currentTime;

  const tone = (freq: number, dur: number, startOffset = 0, type: OscillatorType = "sine", gainVal = 0.08) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now + startOffset);
    gain.gain.setValueAtTime(gainVal, now + startOffset);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + startOffset);
    osc.stop(now + startOffset + dur);
  };

  if (kind === "coin") {
    tone(987.77, 0.1, 0, "triangle", 0.07);
    tone(1318.5, 0.22, 0.07, "triangle", 0.07);
  } else if (kind === "dice") {
    tone(220, 0.05, 0, "square", 0.04);
    tone(310, 0.05, 0.05, "square", 0.04);
    tone(420, 0.07, 0.1, "triangle", 0.05);
  } else if (kind === "law") {
    tone(440, 0.14, 0, "triangle", 0.08);
    tone(554.37, 0.14, 0.1, "triangle", 0.08);
    tone(659.25, 0.28, 0.2, "triangle", 0.09);
  } else if (kind === "win") {
    tone(523.25, 0.12, 0, "triangle", 0.09);
    tone(659.25, 0.12, 0.1, "triangle", 0.09);
    tone(783.99, 0.12, 0.2, "triangle", 0.09);
    tone(1046.5, 0.35, 0.3, "triangle", 0.1);
  } else if (kind === "alarm") {
    tone(240, 0.16, 0, "sawtooth", 0.06);
    tone(190, 0.22, 0.14, "sawtooth", 0.06);
  } else {
    tone(620, 0.04, 0, "sine", 0.04);
  }
}

export function fireConfetti(big = false): void {
  try {
    confetti({
      particleCount: big ? 110 : 55,
      spread: big ? 85 : 62,
      origin: { y: 0.58 },
      colors: ["#4ade9a", "#a78bfa", "#fbbf24", "#38bdf8", "#ff8fa3"],
    });
  } catch {
    // ignore in headless env
  }
}
