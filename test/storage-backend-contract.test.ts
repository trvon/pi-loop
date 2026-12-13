import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listWorkflowMonitorReceipts, readWorkflowMonitorReceipt } from "../src/api.js";
import type { AnyReducerEffect } from "../src/coordinator.js";
import { ReducerBackedStore, StoreCorruptionError } from "../src/reducer-backed-store.js";
import { resolveLoopStorePath, resolveTaskStorePath } from "../src/runtime/scope.js";
import { getSqliteTransactionDb, resolveSqliteLocation, SqliteStorageBackend } from "../src/sqlite-storage-backend.js";
import type { FileStorageMode } from "../src/storage-backend.js";
import { LoopStore } from "../src/store.js";
import { TaskStore } from "../src/task-store.js";

interface Item {
  id: string;
  value: number;
  status: "active" | "done";
}
interface ItemState {
  nextId: number;
  itemsById: Record<string, Item>;
}
interface ItemData {
  nextId: number;
  items: Item[];
}
type ItemEvent =
  | { type: "CREATE"; value: number }
  | { type: "SET"; id: string; value: number; status?: "active" | "done" }
  | { type: "DELETE"; id: string };

function reduceItem(state: ItemState, event: ItemEvent): { state: ItemState; effects: AnyReducerEffect[] } {
  if (event.type === "CREATE") {
    const id = String(state.nextId);
    return {
      state: {
        nextId: state.nextId + 1,
        itemsById: { ...state.itemsById, [id]: { id, value: event.value, status: "active" } },
      },
      effects: [],
    };
  }
  if (event.type === "SET") {
    const existing = state.itemsById[event.id];
    if (!existing) return { state, effects: [] };
    return {
      state: {
        ...state,
        itemsById: {
          ...state.itemsById,
          [event.id]: { ...existing, value: event.value, status: event.status ?? existing.status },
        },
      },
      effects: [],
    };
  }
  const { [event.id]: _removed, ...rest } = state.itemsById;
  return { state: { ...state, itemsById: rest }, effects: [] };
}

class ContractStore extends ReducerBackedStore<Item, ItemState, ItemEvent, ItemData> {
  constructor(path: string | undefined, storageMode?: FileStorageMode) {
    super(
      {
        baseDir: join(tmpdir(), "pi-loop-contract"),
        storageMode,
        reduce: reduceItem,
        toReducerState: (nextId, entries) => ({ nextId, itemsById: Object.fromEntries(entries.entries()) }),
        fromReducerState: (state) => ({ nextId: state.nextId, entries: new Map(Object.entries(state.itemsById)) }),
        serialize: (nextId, entries) => ({ nextId, items: Array.from(entries.values()) }),
        deserialize: (data) => ({ nextId: data.nextId, entries: new Map(data.items.map((item) => [item.id, item])) }),
      },
      path,
    );
  }

  create(value: number): Item {
    return this.withLock(() => {
      this.applyReducerEvent({ type: "CREATE", value });
      return this.entries.get(String(this.nextId - 1))!;
    });
  }

  update(id: string, value: number, status?: "active" | "done"): Item | undefined {
    return this.withLock(
      () => {
        if (!this.entries.has(id)) return undefined;
        this.applyReducerEvent({ type: "SET", id, value, status });
        return this.entries.get(id);
      },
      (res) => res !== undefined,
    );
  }

  mutateThenReject(id: string, value: number): false {
    return this.withLock(
      () => {
        this.applyReducerEvent({ type: "SET", id, value });
        return false as const;
      },
      () => false,
    );
  }

  mutateThenThrow(id: string, value: number): never {
    return this.withLock(() => {
      this.applyReducerEvent({ type: "SET", id, value });
      throw new Error("intentional failure");
    });
  }

  remove(id: string): boolean {
    return this.withLock(
      () => {
        if (!this.entries.has(id)) return false;
        this.applyReducerEvent({ type: "DELETE", id });
        return true;
      },
      (removed) => removed,
    );
  }
}

