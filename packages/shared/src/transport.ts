import { validLawActionName, validLawPayload } from "./law-command.js";
import { z } from "zod";
import { INVENTORY_KEYS } from "./cards.js";

const count = z.int().min(0).max(1_000_000_000);
const version = z.int().nonnegative();
const cell = z.int().min(0).max(39);
const target = z.int().min(0).max(4);
const id = z.string().min(1).max(128);
const cards = z.partialRecord(z.enum(INVENTORY_KEYS), count);
const cells = z.array(cell).max(40);

export const widgetAction = z.object({
  name: z.string().refine(validLawActionName),
  payload: z.custom<Record<string, unknown>>(validLawPayload).optional(),
});

export const gameAction = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["roll", "bail", "use_jail_card", "use_rent_immunity", "buy_company", "start_auction",
    "bid", "pass_bid", "settle", "repay_loan", "accept_trade", "reject_trade", "cancel_trade", "bankrupt", "add_bot", "leave"]) }),
  z.object({ action: z.literal("casino"), picks: z.array(z.int().min(1).max(20)).max(10) }),
  z.object({ action: z.literal("risk_choice"), choice: z.enum(["safe", "risk"]) }),
  z.object({ action: z.enum(["choose_flight", "build", "sell", "pawn", "unpawn", "use_subsidy", "use_cheap_unpawn", "use_inspection"]), cell }),
  z.object({ action: z.literal("choose_swap"), target }),
  z.object({ action: z.literal("take_loan"), amount: count }),
  z.object({
    action: z.literal("deal"), target, giveCash: count, takeCash: count, giveCells: cells, takeCells: cells,
    giveJailCards: count.optional(), takeJailCards: count.optional(), giveCards: cards.optional(), takeCards: cards.optional(),
  }),
  z.object({ action: z.literal("vote_law"), vote: z.enum(["yes", "no", "veto"]) }),
  z.object({ action: z.literal("repeal_law"), lawId: id }),
  widgetAction.extend({ action: z.literal("law_action"), lawId: id.optional() }),
  z.object({ action: z.literal("chat"), message: z.string().trim().min(1).max(500) }),
  z.object({ action: z.literal("set_timer"), timeout: count }),
  z.object({ action: z.literal("set_fast_mode"), enabled: z.boolean() }),
]);

export const requests = {
  credentials: z.object({ username: z.string().trim(), password: z.string() }),
  profile: z.object({ fullAnimation: z.boolean().optional() }),
  createRoom: z.object({
    name: z.string().trim(), capacity: z.int().min(2).max(5).default(2),
    turnTimeout: count.default(0), aiLawsEnabled: z.boolean().default(true),
  }),
  room: z.object({ id: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(version) }),
  roomName: z.object({ name: z.string().min(2).max(80) }),
  action: gameAction.and(z.object({ revision: version.optional(), baseVersion: version.optional(), commandId: id.optional() })),
  propose: z.object({ prompt: z.string().trim().min(4).max(300), revision: version }),
  preview: z.strictObject({ prompt: z.string().trim().max(300).optional(), spec:z.unknown().optional(), presetId:id.optional(), revision:version }).refine(
    r=>[r.prompt,r.spec,r.presetId].filter(v=>v!==undefined).length===1 && r.spec!==null,"Выберите один источник проекта."),
  submit: z.strictObject({ draftId:id, revision:version, commandId:id.optional() }),
  feedback: z.strictObject({ id, rating:z.int().min(1).max(5).optional(), favorite:z.boolean().optional() }),
  library: z.object({ search:z.string().max(300).default(""), filter:z.enum(["top","mine","favorites"]).default("top") }),
  preset: z.object({ presetId: id, revision: version }),
  fix: z.object({ lawId: id, feedback: z.string().trim().min(3).max(300) }),
  socket: z.object({ updates: z.enum(["0", "1"]).optional() }),
  ping: z.strictObject({ type: z.literal("ping"), ts: z.number().nonnegative() }),
};

export type GameAction = z.infer<typeof gameAction>;
