import { equalJson, type PublicGameState, type GameState, type LawRecord, type RoomUpdate } from "@govnopoly/shared";

// The shuffled queues are private, even when a browser requests a full resync.
export function clientState(state: GameState): PublicGameState {
  return { ...state, decks: { gosuslugi: [], news: [] } };
}

function setChangedField<T extends object, K extends keyof T>(fields: Partial<T>, key: K, before: T, after: T): void {
  if (!equalJson(before[key], after[key])) fields[key] = after[key];
}

export function createRoomUpdate(before: GameState, after: GameState): RoomUpdate {
  const fields: RoomUpdate["fields"] = {};
  const update: RoomUpdate = {
    roomId: after.roomId,
    baseVersion: before.version,
    version: after.version,
    fields,
  };
  for (const key of Object.keys(after) as Array<keyof GameState>) {
    if (key === "decks" || key === "board" || key === "laws" || key === "version" || key === "roomId") continue;
    setChangedField(fields, key, before, after);
  }
  const removed = (Object.keys(before) as Array<keyof GameState>).filter(
    (key): key is Exclude<keyof GameState, "decks"> => key !== "decks" && before[key] !== undefined && after[key] === undefined,
  );
  if (removed.length) update.removed = removed;
  if (before.board.length !== after.board.length) {
    fields.board = after.board;
  } else if (before.board !== after.board) {
    const tiles: NonNullable<RoomUpdate["tiles"]> = [];
    after.board.forEach((tile, index) => {
      if (!equalJson(before.board[index], tile)) tiles.push([index, tile]);
    });
    if (tiles.length) update.tiles = tiles;
  }

  if (before.laws.length !== after.laws.length || after.laws.some((law, index) => {
    const previous = before.laws[index];
    return law.id !== previous.id || (Object.keys(previous) as Array<keyof LawRecord>).some(
      (key) => previous[key] !== undefined && law[key] === undefined,
    );
  })) {
    fields.laws = after.laws;
  } else if (before.laws !== after.laws) {
    const laws: NonNullable<RoomUpdate["laws"]> = [];
    after.laws.forEach((law, index) => {
      const changed: Partial<LawRecord> = {};
      for (const key of Object.keys(law) as Array<keyof LawRecord>) {
        setChangedField(changed, key, before.laws[index], law);
      }
      if (Object.keys(changed).length) laws.push([index, changed]);
    });
    if (laws.length) update.laws = laws;
  }
  return update;
}
