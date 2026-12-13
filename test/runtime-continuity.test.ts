import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MonitorManager } from "../src/monitor-manager.js";
import { createMonitorOnDoneRuntime } from "../src/runtime/monitor-ondone-runtime.js";
import { createNotificationRuntime } from "../src/runtime/notification-runtime.js";
import { CronScheduler } from "../src/scheduler.js";
import { LoopStore } from "../src/store.js";
import type { WorkflowDefinition } from "../src/types.js";
import { createMockPi } from "./helpers/mock-pi.js";
import { createMockChildProcess, createSequentialSpawn } from "./helpers/mock-spawn.js";

let dir: string;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:01Z"));
  dir = mkdtempSync(join(tmpdir(), "pi-loop-continuity-"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const path = join(dir, "loops.json");
  return { path, store: new LoopStore(path) };
}
function bytes(path: string) {
  return [readFileSync(path, "utf8"), readFileSync(`${path}.prev`, "utf8")];
}

// These model continuity boundaries, not OS death or unattended execution.
describe("runtime continuity expectations and invariants", () => {
  it("requires an existing recovery snapshot for byte-preservation checks", () => {
    const { path, store } = fixture();
    const entry = store.create({ type: "cron", schedule: "* * * * *" }, "Observe", { recurring: true });
    const initial = readFileSync(path, "utf8");
    expect(existsSync(`${path}.prev`)).toBe(false);
    expect(() => bytes(path)).toThrow(/ENOENT/);
    expect(store.fire(entry.id)).toBeDefined();
    expect(existsSync(`${path}.prev`)).toBe(true);
    expect(bytes(path)).toEqual([readFileSync(path, "utf8"), initial]);
  });

  it.each(["session_switch", "session_shutdown"] as const)("clears ordinary wakes on %s without undoing persisted accounting", async (reason) => {
    const { path, store } = fixture();
    const entry = store.create({ type: "cron", schedule: "* * * * *" }, "Observe", { recurring: true });
    const fired = store.fire(entry.id)!;
    const before = bytes(path);
    const { pi, sentMessages } = createMockPi();
    const delivered = vi.fn();
    const runtime = createNotificationRuntime({
      pi, getLoop: (id) => store.get(id), getHasPendingMessages: () => false,
      hasPendingTasks: async () => 0, cleanDoneTasks: async () => {}, onLoopNotificationDelivered: delivered,
    });
    runtime.syncRuntimeState({ agentRunning: true });
    await runtime.queueOrDeliverNotification({
      loopId: entry.id, prompt: fired.prompt, trigger: fired.trigger,
      timestamp: fired.updatedAt, recurring: true, fireCount: fired.fireCount,
      controllerStatus: fired.status, controllerCreatedAt: fired.createdAt,
    });
    expect(sentMessages).toEqual([]);
    runtime.clear(reason);
    await runtime.flushPendingNotifications({ ignorePendingMessages: true });
    const peer = new LoopStore(path);
    expect(peer.get(entry.id)?.fireCount).toBe(1);
    expect(bytes(path)).toEqual(before);
    expect(sentMessages).toEqual([]);
    expect(delivered).not.toHaveBeenCalled();
    const fresh = createNotificationRuntime({
      pi, getLoop: (id) => peer.get(id), getHasPendingMessages: () => false,
      hasPendingTasks: async () => 0, cleanDoneTasks: async () => {},
    });
    await fresh.flushPendingNotifications({ ignorePendingMessages: true });
    expect(sentMessages).toEqual([]);
  });

  it("retains file-backed intent but does not schedule or dispatch until a runtime arms it", () => {
    const { path, store } = fixture();
    const entry = store.create({ type: "cron", schedule: "* * * * *" }, "Observe", { recurring: true });
    const before = readFileSync(path, "utf8");
    const peer = new LoopStore(path);
    const dispatch = vi.fn(() => true);
    const scheduler = new CronScheduler(peer, dispatch);
    try {
      vi.advanceTimersByTime(300_000);
      expect(scheduler.nextFire(entry.id)).toBeUndefined();
      expect(dispatch).not.toHaveBeenCalled();
      expect(peer.get(entry.id)?.fireCount).toBe(0);
      expect(readFileSync(path, "utf8")).toBe(before);
      scheduler.start();
      expect(scheduler.nextFire(entry.id)).toBeGreaterThan(Date.now());
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      scheduler.stop();
    }
  });

  it("does not mistake shared file state for election of one scheduler", () => {
    const { path, store } = fixture();
    const entry = store.create({ type: "cron", schedule: "* * * * *" }, "Observe", { recurring: true });
    const peer = new LoopStore(path);
    const first = new CronScheduler(store, () => true);
    const second = new CronScheduler(peer, () => true);
    try {
      first.start();
      second.start();
      expect(first.nextFire(entry.id)).toBeDefined();
      expect(second.nextFire(entry.id)).toBeDefined();
      expect(peer.get(entry.id)?.fireCount).toBe(0);
    } finally {
      first.stop();
      second.stop();
    }
  });

  it("persists orchestration wake intent across buffer clearing until exact delivery acknowledgement", async () => {
    const { path, store } = fixture();
    const owner = { sessionId: "session", runtimeId: "runtime", generation: 1 };
    const entry = store.create({ type: "dynamic" }, "Inspect", {
      recurring: true, orchestration: { owner, definition: { goal: "Inspect", work: [{ prompt: "Inspect API" }] } },
    });
    const expected = () => ({ revision: store.get(entry.id)!.orchestration!.revision, ownerRuntimeId: owner.runtimeId, generation: owner.generation });
    expect(store.mutateOrchestration(entry.id, { type: "dispatch_requested", at: Date.now(), expected: expected(), workId: "1", dispatchId: "d" }).applied).toBe(true);
    expect(store.mutateOrchestration(entry.id, { type: "dispatch_uncertain", at: Date.now(), expected: expected(), workId: "1", dispatchId: "d", error: "Unknown execution" }).applied).toBe(true);
    const current = store.get(entry.id)!;
    const sequence = current.orchestration!.pendingWake!.sequence;
    const before = bytes(path);
    const { pi, sentMessages } = createMockPi();
    const acknowledged = vi.fn();
    const runtime = createNotificationRuntime({
      pi, getLoop: (id) => store.get(id), getHasPendingMessages: () => false,
      hasPendingTasks: async () => 0, cleanDoneTasks: async () => {}, onLoopNotificationDelivered: acknowledged,
    });
    const notification = {
      loopId: entry.id, prompt: current.prompt, trigger: current.trigger,
      timestamp: current.updatedAt, recurring: true, controllerStatus: current.status,
      orchestration: current.orchestration, orchestrationWakeSequence: sequence,
    };
    runtime.syncRuntimeState({ agentRunning: true });
    await runtime.queueOrDeliverNotification(notification);
    runtime.clear("session_switch");
    expect(acknowledged).not.toHaveBeenCalled();
    expect(bytes(path)).toEqual(before);
    const peer = new LoopStore(path);
    expect(peer.get(entry.id)?.orchestration?.pendingWake?.sequence).toBe(sequence);
    const stale = peer.mutateOrchestration(entry.id, { type: "wake_acknowledged", at: Date.now(), expected: expected(), sequence: sequence + 1 });
    expect(stale.applied).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(before[0]);
    expect(peer.get(entry.id)?.orchestration?.pendingWake?.sequence).toBe(sequence);
    const recovered = createNotificationRuntime({
      pi, getLoop: (id) => peer.get(id), getHasPendingMessages: () => false,
      hasPendingTasks: async () => 0, cleanDoneTasks: async () => {},
      onLoopNotificationDelivered: (info) => {
        acknowledged(info);
        peer.mutateOrchestration(entry.id, { type: "wake_acknowledged", at: Date.now(), expected: expected(), sequence: info.orchestrationWakeSequence! });
      },
    });
    await recovered.queueOrDeliverNotification(notification);
    expect(sentMessages).toHaveLength(1);
    expect(acknowledged).toHaveBeenCalledWith({ loopId: entry.id, orchestrationWakeSequence: sequence });
    expect(new LoopStore(path).get(entry.id)?.orchestration?.pendingWake).toBeUndefined();
    expect(peer.get(entry.id)?.orchestration?.work[0]?.status).toBe("uncertain");
  });

  it("clears persisted attention wake intent on explicit controller cancellation", () => {
    const { path, store } = fixture();
    const owner = { sessionId: "session", runtimeId: "runtime", generation: 1 };
    const entry = store.create({ type: "dynamic" }, "Inspect", {
      recurring: true, orchestration: { owner, definition: { goal: "Inspect", work: [{ prompt: "Inspect API" }] } },
    });
    const expected = () => ({ revision: store.get(entry.id)!.orchestration!.revision, ownerRuntimeId: owner.runtimeId, generation: owner.generation });
    expect(store.mutateOrchestration(entry.id, { type: "dispatch_requested", at: Date.now(), expected: expected(), workId: "1", dispatchId: "d" }).applied).toBe(true);
    expect(store.mutateOrchestration(entry.id, { type: "dispatch_uncertain", at: Date.now(), expected: expected(), workId: "1", dispatchId: "d", error: "Unknown execution" }).applied).toBe(true);
    expect(new LoopStore(path).get(entry.id)?.orchestration?.pendingWake).toBeDefined();
    expect(store.mutateOrchestration(entry.id, { type: "cancelled", at: Date.now(), expected: expected() }).applied).toBe(true);
    const cancelled = new LoopStore(path).get(entry.id)?.orchestration;
    expect(cancelled?.pendingWake).toBeUndefined();
    expect(cancelled?.status).toBe("cancelled");
    expect(cancelled?.work[0]?.dispatches[0]?.status).toBe("uncertain");
  });

  it("does not recover or replay an old process handle in a fresh MonitorManager", async () => {
    const { pi } = createMockPi();
    const spawn = vi.fn(createSequentialSpawn(createMockChildProcess({ stdout: ["old output"] })));
    const old = new MonitorManager(pi, spawn, { platform: "linux" });
    const fresh = new MonitorManager(pi, spawn, { platform: "linux" });
    try {
      const monitor = old.create("fixture command", "Old process");
      expect(old.get(monitor.id)).toBeDefined();
      expect(fresh.list()).toEqual([]);
      expect(fresh.get(monitor.id)).toBeUndefined();
      expect(fresh.getProcess(monitor.id)).toBeUndefined();
      expect(await fresh.stop(monitor.id)).toBe(false);
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      await old.shutdown();
      await fresh.shutdown();
    }
  });

  it.each(["delete", "fire-limit", "expire"])("retains no ordinary-controller tombstone after %s", (action) => {
    const { path, store } = fixture();
    const entry = store.create({ type: "cron", schedule: "* * * * *" }, "Observe", { recurring: true, maxFires: 1, expiresIn: "1s" });
    if (action === "delete") expect(store.delete(entry.id)).toBe(true);
    else if (action === "fire-limit") expect(store.fire(entry.id)).toBeDefined();
    else expect(store.expireEntry(entry.id, entry.expiresAt)).toBeDefined();
    const peer = new LoopStore(path);
    expect(peer.get(entry.id)).toBeUndefined();
    expect(peer.list()).toEqual([]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ nextId: 2, loops: [] });
  });

  it("documents LoopList fields separately from interactive storage and actions", () => {
    const guide = readFileSync(new URL("../docs/RUNTIME_CONTINUITY.md", import.meta.url), "utf8");
    expect(guide).toContain("Resolved storage and the action menu are available through `/loop` → `View loops`");
    expect(guide).toContain("`LoopList` reports IDs, status, triggers, expiry, and recorded next-fire times");
    expect(guide).toContain("Workflow rows also include execution/outcome guidance");
  });

  it("publishes an operator continuity matrix without new infrastructure promises", () => {
    const path = new URL("../docs/RUNTIME_CONTINUITY.md", import.meta.url);
    expect(existsSync(path), "the continuity matrix must be published").toBe(true);
    if (!existsSync(path)) return;
    const matrix = readFileSync(path, "utf8");
    for (const required of ["Pi is absent", "memory-only", "at-least-once", "pi-subagents", "no scheduler owner election", "unknown execution", "No removal history", "Proposed, unrun", "unless cancelled or retired by expiry"]) {
      expect(matrix).toContain(required);
    }
    expect(readFileSync(new URL("../README.md", import.meta.url), "utf8")).toContain("RUNTIME_CONTINUITY.md");
  });

  describe("workflow monitor terminal receipts (#243)", () => {
    const workflowDef: WorkflowDefinition = {
      version: 1,
      initialState: "build",
      states: {
        build: {
          prompt: "Run build monitor",
          task: { subject: "Run build", description: "Execute build command" },
          on: { ok: "done", failed: "blocked" },
        },
        done: { prompt: "Done", terminal: "completed" },
        blocked: { prompt: "Blocked", terminal: "paused" },
      },
    };
    const actor = { sessionId: "session-1", runtimeId: "runtime-1" };

    function createAttachedWorkflow(store: LoopStore, manager: MonitorManager) {
      const workflow = store.create({ type: "dynamic" }, "Build workflow", {
        recurring: true,
        workflow: workflowDef,
        actor,
      });
      const monitor = manager.create("SECRET_TOKEN=xyz ./build.sh", "Build monitor");
      const attached = store.attachWorkflowMonitor(
        workflow.id,
        monitor.id,
        {
          stateId: workflow.workflow!.currentState,
          transitionSeq: workflow.workflow!.transitionSeq,
          definitionRevision: workflow.workflow!.definitionRevision,
          activeExecutionId: workflow.workflow!.activeExecution?.id,
        },
        actor,
      )!;
      return { workflow: attached, monitor };
    }

    it("recovers the exact terminal receipt after a lost completion wake and reopen with zero successor starts", async () => {
      const dbPath = join(dir, "loops.sqlite");
      const store = new LoopStore(dbPath);
      const { pi, sentMessages } = createMockPi();
      const droppedWakes: unknown[] = [];
      // Intercept and drop the completion wake before delivery.
      pi.sendMessage = ((message: unknown) => {
        droppedWakes.push(message);
      }) as typeof pi.sendMessage;

      const child = createMockChildProcess({ exitCode: null, stdout: ["secret-stdout"] });
      const spawn = vi.fn(createSequentialSpawn(child));
      const oldManager = new MonitorManager(pi, spawn, { platform: "linux" });
      try {
        const workflow = store.create({ type: "dynamic" }, "Build workflow", {
          recurring: true,
          workflow: workflowDef,
          actor,
        });
        const monitor = oldManager.create("SECRET_TOKEN=abc npm run build", "Build monitor");
        const attached = store.attachWorkflowMonitor(
          workflow.id,
          monitor.id,
          {
            stateId: "build",
            transitionSeq: 0,
            definitionRevision: 1,
            activeExecutionId: "build:0",
          },
          actor,
        )!;
        const wait = attached.workflow!.waitingMonitor!;

        const onDone = createMonitorOnDoneRuntime({
          monitorManager: oldManager,
          getLoop: (id) => store.get(id),
          deleteLoop: (id) => { store.delete(id); },
          expireLoop: (id, now) => store.expireEntry(id, now) !== undefined,
          onLoopFire: () => {},
          isContextCurrent: () => true,
          settleWorkflowMonitorWait: (id, expected, now, observation) =>
            store.settleWorkflowMonitorWait(id, expected, now, observation),
          rearmWorkflow: () => {},
          wakeWorkflow: (entry, observed) => {
            pi.sendMessage({
              customType: "pi-loop-wake",
              content: `Workflow #${entry.id} monitor #${observed?.id} finished`,
              display: true,
            });
          },
        });
        onDone.registerWorkflowWait(attached);

        // Terminal exit with known exit code 7; wake is intercepted and dropped.
        child.emit("close", 7, null);
        expect(oldManager.get(monitor.id)?.status).toBe("error");
        expect(oldManager.get(monitor.id)?.exitCode).toBe(7);
        expect(droppedWakes).toHaveLength(1);
        expect(sentMessages).toHaveLength(0);
        expect(store.get(workflow.id)?.workflow?.waitingMonitor).toBeUndefined();

        // Dispose old manager and store, then reopen fresh instances.
        await oldManager.shutdown();
        store.dispose();

        const reopened = new LoopStore(dbPath);
        const freshManager = new MonitorManager(pi, spawn, { platform: "linux" });
        try {
          expect(freshManager.list()).toEqual([]);
          const receipt = reopened.getWorkflowMonitorReceipt({
            workflowId: workflow.id,
            workflowCreatedAt: workflow.createdAt,
            stateId: wait.stateId,
            transitionSeq: wait.transitionSeq,
            executionId: "build:0",
            monitorId: wait.monitorId,
            attachedAt: wait.attachedAt,
          });
          expect(receipt).toBeDefined();
          expect(receipt).toMatchObject({
            scopeKey: "default",
            workflowId: workflow.id,
            workflowCreatedAt: workflow.createdAt,
            stateId: "build",
            transitionSeq: 0,
            executionId: "build:0",
            monitorId: wait.monitorId,
            attachedAt: wait.attachedAt,
            status: "error",
            exitCode: 7,
          });
          // Bounded: no command, output, credentials, or arbitrary payload stored.
          const rawReceipt = JSON.stringify(receipt);
          expect(rawReceipt).not.toContain("SECRET_TOKEN");
          expect(rawReceipt).not.toContain("secret-stdout");
          expect(rawReceipt).not.toContain("npm run build");

          // Zero successor starts and no workflow transition occurred from lookup.
          expect(spawn).toHaveBeenCalledTimes(1);
          expect(reopened.get(workflow.id)?.workflow?.currentState).toBe("build");
          expect(reopened.get(workflow.id)?.workflow?.transitionSeq).toBe(0);

          // Wrong or omitted identity fields return undefined (unknown), never a wildcard match.
          expect(reopened.getWorkflowMonitorReceipt({
            workflowId: workflow.id,
            workflowCreatedAt: workflow.createdAt + 1,
            stateId: wait.stateId,
            transitionSeq: wait.transitionSeq,
            executionId: "build:0",
            monitorId: wait.monitorId,
            attachedAt: wait.attachedAt,
          })).toBeUndefined();
          expect(reopened.getWorkflowMonitorReceipt({
            workflowId: workflow.id,
            workflowCreatedAt: workflow.createdAt,
            stateId: wait.stateId,
            transitionSeq: wait.transitionSeq,
            executionId: "build:99",
            monitorId: wait.monitorId,
            attachedAt: wait.attachedAt,
          })).toBeUndefined();
          expect(reopened.getWorkflowMonitorReceipt({
            workflowId: workflow.id,
            workflowCreatedAt: workflow.createdAt,
            stateId: wait.stateId,
            transitionSeq: wait.transitionSeq,
            monitorId: wait.monitorId,
            attachedAt: wait.attachedAt,
          })).toBeUndefined();
          expect(reopened.getWorkflowMonitorReceipt({
            workflowId: workflow.id,
            workflowCreatedAt: workflow.createdAt,
            stateId: wait.stateId,
            transitionSeq: wait.transitionSeq,
            executionId: "build:0",
            monitorId: wait.monitorId,
            attachedAt: wait.attachedAt + 1,
          })).toBeUndefined();
        } finally {
          await freshManager.shutdown();
          reopened.dispose();
        }
      } finally {
        await oldManager.shutdown();
        store.dispose();
      }
    });

    it("no-drop control delivers the wake and records the matching receipt", async () => {
      const dbPath = join(dir, "loops-control.sqlite");
      const store = new LoopStore(dbPath);
      const { pi, sentMessages } = createMockPi();
      const child = createMockChildProcess({ exitCode: null });
      const spawn = vi.fn(createSequentialSpawn(child));
      const manager = new MonitorManager(pi, spawn, { platform: "linux" });
      try {
        const { workflow, monitor } = createAttachedWorkflow(store, manager);
        const wait = workflow.workflow!.waitingMonitor!;
        const onDone = createMonitorOnDoneRuntime({
          monitorManager: manager,
          getLoop: (id) => store.get(id),
          deleteLoop: (id) => { store.delete(id); },
          expireLoop: (id, now) => store.expireEntry(id, now) !== undefined,
          onLoopFire: () => {},
          isContextCurrent: () => true,
          settleWorkflowMonitorWait: (id, expected, now, observation) =>
            store.settleWorkflowMonitorWait(id, expected, now, observation),
          rearmWorkflow: () => {},
          wakeWorkflow: (entry, observed) => {
            pi.sendMessage({
              customType: "pi-loop-wake",
              content: `Workflow #${entry.id} monitor #${observed?.id} finished`,
              display: true,
            });
          },
        });
        onDone.registerWorkflowWait(workflow);

        child.emit("close", 0, null);
        expect(sentMessages).toHaveLength(1);
        expect(store.getWorkflowMonitorReceipt({
          workflowId: workflow.id,
          workflowCreatedAt: workflow.createdAt,
          stateId: wait.stateId,
          transitionSeq: wait.transitionSeq,
          executionId: "build:0",
          monitorId: monitor.id,
          attachedAt: wait.attachedAt,
        })).toMatchObject({ status: "completed", exitCode: 0 });
      } finally {
        await manager.shutdown();
        store.dispose();
      }
    });

    it("rejects duplicate callbacks, interruption before terminal exit, and cleans up receipts on deletion", () => {
      const dbPath = join(dir, "loops-edges.sqlite");
      const store = new LoopStore(dbPath);
      try {
        const workflow = store.create({ type: "dynamic" }, "Build workflow", {
          recurring: true,
          workflow: workflowDef,
          actor,
        });
        const attached = store.attachWorkflowMonitor(
          workflow.id,
          "m1",
          { stateId: "build", transitionSeq: 0, definitionRevision: 1, activeExecutionId: "build:0" },
          actor,
        )!;
        const wait = attached.workflow!.waitingMonitor!;

        // Startup/shutdown clear before terminal exit produces NO receipt.
        expect(store.clearWorkflowMonitorWaits()).toBe(1);
        expect(store.listWorkflowMonitorReceipts()).toEqual([]);

        // Re-attach and settle once with exitCode 0, then send a duplicate callback with exitCode 9.
        const reattached = store.attachWorkflowMonitor(
          workflow.id,
          "m2",
          { stateId: "build", transitionSeq: 0, definitionRevision: 1, activeExecutionId: "build:0" },
          actor,
        )!;
        const wait2 = reattached.workflow!.waitingMonitor!;
        expect(store.settleWorkflowMonitorWait(workflow.id, wait2, Date.now(), {
          status: "completed",
          exitCode: 0,
        }).kind).toBe("resumed");
        expect(store.settleWorkflowMonitorWait(workflow.id, wait2, Date.now(), {
          status: "error",
          exitCode: 9,
        }).kind).toBe("stale");
        // Wrong identity settlement also produces no receipt.
        expect(store.settleWorkflowMonitorWait(workflow.id, wait, Date.now(), {
          status: "error",
          exitCode: 2,
        }).kind).toBe("stale");

        const receipts = store.listWorkflowMonitorReceipts({ workflowId: workflow.id });
        expect(receipts).toHaveLength(1);
        expect(receipts[0]).toMatchObject({ monitorId: "m2", status: "completed", exitCode: 0 });

        // Deleting the workflow removes its receipts atomically.
        expect(store.delete(workflow.id)).toBe(true);
        expect(store.listWorkflowMonitorReceipts()).toEqual([]);
      } finally {
        store.dispose();
      }
    });
  });
});
