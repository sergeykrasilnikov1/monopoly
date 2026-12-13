import type { BoardTile, GameState, PublicGameState, LawRecord } from "./types.js";

export interface RoomUpdate {
  roomId: number;
  baseVersion: number;
  version: number;
  fields: Partial<Omit<PublicGameState, "decks">>;
  removed?: Array<Exclude<keyof PublicGameState, "decks">>;
  tiles?: Array<[index: number, tile: BoardTile]>;
  laws?: Array<[index: number, fields: Partial<LawRecord>]>;
}

export function equalJson(left: unknown, right: unknown): boolean {
  return left === right || (typeof left === "object" && typeof right === "object" &&
    JSON.stringify(left) === JSON.stringify(right));
}

export function applyRoomUpdate<T extends GameState>(state: T | null, update: RoomUpdate): T | null {
  if (!state || state.roomId !== update.roomId || state.version !== update.baseVersion) return null;

  const next = { ...state, ...update.fields, version: update.version };
  for (const key of update.removed ?? []) Reflect.deleteProperty(next, key);
  if (update.tiles) {
    next.board = [...state.board];
    for (const [index, tile] of update.tiles) next.board[index] = tile;
  }
  if (update.laws) {
    next.laws = [...state.laws];
    for (const [index, fields] of update.laws) next.laws[index] = { ...state.laws[index], ...fields };
  }
  return next;
}
