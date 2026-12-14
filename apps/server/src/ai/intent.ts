import { normalizeIdea, operations, parseLawSpec, type LawSpec, type Op } from "@govnopoly/shared";

// Scope a percentage to a single price and direction. Never guess for ambiguous clauses.
const prices = {
  rent: /аренд/,
  tax: /налог/,
  branch: /строител|стройк|строить/,
  purchase: /покуп|приобрет/,
  taxi: /такси/,
  bail: /залог.*тюрьм/,
  unpawn: /выкуп/,
} satisfies Partial<Record<Op, RegExp>>;
type Price = keyof typeof prices;
function priceRequirements(idea: string) {
  const rates = new Map<Price, number>();
  for (const clause of idea.split(/[,\.](?!\d)|[;!?]|\s+(?:и|а|но)\s+/)) {
    if (/\d[.,]\d|продаж|льготн.*выкуп|защит/.test(clause)) continue;
    const matches = (Object.keys(prices) as Price[]).filter((k) => prices[k].test(clause));
    if (matches.length !== 1) continue;
    const key = matches[0];
    const percent = clause.match(/на\s+(\d+)\s*%/);
    const up = /увелич|повы[сш]|подним|подорож|дороже/.test(clause);
    const down = /сниз|уменьш|пониз|сниж|дешевле/.test(clause);
    if (percent && up !== down) rates.set(key, 100 + (up ? 1 : -1) * Number(percent[1]));
    else if (/удво|(?:^|[^а-я])[хx×]\s*2(?!\d|[.,]\d)|в 2 раза больше/.test(clause)) rates.set(key, 200);
  }
  return rates;
}

export function intentFor(prompt: string) {
  const text = normalizeIdea(prompt);
  const duration =
    text.match(/(?:^|\s)на\s+(\d+)\s*(круг|раунд)/) ?? text.match(/(?<!каждые|через)(?:^|\s)(\d+)\s*(круг|раунд)/);
  const rates = priceRequirements(text);
  const needsFreeBuild =
    !/не разреш|запрет|нельзя/.test(text) && /без (?:полной )?монопол/.test(text) && /разреш|можно|позвол/.test(text);
  function check(spec: LawSpec) {
    if (duration && +duration[1] !== spec.rounds) throw new Error("Нужен срок в кругах " + duration[1]);
    for (const [key, rate] of rates) {
      if (!spec.ops.some((op) => op.type === key && op.value === rate)) {
        throw new Error(operations[key].label + " · нужен множитель " + rate + "% (" + key + ").");
      }
    }
    if (needsFreeBuild && !spec.ops.some((op) => op.type === "freeBuild"))
      throw new Error("Добавь freeBuild для строительства без монополии.");
  }
  function parseModel(raw: Record<string, unknown>) {
    const ops = Array.isArray(raw.ops)
      ? raw.ops.map((op: unknown) => {
          if (
            !op ||
            typeof op !== "object" ||
            !("value" in op) ||
            typeof op.value !== "number" ||
            !("type" in op) ||
            typeof op.type !== "string"
          )
            return op;
          const rate = rates.get(op.type as Price);
          // Some providers use 0.7 for a 30% discount. Keep the public DSL strictly integer.
          return rate !== undefined && op.value === rate / 100 ? { ...op, value: rate } : op;
        })
      : raw.ops;
    const spec = parseLawSpec({ ...raw, ops });
    check(spec);
    return spec;
  }
  return { check, parseModel, rounds: duration ? Number(duration[1]) : undefined };
}
