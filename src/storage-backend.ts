export type StorageKind = "memory" | "json" | "sqlite";
export type FileStorageMode = "json" | "sqlite";

export function resolveStorageMode(env = process.env.PI_LOOP_STORAGE): FileStorageMode {
  return env?.trim().toLowerCase() === "sqlite" ? "sqlite" : "json";
}

export class StoreCorruptionError extends Error {
  constructor(filePath: string, cause?: unknown) {
    super(`Corrupt store ${filePath}; no valid previous snapshot`, { cause });
    this.name = "StoreCorruptionError";
  }
}

export interface StorageSnapshot<TEntry> {
  nextId: number;
  entries: Map<string, TEntry>;
}

export interface StorageTransactionContext {
  readonly kind: StorageKind;
  readonly path: string | undefined;
  readonly scopeKey: string | undefined;
}

export interface StorageTransactionOutcome<T, TEntry> {
  result: T;
  next?: StorageSnapshot<TEntry>;
  save: boolean;
}

/**
 * Persistence seam owned by {@link ReducerBackedStore}. Concrete backends own
 * locking, durability, cross-process change detection, and resource cleanup;
 * reducers and stores stay free of storage-specific I/O.
 */
export interface StorageBackend<TEntry extends { id: string }> {
  readonly kind: StorageKind;
  readonly path: string | undefined;
  readonly scopeKey: string | undefined;
  /**
   * Load the latest snapshot when backing storage changed (or when `force` is
   * true). Returns `undefined` when nothing changed or no backing state exists.
   */
  load(force?: boolean): StorageSnapshot<TEntry> | undefined;
  /**
   * Run a serialized read-modify-write unit of work. Backends reload fresh
   * state under their write lock, pass it to `fn`, and commit only when
   * `outcome.save` is true.
   */
  withTransaction<T>(
    fn: (
      snapshot: StorageSnapshot<TEntry> | undefined,
      tx: StorageTransactionContext,
    ) => StorageTransactionOutcome<T, TEntry>,
  ): T;
  /** Remove backing state when empty. Returns true if state was removed. */
  deleteIfEmpty(isEmpty: boolean): boolean;
  /** Release any open handles. Idempotent. */
  close(): void;
}

export class MemoryStorageBackend<TEntry extends { id: string }> implements StorageBackend<TEntry> {
  readonly kind = "memory" as const;
  readonly path = undefined;
  readonly scopeKey = undefined;

  load(): StorageSnapshot<TEntry> | undefined {
    return undefined;
  }

  withTransaction<T>(
    fn: (
      snapshot: StorageSnapshot<TEntry> | undefined,
      tx: StorageTransactionContext,
    ) => StorageTransactionOutcome<T, TEntry>,
  ): T {
    return fn(undefined, { kind: this.kind, path: undefined, scopeKey: undefined }).result;
  }

  deleteIfEmpty(): boolean {
    return false;
  }

  close(): void { /* no backing resources */ }
}
