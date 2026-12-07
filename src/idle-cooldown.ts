import { parseLoopDurationMs } from "./loop-expiry.js";

export const DEFAULT_MIN_IDLE_COOLDOWN_MS = 30_000;
export const MAX_IDLE_BACKOFF_MS = 10 * 60_000;

export function resolveMinIdleCooldownMs(raw?: string): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_MIN_IDLE_COOLDOWN_MS;
  const trimmed = raw.trim();
  if (trimmed === "0" || /^0\s*[smhd]$/i.test(trimmed)) return 0;
  try {
    return parseLoopDurationMs(trimmed);
  } catch {
    throw new Error(`Invalid PI_LOOP_MIN_IDLE_COOLDOWN "${raw}". Use 0 or a positive duration like 30s, 2m, or 1h.`);
  }
}

export function computeIdleCooldownMs(minCooldownMs: number, noProgressStreak: number): number {
  if (minCooldownMs <= 0) return 0;
  const streak = Math.max(0, Math.floor(noProgressStreak));
  const cap = Math.max(minCooldownMs, MAX_IDLE_BACKOFF_MS);
  if (streak === 0) return minCooldownMs;
  const factor = 2 ** Math.min(streak, 10);
  return Math.min(minCooldownMs * factor, cap);
}
