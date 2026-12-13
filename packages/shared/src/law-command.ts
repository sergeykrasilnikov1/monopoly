function boundedData(data: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (data === null || typeof data === "boolean" || typeof data === "string" || Number.isFinite(data)) return true;
  if (typeof data !== "object") return false;
  return Object.entries(data).every(([key, value]) =>
    !["constructor", "prototype", "__proto__"].includes(key) && boundedData(value, depth + 1));
}

export function validLawActionName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 64;
}

export function validLawPayload(data: unknown): data is Record<string, unknown> {
  return Boolean(data) && typeof data === "object" && !Array.isArray(data)
    && boundedData(data) && JSON.stringify(data).length <= 4096;
}
