import { isAbsolute, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AnyReducerEffect } from "./coordinator.js";
import { JsonFileStorageBackend } from "./json-storage-backend.js";
import { SqliteStorageBackend } from "./sqlite-storage-backend.js";
import {
  type FileStorageMode,
  MemoryStorageBackend,
  resolveStorageMode,
  type StorageBackend,
  type StorageKind,
  type StorageTransactionContext,
  StoreCorruptionError,
} from "./storage-backend.js";

export { StoreCorruptionError };

export interface ReducerResult<TState, TEffect extends AnyReducerEffect = AnyReducerEffect> {
  state: TState;
  effects: TEffect[];
}

/**
 * Per-store glue the base needs to translate between its internal
 * `{ nextId, entries }` representation, the pure reducer's state shape, and the
 * persisted shape. Each is a small, allocation-only function.
 */
export interface ReducerBackedStoreConfig<TEntry extends { id: string }, TState, TEvent, TData, TEffect extends AnyReducerEffect = AnyReducerEffect> {
  /** Directory for `<listId>.json` when constructed with a bare list id. */
  baseDir: string;
  reduce: (state: TState, event: TEvent) => ReducerResult<TState, TEffect>;
  toReducerState: (nextId: number, entries: Map<string, TEntry>) => TState;
  fromReducerState: (state: TState) => { nextId: number; entries: Map<string, TEntry> };
  serialize: (nextId: number, entries: Map<string, TEntry>) => TData;
  deserialize: (data: TData) => { nextId: number; entries: Map<string, TEntry> };
  /** Optional per-entry normalizer so SQLite reads avoid a serialize/deserialize round-trip. */
  normalizeEntry?: (entry: TEntry) => TEntry;
  /** Optional factory to override the default backend selection. */
  createBackend?: (filePath: string) => StorageBackend<TEntry>;
  /** Optional explicit file storage mode override (`json` or `sqlite`). */
  storageMode?: FileStorageMode;
  /** Optional hook to register additional tables when running on SQLite. */
  onInitSqliteSchema?: (db: DatabaseSync) => void;
  /** Allowlisted extra table names created by `onInitSqliteSchema`. */
  sqliteExtraTables?: readonly string[];
  /** Allowlisted extra index names created by `onInitSqliteSchema`. */
  sqliteExtraIndexes?: readonly string[];
  /** Optional hook to clean up side-table rows when an empty scope is deleted. */
  onDeleteSqliteScope?: (db: DatabaseSync, scopeKey: string) => void;
}

/**
 * Shared persistence + reducer-dispatch machinery for the file-backed entity
 * stores (loops, tasks). Delegates locking, signature-gated load, atomic save,
 * and resource cleanup to a {@link StorageBackend}; subclasses add only their
 * entity-specific command methods.
 *
 * Durability boundary: every mutation runs inside {@link withLock}, which
 * commits through the backend after successful mutations. Rejected commands can
 * explicitly skip persistence so normalization during load does not rewrite the
 * backing store. Reducer effects are therefore *not* the persistence mechanism
 * — they are surfaced to {@link onEffects} (default: no-op) so cross-entity
 * effects (e.g. `DISPATCH_EVENT`, `REQUEST_GOAL_VERIFICATION`) can be forwarded
 * by the runtime without being silently dropped at the reducer call site.
 */
export abstract class ReducerBackedStore<
  TEntry extends { id: string },
  TState,
  TEvent,
  TData,
  TEffect extends AnyReducerEffect = AnyReducerEffect,
