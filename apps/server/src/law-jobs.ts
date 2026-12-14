import { commandKey, type RoomCommands } from "./room-commands.js";
import { forgetBrokenPatch } from "./ai/custom.js";
import { randomUUID } from "node:crypto";
import { prepareLaw } from "./ai/generator.js";
import type { GameState, LawRecord } from "@govnopoly/shared";
import { GameError, checkCanProposeLaw } from "@govnopoly/engine";
import type { AppDatabase, DbUser } from "./db.js";
import { fixLawWithSelfHeal, implementLawWithSelfHeal, hasExternalLlm } from "./llm/laws.js";

export class LawJobs {
  private implementingRooms = new Set<number>();
  private planningRooms = new Set<number>();
  private closed = false;

  constructor(
    private db: AppDatabase,
    private getState: (id: number) => GameState | null,
    private commands: RoomCommands,
    private schedule: (state: GameState) => void,
  ) {}

  close() {
    this.closed = true;
  }

  private stages = new Map<string, string>();
  private repairing = new Set<number>();

  progress(room: number, user: number) {
    return this.stages.get(room + "/" + user) ?? "";
  }

  private eligible(roomId: number, user: DbUser, revision: number) {
    const state = this.getState(roomId);
    if (!state) throw new GameError("Комната не найдена.");
    if (revision !== state.revision) throw new GameError("Состояние партии обновилось. Повторите действие.");
    checkCanProposeLaw(state, user.id);
    return state;
  }

  async preview(roomId: number, user: DbUser, request: Parameters<typeof prepareLaw>[3]) {
    const state = this.eligible(roomId, user, request.revision);
    if (this.planningRooms.has(roomId)) throw new GameError("В этой комнате уже готовится законопроект.");
    this.planningRooms.add(roomId);
    const key = roomId + "/" + user.id;
    try {
      const { preview, record } = await prepareLaw(this.db, state, state.turn, request, (msg) =>
        this.stages.set(key, msg),
      );
      return await this.commands.run(roomId, () => {
        this.eligible(roomId, user, request.revision);
        this.db.saveDraft(user.id, roomId, request.revision, record);
        return preview;
      });
    } finally {
      this.planningRooms.delete(roomId);
      this.stages.delete(key);
    }
  }

  submit(roomId: number, user: DbUser, draftId: string, revision: number, commandId?: string) {
    const key = commandKey(user.id, commandId, { draftId, revision });
    return this.commands.run(roomId, (current) => {
      if (this.db.alreadyApplied(roomId, key)) return current;
      const state = this.eligible(roomId, user, revision);
      const record = this.db.draft(draftId, roomId, user.id, revision);
      if (!record) throw new GameError("Проект устарел. Повторите предпросмотр.");
      const {
        id,
        title,
        summary,
        rounds,
        drawback,
        prompt,
        estimatedSeconds,
        spec,
        preparedId,
        presetId,
        compatibility,
      } = record;
      const plan = {
        id,
        title,
        summary,
        rounds,
        drawback,
        prompt,
        estimatedSeconds,
        spec,
        preparedId,
        presetId,
        compatibility,
      };
      return this.commands.apply(state, { op: "vote", userId: user.id, plan }, { key, draftId });
    });
  }

  async proposeLaw(roomId: number, user: DbUser, prompt: string, revision: number) {
    const preview = await this.preview(roomId, user, { prompt, revision });
    return this.submit(roomId, user, preview.plan.id, revision);
  }

  async proposeSavedLawPreset(roomId: number, user: DbUser, presetId: string, revision: number) {
    const preview = await this.preview(roomId, user, { presetId, revision });
    return this.submit(roomId, user, preview.plan.id, revision);
  }

  recover(state: GameState, broken: LawRecord) {
    forgetBrokenPatch(this.db, broken);
    const fault = state.lawFault!;
    const id = this.db.fault(state.roomId, broken.id, fault.hook + " " + fault.reason);
    if (
      !hasExternalLlm() ||
      !broken.code ||
      this.repairing.has(state.roomId) ||
      !this.db.consumeQuota("repair:" + state.roomId, 2)
    )
      return;
    this.repairing.add(state.roomId);
    void fixLawWithSelfHeal(broken, "Исправь сбой хука " + fault.hook + " " + fault.reason, state)
      .then((fixed) => {
        if (this.closed) return;
        const owner = state.players.find((p) => p.color === broken.proposerColor);
        const preset = this.db.saveLawPreset(
          { ...fixed, id: randomUUID(), title: fixed.title + " · исправлено" },
          owner?.id,
        );
        this.db.repaired(id, preset);
      })
      .catch(() => console.warn("Не удалось восстановить закон", broken.id))
      .finally(() => this.repairing.delete(state.roomId));
  }

