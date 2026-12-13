import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import {
  type StorageBackend,
  type StorageSnapshot,
  type StorageTransactionContext,
  type StorageTransactionOutcome,
  StoreCorruptionError,
} from "./storage-backend.js";

const BUSY_TIMEOUT_MS = 5_000;
const BASE_SCHEMA_VERSION = 1;

const txDbRegistry = new WeakMap<StorageTransactionContext, DatabaseSync>();

/**
 * Retrieve the active SQLite connection inside a {@link SqliteStorageBackend}
 * transaction. Returns `undefined` for non-SQLite backends.
 */
export function getSqliteTransactionDb(tx: StorageTransactionContext): DatabaseSync | undefined {
  return txDbRegistry.get(tx);
}

export interface SqliteStorageCodec<TEntry, TData> {
  serialize: (nextId: number, entries: Map<string, TEntry>) => TData;
  deserialize: (data: TData) => StorageSnapshot<TEntry>;
  /**
   * Optional per-entry normalizer/validator. When provided, SQLite reads
   * normalize each row directly instead of running a full serialize/deserialize
   * round-trip.
   */
  normalizeEntry?: (entry: TEntry) => TEntry;
}

export interface SqliteStorageLocation {
  dbPath: string;
  scopeKey: string;
  legacyJsonPath?: string;
}

/**
 * Map a store file path to its SQLite database path, scope key, and optional
 * legacy JSON path for one-way migration. Loop and task stores always map to
 * separate SQLite files (`loops.sqlite` vs `tasks.sqlite`).
 */
export function resolveSqliteLocation(filePath: string): SqliteStorageLocation {
  if (filePath.endsWith(".sqlite") || filePath.endsWith(".db")) {
    return { dbPath: filePath, scopeKey: "default" };
  }
  const dir = dirname(filePath);
  const name = basename(filePath);
  const loopSession = /^loops-(.+)\.json$/.exec(name);
  if (loopSession) {
    return {
      dbPath: join(dir, "loops.sqlite"),
      scopeKey: `session:${loopSession[1]}`,
      legacyJsonPath: filePath,
    };
  }
  if (name === "loops.json") {
    return {
      dbPath: join(dir, "loops.sqlite"),
      scopeKey: "project",
      legacyJsonPath: filePath,
    };
  }
  const taskSession = /^tasks-(.+)\.json$/.exec(name);
  if (taskSession) {
    return {
      dbPath: join(dir, "tasks.sqlite"),
      scopeKey: `session:${taskSession[1]}`,
      legacyJsonPath: filePath,
    };
  }
  if (name === "tasks.json") {
    return {
      dbPath: join(dir, "tasks.sqlite"),
      scopeKey: "project",
      legacyJsonPath: filePath,
    };
  }
  const stem = name.endsWith(".json") ? name.slice(0, -".json".length) : name;
  return {
    dbPath: join(dir, `${stem}.sqlite`),
    scopeKey: "default",
    legacyJsonPath: name.endsWith(".json") ? filePath : undefined,
  };
}

function isCorruptionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  const code = (error as { errcode?: number; code?: string }).code;
  return (
    msg.includes("not a database")
    || msg.includes("malformed")
    || msg.includes("corrupt")
    || code === "SQLITE_CORRUPT"
    || code === "SQLITE_NOTADB"
  );
}

function extractStatus(entry: unknown): string | null {
  if (entry && typeof entry === "object" && "status" in entry) {
    const status = (entry as { status?: unknown }).status;
    if (typeof status === "string") return status;
  }
  return null;
}

function extractUpdatedAt(entry: unknown, fallback: number): number {
  if (entry && typeof entry === "object" && "updatedAt" in entry) {
    const updatedAt = (entry as { updatedAt?: unknown }).updatedAt;
    if (typeof updatedAt === "number" && Number.isFinite(updatedAt)) return updatedAt;
  }
  return fallback;
}

export interface SqliteStorageOptions<TEntry, TData> {
  codec: SqliteStorageCodec<TEntry, TData>;
  onInitSchema?: (db: DatabaseSync) => void;
  onDeleteScope?: (db: DatabaseSync, scopeKey: string) => void;
}

export class SqliteStorageBackend<TEntry extends { id: string }, TData> implements StorageBackend<TEntry> {
  readonly kind = "sqlite" as const;
  readonly path: string;
  readonly scopeKey: string;
  readonly legacyJsonPath: string | undefined;

