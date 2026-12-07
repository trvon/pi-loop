export interface SessionCircuitBreakerLimits {
  maxTurns?: number;
  maxCacheTokens?: number;
}

export interface SessionCircuitTrip {
  kind: "turns" | "cache_tokens";
  observed: number;
  limit: number;
}

export interface TurnUsageSample {
  cacheRead?: number;
  cacheWrite?: number;
}

export interface SessionCircuitBreaker {
  recordTurn(usage?: TurnUsageSample): SessionCircuitTrip | undefined;
  isTripped(): boolean;
  getTrip(): SessionCircuitTrip | undefined;
  reset(): void;
}

function parsePositiveIntEnv(name: string, raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${name} "${raw}". Use a positive integer.`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid ${name} "${raw}". Use a positive integer.`);
  }
  return value;
}

export function resolveSessionCircuitBreakerLimits(env: NodeJS.ProcessEnv): SessionCircuitBreakerLimits {
  return {
    maxTurns: parsePositiveIntEnv("PI_LOOP_MAX_TURNS", env.PI_LOOP_MAX_TURNS),
    maxCacheTokens: parsePositiveIntEnv("PI_LOOP_MAX_CACHE_TOKENS", env.PI_LOOP_MAX_CACHE_TOKENS),
  };
}

export function createSessionCircuitBreaker(limits: SessionCircuitBreakerLimits): SessionCircuitBreaker {
  let turns = 0;
  let cacheTokens = 0;
  let trip: SessionCircuitTrip | undefined;

  return {
    recordTurn(usage?: TurnUsageSample): SessionCircuitTrip | undefined {
      turns += 1;
      const read = usage?.cacheRead;
      const write = usage?.cacheWrite;
      if (typeof read === "number" && Number.isFinite(read) && read > 0) cacheTokens += read;
      if (typeof write === "number" && Number.isFinite(write) && write > 0) cacheTokens += write;

      if (trip) return undefined;
      if (limits.maxTurns !== undefined && turns >= limits.maxTurns) {
        trip = { kind: "turns", observed: turns, limit: limits.maxTurns };
        return trip;
      }
      if (limits.maxCacheTokens !== undefined && cacheTokens >= limits.maxCacheTokens) {
        trip = { kind: "cache_tokens", observed: cacheTokens, limit: limits.maxCacheTokens };
        return trip;
      }
      return undefined;
    },
    isTripped(): boolean {
      return trip !== undefined;
    },
    getTrip(): SessionCircuitTrip | undefined {
      return trip;
    },
    reset(): void {
      turns = 0;
      cacheTokens = 0;
      trip = undefined;
    },
  };
}