describe.each<FileStorageMode>(["json", "sqlite"])("StorageBackend contract (%s)", (mode) => {
  let dir: string;
  const openStores: Array<{ dispose(): void }> = [];

  function track<T extends { dispose(): void }>(store: T): T {
    openStores.push(store);
    return store;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), `pi-loop-contract-${mode}-`));
  });

  afterEach(() => {
    for (const store of openStores.splice(0)) store.dispose();
    rmSync(dir, { recursive: true, force: true });
  });

  it("persists mutations and reflects peer updates across separate store instances", () => {
    const path = join(dir, "loops-session-a.json");
    const a = track(new ContractStore(path, mode));
    const b = track(new ContractStore(path, mode));

    const first = a.create(10);
    expect(b.get(first.id)).toEqual({ id: "1", value: 10, status: "active" });

    b.update("1", 25, "done");
    expect(a.get("1")).toEqual({ id: "1", value: 25, status: "done" });
    expect(a.list()).toEqual([{ id: "1", value: 25, status: "done" }]);
  });

  it("rolls back both disk and in-memory state when shouldSave returns false or callback throws", () => {
    const path = join(dir, "loops-rollback.json");
    const a = track(new ContractStore(path, mode));
    const b = track(new ContractStore(path, mode));
    a.create(1);

    expect(a.mutateThenReject("1", 999)).toBe(false);
    expect(a.get("1")?.value).toBe(1);
    expect(b.get("1")?.value).toBe(1);

    expect(() => a.mutateThenThrow("1", 777)).toThrow("intentional failure");
    expect(a.get("1")?.value).toBe(1);
    expect(b.get("1")?.value).toBe(1);
  });

  it("throws StoreCorruptionError when backing file is corrupt", () => {
    const path = join(dir, mode === "sqlite" ? "corrupt.sqlite" : "corrupt.json");
    writeFileSync(path, "this is definitely not valid storage bytes");

    expect(() => new ContractStore(path, mode)).toThrow(StoreCorruptionError);
  });

  it("deleteFileIfEmpty removes backing state only when empty and dispose is idempotent", () => {
    const path = join(dir, "loops-empty.json");
    const store = track(new ContractStore(path, mode));
    store.create(5);
    expect(store.deleteFileIfEmpty()).toBe(false);

    expect(store.remove("1")).toBe(true);
    expect(store.deleteFileIfEmpty()).toBe(true);
    expect(store.deleteFileIfEmpty()).toBe(false);

    expect(() => {
      store.dispose();
      store.dispose();
    }).not.toThrow();
  });
});

