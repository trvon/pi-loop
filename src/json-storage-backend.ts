import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  type StorageBackend,
  type StorageSnapshot,
  type StorageTransactionContext,
  type StorageTransactionOutcome,
  StoreCorruptionError,
} from "./storage-backend.js";

const LOCK_RETRY_MS = 50;
const LOCK_MAX_RETRIES = 100;

interface LockOwner {
  contents: string;
  ownerName: string;
}

function isProcessRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function staleOwner(contents: string): boolean {
  const pidPrefix = /^(\d+)/.exec(contents);
  return pidPrefix ? !isProcessRunning(Number(pidPrefix[1])) : contents.length > 0;
}

function removeStaleDirectoryLock(lockPath: string, token: string): boolean {
  try {
    const names = readdirSync(lockPath);
    if (names.length === 0) {
      rmdirSync(lockPath);
      return true;
    }
    if (names.length === 1 && names[0] === "owner") {
      const ownerPath = join(lockPath, "owner");
      const upgradePath = join(lockPath, `.upgrade-${process.pid}-${token}`);
      try {
        // Keep the predecessor directory non-empty while inspecting a hard link
        // to its exact owner inode, so no replacement can be published beneath us.
        linkSync(ownerPath, upgradePath);
        if (!staleOwner(readFileSync(upgradePath, "utf-8"))) return false;
        try { unlinkSync(ownerPath); } catch { return false; }
      } finally {
        try { unlinkSync(upgradePath); } catch { /* no upgrade claim was published */ }
      }
      try { rmdirSync(lockPath); } catch { /* another identity claim still fences the directory */ }
      return !existsSync(lockPath);
    }
    if (names.length === 1) {
      const name = names[0]!;
      const claimant = /^\.(?:cleanup|upgrade)-(\d+)-[0-9a-f-]+$/.exec(name);
      if (claimant) {
        if (isProcessRunning(Number(claimant[1]))) return false;
        unlinkSync(join(lockPath, name));
        try { rmdirSync(lockPath); } catch { /* a replacement remains fenced */ }
        return !existsSync(lockPath);
      }
      if (!name.startsWith("owner-")) return false;
      const ownerPath = join(lockPath, name);
      if (!staleOwner(readFileSync(ownerPath, "utf-8"))) return false;
      // The UUID-bearing owner name is the identity claim. A replacement
      // directory cannot contain this exact pathname.
      unlinkSync(ownerPath);
      try { rmdirSync(lockPath); } catch { /* a replacement non-empty directory stays fenced */ }
      return !existsSync(lockPath);
    }
    const abandonedUpgrade = names.find((name) => {
      const match = /^\.upgrade-(\d+)-[0-9a-f-]+$/.exec(name);
      return match !== null && !isProcessRunning(Number(match[1]));
    });
    if (names.includes("owner") && abandonedUpgrade) {
      unlinkSync(join(lockPath, abandonedUpgrade));
    }
    // Contenders may die together before either observes exclusive ownership.
    // Reclaim only dead UUID claims; live and unknown entries remain fences.
    let removed = false;
    for (const name of names) {
      if (!name.startsWith("owner-")) continue;
      const ownerPath = join(lockPath, name);
      if (!staleOwner(readFileSync(ownerPath, "utf-8"))) continue;
      unlinkSync(ownerPath);
      removed = true;
    }
    if (removed) {
      try { rmdirSync(lockPath); } catch { /* remaining claims still fence the directory */ }
    }
    return removed;
  } catch {
    return false;
  }
}

function removeStaleLegacyLock(lockPath: string, token: string): boolean {
  const claimPath = `${lockPath}.${token}.legacy`;
  try {
    // The hard link binds inspection to one inode. New code publishes directories,
    // so a replacement owner cannot be removed by this legacy-file migration path.
    linkSync(lockPath, claimPath);
    if (!staleOwner(readFileSync(claimPath, "utf-8"))) return false;
    try { unlinkSync(lockPath); } catch { return false; }
    return true;
  } catch {
    return false;
  } finally {
    try { unlinkSync(claimPath); } catch { /* no migration claim was published */ }
  }
}

function removeStaleLock(lockPath: string, token: string): boolean {
  try {
    return statSync(lockPath).isDirectory()
      ? removeStaleDirectoryLock(lockPath, token)
      : removeStaleLegacyLock(lockPath, token);
  } catch {
    return false;
  }
}

