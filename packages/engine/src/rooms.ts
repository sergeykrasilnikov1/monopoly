import { ALLOWED_TIMEOUTS, DEFAULT_RULES, INITIAL_GROUPS, createInitialBoard, type GameRules, type GameState, type PlayerState } from "@govnopoly/shared";
import { defaultRng, requireCond, type Rng } from "./errors.js";
import { recomputeDerivedState } from "./laws/hooks.js";
import { nowSec, addNote, resetDeadline, getPlayerById } from "./core.js";
import { buildCallbacks } from "./turns.js";

export interface CreateRoomParams {
  roomId: number;
  roomName: string;
  creatorId: number;
  capacity: number;
  turnTimeout?: number;
  aiLawsEnabled?: boolean;
  rules?: Partial<GameRules>;
}

export interface JoinUserParams {
  id: number;
  username: string;
  avatar?: string | null;
  isBot?: boolean;
}

export function createRoomState(params: CreateRoomParams): GameState {
  requireCond(Number.isInteger(params.capacity) && params.capacity >= 2 && params.capacity <= 5, "В комнате может быть от 2 до 5 игроков.");
  requireCond((ALLOWED_TIMEOUTS as readonly number[]).includes(params.turnTimeout ?? 0), "Выберите допустимое значение таймера.");
  const baseRules = structuredClone({ ...DEFAULT_RULES, ...params.rules });
  const state: GameState = {
    roomId: params.roomId,
    roomName: params.roomName,
    creatorId: params.creatorId,
    capacity: params.capacity,
    turnTimeout: params.turnTimeout ?? 0,
    fastMode: false,
    aiLawsEnabled: params.aiLawsEnabled ?? true,
    version: 0,
    revision: 0,
    started: false,
    phase: "lobby",
    round: 0,
    turn: 0,
    countDoubles: 0,
    countDeals: 0,
    turnDeadline: null,
    serverTime: nowSec(),
    winner: null,
    baseRules,
    rules: structuredClone(baseRules),
    board: createInitialBoard(baseRules),
    groups: INITIAL_GROUPS.map((g) => [...g]),
    players: [],
    finalPlayers: null,
    order: null,
    pending: null,
    trade: null,
    modifiers: [],
    decks: { gosuslugi: [], news: [] },
    lastEvent: null,
    dice: null,
    rollId: 0,
    rollAt: 0,
    rollPlayerId: null,
    rollPath: [],
    laws: [],
    lawCooldowns: {},
    lawData: {},
    fx: [],
    log: [],
    loanOptions: [],
    casinoPayouts: {},
  };
  recomputeDerivedState(state, buildCallbacks(defaultRng), defaultRng);
  return state;
}

export function finalizeMutation(state: GameState, advanceRevision: boolean, rng: Rng): GameState {
  if (state.started && state.phase === "resolve" && !state.pending) {
    state.phase = "roll";
  }
  const callbacks = buildCallbacks(rng);
  recomputeDerivedState(state, callbacks, rng);
  state.version += 1;
  if (advanceRevision) state.revision += 1;
  state.serverTime = nowSec();
  return state;
}

export function joinRoom(
  inputState: GameState,
  user: JoinUserParams,
  connectedIds?: Set<number>,
  rng: Rng = defaultRng,
): GameState {
  const state = structuredClone(inputState);
  state.fx = [];

  if (!state.started && connectedIds) {
    for (const p of [...state.players]) {
      if (p.id !== user.id && !p.isBot && !connectedIds.has(p.id)) {
        state.players = state.players.filter((x) => x.id !== p.id);
        addNote(state, `${p.displayName} покидает комнату.`);
      }
    }
  }

  const existing = getPlayerById(state, user.id);
  if (existing) {
    const avatar = user.avatar ?? existing.avatar;
    if (state.players.length === inputState.players.length && avatar === existing.avatar) {
      return { ...inputState, fx: [], serverTime: nowSec() };
    }
    existing.avatar = avatar;
    return finalizeMutation(state, true, rng);
  }

  requireCond(!state.started && state.players.length < state.capacity, "Партия уже началась или комната заполнена.");

  const usedColors = new Set(state.players.map((p) => p.color));
  let freeColor = 0;
  while (usedColors.has(freeColor)) freeColor++;

  const player: PlayerState = {
    id: user.id,
    username: user.username,
    displayName: user.username,
    avatar: user.avatar ?? null,
    color: freeColor,
    cash: 20000,
    assets: 0,
    pos: state.rules.startPos,
    inPrison: false,
    prisonTries: 0,
    jailCards: 0,
    cards: { rent_immunity: 0, subsidy_branch: 0, cheap_unpawn: 0, inspection: 0 },
    vetoTokens: 1,
    loan: null,
    frozen: false,
    lost: false,
    buildsUsedThisTurn: 0,
    isBot: Boolean(user.isBot),
    badge: null,
    tint: null,
  };
  state.players.push(player);
  state.players.sort((a, b) => a.color - b.color);
  addNote(state, `${player.displayName} входит в комнату.`);

  if (state.players.length === state.capacity) {
    state.started = true;
    state.round = 0;
    const colors = state.players.map((p) => p.color);
    state.phase = "order";
    state.order = { candidates: colors, pending: [...colors], rolls: {} };
    state.turn = colors[0];
    resetDeadline(state);
    addNote(state, "Все игроки в сборе! Бросаем кубик для определения первого хода.");
  }

  return finalizeMutation(state, true, rng);
}
