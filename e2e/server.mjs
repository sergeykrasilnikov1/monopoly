import { createApp } from "../apps/server/dist/index.js";
import { createRoomState, verifyIsolatedLaw } from "@govnopoly/engine";

const { app, db } = await createApp({ dbPath: ":memory:" });
const law = {
  id: "counter", title: "Счётчик", summary: "Общий счётчик", rounds: 2,
  prompt: "Добавь счётчик", drawback: "", proposerColor: 0, estimatedSeconds: 1,
  code: `return {
    onActivate(ctx) { ctx.storage.count = 0; },
    onAction(name, payload, ctx) {
      if (name !== "increment") return false;
      ctx.storage.count++;
      return true;
    }
  };`,
  uiCode: `return {slot: "banner", Component: ({storage, api}) =>
    <UI.Button onClick={() => api.lawAction("increment")}>Счёт {storage.count}</UI.Button>};`,
  css: ".chat-form { display: none !important; }",
};
const result = await verifyIsolatedLaw(law, createRoomState({ roomId: 1, roomName: "test", capacity: 2, creatorId: 1 }));
if (!result.ok) throw new Error(result.error);
db.saveLawPreset({ ...law, uiCompiled: result.uiCompiled, storage: {}, createdAt: Date.now() });
await app.listen({ port: 3197, host: "127.0.0.1" });