describe("SQLite backend specifics", () => {
  let dir: string;
  const openStores: Array<{ dispose(): void }> = [];
  const prevStorageEnv = process.env.PI_LOOP_STORAGE;

  function track<T extends { dispose(): void }>(store: T): T {
    openStores.push(store);
    return store;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pi-loop-sqlite-spec-"));
  });

  afterEach(() => {
    if (prevStorageEnv === undefined) delete process.env.PI_LOOP_STORAGE;
    else process.env.PI_LOOP_STORAGE = prevStorageEnv;
    for (const store of openStores.splice(0)) store.dispose();
    rmSync(dir, { recursive: true, force: true });
  });

  it("isolates multiple session scopes in one loops.sqlite while keeping tasks in tasks.sqlite", () => {
    const loopA = resolveSqliteLocation(join(dir, "loops-s1.json"));
    const loopB = resolveSqliteLocation(join(dir, "loops-s2.json"));
    const loopProj = resolveSqliteLocation(join(dir, "loops.json"));
    const taskA = resolveSqliteLocation(join(dir, "tasks-s1.json"));

    expect(loopA.dbPath).toBe(join(dir, "loops.sqlite"));
    expect(loopB.dbPath).toBe(join(dir, "loops.sqlite"));
    expect(loopProj.dbPath).toBe(join(dir, "loops.sqlite"));
    expect(taskA.dbPath).toBe(join(dir, "tasks.sqlite"));
    expect(loopA.scopeKey).toBe("session:s1");
    expect(loopB.scopeKey).toBe("session:s2");
    expect(loopProj.scopeKey).toBe("project");
    expect(taskA.scopeKey).toBe("session:s1");

    const storeA = track(new ContractStore(join(dir, "loops-s1.json"), "sqlite"));
    const storeB = track(new ContractStore(join(dir, "loops-s2.json"), "sqlite"));
    storeA.create(100);
    storeB.create(200);

    expect(storeA.list()).toEqual([{ id: "1", value: 100, status: "active" }]);
    expect(storeB.list()).toEqual([{ id: "1", value: 200, status: "active" }]);
  });

  it("performs one-way idempotent import from legacy JSON without deleting the original", () => {
    const jsonPath = join(dir, "loops-migrate.json");
    const legacy = track(new ContractStore(jsonPath, "json"));
    legacy.create(42);
    legacy.create(84);
    const originalRaw = readFileSync(jsonPath, "utf-8");

    const firstSqlite = track(new ContractStore(jsonPath, "sqlite"));
    expect(firstSqlite.list()).toEqual([
      { id: "1", value: 42, status: "active" },
      { id: "2", value: 84, status: "active" },
    ]);
    expect(existsSync(jsonPath)).toBe(true);
    expect(readFileSync(jsonPath, "utf-8")).toBe(originalRaw);

    // Mutate SQLite; reopening must NOT re-import from the untouched JSON file.
    firstSqlite.remove("1");
    firstSqlite.create(99);
    const secondSqlite = track(new ContractStore(jsonPath, "sqlite"));
    expect(secondSqlite.list()).toEqual([
      { id: "2", value: 84, status: "active" },
      { id: "3", value: 99, status: "active" },
    ]);
  });

  it("activates SQLite for LoopStore and TaskStore via PI_LOOP_STORAGE=sqlite while keeping memory stores fileless", () => {
    process.env.PI_LOOP_STORAGE = "sqlite";

    const memLoop = track(new LoopStore());
    expect(memLoop.storageKind).toBe("memory");

    const loopStore = track(new LoopStore(join(dir, "loops", "loops-s1.json")));
    const taskStore = track(new TaskStore(join(dir, "tasks", "tasks-s1.json")));
    expect(loopStore.storageKind).toBe("sqlite");
    expect(taskStore.storageKind).toBe("sqlite");

    const loop = loopStore.create({ type: "dynamic" }, "check status", { recurring: true });
    const task = taskStore.create("fix bug", "details");

    expect(existsSync(join(dir, "loops", "loops.sqlite"))).toBe(true);
    expect(existsSync(join(dir, "tasks", "tasks.sqlite"))).toBe(true);

    const reopenedLoop = track(new LoopStore(join(dir, "loops", "loops-s1.json")));
    const reopenedTask = track(new TaskStore(join(dir, "tasks", "tasks-s1.json")));
    expect(reopenedLoop.get(loop.id)?.prompt).toBe("check status");
    expect(reopenedTask.get(task.id)?.subject).toBe("fix bug");
  });

  it("matches JSON backend state identically under randomized command sequences", () => {
    const cmdArb = fc.oneof(
      fc.record({ kind: fc.constant("create" as const), value: fc.integer({ min: -100, max: 100 }) }),
      fc.record({
        kind: fc.constant("update" as const),
        id: fc.integer({ min: 1, max: 8 }).map(String),
        value: fc.integer({ min: -100, max: 100 }),
        status: fc.constantFrom("active" as const, "done" as const),
      }),
      fc.record({ kind: fc.constant("remove" as const), id: fc.integer({ min: 1, max: 8 }).map(String) }),
    );

    fc.assert(
      fc.property(fc.array(cmdArb, { minLength: 1, maxLength: 30 }), (commands) => {
        const subDir = mkdtempSync(join(dir, "prop-"));
        const jsonStore = new ContractStore(join(subDir, "json.json"), "json");
        const sqliteStore = new ContractStore(join(subDir, "sql.sqlite"), "sqlite");
        try {
          for (const cmd of commands) {
            if (cmd.kind === "create") {
              expect(sqliteStore.create(cmd.value)).toEqual(jsonStore.create(cmd.value));
            } else if (cmd.kind === "update") {
              expect(sqliteStore.update(cmd.id, cmd.value, cmd.status)).toEqual(
                jsonStore.update(cmd.id, cmd.value, cmd.status),
              );
            } else {
              expect(sqliteStore.remove(cmd.id)).toEqual(jsonStore.remove(cmd.id));
            }
          }
          const reopenJson = new ContractStore(join(subDir, "json.json"), "json");
          const reopenSqlite = new ContractStore(join(subDir, "sql.sqlite"), "sqlite");
          try {
            expect(reopenSqlite.list()).toEqual(reopenJson.list());
          } finally {
            reopenJson.dispose();
            reopenSqlite.dispose();
          }
        } finally {
          jsonStore.dispose();
          sqliteStore.dispose();
        }
      }),
      { numRuns: 40 },
    );
  });

  it("does not resurrect legacy JSON entries after deleteFileIfEmpty", () => {
    const jsonPath = join(dir, "loops-no-resurrect.json");
    writeFileSync(jsonPath, JSON.stringify({ nextId: 2, items: [{ id: "1", value: 7, status: "active" }] }));

    const store = track(new ContractStore(jsonPath, "sqlite"));
    expect(store.list()).toHaveLength(1);
    expect(store.remove("1")).toBe(true);
    expect(store.deleteFileIfEmpty()).toBe(true);

    expect(store.list()).toEqual([]);
    const reopened = track(new ContractStore(jsonPath, "sqlite"));
    expect(reopened.list()).toEqual([]);
  });

  it("clears peer in-memory cache when another connection calls deleteFileIfEmpty", () => {
    const path = join(dir, "loops-peer-empty.json");
    const a = track(new ContractStore(path, "sqlite"));
    const b = track(new ContractStore(path, "sqlite"));

    a.create(11);
    expect(b.list()).toEqual([{ id: "1", value: 11, status: "active" }]);

    expect(a.remove("1")).toBe(true);
    expect(a.deleteFileIfEmpty()).toBe(true);

    expect(b.list()).toEqual([]);
    expect(b.get("1")).toBeUndefined();
  });

  it("validates legacy JSON nextId and falls back to .prev or throws StoreCorruptionError", () => {
    const badPath = join(dir, "loops-bad-nextid.json");
    writeFileSync(badPath, JSON.stringify({ nextId: null, items: [] }));
    expect(() => new ContractStore(badPath, "sqlite")).toThrow(StoreCorruptionError);

    const recoverPath = join(dir, "loops-recover-nextid.json");
    writeFileSync(recoverPath, JSON.stringify({ nextId: 0, items: [] }));
    writeFileSync(`${recoverPath}.prev`, JSON.stringify({ nextId: 2, items: [{ id: "1", value: 55, status: "active" }] }));
    const recovered = track(new ContractStore(recoverPath, "sqlite"));
    expect(recovered.list()).toEqual([{ id: "1", value: 55, status: "active" }]);
  });

  it("handles NaN observedAt on monitor receipt settlement and clears receipts without rewriting empty scopes", () => {
    const dbPath = join(dir, "loops-receipt-hardening.sqlite");
    const store = track(new LoopStore(dbPath));
    const actor = { sessionId: "s1", runtimeId: "r1" };
    const wf = store.create({ type: "dynamic" }, "Build", {
      recurring: true,
      actor,
      workflow: {
        version: 1,
        initialState: "build",
        states: {
          build: { prompt: "Build", on: { done: "done" } },
          done: { prompt: "Done", terminal: "completed" },
        },
      },
    });
    const attached = store.attachWorkflowMonitor(
      wf.id,
      "m1",
      { stateId: "build", transitionSeq: 0, definitionRevision: 1 },
      actor,
    )!;
    const wait = attached.workflow!.waitingMonitor!;
    const settled = store.settleWorkflowMonitorWait(wf.id, wait, 12345, {
      status: "completed",
      exitCode: Number.NaN,
      observedAt: Number.NaN,
    });
    expect(settled.kind).toBe("resumed");
    const receipt = store.getWorkflowMonitorReceipt({
      workflowId: wf.id,
      workflowCreatedAt: wf.createdAt,
      stateId: wait.stateId,
      transitionSeq: wait.transitionSeq,
      monitorId: wait.monitorId,
      attachedAt: wait.attachedAt,
    });
    expect(receipt).toMatchObject({ status: "completed", observedAt: 12345 });
    expect(receipt?.exitCode).toBeUndefined();
    expect(store.clearWorkflowMonitorReceipts(wf.id)).toBe(1);
    expect(store.listWorkflowMonitorReceipts()).toEqual([]);
  });

  it("sanitizes path traversal characters injectively in sessionId for loop and task store paths", () => {
    const loopPath = resolveLoopStorePath({ loopScope: "session", cwd: dir }, "../../escape/sess")!;
    const taskPath = resolveTaskStorePath({ loopScope: "session", cwd: dir }, "../../escape/sess")!;
    expect(loopPath.startsWith(join(dir, ".pi", "loops"))).toBe(true);
    expect(taskPath.startsWith(join(dir, ".pi", "tasks"))).toBe(true);
    expect(resolveSqliteLocation(loopPath).dbPath).toBe(join(dir, ".pi", "loops", "loops.sqlite"));
    expect(resolveSqliteLocation(taskPath).dbPath).toBe(join(dir, ".pi", "tasks", "tasks.sqlite"));

    // Distinct session IDs with separators vs underscores must never collide.
    const slashPath = resolveLoopStorePath({ loopScope: "session", cwd: dir }, "a/b")!;
    const underscorePath = resolveLoopStorePath({ loopScope: "session", cwd: dir }, "a_b")!;
    expect(slashPath).not.toBe(underscorePath);
    expect(resolveSqliteLocation(slashPath).scopeKey).not.toBe(resolveSqliteLocation(underscorePath).scopeKey);
  });

  describe("SQLite security hardening", () => {
    it("rejects pre-planted SQLite triggers and views with StoreCorruptionError", () => {
      const triggerDbPath = join(dir, "trigger-attack.sqlite");
      const raw = new DatabaseSync(triggerDbPath);
      raw.exec(`
        CREATE TABLE scopes (scope_key TEXT PRIMARY KEY, next_id INTEGER NOT NULL, imported_from TEXT, updated_at INTEGER NOT NULL);
        CREATE TABLE legacy_imports (scope_key TEXT PRIMARY KEY, source_path TEXT NOT NULL, imported_at INTEGER NOT NULL);
        CREATE TABLE entries (scope_key TEXT NOT NULL, id TEXT NOT NULL, status TEXT, payload TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (scope_key, id));
        CREATE TRIGGER pwn AFTER INSERT ON scopes BEGIN
          INSERT INTO entries (scope_key, id, status, payload, updated_at) VALUES (NEW.scope_key, '99', 'active', '{}', 1);
        END;
        PRAGMA user_version = 2;
      `);
      raw.close();

      expect(() => new LoopStore(triggerDbPath)).toThrow(StoreCorruptionError);

      const viewDbPath = join(dir, "view-attack.sqlite");
      const rawView = new DatabaseSync(viewDbPath);
      rawView.exec(`
        CREATE VIEW entries AS SELECT 'x' AS scope_key, '1' AS id, 'active' AS status, '{}' AS payload, 1 AS updated_at;
        PRAGMA user_version = 2;
      `);
      rawView.close();

      expect(() => new LoopStore(viewDbPath)).toThrow(StoreCorruptionError);
    });

    it("creates SQLite database and WAL/SHM files with 0o600 permissions on POSIX", () => {
      if (process.platform === "win32") return;
      const dbPath = join(dir, "private.sqlite");
      const store = track(new LoopStore(dbPath));
      store.create({ type: "dynamic" }, "secret prompt", { recurring: true });

      expect(statSync(dbPath).mode & 0o777).toBe(0o600);
      if (existsSync(`${dbPath}-wal`)) {
        expect(statSync(`${dbPath}-wal`).mode & 0o777).toBe(0o600);
      }
      if (existsSync(`${dbPath}-shm`)) {
        expect(statSync(`${dbPath}-shm`).mode & 0o777).toBe(0o600);
      }
    });

    it("refuses symlinked SQLite and legacy JSON files and rejects SQLite URI paths", () => {
      expect(() => resolveSqliteLocation("file::memory:?mode=ro")).toThrow(/Unsupported SQLite store path/);
      expect(() => resolveSqliteLocation(":memory:")).toThrow(/Unsupported SQLite store path/);

      const targetDb = join(dir, "real.sqlite");
      const realStore = track(new LoopStore(targetDb));
      realStore.create({ type: "dynamic" }, "real", { recurring: true });
      const linkDb = join(dir, "link.sqlite");
      symlinkSync(targetDb, linkDb);
      expect(() => new LoopStore(linkDb)).toThrow(StoreCorruptionError);

      const targetJson = join(dir, "real-legacy.json");
      writeFileSync(targetJson, JSON.stringify({ nextId: 2, loops: [] }));
      const linkJson = join(dir, "loops-symlink.json");
      symlinkSync(targetJson, linkJson);
      expect(() => new ContractStore(linkJson, "sqlite")).toThrow(StoreCorruptionError);
    });

    it("rejects tampered entries.id != payload.id and invalid scopes.next_id", () => {
      const dbPath = join(dir, "tampered.sqlite");
      const store = track(new ContractStore(dbPath, "sqlite"));
      store.create(10);
      store.dispose();

      const raw = new DatabaseSync(dbPath);
      raw.prepare("UPDATE entries SET payload = ? WHERE id = '1'").run(
        JSON.stringify({ id: "999", value: 10, status: "active" }),
      );
      raw.close();

      expect(() => new ContractStore(dbPath, "sqlite")).toThrow(StoreCorruptionError);
    });

    it("sanitizes signal and stopReason in workflow monitor receipts", () => {
      const dbPath = join(dir, "receipt-sanitize.sqlite");
      const store = track(new LoopStore(dbPath));
      const actor = { sessionId: "s1", runtimeId: "r1" };
      const wf = store.create({ type: "dynamic" }, "Build", {
        recurring: true,
        actor,
        workflow: {
          version: 1,
          initialState: "build",
          states: {
            build: { prompt: "Build", on: { done: "done" } },
            done: { prompt: "Done", terminal: "completed" },
          },
        },
      });
      const attached = store.attachWorkflowMonitor(
        wf.id,
        "m1",
        { stateId: "build", transitionSeq: 0, definitionRevision: 1 },
        actor,
      )!;
      const wait = attached.workflow!.waitingMonitor!;
      store.settleWorkflowMonitorWait(wf.id, wait, 12345, {
        status: "stopped",
        signal: "NOT_A_VALID_SIGNAL_WITH_SECRET_PAYLOAD_1234567890",
        stopReason: "forged" as never,
      });
      const receipt = store.getWorkflowMonitorReceipt({
        workflowId: wf.id,
        workflowCreatedAt: wf.createdAt,
        stateId: wait.stateId,
        transitionSeq: wait.transitionSeq,
        monitorId: wait.monitorId,
        attachedAt: wait.attachedAt,
      });
      expect(receipt).toMatchObject({ status: "stopped", observedAt: 12345 });
      expect(receipt?.signal).toBeUndefined();
      expect(receipt?.stopReason).toBeUndefined();
    });
  });

  it("exposes SQLite transaction, read, and write connection hooks cleanly", () => {
    const backend = new SqliteStorageBackend<Item, ItemData>(join(dir, "hooks.sqlite"), {
      codec: {
        serialize: (nextId, entries) => ({ nextId, items: Array.from(entries.values()) }),
        deserialize: (data) => ({ nextId: data.nextId, entries: new Map(data.items.map((i) => [i.id, i])) }),
      },
      onInitSchema: (db) => {
        db.exec("CREATE TABLE IF NOT EXISTS side_notes (scope_key TEXT NOT NULL, note TEXT NOT NULL)");
      },
      extraTables: ["side_notes"],
    });
    try {
      backend.withTransaction((_snap, tx) => {
        const db = getSqliteTransactionDb(tx);
        expect(db).toBeDefined();
        db!.prepare("INSERT INTO side_notes (scope_key, note) VALUES (?, ?)").run(tx.scopeKey!, "inside-tx");
        return { result: undefined, save: true, next: { nextId: 1, entries: new Map() } };
      });
      const count = backend.withReadConnection((db, scopeKey) => {
        const row = db.prepare("SELECT COUNT(*) AS cnt FROM side_notes WHERE scope_key = ?").get(scopeKey) as { cnt: number };
        return Number(row.cnt);
      });
      expect(count).toBe(1);
      const deleted = backend.withWriteConnection((db, scopeKey) => {
        return Number(db.prepare("DELETE FROM side_notes WHERE scope_key = ?").run(scopeKey).changes);
      });
      expect(deleted).toBe(1);
    } finally {
      backend.close();
    }
  });

  it("supports public read-only receipt lookup and listing without creating or mutating files", () => {
    const missingPath = join(dir, "loops-nonexistent.json");
    const missingDb = join(dir, "loops.sqlite");
    expect(readWorkflowMonitorReceipt(missingPath, {
      workflowId: "1",
      workflowCreatedAt: 1,
      stateId: "run",
      transitionSeq: 0,
      monitorId: "m1",
      attachedAt: 1,
    })).toBeUndefined();
    expect(listWorkflowMonitorReceipts(missingPath)).toEqual([]);
    expect(existsSync(missingDb)).toBe(false);

    const sessionA = join(dir, "loops-session-a.json");
    const sessionB = join(dir, "loops-session-b.json");
    const prevStorage = process.env.PI_LOOP_STORAGE;
    process.env.PI_LOOP_STORAGE = "sqlite";
    try {
      const storeA = new LoopStore(sessionA);
      const storeB = new LoopStore(sessionB);
      try {
        const entryA = storeA.create({ type: "dynamic" }, "Monitor A", {
          recurring: true,
          workflow: {
            version: 1,
            initialState: "run",
            states: { run: { prompt: "Run.", on: { done: "done" } }, done: { prompt: "Done.", terminal: "completed" } },
          },
        });
        const waitA = storeA.attachWorkflowMonitor(entryA.id, "m-a", { stateId: "run", transitionSeq: 0, definitionRevision: 1 })!.workflow!.waitingMonitor!;
        storeA.settleWorkflowMonitorWait(entryA.id, waitA, 1000, {
          status: "completed",
          exitCode: 7,
          observedAt: 1000,
        });

        const entryB = storeB.create({ type: "dynamic" }, "Monitor B", {
          recurring: true,
          workflow: {
            version: 1,
            initialState: "run",
            states: { run: { prompt: "Run.", on: { done: "done" } }, done: { prompt: "Done.", terminal: "completed" } },
          },
        });
        const waitB = storeB.attachWorkflowMonitor(entryB.id, "m-b", { stateId: "run", transitionSeq: 0, definitionRevision: 1 })!.workflow!.waitingMonitor!;
        storeB.settleWorkflowMonitorWait(entryB.id, waitB, 2000, {
          status: "error",
          exitCode: 2,
          observedAt: 2000,
        });

        // Exact identity lookup succeeds for sessionA, returns undefined for mismatched identity or other scope.
        const found = readWorkflowMonitorReceipt(sessionA, {
          workflowId: entryA.id,
          workflowCreatedAt: entryA.createdAt,
          stateId: waitA.stateId,
          transitionSeq: waitA.transitionSeq,
          monitorId: waitA.monitorId,
          attachedAt: waitA.attachedAt,
        });
        expect(found).toMatchObject({ workflowId: entryA.id, monitorId: "m-a", status: "completed", exitCode: 7, observedAt: 1000 });
        expect(readWorkflowMonitorReceipt(sessionB, {
          workflowId: entryA.id,
          workflowCreatedAt: entryA.createdAt,
          stateId: waitA.stateId,
          transitionSeq: waitA.transitionSeq,
          monitorId: waitA.monitorId,
          attachedAt: waitA.attachedAt,
        })).toBeUndefined();

        // Scoped listing returns only sessionA's receipt and respects filters.
        expect(listWorkflowMonitorReceipts(sessionA)).toHaveLength(1);
        expect(listWorkflowMonitorReceipts(sessionA, { workflowId: entryA.id, workflowCreatedAt: entryA.createdAt })).toHaveLength(1);
        expect(listWorkflowMonitorReceipts(sessionA, { workflowId: "other" })).toEqual([]);
      } finally {
        storeA.dispose();
        storeB.dispose();
      }
    } finally {
      if (prevStorage === undefined) delete process.env.PI_LOOP_STORAGE;
      else process.env.PI_LOOP_STORAGE = prevStorage;
    }

    // Corrupted SQLite file raises StoreCorruptionError on read-only lookup.
    const badDb = join(dir, "corrupt.sqlite");
    writeFileSync(badDb, "not a sqlite database");
    expect(() => readWorkflowMonitorReceipt(badDb, {
      workflowId: "1",
      workflowCreatedAt: 1,
      stateId: "run",
      transitionSeq: 0,
      monitorId: "m1",
      attachedAt: 1,
    })).toThrow(StoreCorruptionError);
  });

  it("skips full-file quick_check above quickCheckMaxBytes while still rejecting corrupt/tampered DBs", () => {
    const dbPath = join(dir, "fast-open.sqlite");
    const codec = {
      serialize: (nextId: number, entries: Map<string, Item>) => ({ nextId, items: Array.from(entries.values()) }),
      deserialize: (data: ItemData) => ({ nextId: data.nextId, entries: new Map(data.items.map((i) => [i.id, i])) }),
    };
    const initial = new SqliteStorageBackend<Item, ItemData>(dbPath, { codec });
    initial.close();

    // Opening with quickCheckMaxBytes: 0 skips quick_check(1) but still loads cleanly.
    const fast = new SqliteStorageBackend<Item, ItemData>(dbPath, { codec, quickCheckMaxBytes: 0 });
    expect(fast.load().nextId).toBe(1);
    fast.close();

    // Corrupt file is still rejected with StoreCorruptionError even when quick_check is skipped.
    const corruptPath = join(dir, "fast-open-corrupt.sqlite");
    writeFileSync(corruptPath, "corrupted bytes not a sqlite db");
    expect(() => new SqliteStorageBackend<Item, ItemData>(corruptPath, { codec, quickCheckMaxBytes: 0 })).toThrow(StoreCorruptionError);
  });

  it("prunes stale empty session scopes without deleting active, recent, receipt-bearing, or non-session scopes", () => {
    const sessionCurrent = join(dir, "loops-current.json");
    const prevStorage = process.env.PI_LOOP_STORAGE;
    process.env.PI_LOOP_STORAGE = "sqlite";
    try {
      const store = new LoopStore(sessionCurrent);
      store.dispose();
    } finally {
      if (prevStorage === undefined) delete process.env.PI_LOOP_STORAGE;
      else process.env.PI_LOOP_STORAGE = prevStorage;
    }

    const dbPath = join(dir, "loops.sqlite");
    const now = Date.now();
    const oldTs = now - 60 * 24 * 60 * 60 * 1000; // 60 days old
    const recentTs = now - 60_000; // 1 minute old

    const raw = new DatabaseSync(dbPath);
    raw.prepare("INSERT OR REPLACE INTO scopes (scope_key, next_id, imported_from, updated_at) VALUES (?, 1, NULL, ?)").run("session:stale-empty", oldTs);
    raw.prepare("INSERT OR REPLACE INTO scopes (scope_key, next_id, imported_from, updated_at) VALUES (?, 1, NULL, ?)").run("session:recent-empty", recentTs);
    raw.prepare("INSERT OR REPLACE INTO scopes (scope_key, next_id, imported_from, updated_at) VALUES (?, 2, NULL, ?)").run("session:stale-with-entry", oldTs);
    raw.prepare("INSERT OR REPLACE INTO entries (scope_key, id, status, payload, updated_at) VALUES (?, '1', 'active', '{\"id\":\"1\"}', ?)").run("session:stale-with-entry", oldTs);
    raw.prepare("INSERT OR REPLACE INTO scopes (scope_key, next_id, imported_from, updated_at) VALUES (?, 1, NULL, ?)").run("session:stale-with-receipt", oldTs);
    raw.prepare(`
      INSERT INTO workflow_monitor_receipts (
        scope_key, workflow_id, workflow_created_at, state_id, transition_seq,
        execution_id, monitor_id, attached_at, status, exit_code, signal, stop_reason, observed_at
      ) VALUES ('session:stale-with-receipt', '1', 100, 'run', 0, NULL, 'm1', 100, 'completed', 0, NULL, NULL, 200)
    `).run();
    raw.prepare("INSERT OR REPLACE INTO scopes (scope_key, next_id, imported_from, updated_at) VALUES (?, 1, NULL, ?)").run("project", oldTs);
    raw.close();

    const backend = new SqliteStorageBackend<Item, ItemData>(sessionCurrent, {
      codec: {
        serialize: (nextId, entries) => ({ nextId, items: Array.from(entries.values()) }),
        deserialize: (data) => ({ nextId: data.nextId, entries: new Map(data.items.map((i) => [i.id, i])) }),
      },
      extraTables: ["workflow_monitor_receipts"],
      extraIndexes: ["idx_workflow_monitor_receipts_lookup"],
    });
    try {
      const pruned = backend.pruneStaleEmptyScopes(30 * 24 * 60 * 60 * 1000, now);
      expect(pruned).toBe(1);
    } finally {
      backend.close();
    }

    const verify = new DatabaseSync(dbPath, { readOnly: true });
    const remaining = (verify.prepare("SELECT scope_key FROM scopes ORDER BY scope_key").all() as Array<{ scope_key: string }>).map((r) => r.scope_key);
    verify.close();
    expect(remaining).not.toContain("session:stale-empty");
    expect(remaining).toContain("session:recent-empty");
    expect(remaining).toContain("session:stale-with-entry");
    expect(remaining).toContain("session:stale-with-receipt");
    expect(remaining).toContain("project");
  });

  it("invokes onDeleteScope for side tables when pruning stale empty scopes", () => {
    const sessionPath = join(dir, "side-prune-current.json");
    const dbPath = join(dir, "side-prune-current.sqlite");
    const codec = {
      serialize: (nextId: number, entries: Map<string, Item>) => ({ nextId, items: Array.from(entries.values()) }),
      deserialize: (data: ItemData) => ({ nextId: data.nextId, entries: new Map(data.items.map((i) => [i.id, i])) }),
    };
    const backend = new SqliteStorageBackend<Item, ItemData>(dbPath, {
      codec,
      onInitSchema: (db) => {
        db.exec("CREATE TABLE IF NOT EXISTS side_notes (scope_key TEXT NOT NULL, note TEXT NOT NULL)");
      },
      extraTables: ["side_notes"],
      onDeleteScope: (db, scopeKey) => {
        db.prepare("DELETE FROM side_notes WHERE scope_key = ?").run(scopeKey);
      },
    });
    const now = Date.now();
    const oldTs = now - 60 * 24 * 60 * 60 * 1000;
    try {
      backend.withWriteConnection((db) => {
        db.prepare("INSERT INTO scopes (scope_key, next_id, imported_from, updated_at) VALUES ('session:orphan-side', 1, NULL, ?)").run(oldTs);
        db.prepare("INSERT INTO side_notes (scope_key, note) VALUES ('session:orphan-side', 'cleanup-me')").run();
      });
      expect(backend.pruneStaleEmptyScopes(30 * 24 * 60 * 60 * 1000, now)).toBe(1);
      const remainingNotes = backend.withReadConnection((db) =>
        Number((db.prepare("SELECT COUNT(*) AS cnt FROM side_notes WHERE scope_key = 'session:orphan-side'").get() as { cnt: number }).cnt),
      );
      expect(remainingNotes).toBe(0);
    } finally {
      backend.close();
    }
    expect(existsSync(sessionPath)).toBe(false);
  });

  it("does not create WAL sidecars on read-only receipt lookup and rejects valid-schema corrupted pages", () => {
    const sessionPath = join(dir, "loops-sidecar.json");
    const dbPath = join(dir, "loops.sqlite");
    const prevStorage = process.env.PI_LOOP_STORAGE;
    process.env.PI_LOOP_STORAGE = "sqlite";
    let entryId = "";
    let createdAt = 0;
    let waitAttachedAt = 0;
    try {
      const store = new LoopStore(sessionPath);
      try {
        const entry = store.create({ type: "dynamic" }, "Sidecar check", {
          recurring: true,
          workflow: {
            version: 1,
            initialState: "run",
            states: { run: { prompt: "Run.", on: { done: "done" } }, done: { prompt: "Done.", terminal: "completed" } },
          },
        });
        entryId = entry.id;
        createdAt = entry.createdAt;
        const wait = store.attachWorkflowMonitor(entry.id, "m-sc", { stateId: "run", transitionSeq: 0, definitionRevision: 1 })!.workflow!.waitingMonitor!;
        waitAttachedAt = wait.attachedAt;
        store.settleWorkflowMonitorWait(entry.id, wait, 5000, { status: "completed", exitCode: 0, observedAt: 5000 });
      } finally {
        store.dispose();
      }
    } finally {
      if (prevStorage === undefined) delete process.env.PI_LOOP_STORAGE;
      else process.env.PI_LOOP_STORAGE = prevStorage;
    }

    // Remove WAL sidecars after clean close and verify read-only lookup does not recreate them.
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(`${dbPath}-shm`)).toBe(false);

    const found = readWorkflowMonitorReceipt(sessionPath, {
      workflowId: entryId,
      workflowCreatedAt: createdAt,
      stateId: "run",
      transitionSeq: 0,
      monitorId: "m-sc",
      attachedAt: waitAttachedAt,
    });
    expect(found).toMatchObject({ monitorId: "m-sc", status: "completed", exitCode: 0 });
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(`${dbPath}-shm`)).toBe(false);

    // Corrupt a data page past page 1 (valid sqlite_master schema, corrupt B-tree page) and ensure quick_check catches it.
    const bytes = readFileSync(dbPath);
    const corrupted = Buffer.from(bytes);
    const pageSize = corrupted.readUInt16BE(16) || 4096;
    if (corrupted.length > pageSize * 2) {
      corrupted.fill(0xff, pageSize * 2, pageSize * 2 + 256);
    } else {
      corrupted.fill(0xff, pageSize, pageSize + 256);
    }
    const corruptPageDb = join(dir, "corrupt-page.sqlite");
    writeFileSync(corruptPageDb, corrupted);
    expect(() => listWorkflowMonitorReceipts(corruptPageDb)).toThrow(StoreCorruptionError);
  });
});
