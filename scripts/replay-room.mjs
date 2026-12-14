import { DatabaseSync } from "node:sqlite";
import { replayStep } from "@govnopoly/engine";
import { equalJson } from "@govnopoly/shared";

const id = Number(process.argv[2]);
if (!Number.isSafeInteger(id) || id < 1) throw new Error("Укажите номер комнаты, например npm run replay -- 42");
const db = new DatabaseSync(process.env.GOVNOPOLY_DB || "govnopoly_v2.sqlite3", { readOnly: true });
try {
  const room = db
    .prepare(
      `SELECT rooms.version, rooms.state_json, replay_initial.state_json AS initial
    FROM rooms LEFT JOIN replay_initial ON rooms.id = replay_initial.room_id WHERE rooms.id = ?`,
    )
    .get(id);
  if (!room?.initial) throw new Error("У комнаты нет записанных переходов.");
  let state = JSON.parse(room.initial);
  let checkpoints = 0;
  let commands = 0;
  const query = db.prepare("SELECT entry FROM room_history WHERE room_id=? AND version<=? ORDER BY version");
  for (const row of query.iterate(id, room.version)) {
    const entry = JSON.parse(row.entry);
    if (entry.checkpoint) checkpoints++;
    state = await replayStep(state, entry);
    commands++;
  }
  if (!equalJson({ ...state, fx: [] }, JSON.parse(room.state_json)))
    throw new Error("Снимок комнаты расходится с журналом.");
  console.log(JSON.stringify({ roomId: id, version: state.version, commands, checkpoints }));
} finally {
  db.close();
}