  private readonly db: DatabaseSync;
  private readonly codec: SqliteStorageCodec<TEntry, TData>;
  private readonly onDeleteScope?: (db: DatabaseSync, scopeKey: string) => void;

  // Lazily cached prepared statements eliminate per-operation SQL compilation
  // without paying constructor cost for statements a connection never runs.
  private readonly statements = new Map<string, StatementSync>();

  private lastDataVersion: number | undefined;
  private hasLoaded = false;
  private closed = false;

  constructor(filePath: string, options: SqliteStorageOptions<TEntry, TData>) {
    const location = resolveSqliteLocation(filePath);
    mkdirSync(dirname(location.dbPath), { recursive: true });
    this.path = location.dbPath;
    this.scopeKey = location.scopeKey;
    this.legacyJsonPath = location.legacyJsonPath;
    this.codec = options.codec;
    this.onDeleteScope = options.onDeleteScope;

    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(this.path);
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
      const check = db.prepare("PRAGMA quick_check(1);").get() as { quick_check?: string } | undefined;
      if (check?.quick_check !== "ok") {
        throw new StoreCorruptionError(this.path, new Error(`SQLite quick_check failed: ${check?.quick_check ?? "unknown"}`));
      }
      const versionRow = db.prepare("PRAGMA user_version;").get() as { user_version?: number } | undefined;
      const targetVersion = options.onInitSchema ? BASE_SCHEMA_VERSION + 1 : BASE_SCHEMA_VERSION;
      db.exec("PRAGMA synchronous = FULL;");
      db.exec("PRAGMA foreign_keys = ON;");
      if (Number(versionRow?.user_version ?? 0) < targetVersion) {
        db.exec("PRAGMA journal_mode = WAL;");
        db.exec(`
          CREATE TABLE IF NOT EXISTS scopes (
            scope_key TEXT PRIMARY KEY,
            next_id INTEGER NOT NULL,
            imported_from TEXT,
            updated_at INTEGER NOT NULL
          );
          CREATE TABLE IF NOT EXISTS legacy_imports (
            scope_key TEXT PRIMARY KEY,
            source_path TEXT NOT NULL,
            imported_at INTEGER NOT NULL
          );
          CREATE TABLE IF NOT EXISTS entries (
            scope_key TEXT NOT NULL,
            id TEXT NOT NULL,
            status TEXT,
            payload TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope_key, id)
          );
          CREATE INDEX IF NOT EXISTS idx_entries_scope_status
            ON entries (scope_key, status);
        `);
        options.onInitSchema?.(db);
        db.exec(`PRAGMA user_version = ${targetVersion};`);
      }
    } catch (error) {
      if (db) {
        try { db.close(); } catch { /* ignore close error during failed open */ }
      }
      if (error instanceof StoreCorruptionError) throw error;
      if (isCorruptionError(error)) throw new StoreCorruptionError(this.path, error);
      throw error;
    }
    this.db = db;
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new Error(`SQLite store ${this.path} is closed`);
    }
  }

  private stmt(sql: string): StatementSync {
    let cached = this.statements.get(sql);
    if (!cached) {
      cached = this.db.prepare(sql);
      this.statements.set(sql, cached);
    }
    return cached;
  }

  private readDataVersion(): number {
    const row = this.stmt("PRAGMA data_version;").get() as { data_version?: number } | undefined;
    return Number(row?.data_version ?? 0);
  }

  private parseLegacyJsonFile(jsonPath: string): StorageSnapshot<TEntry> {
    const raw = readFileSync(jsonPath, "utf-8");
    try {
      const data: TData = JSON.parse(raw);
      const snapshot = this.codec.deserialize(data);
      if (!Number.isSafeInteger(snapshot.nextId) || snapshot.nextId < 1) {
        throw new Error(`Invalid legacy nextId: ${String(snapshot.nextId)}`);
      }
      return snapshot;
    } catch (error) {
      throw new StoreCorruptionError(jsonPath, error);
    }
  }

  private loadLegacyJsonSnapshot(jsonPath: string): StorageSnapshot<TEntry> {
    try {
      return this.parseLegacyJsonFile(jsonPath);
    } catch (error) {
      const prevPath = `${jsonPath}.prev`;
      if (existsSync(prevPath)) {
        try {
          return this.parseLegacyJsonFile(prevPath);
        } catch (prevError) {
          throw new StoreCorruptionError(jsonPath, { current: error, previous: prevError });
        }
      }
      throw error;
    }
  }

  private writeScopeUnlocked(
    snapshot: StorageSnapshot<TEntry>,
    prevEntries?: Map<string, TEntry>,
    importedFrom?: string,
  ): void {
    const now = Date.now();
    this.stmt(`
      INSERT INTO scopes (scope_key, next_id, imported_from, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(scope_key) DO UPDATE SET
        next_id = excluded.next_id,
        imported_from = COALESCE(scopes.imported_from, excluded.imported_from),
        updated_at = excluded.updated_at
    `).run(this.scopeKey, snapshot.nextId, importedFrom ?? null, now);

    const upsertEntry = this.stmt(`
      INSERT INTO entries (scope_key, id, status, payload, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(scope_key, id) DO UPDATE SET
        status = excluded.status,
        payload = excluded.payload,
        updated_at = excluded.updated_at
    `);

    if (!prevEntries) {
      this.stmt("DELETE FROM entries WHERE scope_key = ?").run(this.scopeKey);
      for (const [id, entry] of snapshot.entries.entries()) {
        upsertEntry.run(
          this.scopeKey,
          id,
          extractStatus(entry),
          JSON.stringify(entry),
          extractUpdatedAt(entry, now),
        );
      }
      return;
    }

    // Diff-only row writes: reducers replace modified entries immutably, so
    // reference equality identifies unchanged rows without serializing them.
    const deleteEntry = this.stmt("DELETE FROM entries WHERE scope_key = ? AND id = ?");
    for (const id of prevEntries.keys()) {
      if (!snapshot.entries.has(id)) {
        deleteEntry.run(this.scopeKey, id);
      }
    }
    for (const [id, entry] of snapshot.entries.entries()) {
      if (prevEntries.get(id) !== entry) {
        upsertEntry.run(
          this.scopeKey,
          id,
          extractStatus(entry),
          JSON.stringify(entry),
          extractUpdatedAt(entry, now),
        );
      }
    }
  }

  private hasCompletedLegacyImport(): boolean {
    if (this.stmt("SELECT 1 FROM legacy_imports WHERE scope_key = ?").get(this.scopeKey)) return true;
    return Boolean(this.stmt("SELECT 1 FROM scopes WHERE scope_key = ?").get(this.scopeKey));
  }

  private importLegacyJsonIfNeeded(inTransaction: boolean): void {
    if (!this.legacyJsonPath || !existsSync(this.legacyJsonPath)) return;
    if (this.hasCompletedLegacyImport()) return;

    const runImport = () => {
      if (this.hasCompletedLegacyImport() || !this.legacyJsonPath || !existsSync(this.legacyJsonPath)) return;
      const snapshot = this.loadLegacyJsonSnapshot(this.legacyJsonPath);
      this.writeScopeUnlocked(snapshot, undefined, this.legacyJsonPath);
      this.stmt(`
        INSERT OR IGNORE INTO legacy_imports (scope_key, source_path, imported_at)
        VALUES (?, ?, ?)
      `).run(this.scopeKey, this.legacyJsonPath, Date.now());
    };

    if (inTransaction) {
      runImport();
      return;
    }
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      runImport();
      this.db.exec("COMMIT;");
    } catch (error) {
      try { this.db.exec("ROLLBACK;"); } catch { /* ignore */ }
      throw error;
    }
  }

  private readScopeUnlocked(): StorageSnapshot<TEntry> {
    const scopeRow = this.stmt("SELECT next_id FROM scopes WHERE scope_key = ?").get(this.scopeKey) as
      | { next_id: number }
      | undefined;
    if (!scopeRow) return { nextId: 1, entries: new Map() };

    const entryRows = this.stmt("SELECT payload FROM entries WHERE scope_key = ?").all(this.scopeKey) as Array<{
      payload: string;
    }>;
    const parsedEntries = new Map<string, TEntry>();
    try {
      const normalize = this.codec.normalizeEntry;
      if (normalize) {
        for (const row of entryRows) {
          const entry = normalize(JSON.parse(row.payload) as TEntry);
          parsedEntries.set(entry.id, entry);
        }
        return { nextId: Number(scopeRow.next_id), entries: parsedEntries };
      }
      for (const row of entryRows) {
        const entry = JSON.parse(row.payload) as TEntry;
        parsedEntries.set(entry.id, entry);
      }
      const serialized = this.codec.serialize(Number(scopeRow.next_id), parsedEntries);
      return this.codec.deserialize(serialized);
    } catch (error) {
      throw new StoreCorruptionError(this.path, error);
    }
  }

  load(force = false): StorageSnapshot<TEntry> | undefined {
    this.ensureOpen();
    this.importLegacyJsonIfNeeded(false);
    const dataVersion = this.readDataVersion();
    if (!force && this.hasLoaded && dataVersion === this.lastDataVersion) {
      return undefined;
    }
    // Hold a single read transaction so scopes and entries come from one WAL snapshot.
    this.db.exec("BEGIN;");
    try {
      const snapshot = this.readScopeUnlocked();
      const snapshotVersion = this.readDataVersion();
      this.db.exec("COMMIT;");
      this.lastDataVersion = snapshotVersion;
      this.hasLoaded = true;
      return snapshot;
    } catch (error) {
      try { this.db.exec("ROLLBACK;"); } catch { /* ignore */ }
      throw error;
    }
  }

  withTransaction<T>(
    fn: (
      snapshot: StorageSnapshot<TEntry> | undefined,
      tx: StorageTransactionContext,
    ) => StorageTransactionOutcome<T, TEntry>,
  ): T {
    this.ensureOpen();
    this.db.exec("BEGIN IMMEDIATE;");
    const tx: StorageTransactionContext = {
      kind: this.kind,
      path: this.path,
      scopeKey: this.scopeKey,
    };
    txDbRegistry.set(tx, this.db);
    try {
      this.importLegacyJsonIfNeeded(true);
      const loaded = this.readScopeUnlocked();
      const prevEntries = new Map(loaded.entries);
      const outcome = fn(loaded, tx);
      if (outcome.save && outcome.next) {
        this.writeScopeUnlocked(outcome.next, prevEntries);
        this.db.exec("COMMIT;");
        this.lastDataVersion = this.readDataVersion();
        this.hasLoaded = true;
      } else {
        this.db.exec("ROLLBACK;");
        this.lastDataVersion = this.readDataVersion();
        this.hasLoaded = true;
      }
      return outcome.result;
    } catch (error) {
      try { this.db.exec("ROLLBACK;"); } catch { /* already rolled back */ }
      this.hasLoaded = false;
      throw error;
    } finally {
      txDbRegistry.delete(tx);
    }
  }

  /**
   * Run a read-only query against the underlying SQLite connection.
   * Intended for backend-specific extensions (e.g. monitor receipts).
   */
  withReadConnection<T>(fn: (db: DatabaseSync, scopeKey: string) => T): T {
    this.ensureOpen();
    return fn(this.db, this.scopeKey);
  }

  /**
   * Run a standalone write transaction on side tables without rewriting
   * `scopes` or `entries`.
   */
  withWriteConnection<T>(fn: (db: DatabaseSync, scopeKey: string) => T): T {
    this.ensureOpen();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn(this.db, this.scopeKey);
      this.db.exec("COMMIT;");
      return result;
    } catch (error) {
      try { this.db.exec("ROLLBACK;"); } catch { /* already rolled back */ }
      throw error;
    }
  }

  deleteIfEmpty(isEmpty: boolean): boolean {
    if (!isEmpty) return false;
    this.ensureOpen();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const countRow = this.stmt("SELECT COUNT(*) AS cnt FROM entries WHERE scope_key = ?").get(this.scopeKey) as { cnt: number };
      if (Number(countRow.cnt) > 0) {
        this.db.exec("ROLLBACK;");
        return false;
      }
      // Record legacy import marker before removing scopes so an untouched
      // legacy JSON file can never resurrect deleted entries on reopen.
      if (this.legacyJsonPath) {
        this.stmt(`
          INSERT OR IGNORE INTO legacy_imports (scope_key, source_path, imported_at)
          VALUES (?, ?, ?)
        `).run(this.scopeKey, this.legacyJsonPath, Date.now());
      }
      this.onDeleteScope?.(this.db, this.scopeKey);
      const changes = this.stmt("DELETE FROM scopes WHERE scope_key = ?").run(this.scopeKey);
      this.db.exec("COMMIT;");
      this.lastDataVersion = this.readDataVersion();
      this.hasLoaded = true;
      return Number(changes.changes) > 0;
    } catch (error) {
      try { this.db.exec("ROLLBACK;"); } catch { /* ignore */ }
      this.hasLoaded = false;
      throw error;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.statements.clear();
    try {
      this.db.close();
    } catch { /* ignore double-close */ }
  }
}