function publishOwnerClaim(lockPath: string, candidatePath: string, owner: LockOwner): boolean {
  const ownerPath = join(lockPath, owner.ownerName);
  let exclusive = false;
  try {
    try { mkdirSync(lockPath); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    // Scaffolding grants no authority. The hard link exposes initialized bytes
    // without replacing any existing path, including Windows legacy file locks.
    linkSync(join(candidatePath, owner.ownerName), ownerPath);
    const names = readdirSync(lockPath);
    exclusive = names.length === 1 && names[0] === owner.ownerName;
    return exclusive;
  } finally {
    // A live admitted owner always remains visible to subsequent contenders.
    if (!exclusive) {
      try { unlinkSync(ownerPath); } catch { /* this UUID claim was not published */ }
    }
  }
}

function acquireLock(lockPath: string): LockOwner {
  mkdirSync(dirname(lockPath), { recursive: true });
  const token = randomUUID();
  const owner: LockOwner = {
    contents: `${process.pid}:${token}`,
    ownerName: `owner-${process.pid}-${token}`,
  };
  const candidatePath = `${lockPath}.${token}.candidate`;
  mkdirSync(candidatePath);
  writeFileSync(join(candidatePath, owner.ownerName), owner.contents, { flag: "wx" });
  try {
    for (let i = 0; i < LOCK_MAX_RETRIES; i++) {
      try {
        if (publishOwnerClaim(lockPath, candidatePath, owner)) return owner;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // APFS can report EINVAL, rather than ENOENT, when another contender
        // removes empty scaffolding while linkSync resolves its destination.
        const vanishedScaffolding = code === "EINVAL" && (error as NodeJS.ErrnoException).syscall === "link";
        if (!vanishedScaffolding && code !== "EEXIST" && code !== "ENOTDIR" && code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EPERM" && code !== "EACCES") throw error;
      }
      if (removeStaleLock(lockPath, token)) continue;
      const start = Date.now();
      while (Date.now() - start < LOCK_RETRY_MS) { /* busy wait */ }
    }
    throw new Error(`Failed to acquire lock: ${lockPath}`);
  } finally {
    try { rmSync(candidatePath, { recursive: true, force: true }); } catch { /* private candidate cleanup is best effort */ }
  }
}

function releaseLock(lockPath: string, owner: LockOwner): void {
  try {
    const ownerPath = join(lockPath, owner.ownerName);
    if (readFileSync(ownerPath, "utf-8") !== owner.contents) return;
    unlinkSync(ownerPath);
    try { rmdirSync(lockPath); } catch { /* never remove a replacement owner's directory */ }
  } catch { /* never remove a lock whose ownership cannot be confirmed */ }
}

export interface JsonStorageCodec<TEntry, TData> {
  serialize: (nextId: number, entries: Map<string, TEntry>) => TData;
  deserialize: (data: TData) => StorageSnapshot<TEntry>;
}

export class JsonFileStorageBackend<TEntry extends { id: string }, TData> implements StorageBackend<TEntry> {
  readonly kind = "json" as const;
  readonly path: string;
  readonly scopeKey: string;
  private readonly lockPath: string;
  private readonly codec: JsonStorageCodec<TEntry, TData>;
  private lastLoadedSignature: string | undefined;

  constructor(filePath: string, codec: JsonStorageCodec<TEntry, TData>) {
    mkdirSync(dirname(filePath), { recursive: true });
    this.path = filePath;
    this.scopeKey = filePath;
    this.lockPath = `${filePath}.lock`;
    this.codec = codec;
  }

  private getFileSignature(): string | undefined {
    if (!existsSync(this.path)) return undefined;
    const stat = statSync(this.path);
    return `${stat.mtimeMs}:${stat.size}`;
  }

  private parseSnapshot(filePath: string): StorageSnapshot<TEntry> & { raw: string } {
    const raw = readFileSync(filePath, "utf-8");
    try {
      const data: TData = JSON.parse(raw);
      const { nextId, entries } = this.codec.deserialize(data);
      return { nextId, entries, raw };
    } catch (error) {
      throw new StoreCorruptionError(filePath, error);
    }
  }

  private syncDirectory(): void {
    const fd = openSync(dirname(this.path), "r");
    try {
      // Directory fsync is best-effort dirent durability (POSIX only). Windows'
      // FlushFileBuffers needs write access on the handle and throws EPERM on a
      // read-only directory descriptor, and the file fsync in writeSnapshot()
      // already made the bytes durable.
      try {
        fsyncSync(fd);
      } catch (error) {
        if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") return;
        throw error;
      }
    } finally {
      closeSync(fd);
    }
  }

  private writeSnapshot(filePath: string, raw: string): void {
    const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    let fd: number | undefined;
    try {
      fd = openSync(tmpPath, "wx", 0o600);
      writeFileSync(fd, raw);
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(tmpPath, filePath);
      this.syncDirectory();
    } finally {
      if (fd !== undefined) closeSync(fd);
      try { unlinkSync(tmpPath); } catch { /* already renamed or never created */ }
    }
  }

  private recoverPrevious(cause: unknown): StorageSnapshot<TEntry> {
    const previousPath = `${this.path}.prev`;
    let previous: StorageSnapshot<TEntry> & { raw: string };
    try {
      previous = this.parseSnapshot(previousPath);
    } catch (previousError) {
      throw new StoreCorruptionError(this.path, { current: cause, previous: previousError });
    }

    const quarantinePath = `${this.path}.corrupt-${Date.now()}-${process.pid}`;
    renameSync(this.path, quarantinePath);
    try {
      this.writeSnapshot(this.path, previous.raw);
    } catch (recoveryError) {
      try { renameSync(quarantinePath, this.path); } catch { /* preserve quarantine when restore fails */ }
      throw new StoreCorruptionError(this.path, recoveryError);
    }

    this.lastLoadedSignature = this.getFileSignature();
    return { nextId: previous.nextId, entries: previous.entries };
  }

  private loadInternal(force = false, lockHeld = false): StorageSnapshot<TEntry> | undefined {
    const signature = this.getFileSignature();
    if (!signature) return undefined;
    if (!force && signature === this.lastLoadedSignature) return undefined;
    try {
      const { nextId, entries } = this.parseSnapshot(this.path);
      this.lastLoadedSignature = signature;
      return { nextId, entries };
    } catch (error) {
      if (lockHeld) {
        return this.recoverPrevious(error);
      }
      const lockOwner = acquireLock(this.lockPath);
      try {
        return this.loadInternal(true, true);
      } finally {
        releaseLock(this.lockPath, lockOwner);
      }
    }
  }

  load(force = false): StorageSnapshot<TEntry> | undefined {
    return this.loadInternal(force, false);
  }

  private save(snapshot: StorageSnapshot<TEntry>): void {
    const previousPath = `${this.path}.prev`;
    if (existsSync(this.path)) {
      const current = this.parseSnapshot(this.path);
      this.writeSnapshot(previousPath, current.raw);
    } else {
      try { unlinkSync(previousPath); } catch { /* remove stale backup for a new store */ }
    }
    const data = this.codec.serialize(snapshot.nextId, snapshot.entries);
    this.writeSnapshot(this.path, JSON.stringify(data, null, 2));
    this.lastLoadedSignature = this.getFileSignature();
  }

  withTransaction<T>(
    fn: (
      snapshot: StorageSnapshot<TEntry> | undefined,
      tx: StorageTransactionContext,
    ) => StorageTransactionOutcome<T, TEntry>,
  ): T {
    const lockOwner = acquireLock(this.lockPath);
    try {
      const loaded = this.loadInternal(true, true);
      const outcome = fn(loaded, { kind: this.kind, path: this.path, scopeKey: this.scopeKey });
      if (outcome.save && outcome.next) {
        this.save(outcome.next);
      }
      return outcome.result;
    } finally {
      releaseLock(this.lockPath, lockOwner);
    }
  }

  deleteIfEmpty(isEmpty: boolean): boolean {
    if (!isEmpty) return false;
    let removed = false;
    try { unlinkSync(this.path); removed = true; } catch { /* ignore */ }
    try { unlinkSync(`${this.path}.prev`); removed = true; } catch { /* ignore */ }
    return removed;
  }

  close(): void { /* JSON backend opens and closes files per operation */ }
}