> {
  protected readonly backend: StorageBackend<TEntry>;
  protected filePath: string | undefined;

  protected nextId = 1;
  protected entries = new Map<string, TEntry>();

  private readonly config: ReducerBackedStoreConfig<TEntry, TState, TEvent, TData, TEffect>;

  constructor(config: ReducerBackedStoreConfig<TEntry, TState, TEvent, TData, TEffect>, listIdOrPath?: string) {
    this.config = config;
    if (!listIdOrPath) {
      this.backend = new MemoryStorageBackend<TEntry>();
      return;
    }
    const filePath = isAbsolute(listIdOrPath)
      ? listIdOrPath
      : listIdOrPath.endsWith(".json") || listIdOrPath.endsWith(".sqlite") || listIdOrPath.endsWith(".db")
        ? join(config.baseDir, listIdOrPath)
        : join(config.baseDir, `${listIdOrPath}.json`);
    const useSqlite = (config.storageMode ?? resolveStorageMode()) === "sqlite"
      || filePath.endsWith(".sqlite")
      || filePath.endsWith(".db");
    this.backend = config.createBackend
      ? config.createBackend(filePath)
      : useSqlite
        ? new SqliteStorageBackend<TEntry, TData>(filePath, {
            codec: {
              serialize: config.serialize,
              deserialize: config.deserialize,
              normalizeEntry: config.normalizeEntry,
            },
            onInitSchema: config.onInitSqliteSchema,
            extraTables: config.sqliteExtraTables,
            extraIndexes: config.sqliteExtraIndexes,
            onDeleteScope: config.onDeleteSqliteScope,
          })
        : new JsonFileStorageBackend<TEntry, TData>(filePath, {
            serialize: config.serialize,
            deserialize: config.deserialize,
          });
    this.filePath = this.backend.path;
    try {
      this.load();
    } catch (error) {
      this.backend.close();
      throw error;
    }
  }

  get storageKind(): StorageKind {
    return this.backend.kind;
  }

  private load(force = false): void {
    const loaded = this.backend.load(force);
    if (!loaded) return;
    this.nextId = loaded.nextId;
    this.entries = loaded.entries;
  }

  protected withLock<T>(
    fn: (tx: StorageTransactionContext) => T,
    shouldSave?: (result: T) => boolean,
  ): T {
    let prevNextId = this.nextId;
    let prevEntries = new Map(this.entries);
    try {
      return this.backend.withTransaction((loaded, tx) => {
        if (loaded) {
          this.nextId = loaded.nextId;
          this.entries = loaded.entries;
        }
        prevNextId = this.nextId;
        prevEntries = new Map(this.entries);
        const result = fn(tx);
        const mutated = this.nextId !== prevNextId
          || prevEntries.size !== this.entries.size
          || Array.from(this.entries.entries()).some(([id, value]) => prevEntries.get(id) !== value);
        const save = shouldSave ? shouldSave(result) : mutated;
        if (!save) {
          this.nextId = prevNextId;
          this.entries = prevEntries;
          return { result, save: false };
        }
        return {
          result,
          next: { nextId: this.nextId, entries: this.entries },
          save: true,
        };
      });
    } catch (error) {
      this.nextId = prevNextId;
      this.entries = prevEntries;
      throw error;
    }
  }

  protected applyReducerEvent(event: TEvent): ReducerResult<TState, TEffect> {
    const result = this.config.reduce(this.config.toReducerState(this.nextId, this.entries), event);
    const { nextId, entries } = this.config.fromReducerState(result.state);
    this.nextId = nextId;
    this.entries = entries;
    if (result.effects.length > 0) this.onEffects(result.effects);
    return result;
  }

  /**
   * Hook for reducer effects. Default no-op: durability is owned by
   * {@link withLock}. Override to forward non-persistence effects.
   */
  protected onEffects(_effects: AnyReducerEffect[]): void { /* no-op by default */ }

  /** Reload (signature-gated) and return the entry, or undefined. */
  get(id: string): TEntry | undefined {
    this.load();
    return this.entries.get(id);
  }

  /** Reload (signature-gated) and return all entries sorted by numeric id. */
  list(): TEntry[] {
    this.load();
    return Array.from(this.entries.values()).sort((a, b) => Number(a.id) - Number(b.id));
  }

  /** Remove the backing state when the store is empty. No-op for memory stores. */
  deleteFileIfEmpty(): boolean {
    this.load();
    return this.backend.deleteIfEmpty(this.entries.size === 0);
  }

  /** Release any open backend handles. Safe to call more than once. */
  dispose(): void {
    this.backend.close();
  }
}
