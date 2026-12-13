import { join, resolve } from "node:path";

export type LoopScope = "memory" | "session" | "project";
export type LoopStorageScope = LoopScope | "custom";

export interface ScopeOptions {
  piLoopEnv?: string;
  loopScope: LoopScope;
  cwd?: string;
}

function sanitizeSessionId(sessionId: string): string {
  return sessionId.replace(/[/\\]/g, "_").replace(/\.\./g, "_");
}

export function resolveLoopStorePath(options: ScopeOptions, sessionId?: string): string | undefined {
  const cwd = options.cwd ?? process.cwd();
  const { piLoopEnv, loopScope } = options;

  if (piLoopEnv === "off") return undefined;
  if (piLoopEnv?.startsWith("/")) return piLoopEnv;
  if (piLoopEnv?.startsWith(".")) return resolve(piLoopEnv);
  if (piLoopEnv) return piLoopEnv;
  if (loopScope === "memory") return undefined;
  if (loopScope === "session" && sessionId) {
    return join(cwd, ".pi", "loops", `loops-${sanitizeSessionId(sessionId)}.json`);
  }
  if (loopScope === "session") return undefined;
  return join(cwd, ".pi", "loops", "loops.json");
}

export function resolveLoopStorageScope(options: ScopeOptions, sessionId?: string): LoopStorageScope {
  if (resolveLoopStorePath(options, sessionId) === undefined) return "memory";
  if (options.piLoopEnv) return "custom";
  return options.loopScope === "session" ? "session" : "project";
}

export function resolveTaskStorePath(options: ScopeOptions, sessionId?: string): string | undefined {
  const cwd = options.cwd ?? process.cwd();
  const { loopScope } = options;

  if (loopScope === "memory") return undefined;
  if (loopScope === "session" && sessionId) {
    return join(cwd, ".pi", "tasks", `tasks-${sanitizeSessionId(sessionId)}.json`);
  }
  if (loopScope === "session") return undefined;
  return join(cwd, ".pi", "tasks", "tasks.json");
}
