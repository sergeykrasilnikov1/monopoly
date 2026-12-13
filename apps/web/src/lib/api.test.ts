import { afterEach, expect, it, vi } from "vitest";
import { api } from "./api";

afterEach(() => vi.unstubAllGlobals());

it("sends JSON headers only for requests with a JSON body", async () => {
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  await api.logout();
  await api.rematch(1);
  await api.updateProfile(new FormData());
  await api.login("user", "password");
  expect(fetch.mock.calls.map(([, options]) => new Headers(options.headers).get("content-type")))
    .toEqual([null, null, null, "application/json"]);
});
