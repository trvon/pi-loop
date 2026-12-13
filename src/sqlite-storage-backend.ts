import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  type StorageBackend,
  type StorageSnapshot,
  type StorageTransactionContext,
  type StorageTransactionOutcome,
  StoreCorruptionError,
} from "./storage-backend.js";

const BUSY_TIMEOUT_MS = 5_000;
const DEFAULT_QUICK_CHECK_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_STALE_SCOPE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const STALE_SCOPE_PRUNE_BATCH = 64;
const BASE_SCHEMA_VERSION = 1;
const BASE_TABLES = ["scopes", "legacy_imports", "entries"] as const;
const BASE_INDEXES = ["idx_entries_scope_status"] as const;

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
  if (filePath === ":memory:" || /^file:/i.test(filePath)) {
    throw new Error(`Unsupported SQLite store path: ${filePath}`);
  }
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

function assertNotSymlink(filePath: string): void {
  try {
    if (lstatSync(filePath).isSymbolicLink()) {
      throw new StoreCorruptionError(filePath, new Error(`Refusing to follow symlink store path: ${filePath}`));
    }
  } catch (error) {
    if (error instanceof StoreCorruptionError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

function tightenFilePermissions(filePath: string): void {
  if (process.platform === "win32") return;
  try {
    chmodSync(filePath, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

function ensurePrivateDbFile(dbPath: string): void {
  assertNotSymlink(dbPath);
  if (process.platform === "win32") return;
  const fd = openSync(dbPath, "a", 0o600);
  closeSync(fd);
  tightenFilePermissions(dbPath);
}

function isCorruptionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  const code = (error as { errcode?: number; code?: string }).code;
  return (
    msg.includes("not a database")
    || msg.includes("malformed")
    || msg.includes("corrupt")
    || msg.includes("no such table")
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

interface SqliteMasterRow {
  type: string;
  name: string;
  sql: string | null;
}

/**
 * Inspect `sqlite_master` to reject triggers, views, virtual tables, and
 * unexpected schema objects (defending against pre-planted malicious DBs in
 * untrusted repositories). Returns the set of existing allowlisted table names.
 */
function inspectSchemaObjects(
  db: DatabaseSync,
  dbPath: string,
  allowedTables: ReadonlySet<string>,
  allowedIndexes: ReadonlySet<string>,
): Set<string> {
  const rows = db.prepare("SELECT type, name, sql FROM sqlite_master").all() as unknown as SqliteMasterRow[];
  const existingTables = new Set<string>();
  for (const row of rows) {
    if (row.type === "table") {
      if (row.name.startsWith("sqlite_")) continue;
      if (!allowedTables.has(row.name)) {
        throw new StoreCorruptionError(dbPath, new Error(`Unexpected SQLite table: ${row.name}`));
      }
      if (row.sql && /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(row.sql)) {
        throw new StoreCorruptionError(dbPath, new Error(`Virtual SQLite table not permitted: ${row.name}`));
      }
      existingTables.add(row.name);
      continue;
    }
    if (row.type === "index") {
      if (row.name.startsWith("sqlite_")) continue;
      if (!allowedIndexes.has(row.name)) {
        throw new StoreCorruptionError(dbPath, new Error(`Unexpected SQLite index: ${row.name}`));
      }
      continue;
    }
    throw new StoreCorruptionError(dbPath, new Error(`Disallowed SQLite schema object (${row.type}): ${row.name}`));
  }
  return existingTables;
}

export interface SqliteStorageOptions<TEntry, TData> {
  codec: SqliteStorageCodec<TEntry, TData>;
  onInitSchema?: (db: DatabaseSync) => void;
  extraTables?: readonly string[];
  extraIndexes?: readonly string[];
  onDeleteScope?: (db: DatabaseSync, scopeKey: string) => void;
  /** Maximum database file size in bytes for running full-file `PRAGMA quick_check(1)` on open (default 8 MiB). */
  quickCheckMaxBytes?: number;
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

    const allowedTables = new Set<string>([...BASE_TABLES, ...(options.extraTables ?? [])]);
    const allowedIndexes = new Set<string>([...BASE_INDEXES, ...(options.extraIndexes ?? [])]);
    const requiredTables = [...allowedTables];

    let db: DatabaseSync | undefined;
    try {
      ensurePrivateDbFile(this.path);
      db = new DatabaseSync(this.path, { defensive: true });
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
      // Disable trusted_schema before any schema or integrity query so untrusted
      // repo databases cannot execute triggers/views/SQL functions on open.
      db.exec("PRAGMA trusted_schema = OFF;");
      const quickCheckMaxBytes = options.quickCheckMaxBytes ?? DEFAULT_QUICK_CHECK_MAX_BYTES;
      const dbSizeBytes = statSync(this.path).size;
      if (dbSizeBytes <= quickCheckMaxBytes) {
        const check = db.prepare("PRAGMA quick_check(1);").get() as { quick_check?: string } | undefined;
        if (check?.quick_check !== "ok") {
          throw new StoreCorruptionError(this.path, new Error(`SQLite quick_check failed: ${check?.quick_check ?? "unknown"}`));
        }
      }
      const existingTables = inspectSchemaObjects(db, this.path, allowedTables, allowedIndexes);
      const missingRequired = requiredTables.some((table) => !existingTables.has(table));

      const versionRow = db.prepare("PRAGMA user_version;").get() as { user_version?: number } | undefined;
      const targetVersion = options.onInitSchema ? BASE_SCHEMA_VERSION + 1 : BASE_SCHEMA_VERSION;
      db.exec("PRAGMA synchronous = FULL;");
      db.exec("PRAGMA foreign_keys = ON;");

      const journalRow = db.prepare("PRAGMA journal_mode;").get() as { journal_mode?: string } | undefined;
      if (journalRow?.journal_mode?.toLowerCase() !== "wal") {
        db.exec("PRAGMA journal_mode = WAL;");
      }
      tightenFilePermissions(`${this.path}-wal`);
      tightenFilePermissions(`${this.path}-shm`);

      if (missingRequired || Number(versionRow?.user_version ?? 0) < targetVersion) {
        db.exec("BEGIN IMMEDIATE;");
        try {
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
          db.exec("COMMIT;");
        } catch (error) {
          try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
          throw error;
        }
        const postInitTables = inspectSchemaObjects(db, this.path, allowedTables, allowedIndexes);
        for (const required of requiredTables) {
          if (!postInitTables.has(required)) {
            throw new StoreCorruptionError(this.path, new Error(`Missing required SQLite table: ${required}`));
          }
        }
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
    assertNotSymlink(jsonPath);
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

    const nextId = Number(scopeRow.next_id);
    if (!Number.isSafeInteger(nextId) || nextId < 1) {
      throw new StoreCorruptionError(this.path, new Error(`Invalid persisted next_id: ${String(scopeRow.next_id)}`));
    }

    const entryRows = this.stmt("SELECT id, payload FROM entries WHERE scope_key = ?").all(this.scopeKey) as Array<{
      id: string;
      payload: string;
    }>;
    const parsedEntries = new Map<string, TEntry>();
    try {
      const normalize = this.codec.normalizeEntry;
      for (const row of entryRows) {
        const parsed = JSON.parse(row.payload) as TEntry;
        if (!parsed || typeof parsed !== "object" || parsed.id !== row.id) {
          throw new Error(`Persisted entry id mismatch for row ${row.id}`);
        }
        const entry = normalize ? normalize(parsed) : parsed;
        parsedEntries.set(entry.id, entry);
      }
      if (normalize) {
        return { nextId, entries: parsedEntries };
      }
      const serialized = this.codec.serialize(nextId, parsedEntries);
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
        // Capture data_version while holding the write lock: our own COMMIT
        // does not advance our data_version, whereas any peer commit after
        // COMMIT will advance it so the next read reloads reliably.
        const versionBeforeCommit = this.readDataVersion();
        this.db.exec("COMMIT;");
        this.lastDataVersion = versionBeforeCommit;
        this.hasLoaded = true;
      } else {
        const versionBeforeRollback = this.readDataVersion();
        this.db.exec("ROLLBACK;");
        this.lastDataVersion = versionBeforeRollback;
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
      this.pruneStaleEmptyScopesUnlocked(Date.now() - DEFAULT_STALE_SCOPE_MAX_AGE_MS);
      const versionBeforeCommit = this.readDataVersion();
      this.db.exec("COMMIT;");
      this.lastDataVersion = versionBeforeCommit;
      this.hasLoaded = true;
      return Number(changes.changes) > 0;
    } catch (error) {
      try { this.db.exec("ROLLBACK;"); } catch { /* ignore */ }
      this.hasLoaded = false;
      throw error;
    }
  }

  private pruneStaleEmptyScopesUnlocked(cutoffMs: number): number {
    // Opportunistically retire stale empty session scopes (never deleting
    // scopes with entries, receipts, or non-session project/default scopes).
    const hasReceiptsTable = Boolean(
      this.stmt("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workflow_monitor_receipts'").get(),
    );
    const selectSql = hasReceiptsTable
      ? `
        SELECT s.scope_key FROM scopes s
        WHERE s.scope_key LIKE 'session:%'
          AND s.scope_key != ?
          AND s.updated_at < ?
          AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.scope_key = s.scope_key)
          AND NOT EXISTS (SELECT 1 FROM workflow_monitor_receipts r WHERE r.scope_key = s.scope_key)
        LIMIT ?
      `
      : `
        SELECT s.scope_key FROM scopes s
        WHERE s.scope_key LIKE 'session:%'
          AND s.scope_key != ?
          AND s.updated_at < ?
          AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.scope_key = s.scope_key)
        LIMIT ?
      `;
    const candidates = this.stmt(selectSql).all(this.scopeKey, cutoffMs, STALE_SCOPE_PRUNE_BATCH) as Array<{ scope_key: string }>;
    if (candidates.length === 0) return 0;

    const deleteScope = this.stmt("DELETE FROM scopes WHERE scope_key = ?");
    let pruned = 0;
    for (const { scope_key: scopeKey } of candidates) {
      this.onDeleteScope?.(this.db, scopeKey);
      pruned += Number(deleteScope.run(scopeKey).changes);
    }
    return pruned;
  }

  /**
   * Prune up to 64 stale empty `session:*` scopes older than `maxAgeMs`
   * (default 30 days) that hold no entries or monitor receipts.
   */
  pruneStaleEmptyScopes(maxAgeMs = DEFAULT_STALE_SCOPE_MAX_AGE_MS, now = Date.now()): number {
    this.ensureOpen();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const pruned = this.pruneStaleEmptyScopesUnlocked(now - maxAgeMs);
      this.db.exec("COMMIT;");
      return pruned;
    } catch (error) {
      try { this.db.exec("ROLLBACK;"); } catch { /* ignore */ }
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

export interface ReadOnlySqliteOptions {
  extraTables?: readonly string[];
  extraIndexes?: readonly string[];
  /** Maximum database file size in bytes for running full-file `PRAGMA quick_check(1)` on open (default 8 MiB). */
  quickCheckMaxBytes?: number;
}

/**
 * Open a SQLite store path strictly read-only without creating files, running
 * migrations, or importing legacy JSON. Returns `undefined` when the backing
 * SQLite file does not exist.
 */
export function withReadOnlySqlite<T>(
  filePath: string,
  options: ReadOnlySqliteOptions,
  fn: (db: DatabaseSync, scopeKey: string, existingTables: ReadonlySet<string>) => T,
): T | undefined {
  const location = resolveSqliteLocation(filePath);
  assertNotSymlink(location.dbPath);
  if (!existsSync(location.dbPath)) return undefined;

  const allowedTables = new Set<string>([...BASE_TABLES, ...(options.extraTables ?? [])]);
  const allowedIndexes = new Set<string>([...BASE_INDEXES, ...(options.extraIndexes ?? [])]);
  const hasWalSidecars = existsSync(`${location.dbPath}-wal`) || existsSync(`${location.dbPath}-shm`);
  // When no WAL sidecars exist, open with immutable=1 so SQLite does not create
  // -wal/-shm sidecar files in the store directory during a read-only lookup.
  const openTarget = hasWalSidecars ? location.dbPath : `${pathToFileURL(location.dbPath).href}?mode=ro&immutable=1`;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(openTarget, { readOnly: true, defensive: true });
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
    db.exec("PRAGMA trusted_schema = OFF;");
    const quickCheckMaxBytes = options.quickCheckMaxBytes ?? DEFAULT_QUICK_CHECK_MAX_BYTES;
    if (statSync(location.dbPath).size <= quickCheckMaxBytes) {
      const check = db.prepare("PRAGMA quick_check(1);").get() as { quick_check?: string } | undefined;
      if (check?.quick_check !== "ok") {
        throw new StoreCorruptionError(location.dbPath, new Error(`SQLite quick_check failed: ${check?.quick_check ?? "unknown"}`));
      }
    }
    const existingTables = inspectSchemaObjects(db, location.dbPath, allowedTables, allowedIndexes);
    return fn(db, location.scopeKey, existingTables);
  } catch (error) {
    if (error instanceof StoreCorruptionError) throw error;
    if (isCorruptionError(error)) throw new StoreCorruptionError(location.dbPath, error);
    throw error;
  } finally {
    if (db) {
      try { db.close(); } catch { /* ignore close error */ }
    }
  }
}
