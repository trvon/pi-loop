
import { spawn as nodeSpawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { MonitorService } from "./monitor/index.js";
import {
  type MonitorReducerEvent,
  type MonitorReducerState,
  reduceMonitorState,
} from "./monitor-reducer.js";
import { EXIT_CLOSE_GRACE_MS, type SpawnFn, signalProcessTree } from "./process-tree.js";
import { isStaleExtensionContextError } from "./runtime/stale-context.js";
import type { MonitorEntry, MonitorProcess, MonitorProgress } from "./types.js";

export type { SpawnFn } from "./process-tree.js";

export interface MonitorManagerOptions {
  platform?: NodeJS.Platform;
  taskkillSpawn?: SpawnFn;
}

const OUTPUT_EVENT_INTERVAL_MS = 1000;
const MAX_OUTPUT_LINE_LENGTH = 4096;
const OUTPUT_RATE_WINDOW_MS = 60000;
export const MONITOR_RETENTION_MS = 15 * 60 * 1000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

// How long a dead shell may keep its monitor "running" while a grandchild
// still holds the inherited stdio pipes open.
export { EXIT_CLOSE_GRACE_MS } from "./process-tree.js";

export class MonitorManager implements MonitorService {
  private processes = new Map<string, MonitorProcess>();
  private pruneTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private nextId = 1;
  private onChange: (() => void) | undefined;
  private readonly dashboards = new Set<{ refresh(): void; close(): void }>();

  subscribe(refresh: () => void, close: () => void): () => void {
    const dashboard = { refresh, close };
    if (this.shuttingDown) close();
    else this.dashboards.add(dashboard);
    return () => this.dashboards.delete(dashboard);
  }

  private updateDashboards(action: "refresh" | "close"): void {
    for (const dashboard of [...this.dashboards]) {
      try {
        dashboard[action]();
      } catch {
        // A detached UI must not interrupt process settlement or session teardown.
        this.dashboards.delete(dashboard);
      }
    }
  }
  private spawnFn: SpawnFn;
  private platform: NodeJS.Platform;
  private taskkillSpawn: SpawnFn;
  private shutdownPromise: Promise<void> | undefined;
  private shuttingDown = false;

  constructor(
    private pi: ExtensionAPI,
    spawnFn?: SpawnFn,
    options: MonitorManagerOptions = {},
  ) {
    this.spawnFn = spawnFn ?? ((cmd, args, opts) => nodeSpawn(cmd, args, opts));
    this.platform = options.platform ?? process.platform;
    this.taskkillSpawn = options.taskkillSpawn ?? ((cmd, args, opts) => nodeSpawn(cmd, args, opts));
  }

  /**
   * Register a callback fired when a monitor's status changes or it is pruned
   * (e.g. autonomous completion/error/stop/prune with no tool call). Used to
   * repaint the status widget, which otherwise only refreshes on turn
   * boundaries and explicit tool actions. Not fired for output lines.
   */
  setOnChange(cb: () => void): void {
    if (!this.shuttingDown) this.onChange = cb;
  }

  private toReducerState(): MonitorReducerState {
    return {
      nextId: this.nextId,
      monitorsById: Object.fromEntries(
        Array.from(this.processes.entries()).map(([id, process]) => [id, process.entry]),
      ),
    };
  }

  private applyReducerEvent(event: MonitorReducerEvent) {
    const result = reduceMonitorState(this.toReducerState(), event);
    this.nextId = result.state.nextId;
    for (const [id, process] of [...this.processes.entries()]) {
      const updated = result.state.monitorsById[id];
      if (!updated) {
        this.processes.delete(id);
        continue;
      }
      process.entry = updated;
    }
    // Repaint on status/progress transitions, but not on frequent output-line
    // events that do not change the visible status.
    if (
      event.type !== "MONITOR_OUTPUT"
      && event.type !== "MONITOR_ONDONE_REGISTERED"
      && event.type !== "MONITOR_PROGRESS_UPDATED"
    ) {
      this.notifyChange();
    }
    return result;
  }

  private notifyChange(): void {
    if (this.shuttingDown) return;
    try {
      this.updateDashboards("refresh");
      this.onChange?.();
    } catch (error) {
      if (!isStaleExtensionContextError(error)) throw error;
    }
  }

  private emit(event: string, payload: unknown): void {
    if (this.shuttingDown) return;
    try {
      this.pi.events.emit(event, payload);
    } catch (error) {
      if (!isStaleExtensionContextError(error)) throw error;
    }
  }

  // One failing callback must not strand the remaining callbacks, waiters, or prune.
  private runCallbacks(callbacks: Array<(monitor: MonitorEntry) => void>, monitor: MonitorEntry): void {
    for (const callback of callbacks) {
      try {
        // A consumer must not rewrite the recorded outcome or another receipt.
        callback(structuredClone(monitor));
      } catch (error) {
        if (!isStaleExtensionContextError(error)) console.error(`Monitor #${monitor.id} callback error:`, error);
      }
    }
  }

  private notifyTerminal(bp: MonitorProcess, monitor: MonitorEntry): void {
    bp.terminalReady = true;
    if (this.shuttingDown) return;
    const callbacks = bp.terminalCallbacks;
    bp.terminalCallbacks = [];
    this.runCallbacks(callbacks, monitor);
  }

  private clearExitGrace(bp: MonitorProcess): void {
    if (!bp.exitGraceTimer) return;
    clearTimeout(bp.exitGraceTimer);
    bp.exitGraceTimer = undefined;
  }

  private clearDeadline(bp: MonitorProcess): void {
    if (!bp.deadlineTimer) return;
    clearTimeout(bp.deadlineTimer);
    bp.deadlineTimer = undefined;
  }

  private markActivity(bp: MonitorProcess): void {
    if (this.shuttingDown || bp.entry.status !== "running") return;
    bp.lastActivityAt = Date.now();
    bp.lastActivityMonotonic = globalThis.performance.now();
  }

  private scheduleInactivityCheck(id: string, bp: MonitorProcess, delay = bp.entry.timeout): void {
    if (bp.deadlineTimer || this.shuttingDown || bp.entry.status !== "running" || bp.entry.timeout <= 0) return;

    const deadlineTimer = setTimeout(() => {
      if (bp.deadlineTimer !== deadlineTimer) return;
      bp.deadlineTimer = undefined;
      if (this.shuttingDown || bp.entry.status !== "running") return;

      const remaining = bp.entry.timeout - (globalThis.performance.now() - bp.lastActivityMonotonic);
      if (remaining > 0) {
        this.scheduleInactivityCheck(id, bp, remaining);
        return;
      }
      this.stop(id, "timeout").catch((error: unknown) => {
        if (!isStaleExtensionContextError(error)) console.error(`Monitor #${id} timeout stop error:`, error);
      });
    }, Math.min(Math.max(1, delay), MAX_TIMER_DELAY_MS));
    deadlineTimer.unref?.();
    bp.deadlineTimer = deadlineTimer;
  }

  private signalProcessTree(bp: MonitorProcess, signal: NodeJS.Signals): void {
    signalProcessTree(bp.proc, signal, { platform: this.platform, taskkillSpawn: this.taskkillSpawn });
  }

  // Retain terminal state long enough for a completion wake to inspect it.
  private schedulePrune(id: string): void {
    if (this.shuttingDown) return;
    const existing = this.pruneTimers.get(id);
    if (existing) clearTimeout(existing);
    // unref so a pending prune never keeps a one-shot (`pi -p`) process alive.
    const timer = setTimeout(() => {
      this.pruneTimers.delete(id);
      if (this.shuttingDown) return;
      this.applyReducerEvent({
        type: "MONITOR_PRUNED",
        at: Date.now(),
        source: "system",
        entityType: "monitor",
        entityId: id,
        payload: { id },
      });
    }, MONITOR_RETENTION_MS);
    timer.unref?.();
    this.pruneTimers.set(id, timer);
  }

  create(command: string, description?: string, timeout = 300000): MonitorEntry {
    if (!Number.isFinite(timeout) || timeout < 0) {
      throw new Error("Monitor timeout must be a finite nonnegative number");
    }
    const now = Date.now();
    const result = reduceMonitorState(this.toReducerState(), {
      type: "MONITOR_CREATED",
      at: now,
      source: "tool",
      entityType: "monitor",
      payload: {
        command,
        description,
        timeout,
      },
    });
    this.nextId = result.state.nextId;
    const id = String(this.nextId - 1);
    const entry = result.state.monitorsById[id]!;

    const abortController = new AbortController();
    const child = this.spawnFn("sh", ["-c", command], {
      stdio: ["ignore", "pipe", "pipe"],
      signal: abortController.signal,
      env: { ...process.env },
      detached: this.platform !== "win32",
    });

    const bp: MonitorProcess = {
      entry,
      pid: child.pid!,
      proc: child,
      abortController,
      waiters: [],
      completionCallbacks: [],
      terminalCallbacks: [],
      terminalReady: false,
      lastActivityAt: now,
      lastActivityMonotonic: globalThis.performance.now(),
      lastOutputEventAt: 0,
      lastProgressChangeAt: 0,
      pendingOutputLines: 0,
      outputBuckets: [],
      stdoutDecoder: new StringDecoder("utf8"),
      stderrDecoder: new StringDecoder("utf8"),
      stdoutRemainder: "",
      stderrRemainder: "",
    };

    child.stdout?.on("data", (data: Buffer) => this.handleOutput(id, bp, "stdout", data));
    child.stderr?.on("data", (data: Buffer) => this.handleOutput(id, bp, "stderr", data));

    const finish = (code: number | null, status: "completed" | "error", signal?: NodeJS.Signals | null) => {
      if (this.shuttingDown) return;
      this.flushOutput(id, bp);
      this.clearDeadline(bp);
      this.clearExitGrace(bp);
      this.emitOutputProgress(id, bp);
      this.applyReducerEvent({
        type: status === "completed" ? "MONITOR_COMPLETED" : "MONITOR_ERRORED",
        at: Date.now(),
        source: "monitor",
        entityType: "monitor",
        entityId: id,
        payload: {
          id,
          exitCode: code ?? undefined,
          signal: signal ?? undefined,
        },
      });
      const current = this.get(id)!;
      this.emit("monitor:finished", {
        monitorId: id,
        status: current.status,
        exitCode: current.exitCode,
        signal: current.signal,
        outputLines: current.outputLines,
      });
      this.emit(status === "completed" ? "monitor:done" : "monitor:error", {
        monitorId: id,
        exitCode: code,
        signal: current.signal,
        outputLines: current.outputLines,
      });
      const completionCallbacks = bp.completionCallbacks;
      bp.completionCallbacks = [];
      this.runCallbacks(completionCallbacks, current);
      this.notifyTerminal(bp, current);
      for (const resolve of bp.waiters) resolve();
      bp.waiters = [];
      this.schedulePrune(id);
    };

    child.on("close", (code, signal) => {
      if (this.shuttingDown) return;
      this.flushOutput(id, bp);
      if (bp.entry.status === "running") {
        finish(code, code === 0 ? "completed" : "error", signal);
      }
    });

    // 'close' waits for every inherited stdio handle; a backgrounded grandchild
    // can withhold it indefinitely after the shell itself has exited.
    child.on("exit", (code, signal) => {
      if (this.shuttingDown || bp.entry.status !== "running" || bp.exitGraceTimer) return;
      const exitGraceTimer = setTimeout(() => {
        if (bp.exitGraceTimer !== exitGraceTimer) return;
        bp.exitGraceTimer = undefined;
        if (this.shuttingDown || bp.entry.status !== "running") return;
        finish(code, code === 0 ? "completed" : "error", signal);
      }, EXIT_CLOSE_GRACE_MS);
      exitGraceTimer.unref?.();
      bp.exitGraceTimer = exitGraceTimer;
    });

    child.on("error", (err) => {
      if (!this.shuttingDown && bp.entry.status === "running") {
        this.flushOutput(id, bp);
        this.clearDeadline(bp);
        this.clearExitGrace(bp);
        this.emitOutputProgress(id, bp);
        this.applyReducerEvent({
          type: "MONITOR_ERRORED",
          at: Date.now(),
          source: "monitor",
          entityType: "monitor",
          entityId: id,
          payload: {
            id,
            error: err.message,
          },
        });
        const current = this.get(id)!;
        this.emit("monitor:finished", {
          monitorId: id,
          status: current.status,
          error: err.message,
          outputLines: current.outputLines,
        });
        this.emit("monitor:error", {
          monitorId: id,
          error: err.message,
        });
        const completionCallbacks = bp.completionCallbacks;
        bp.completionCallbacks = [];
        this.runCallbacks(completionCallbacks, current);
        this.notifyTerminal(bp, current);
        for (const resolve of bp.waiters) resolve();
        bp.waiters = [];
        this.schedulePrune(id);
      }
    });

    this.scheduleInactivityCheck(id, bp);

    this.processes.set(id, bp);
    this.emit("monitor:started", {
      monitorId: id,
      command,
      description,
      timeout,
      timestamp: now,
    });
    return entry;
  }

  get(id: string): MonitorEntry | undefined {
    const bp = this.processes.get(id);
    return bp?.entry;
  }

  linkWorkflow(link: NonNullable<MonitorEntry["workflowLink"]>): void {
    const process = this.processes.get(link.monitorId);
    if (process?.entry.status === "running" && !this.shuttingDown) process.workflowLink = Object.freeze({ ...link });
  }

  list(): MonitorEntry[] {
    return Array.from(this.processes.values())
      .map(bp => ({ ...bp.entry, lastActivityAt: bp.lastActivityAt, workflowLink: bp.workflowLink }))
      .sort((a, b) => Number(a.id) - Number(b.id));
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;

    this.shuttingDown = true;
    this.updateDashboards("close");
    this.dashboards.clear();
    for (const timer of this.pruneTimers.values()) clearTimeout(timer);
    this.pruneTimers.clear();
    const processes = Array.from(this.processes.values());
    for (const bp of processes) {
      this.clearDeadline(bp);
      this.clearExitGrace(bp);
    }
    const running = processes.filter((bp) => bp.entry.status === "running");
    const shutdown = Promise.allSettled(running.map((bp) => this.stop(bp.entry.id)))
      .then(() => {
        for (const bp of processes) {
          if (bp.progressChangeTimer) clearTimeout(bp.progressChangeTimer);
          bp.completionCallbacks = [];
          bp.terminalCallbacks = [];
          for (const resolve of bp.waiters) resolve();
          bp.waiters = [];
        }
        this.processes.clear();
        this.shuttingDown = false;
        this.shutdownPromise = undefined;
      });
    this.shutdownPromise = shutdown;
    return shutdown;
  }

  async stop(id: string, reason: "manual" | "timeout" = "manual"): Promise<boolean> {
    const bp = this.processes.get(id);
    if (!bp || bp.entry.status !== "running") return false;

    this.clearDeadline(bp);
    this.clearExitGrace(bp);
    // Signal first so a failing listener can never leave the process running.
    this.signalProcessTree(bp, "SIGTERM");
    this.emitOutputProgress(id, bp);
    this.applyReducerEvent({
      type: "MONITOR_STOPPED",
      at: Date.now(),
      source: "tool",
      entityType: "monitor",
      entityId: id,
      payload: {
        id,
        reason,
      },
    });
    this.emit("monitor:finished", {
      monitorId: id,
      status: "stopped",
      reason,
      outputLines: bp.entry.outputLines,
    });
    if (!this.shuttingDown) this.schedulePrune(id);

    if (reason === "timeout") {
      this.emit("monitor:error", {
        monitorId: id,
        error: `No monitor activity for ${bp.entry.timeout}ms`,
        outputLines: bp.entry.outputLines,
      });
      const completionCallbacks = bp.completionCallbacks;
      bp.completionCallbacks = [];
      this.runCallbacks(completionCallbacks, bp.entry);
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.signalProcessTree(bp, "SIGKILL");
        resolve();
      }, 5000);

      bp.proc.on("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });

    this.notifyTerminal(bp, bp.entry);
    bp.completionCallbacks = [];
    for (const resolve of bp.waiters) resolve();
    bp.waiters = [];
    return true;
  }

  onComplete(id: string, callback: (monitor: MonitorEntry) => void): boolean {
    if (this.shuttingDown) return false;
    const bp = this.processes.get(id);
    if (!bp) return false;
    if (bp.entry.status === "completed" || bp.entry.status === "error") {
      this.runCallbacks([callback], bp.entry);
      return true;
    }
    if (bp.entry.status !== "running") return false;
    this.applyReducerEvent({
      type: "MONITOR_ONDONE_REGISTERED",
      at: Date.now(),
      source: "tool",
      entityType: "monitor",
      entityId: id,
      payload: { id },
    });
    bp.completionCallbacks.push(callback);
    return true;
  }

  onTerminal(id: string, callback: (monitor: MonitorEntry) => void): boolean {
    if (this.shuttingDown) return false;
    const bp = this.processes.get(id);
    if (!bp) return false;
    if (bp.entry.status !== "running") {
      if (bp.terminalReady) this.runCallbacks([callback], bp.entry);
      else bp.terminalCallbacks.push(callback);
      return true;
    }
    bp.terminalCallbacks.push(callback);
    return true;
  }

  getProcess(id: string): MonitorProcess | undefined {
    return this.processes.get(id);
  }

  updateProgress(id: string, progress: Omit<MonitorProgress, "source" | "updatedAt">): MonitorEntry | undefined {
    const bp = this.processes.get(id);
    if (!bp || bp.entry.status !== "running") return undefined;
    this.applyProgress(id, { ...progress, source: "agent" });
    return this.get(id);
  }

  private handleOutput(id: string, bp: MonitorProcess, stream: "stdout" | "stderr", data: Buffer): void {
    if (this.shuttingDown) return;
    if (data.length > 0) this.markActivity(bp);
    const decoder = stream === "stdout" ? bp.stdoutDecoder : bp.stderrDecoder;
    const remainderKey = stream === "stdout" ? "stdoutRemainder" : "stderrRemainder";
    const records = `${bp[remainderKey]}${decoder.write(data)}`.split("\n");
    bp[remainderKey] = records.pop() ?? "";
    this.recordOutputLines(id, bp, records);
  }

  private flushOutput(id: string, bp: MonitorProcess): void {
    if (this.shuttingDown) return;
    const stdout = `${bp.stdoutRemainder}${bp.stdoutDecoder.end()}`;
    const stderr = `${bp.stderrRemainder}${bp.stderrDecoder.end()}`;
    bp.stdoutRemainder = "";
    bp.stderrRemainder = "";
    this.recordOutputLines(id, bp, [stdout, stderr]);
  }

  private recordOutputLines(id: string, bp: MonitorProcess, records: string[]): void {
    if (this.shuttingDown) return;
    const lines = records
      .map(line => line.endsWith("\r") ? line.slice(0, -1) : line)
      .filter(Boolean)
      .map(line => line.length <= MAX_OUTPUT_LINE_LENGTH ? line : `${line.slice(0, MAX_OUTPUT_LINE_LENGTH)}... [truncated]`);
    if (lines.length === 0) return;
    const now = Date.now();
    const second = Math.floor(now / 1000);
    const bucket = bp.outputBuckets.find(candidate => candidate.second === second);
    if (bucket) bucket.count += lines.length;
    else bp.outputBuckets.push({ second, count: lines.length });
    bp.outputBuckets = bp.outputBuckets.filter(candidate => candidate.second > second - OUTPUT_RATE_WINDOW_MS / 1000);
    const ratePerMinute = bp.outputBuckets.reduce((total, candidate) => total + candidate.count, 0);
    const previousView = bp.entry.view;
    this.applyReducerEvent({
      type: "MONITOR_OUTPUT",
      at: now,
      source: "monitor",
      entityType: "monitor",
      entityId: id,
      payload: { id, lines, ratePerMinute },
    });
    if (bp.entry.view !== previousView || (this.dashboards.size && !bp.entry.view)) this.scheduleProgressChange(bp);
    bp.pendingOutputLines += lines.length;
    bp.latestOutputLine = lines.at(-1);
    for (const line of lines) {
      const progress = parseJsonlProgress(line);
      if (progress) this.applyProgress(id, { ...progress, source: "jsonl" });
    }
    if (Date.now() - bp.lastOutputEventAt >= OUTPUT_EVENT_INTERVAL_MS) {
      this.emitOutputProgress(id, bp);
    }
  }

  private emitOutputProgress(id: string, bp: MonitorProcess): void {
    if (!bp.latestOutputLine || bp.pendingOutputLines === 0) return;
    const current = this.get(id);
    if (!current) return;
    this.emit("monitor:output", {
      monitorId: id,
      line: bp.latestOutputLine,
      outputLines: current.outputLines,
      droppedLines: bp.pendingOutputLines - 1,
      timestamp: Date.now(),
    });
    bp.lastOutputEventAt = Date.now();
    bp.pendingOutputLines = 0;
    bp.latestOutputLine = undefined;
  }

  private applyProgress(id: string, progress: Omit<MonitorProgress, "updatedAt">): void {
    if (this.shuttingDown) return;
    this.applyReducerEvent({
      type: "MONITOR_PROGRESS_UPDATED",
      at: Date.now(),
      source: progress.source === "agent" ? "tool" : "monitor",
      entityType: "monitor",
      entityId: id,
      payload: { id, progress },
    });
    const bp = this.processes.get(id);
    if (bp) {
      this.markActivity(bp);
      this.scheduleProgressChange(bp);
    }
  }

  private scheduleProgressChange(bp: MonitorProcess): void {
    if (this.shuttingDown) return;
    const now = Date.now();
    const delay = OUTPUT_EVENT_INTERVAL_MS - (now - bp.lastProgressChangeAt);
    if (delay <= 0) {
      bp.lastProgressChangeAt = now;
      this.notifyChange();
      return;
    }
    if (bp.progressChangeTimer) return;
    bp.progressChangeTimer = setTimeout(() => {
      bp.progressChangeTimer = undefined;
      if (this.shuttingDown) return;
      bp.lastProgressChangeAt = Date.now();
      this.notifyChange();
    }, delay);
    bp.progressChangeTimer.unref?.();
  }
}

function parseJsonlProgress(line: string): Omit<MonitorProgress, "source" | "updatedAt"> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const progress = (value as { progress?: unknown }).progress;
    if (!progress || typeof progress !== "object" || Array.isArray(progress)) return undefined;
    const { current, total, message } = progress as Record<string, unknown>;
    if (
      (current !== undefined && (typeof current !== "number" || !Number.isFinite(current)))
      || (total !== undefined && (typeof total !== "number" || !Number.isFinite(total)))
      || (message !== undefined && typeof message !== "string")
      || (current === undefined && total === undefined && message === undefined)
    ) return undefined;
    return { current, total, message };
  } catch {
    return undefined;
  }
}
