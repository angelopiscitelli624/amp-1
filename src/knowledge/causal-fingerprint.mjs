import { createHash } from "node:crypto";

/** @param {unknown} value */
export function causalFingerprint(value) {
  // Stable across PostgreSQL JSONB key reordering and across process restarts.
  const text = JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0)) : item);
  return createHash("sha256").update(text).digest("hex");
}