  async fixActiveLaw(roomId: number, user: DbUser, lawId: string, feedback: string): Promise<GameState> {
    const state = this.getState(roomId);
    if (!state) throw new GameError("Комната не найдена.");
    if (state.phase === "finished") throw new GameError("Партия уже завершена.");
    const existing = state.laws.find((l) => l.id === lawId);
    if (!existing) throw new GameError("Активный закон не найден.");
    if (existing.spec) throw new GameError("Измените параметры в конструкторе и проведите новое голосование.");
    const me = state.players.find((p) => p.id === user.id);
    if (!me || (state.creatorId !== user.id && existing.proposerColor !== me.color)) {
      throw new GameError("Исправить закон может только его автор или создатель комнаты.");
    }
    if (this.implementingRooms.has(roomId)) {
      throw new GameError("ИИ уже работает над законом в этой комнате. Подождите завершения.");
    }

    this.implementingRooms.add(roomId);
    try {
      const fixed = await fixLawWithSelfHeal(existing, feedback, state);
      return await this.commands.run(roomId, async (latest) => {
        if (!latest.laws.some((l) => l.id === existing.id && l.code === existing.code))
          throw new GameError("Закон уже изменился.");
        const next = await this.commands.apply(latest, { op: "replace", law: fixed });
        this.db.saveLawPreset(fixed);
        return next;
      });
    } finally {
      this.implementingRooms.delete(roomId);
      const current = this.getState(roomId);
      if (current?.pending?.kind === "law_implementing") this.schedule(current);
    }
  }

  triggerLawImplementation(roomId: number, owner: string): void {
    if (this.implementingRooms.has(roomId)) return;
    const state = this.getState(roomId);
    if (!state || state.pending?.kind !== "law_implementing") return;
    const { plan, proposer } = state.pending;

    this.implementingRooms.add(roomId);
    const currentPlan = (cur: GameState) => cur.pending?.kind === "law_implementing" && cur.pending.plan.id === plan.id;

    // Slow generation stays outside the room queue. Check the plan again at every write.
    const prepare = async (): Promise<LawRecord> => {
      if (plan.preparedId) {
        const draft = this.db.draft(plan.preparedId, roomId);
        if (!draft || draft.proposerColor !== proposer || draft.id !== plan.id) throw new GameError("Проект недоступен.");
        return { ...draft, ...plan, createdAt: Date.now() };
      }
      // Legacy votes may predate prepared drafts.
      const preset = plan.presetId && this.db.getLawPreset(plan.presetId);
      if (preset)
        return {
          ...plan,
          spec: preset.spec,
          effect: preset.effect,
          code: preset.code,
          uiCode: preset.uiCode,
          uiCompiled: preset.uiCompiled,
          css: preset.css,
          storage: {},
          proposerColor: proposer,
          createdAt: Date.now(),
        };
      return implementLawWithSelfHeal(plan, state, proposer, (attempt, stage) => {
        if (this.closed) return;
        void this.commands
          .run(roomId, async (cur) => {
            if (currentPlan(cur)) await this.commands.apply(cur, { op: "progress", attempt, stage }, { owner });
          })
          .catch((error) => {
            if (!this.closed) console.warn("Law progress failed", error);
          });
      });
    };

    void prepare()
      .then((law) =>
        this.commands.run(roomId, async (cur) => {
          if (!currentPlan(cur)) return;
          await this.commands.apply(cur, { op: "activate", law }, { owner });
          const author = cur.players.find((p) => p.color === proposer);
          if (plan.presetId) {
            this.db.incrementLawPresetUses(plan.presetId);
            if (author) this.db.rememberLaw(author.id, plan.presetId);
          } else this.db.saveLawPreset(law, author?.id);
        }),
      )
      .catch((error) => {
        if (this.closed) return;
        const message = error instanceof Error ? error.message : "Ошибка генерации";
        return this.commands.run(roomId, async (cur) => {
          if (currentPlan(cur)) await this.commands.apply(cur, { op: "fail", message }, { owner });
        });
      })
      .finally(() => {
        this.implementingRooms.delete(roomId);
        const current = this.getState(roomId);
        if (current?.pending?.kind === "law_implementing" && current.pending.plan.id !== plan.id) this.schedule(current);
      })
      .catch((error) => {
        if (!this.closed) console.warn("Law update failed", error);
      });
  }
}
