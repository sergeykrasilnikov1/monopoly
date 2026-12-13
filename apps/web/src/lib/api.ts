import type { GameAction, PublicGameState, RoomSummary, RoomUpdate, LawLibraryItem, LawSpec, LawPreview, UserSummary } from "@govnopoly/shared";

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    credentials: "include",
    ...init,
    headers: {
      ...(typeof init?.body === "string" ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await resp.json()) as T & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `Ошибка запроса (${resp.status})`);
  }
  return data;
}

async function postCommand<T>(url: string, payload: object): Promise<T> {
  const commandId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  const request = { method: "POST", body: JSON.stringify({ ...payload, commandId }) };
  try {
    return await jsonRequest<T>(url, request);
  } catch (error) {
    // Retry a lost response once with exactly the same identity.
    if (!(error instanceof TypeError)) throw error;
    return jsonRequest<T>(url, request);
  }
}

export const api = {
  getMe: () => jsonRequest<{ user: UserSummary | null }>("/api/auth/me"),
  login: (username: string, password: string) =>
    jsonRequest<{ user: UserSummary }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  register: (username: string, password: string) =>
    jsonRequest<{ user: UserSummary }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  logout: () => jsonRequest<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  updateProfile: (formData: FormData) =>
    jsonRequest<{ user: UserSummary }>("/api/profile", { method: "POST", body: formData }),
  listRooms: () => jsonRequest<{ rooms: RoomSummary[] }>("/api/rooms"),
  createRoom: (payload: { name: string; capacity: number; turnTimeout: number; aiLawsEnabled: boolean }) =>
    jsonRequest<{ room: { id: number; name: string }; state: PublicGameState }>("/api/rooms", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getRoomByName: (name: string) =>
    jsonRequest<{ state: PublicGameState }>(`/api/rooms/by-name/${encodeURIComponent(name)}`),
  getRoomState: (roomId: number) => jsonRequest<{ state: PublicGameState }>(`/api/rooms/${roomId}/state`),
  sendAction: (roomId: number, action: GameAction, revision?: number, baseVersion?: number) =>
    postCommand<{ state: PublicGameState } | { update: RoomUpdate }>(`/api/rooms/${roomId}/action`, { ...action, revision, baseVersion }),
  previewLaw: (roomId: number, revision: number, request: { prompt?:string; spec?:LawSpec; presetId?:string }) =>
    jsonRequest<LawPreview>(`/api/rooms/${roomId}/preview-law`, { method:"POST", body:JSON.stringify({...request,revision}) }),
  lawProgress: (roomId: number) => jsonRequest<{stage:string}>(`/api/rooms/${roomId}/law-progress`),
  submitLaw: (roomId: number, draftId: string, revision: number) =>
    postCommand<{ state: PublicGameState }>(`/api/rooms/${roomId}/submit-law`, {draftId, revision}),
  listLawPresets: (search="",filter="top") =>
    jsonRequest<{ presets: LawLibraryItem[] }>("/api/laws/library?" + new URLSearchParams({search,filter})),
  feedback: (id:string, fields:{rating?:number;favorite?:boolean}) =>
    jsonRequest<{ok:boolean}>("/api/laws/feedback", {method:"POST", body:JSON.stringify({id,...fields})}),
  fixActiveLaw: (roomId: number, lawId: string, feedback: string) =>
    jsonRequest<{ state: PublicGameState }>(`/api/rooms/${roomId}/fix-law`, {
      method: "POST",
      body: JSON.stringify({ lawId, feedback }),
    }),
  rematch: (roomId: number) =>
    jsonRequest<{ room: { id: number; name: string } }>(`/api/rooms/${roomId}/rematch`, {
      method: "POST",
    }),
  getCardGuide: () =>
    jsonRequest<{
      decks: Array<{
        key: string;
        title: string;
        cards: Array<{ title: string; description: string; inventoryKey: string | null }>;
      }>;
    }>("/api/meta/card-guide"),
};
