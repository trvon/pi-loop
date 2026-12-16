import { beforeEach, describe, expect, it, vi } from "vitest";
import { CronScheduler } from "../src/scheduler.js";
import { LoopStore } from "../src/store.js";
import { registerLoopTools } from "../src/tools/loop-tools.js";
import { formatWorkflowSummary, registerWorkflowTools } from "../src/tools/workflow-tools.js";
import { TriggerSystem } from "../src/trigger-system.js";
import { createMockPi } from "./helpers/mock-pi.js";

function setup() {
  const { pi, toolMap } = createMockPi();
  const store = new LoopStore(); // memory mode, no file I/O
  const triggerSystem = { add: vi.fn(), remove: vi.fn() };
  const scheduler = { nextFire: vi.fn(() => undefined) };
  const monitorManager = { get: vi.fn(() => undefined) };
  const onDynamicLoopActivated = vi.fn();
  const admissionProviders: import("../src/workflow-admission.js").WorkflowAdmissionProvider[] = [];
  const maybeBootstrapTaskLoop = vi.fn(async () => false);
  const runVerify = vi.fn(async (_command: string): Promise<import("../src/types.js").OrchestrationVerification> => ({ passed: true, exitCode: 0, durationMs: 1 }));
  const isTaskSystemReady = vi.fn(() => true);
  const cancelOrchestration = vi.fn(async (id: string, action: "pause" | "delete") => {
    if (action === "delete") return store.delete(id) ? "deleted" as const : "retained" as const;
    return store.pause(id) !== undefined ? "paused" as const : "rejected" as const;
  });
  registerLoopTools({
    pi,
    getStore: () => store as any,
    getTriggerSystem: () => triggerSystem as any,
    getScheduler: () => scheduler as any,
    getMonitorManager: () => monitorManager as any,
    updateWidget: vi.fn(),
    maybeBootstrapTaskLoop,
    isTaskSystemReady,
    onDynamicLoopActivated,
    cancelOrchestration,
  });
  registerWorkflowTools({
    pi,
    getStore: () => store,
    getTriggerSystem: () => triggerSystem,
    getActor: () => ({ sessionId: "test-session", runtimeId: "test-runtime" }),
    getAdmissionContextDigest: () => "workspace-A",
    getAdmissionProviders: () => admissionProviders,
    runVerify: (command: string) => runVerify(command),
    updateWidget: vi.fn(),
    onDynamicLoopActivated,
  });
  const result = async (name: string, args: any) => await toolMap.get(name)!.execute!("t", args);
  const text = async (name: string, args: any) => (await result(name, args)).content[0].text as string;
  return { store, triggerSystem, text, result, toolMap, admissionProviders, maybeBootstrapTaskLoop, isTaskSystemReady, onDynamicLoopActivated, cancelOrchestration, runVerify };
}

describe("LoopCreate", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
  });

  it("creates a cron loop from an interval and arms the trigger system", async () => {
    const out = await h.text("LoopCreate", { trigger: "5m", prompt: "check build", triggerType: "cron" });
    expect(out).toContain("Loop #1 created");
    expect(out).toContain("schedule:");
    expect(out).toContain("Recurring: true");
    expect(h.triggerSystem.add).toHaveBeenCalledTimes(1);
    expect(h.store.get("1")?.trigger.type).toBe("cron");
    expect(h.toolMap.get("LoopCreate")?.renderCall).toBeTypeOf("function");
    expect(h.toolMap.get("LoopCreate")?.renderResult).toBeTypeOf("function");
    const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text } as any;
    expect((h.toolMap.get("LoopCreate") as any).renderCall({ prompt: "check build" }, theme).render(120).map((line: string) => line.trimEnd()))
      .toEqual(["Loop create · check build"]);
  });

  it("applies an explicit expiration override", async () => {
    await h.text("LoopCreate", {
      trigger: "5m",
      prompt: "check build",
      triggerType: "cron",
      expiresIn: "14d",
    });

    const entry = h.store.get("1")!;
    expect(entry.expiresAt - entry.createdAt).toBe(14 * 24 * 60 * 60 * 1000);
  });

  it("reports invalid expiration without persisting", async () => {
    const result = await h.result("LoopCreate", {
      trigger: "5m",
      prompt: "check build",
      triggerType: "cron",
      expiresIn: "forever",
    });

    expect(result.content[0].text).toContain('Invalid loop expiration "forever"');
    expect(result.details).toMatchObject({ tone: "error", summary: "Loop was not created" });
    expect(h.store.list()).toHaveLength(0);
  });

  it("creates an event loop that defaults to non-recurring", async () => {
    const out = await h.text("LoopCreate", { trigger: "tasks:created", prompt: "go", triggerType: "event" });
    expect(out).toContain("event: tasks:created");
    expect(out).toContain("Recurring: false");
    expect(h.store.get("1")?.trigger).toEqual({ type: "event", source: "tasks:created" });
  });

  it("makes an explicit task-backlog event loop recurring when omitted", async () => {
    const out = await h.text("LoopCreate", {
      trigger: "tasks:created",
      prompt: "adopt unfinished tasks",
      triggerType: "event",
      taskBacklog: true,
    });

    expect(out).toContain("Recurring: true");
    expect(h.store.get("1")?.recurring).toBe(true);
    expect(h.store.get("1")?.maxFires).toBe(25);
    expect(h.maybeBootstrapTaskLoop).toHaveBeenCalledWith(h.store.get("1"));
  });

  it("rejects non-recurring or non-task event backlog loops", async () => {
    expect(await h.text("LoopCreate", {
      trigger: "tasks:created",
      prompt: "one shot",
      triggerType: "event",
      taskBacklog: true,
      recurring: false,
    })).toContain("taskBacklog loops must be recurring");
    expect(await h.text("LoopCreate", {
      trigger: "tool_execution_start",
      prompt: "wrong event",
      triggerType: "event",
      taskBacklog: true,
    })).toContain('taskBacklog loops require a "tasks:created" event trigger');
    expect(await h.text("LoopCreate", {
      trigger: "idle",
      prompt: "continue a broad goal",
      triggerType: "idle",
      taskBacklog: true,
    })).toContain('For a broad goal, use trigger "idle" with triggerType "idle" and omit taskBacklog.');
    expect(h.store.list()).toHaveLength(0);
  });

  it("rejects autoTask on a task-backlog worker", async () => {
    const out = await h.text("LoopCreate", {
      trigger: "tasks:created",
      prompt: "adopt unfinished tasks",
      triggerType: "event",
      taskBacklog: true,
      autoTask: true,
    });

    expect(out).toContain("taskBacklog loops cannot enable autoTask");
    expect(h.store.list()).toHaveLength(0);
  });

  it("creates a hybrid loop", async () => {
    const out = await h.text("LoopCreate", { trigger: "5m", prompt: "go", triggerType: "hybrid" });
    expect(out).toContain("hybrid: cron");
    expect(h.store.get("1")?.trigger.type).toBe("hybrid");
  });

  it("creates an idle-driven loop without a timer and activates its first wake immediately", async () => {
    const out = await h.text("LoopCreate", {
      trigger: "idle",
      prompt: "continue investigating the harness failure",
      triggerType: "idle",
    });

    const entry = h.store.get("1");
    expect(entry?.trigger).toEqual({ type: "dynamic" });
    expect(entry?.recurring).toBe(true);
    expect(entry?.dynamic).toMatchObject({
      goal: "continue investigating the harness failure",
      iteration: 0,
    });
    expect(entry?.dynamic?.nextWakeAt).toBeUndefined();
    expect(h.triggerSystem.add).toHaveBeenCalledWith(entry);
    expect(h.onDynamicLoopActivated).toHaveBeenCalledWith(entry);
    expect(out).toContain("when idle");
  });

  it("does not parse a timer when creating an idle-driven loop", async () => {
    const out = await h.text("LoopCreate", {
      trigger: "5m",
      prompt: "continue investigating the harness failure",
      triggerType: "idle",
    });

    expect(h.store.list()).toHaveLength(0);
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
    expect(h.onDynamicLoopActivated).not.toHaveBeenCalled();
    expect(out).toContain('Idle loops require trigger "idle"');
  });

  it("rejects an empty event source with a validation message", async () => {
    const out = await h.text("LoopCreate", { trigger: "", prompt: "go", triggerType: "event" });
    expect(out).toContain("Invalid event trigger");
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
    expect(h.store.list()).toHaveLength(0);
  });

  it("infers cron from an interval when triggerType is omitted", async () => {
    await h.text("LoopCreate", { trigger: "30s", prompt: "poll" });
    expect(h.store.get("1")?.trigger.type).toBe("cron");
  });

  it("infers cron from a full 5-field cron expression when triggerType is omitted", async () => {
    await h.text("LoopCreate", { trigger: "0 9 * * 1-5", prompt: "morning" });
    expect(h.store.get("1")?.trigger.type).toBe("cron");
  });

  it("infers event from a non-interval source when triggerType is omitted", async () => {
    await h.text("LoopCreate", { trigger: "tool_execution_start", prompt: "react" });
    expect(h.store.get("1")?.trigger).toEqual({ type: "event", source: "tool_execution_start" });
  });

  it("normalizes interval/every prefixed durations into cron triggers", async () => {
    for (const trigger of ["interval 4m", "interval: 4m", "every 5m", "every: 1h"]) {
      const local = setup();
      const result = await local.result("LoopCreate", { trigger, prompt: "poll" });
      expect(result.details).toMatchObject({ tone: "success" });
      expect(local.store.get("1")?.trigger.type).toBe("cron");
    }
  });

  it("rejects unknown implicit event strings unless triggerType event is explicit", async () => {
    const rejected = await h.result("LoopCreate", { trigger: "interval soon", prompt: "poll" });
    expect(rejected.details).toMatchObject({ tone: "error", summary: "Loop was not created" });
    expect(rejected.content[0].text).toContain('triggerType: "event"');
    expect(h.store.list()).toHaveLength(0);
    expect(h.triggerSystem.add).not.toHaveBeenCalled();

    const rejectedEventPrefix = await h.result("LoopCreate", { trigger: "event: custom-signal", prompt: "react" });
    expect(rejectedEventPrefix.details).toMatchObject({ tone: "error", summary: "Loop was not created" });
    expect(h.store.list()).toHaveLength(0);

    // Explicit triggerType: "event" still permits custom event sources (control)
    const explicit = await h.result("LoopCreate", { trigger: "custom:signal", triggerType: "event", prompt: "react" });
    expect(explicit.details).toMatchObject({ tone: "success" });
    expect(h.store.get("1")?.trigger).toEqual({ type: "event", source: "custom:signal" });
  });

  it("returns a structured error when explicit cron trigger cannot be parsed", async () => {
    const result = await h.result("LoopCreate", { trigger: "interval soon", triggerType: "cron", prompt: "poll" });
    expect(result.details).toMatchObject({ tone: "error", summary: "Loop was not created" });
    expect(result.content[0].text).toContain("Cannot parse interval");
    expect(h.store.list()).toHaveLength(0);
  });

  it("persists readOnly and maxFires flags", async () => {
    await h.text("LoopCreate", { trigger: "5m", prompt: "poll", triggerType: "cron", readOnly: true, maxFires: 20 });
    const entry = h.store.get("1");
    expect(entry?.readOnly).toBe(true);
    expect(entry?.maxFires).toBe(20);
  });

  it("tells agents to preserve recurring and dynamic loop controllers", () => {
    const loopCreate = h.toolMap.get("LoopCreate");
    const loopUpdate = h.toolMap.get("LoopUpdate");
    const loopDelete = h.toolMap.get("LoopDelete");
    expect(loopCreate).toBeDefined();
    expect(loopUpdate).toBeDefined();
    expect(loopDelete).toBeDefined();
    if (!loopCreate || !loopUpdate || !loopDelete) throw new Error("loop tools were not registered");
    const promptGuidelines = loopCreate.promptGuidelines;
    expect(Array.isArray(promptGuidelines)).toBe(true);
    if (!Array.isArray(promptGuidelines)) throw new Error("LoopCreate promptGuidelines were not registered");
    const guidance = promptGuidelines.join("\n");

    expect(loopCreate.description).toContain("A completed iteration, unchanged result, or temporarily empty check is not a reason to delete the loop");
    expect(guidance).toContain(
      "Use LoopDelete only for explicit cancellation or a satisfied stop condition",
    );
    expect(guidance).toContain("Report the created loop ID");
    expect(guidance).toContain(
      "never combine taskBacklog with autoTask or manually delete its loop",
    );
    expect(loopUpdate.description).toContain("never use LoopDelete to finish an iteration");
    expect(loopDelete.description).toContain("Do neither after a normal, empty, or unchanged iteration");
  });
});

describe("LoopList", () => {
  it("reports when no loops are configured", async () => {
    const h = setup();
    expect(await h.text("LoopList", {})).toContain("No loops configured");
  });

  it("lists active loops with trigger info", async () => {
    const h = setup();
    await h.text("LoopCreate", { trigger: "5m", prompt: "build check", triggerType: "cron" });
    const out = await h.text("LoopList", {});
    expect(out).toContain("#1");
    expect(out).toContain("[active]");
    expect(out).toContain("cron:");
  });

  it("shows the stable expiry boundary for recurring loops", async () => {
    const h = setup();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      await h.text("LoopCreate", { trigger: "5m", prompt: "build check", triggerType: "cron" });
      const out = await h.text("LoopList", {});
      expect(out).toContain("expiresAt: 2026-01-08T00:00:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows wall-clock age for active loops", async () => {
    const h = setup();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      await h.text("LoopCreate", { trigger: "5m", prompt: "build check", triggerType: "cron" });
      vi.setSystemTime(new Date("2026-01-01T00:03:00Z"));
      const out = await h.text("LoopList", {});
      expect(out).toContain("age: 3m");
    } finally {
      vi.useRealTimers();
    }
  });

  it("labels wall-clock duration as age after pause and resume", async () => {
    const h = setup();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      await h.text("LoopCreate", {
        trigger: "5m",
        prompt: "build check",
        triggerType: "cron",
      });
      vi.setSystemTime(new Date("2026-01-01T00:01:00Z"));
      await h.text("LoopDelete", { id: "1", action: "pause" });
      vi.setSystemTime(new Date("2026-01-01T01:00:00Z"));
      h.store.resume("1");

      const out = await h.text("LoopList", {});
      expect(out).toContain("age: 1h");
      expect(out).not.toContain("elapsed:");
    } finally {
      vi.useRealTimers();
    }
  });

  it("omits age for paused loops", async () => {
    const h = setup();
    await h.text("LoopCreate", { trigger: "5m", prompt: "build check", triggerType: "cron" });
    await h.text("LoopDelete", { id: "1", action: "pause" });
    const out = await h.text("LoopList", {});
    expect(out).toContain("[paused]");
    expect(out).not.toContain("age:");
  });

  it("shows workflow activity, workflow age, and current-state age", async () => {
    const h = setup();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      h.store.create({ type: "dynamic" }, "Ship activity UX", {
        recurring: true,
        workflow: {
          version: 1,
          initialState: "work",
          states: {
            work: {
              prompt: "Work.",
              task: { subject: "Work", description: "Implement." },
              on: { done: "done" },
            },
            done: { prompt: "Done.", terminal: "completed" },
          },
        },
      });
      vi.advanceTimersByTime(90_000);

      const idle = await h.text("LoopList", {});
      expect(idle).toContain("[active] Ship activity UX");
      expect(idle).toContain("[activity:idle 2m]");
      expect(idle).toContain("age: 2m");
      expect(idle).toContain("[workflow:work 2m]");

      h.store.get("1")!.workflow!.activeExecution!.lease = {
        ownerSessionId: "session",
        ownerRuntimeId: "runtime",
        acquiredAt: Date.now() - 30_000,
        heartbeatAt: Date.now() - 20_000,
        expiresAt: Date.now() - 10_000,
        attempt: 1,
      };
      const expired = await h.text("LoopList", {});
      expect(expired).toContain("[activity:idle 10s]");
      expect(expired).toContain("Lease: expired at");
      expect(expired).toContain("Next: WorkflowClaim");

      h.store.pause("1", "administrative", "waiting for approval");
      vi.advanceTimersByTime(30_000);
      const paused = await h.text("LoopList", {});
      expect(paused).toContain("[paused] Ship activity UX");
      expect(paused).toContain("[activity:paused 30s]");
      expect(paused).toContain("age: 2m");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows orchestration progress as its own controller kind", async () => {
    const h = setup();
    h.store.create({ type: "dynamic" }, "Parallel review", {
      recurring: true,
      orchestration: {
        owner: { sessionId: "s", runtimeId: "r", generation: 1 },
        definition: { goal: "Parallel review", work: [{ prompt: "Inspect" }] },
      },
    });

    const out = await h.text("LoopList", {});
    expect(out).toContain("[orchestration:active]");
    expect(out).toContain("0/1 complete · 0/3 in flight · 1 pending");
    expect(out).not.toContain("pending=1 active=0");
  });

  it("shows each batch's pacing limits on its LoopList row", async () => {
    const h = setup();
    const owner = { sessionId: "s", runtimeId: "r", generation: 1 };
    h.store.create({ type: "dynamic" }, "Fixed batch", {
      recurring: true,
      orchestration: { owner, definition: { goal: "Fixed batch", work: [{ prompt: "A" }, { prompt: "B" }], concurrency: 2 } },
    });
    const aimd = h.store.create({ type: "dynamic" }, "Paced batch", {
      recurring: true,
      orchestration: { owner, definition: { goal: "Paced batch", work: Array.from({ length: 8 }, (_, index) => ({ prompt: `P${index}` })), pacing: "aimd" } },
    });

    const before = await h.text("LoopList", {});
    expect(before).toContain("[fixed concurrency=2 maxAttempts=1]");
    expect(before).toContain("[aimd window=3/8 losses=0 taskLosses=0 maxAttempts=1]");
    expect(before).not.toContain("ssthresh");

    // After a loss the slow-start threshold sits below the ceiling and is shown.
    const state = aimd.orchestration!;
    h.store.mutateOrchestration(aimd.id, { type: "dispatch_requested", at: 10, expected: { revision: state.revision, ownerRuntimeId: "r", generation: 1 }, workId: "1", dispatchId: "d1" });
    const requested = h.store.get(aimd.id)!.orchestration!;
    h.store.mutateOrchestration(aimd.id, { type: "dispatch_spawn_failed", at: 11, expected: { revision: requested.revision, ownerRuntimeId: "r", generation: 1 }, workId: "1", dispatchId: "d1", error: "503 overloaded" });
    expect(await h.text("LoopList", {})).toMatch(/\[aimd window=2\/8 ssthresh=2 losses=1 taskLosses=0 maxAttempts=1\]/);
  });
});

describe("LoopUpdate", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
    h.store.create({ type: "dynamic" }, "finish goal", {
      recurring: true,
      dynamic: { goal: "finish goal", iteration: 0 },
    });
  });

  it("rejects orchestration-owned dynamic state", async () => {
    h.store.delete("1");
    h.store.create({ type: "dynamic" }, "Parallel review", {
      recurring: true,
      orchestration: {
        owner: { sessionId: "s", runtimeId: "r", generation: 1 },
        definition: { goal: "Parallel review", work: [{ prompt: "Inspect" }] },
      },
    });

    expect(await h.text("LoopUpdate", { id: "2", status: "continue" })).toContain("orchestration-owned");
  });

  it("continues a dynamic loop with progress and next wake", async () => {
    const out = await h.text("LoopUpdate", {
      id: "1",
      status: "continue",
      state: "router done",
      metrics: "2/5 tasks complete",
      doneCriteria: "all tests pass",
      nextInterval: "3m",
    });

    expect(out).toContain("Dynamic loop #1 updated");
    expect(out).toContain("Iteration: 1");
    expect(h.store.get("1")?.dynamic).toMatchObject({
      goal: "finish goal",
      state: "router done",
      metrics: "2/5 tasks complete",
      doneCriteria: "all tests pass",
      iteration: 1,
      awaitingUpdate: false,
    });
    expect(h.store.get("1")?.dynamic?.nextWakeAt).toBeGreaterThan(Date.now());
    expect(h.triggerSystem.remove).toHaveBeenCalledWith("1");
    expect(h.triggerSystem.add).toHaveBeenCalledWith(h.store.get("1"));
  });

  it("completes and deletes a dynamic loop", async () => {
    const out = await h.text("LoopUpdate", { id: "1", status: "completed" });

    expect(out).toBe("Dynamic loop #1 completed and deleted");
    expect(h.store.get("1")).toBeUndefined();
    expect(h.triggerSystem.remove).toHaveBeenCalledWith("1");
  });

  it("pauses a dynamic loop", async () => {
    const out = await h.text("LoopUpdate", { id: "1", status: "paused" });

    expect(out).toBe("Dynamic loop #1 paused");
    expect(h.store.get("1")?.status).toBe("paused");
    expect(h.triggerSystem.remove).toHaveBeenCalledWith("1");
  });

  it("journals state and metrics on scheduled cron/hybrid loops without disarming triggers", async () => {
    h.store.create({ type: "cron", schedule: "*/5 * * * *" }, "fixed", { recurring: true });
    h.triggerSystem.add.mockClear();
    h.triggerSystem.remove.mockClear();

    const ok = await h.result("LoopUpdate", {
      id: "2",
      status: "continue",
      state: "checked build",
      metrics: "0 failures",
    });
    expect(ok.details).toMatchObject({ tone: "success" });
    expect(ok.content[0].text).toContain("Scheduled loop #2 journal updated");
    expect(h.store.get("2")?.journal).toMatchObject({
      state: "checked build",
      metrics: "0 failures",
    });
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
    expect(h.triggerSystem.remove).not.toHaveBeenCalled();

    const rejected = await h.result("LoopUpdate", {
      id: "2",
      status: "continue",
      state: "changed",
      nextInterval: "10m",
    });
    expect(rejected.details).toMatchObject({ tone: "error", code: "unsupported_for_scheduled_loop" });
    expect(rejected.content[0].text).toContain("unsupported_for_scheduled_loop");
    expect(h.store.get("2")?.journal?.state).toBe("checked build");

    const paused = await h.result("LoopUpdate", { id: "2", status: "paused" });
    expect(paused.details).toMatchObject({ tone: "error", code: "unsupported_for_scheduled_loop" });
    expect(h.store.get("2")?.status).toBe("active");
  });

  it("rejects event-only non-dynamic loops", async () => {
    h.store.create({ type: "event", source: "tasks:created" }, "evt", { recurring: true });

    expect(await h.text("LoopUpdate", { id: "2", status: "continue" })).toBe("Loop #2 is not a dynamic loop");
  });

  it("defaults continued dynamic loops to idle-driven next wake", async () => {
    const out = await h.text("LoopUpdate", { id: "1", status: "continue" });

    expect(out).toContain("Next wake: when idle");
    expect(h.store.get("1")?.dynamic?.nextWakeAt).toBeUndefined();
  });

  it("reports invalid next intervals as structured errors without mutation", async () => {
    const before = h.store.get("1")!;
    before.expiresAt = Date.now() + 1_000;
    h.triggerSystem.add.mockClear();
    h.triggerSystem.remove.mockClear();

    const result = await h.result("LoopUpdate", { id: "1", status: "continue", nextInterval: "soon" });

    expect(result.content[0].text).toContain("Invalid nextInterval");
    expect(result.details).toMatchObject({ tone: "error", summary: "Loop #1 update rejected" });
    expect(h.store.get("1")).toEqual(before);
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
    expect(h.triggerSystem.remove).not.toHaveBeenCalled();

    const overflow = await h.result("LoopUpdate", { id: "1", status: "continue", nextInterval: "999999999999999999999d" });
    expect(overflow.details).toMatchObject({ tone: "error", summary: "Loop #1 update rejected" });
    const beyondLifetime = await h.result("LoopUpdate", { id: "1", status: "continue", nextInterval: "2s" });
    expect(beyondLifetime.content[0].text).toContain("exceeds loop #1's remaining lifetime");
    expect(beyondLifetime.details).toMatchObject({ tone: "error" });
    expect(h.store.get("1")).toEqual(before);
  });

  it("accepts intervals beyond seven days only within the persisted lifetime", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-04T00:00:00Z"));
    try {
      h.store.get("1")!.expiresAt = Date.now() + 15 * 24 * 60 * 60 * 1000;
      await expect(h.text("LoopUpdate", { id: "1", status: "continue", nextInterval: "8d" }))
        .resolves.toContain("Dynamic loop #1 updated");

      h.store.get("1")!.expiresAt = Date.now() + 8 * 24 * 60 * 60 * 1000;
      await expect(h.text("LoopUpdate", { id: "1", status: "continue", nextInterval: "8d" }))
        .resolves.toContain("exceeds loop #1's remaining lifetime");
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects continuing an expired dynamic controller", async () => {
    h.store.get("1")!.expiresAt = Date.now();
    h.triggerSystem.add.mockClear();

    const out = await h.text("LoopUpdate", { id: "1", status: "continue" });

    expect(out).toContain("has expired; recreate it explicitly");
    expect(h.store.get("1")?.dynamic?.iteration).toBe(0);
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
  });

  it("resumes a paused dynamic loop when it continues", async () => {
    await h.text("LoopUpdate", { id: "1", status: "paused" });
    h.triggerSystem.add.mockClear();
    h.triggerSystem.remove.mockClear();

    const out = await h.text("LoopUpdate", { id: "1", status: "continue", state: "blocker resolved" });

    expect(out).toContain("resumed and updated");
    expect(h.store.get("1")?.status).toBe("active");
    expect(h.store.get("1")?.dynamic?.state).toBe("blocker resolved");
    expect(h.triggerSystem.add).toHaveBeenCalledWith(h.store.get("1"));
  });
});

describe("Workflow tools", () => {
  let h: ReturnType<typeof setup>;
  const definition = JSON.stringify({
    version: 1,
    initialState: "investigate",
    states: {
      investigate: { prompt: "Find the cause.", on: { found: "fix" } },
      fix: { prompt: "Fix it.", on: { passing: "done" } },
      done: { prompt: "Report completion.", terminal: "completed" },
    },
  });
  const taskDefinition = JSON.stringify({
    version: 1,
    initialState: "investigate",
    states: {
      investigate: {
        prompt: "Find the cause.",
        task: { subject: "Investigate regression", description: "Find the root cause." },
        on: { found: "fix" },
      },
      fix: {
        prompt: "Fix it.",
        task: { subject: "Fix regression", description: "Apply the fix." },
        on: { passing: "done" },
      },
      done: { prompt: "Report completion.", terminal: "completed" },
    },
  });

  beforeEach(() => {
    h = setup();
  });

  it("applies a workflow expiration override", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition, expiresIn: "14d" });
    const entry = h.store.get("1")!;
    expect(entry.expiresAt - entry.createdAt).toBe(14 * 24 * 60 * 60 * 1000);
  });

  it("rejects a terminal initial state", async () => {
    const out = await h.text("WorkflowCreate", {
      goal: "Already complete",
      definition: JSON.stringify({ version: 1, initialState: "done", states: { done: { prompt: "Nothing remains.", terminal: "completed" } } }),
    });
    expect(out).toContain('Initial state "done" cannot be terminal');
    expect(h.store.list()).toHaveLength(0);
  });

  it("rejects a self-loop without maxAttempts", async () => {
    const out = await h.text("WorkflowCreate", {
      goal: "Await authority",
      definition: JSON.stringify({
        version: 1,
        initialState: "wait",
        states: {
          wait: { prompt: "Wait.", on: { still_missing: "wait", received: "done" } },
          done: { prompt: "Done.", terminal: "completed" },
        },
      }),
    });

    expect(out).toContain('State "wait" self-loop "still_missing" requires maxAttempts');
    expect(h.store.list()).toHaveLength(0);
    expect((h.toolMap.get("WorkflowCreate") as any).promptGuidelines.join("\n")).toContain("every self-loop needs maxAttempts");
  });

  it("creates and activates a workflow controller", async () => {
    const out = await h.text("WorkflowCreate", { goal: "Fix the regression", definition });
    expect(out).toContain("Workflow #1 created — active");
    expect(out).toContain("Current state: investigate");
    expect(h.store.get("1")).toMatchObject({ trigger: { type: "dynamic" }, workflow: { currentState: "investigate", transitionSeq: 0 } });
    expect(h.triggerSystem.add).toHaveBeenCalledWith(h.store.get("1"));
    expect(h.onDynamicLoopActivated).toHaveBeenCalledWith(h.store.get("1"));
  });

  it("renders authoritative paused state when creation activation reaches its cap", async () => {
    h.onDynamicLoopActivated.mockImplementationOnce((entry) => {
      h.store.fire(entry.id);
      h.store.pause(entry.id, "controller_limit", "loop fire cap reached");
    });

    const result = await h.result("WorkflowCreate", {
      goal: "Fix the regression",
      definition: taskDefinition,
      maxFires: 1,
    });
    const out = result.content[0].text as string;

    expect(h.store.get("1")?.status).toBe("paused");
    expect(out).toContain("Workflow #1 created — paused");
    expect(out).toContain("no next wake is scheduled");
    expect(out).not.toContain("Next: WorkflowClaim");
    expect(result.details).toMatchObject({ tone: "warning" });
    expect(h.triggerSystem.remove).toHaveBeenCalledWith("1");
  });

  // Feature expectation: collapsed workflow cards show the state trail; model-facing text is unchanged.
  it("previews the state trail on workflow and LoopList cards without changing model text", async () => {
    const flat = (details: unknown) => ((details as { preview?: Array<Array<{ text: string }>> }).preview ?? [])
      .map((line) => line.map((segment) => segment.text).join(""));
    const created = await h.result("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    expect(flat(created.details)).toHaveLength(1);
    expect(flat(created.details)[0]).toMatch(/^ {2}\[investigate\] ▸ .* │ CLAIMED \d+s │ /);
    expect(created.content[0].text).not.toContain("CLAIMED");

    const single = await h.result("LoopList", {});
    expect(flat(single.details)).toEqual(flat(created.details));
    expect(single.content[0].text).not.toContain("CLAIMED");

    await h.result("WorkflowCreate", { goal: "Second run", definition: taskDefinition });
    const several = flat((await h.result("LoopList", {})).details);
    expect(several).toHaveLength(1);
    expect(several[0]).toMatch(/^ {2}#1 \[investigate\] CLAIMED \d+s │ #2 \[investigate\] CLAIMED \d+s$/);
  });

  it("renders workflow lifecycle results as compact expandable rows", async () => {
    const createResult = await h.result("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    expect(createResult.details).toMatchObject({
      kind: "workflow",
      action: "create",
      tone: "success",
      summary: expect.stringContaining("Workflow #1 active · investigate · attempt 1 · claimed"),
    });
    expect(createResult.details.expanded).toEqual(expect.arrayContaining([
      "Goal: Fix the regression",
      "State: investigate · revision 1 · transition 0",
      expect.stringContaining("Outcomes: found"),
    ]));

    const transitionResult = await h.result("WorkflowTransition", { id: "1", outcome: "found", evidence: "Reproduced." });
    expect(transitionResult.details).toMatchObject({
      kind: "workflow",
      action: "transition",
      tone: "success",
      summary: expect.stringContaining("Workflow #1 advanced · investigate → fix · idle"),
    });

    const claimResult = await h.result("WorkflowClaim", { id: "1" });
    expect(claimResult.details).toMatchObject({
      kind: "workflow",
      action: "claim",
      tone: "success",
      summary: expect.stringContaining("Workflow #1 lease active · fix · claimed"),
    });

    const reviseResult = await h.result("WorkflowRevise", {
      id: "1",
      expectedRevision: 1,
      expectedState: "fix",
      expectedTransitionSeq: 1,
      reason: "Clarify retry work.",
      changes: [{ op: "revise_state", stateId: "investigate", prompt: "Investigate revised requirements." }],
    });
    expect(reviseResult.details).toMatchObject({
      kind: "workflow",
      action: "revise",
      tone: "success",
      summary: expect.stringContaining("Workflow #1 revised · r1 → r2 · claimed"),
    });
  });

  it("renders workflow rejections with compact recovery details", async () => {
    const result = await h.result("WorkflowClaim", { id: "99" });
    expect(result.details).toMatchObject({
      kind: "workflow",
      action: "claim",
      tone: "error",
      summary: "Workflow #99 claim rejected",
      expanded: [expect.stringContaining("Loop #99 not found")],
    });
  });

  it("keeps transitioned workflow recovery details in bounded LoopList presentation", async () => {
    await h.result("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    await h.result("WorkflowTransition", { id: "1", outcome: "found", evidence: "Reproduced." });
    const list = await h.result("LoopList", {});
    expect(list.details).toMatchObject({
      kind: "loop",
      action: "list",
      tone: "info",
      summary: "1 workflow · 1 active",
    });
    expect(list.details.expanded).toContainEqual(expect.stringContaining("Lease: unowned"));
    expect(list.details.expanded).toContainEqual(expect.stringContaining("Choose outcome: passing"));
    expect(list.details.expanded).toContainEqual(expect.stringContaining("Next: WorkflowClaim"));
  });

  it("embeds initial task work without creating an external task", async () => {
    const out = await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    expect(out).toContain("Active workflow work: Investigate regression (investigate:0)");
    expect(h.store.get("1")?.workflow).toMatchObject({
      activeExecution: {
        id: "investigate:0",
        stateId: "investigate",
        status: "active",
        lease: { ownerSessionId: "test-session", ownerRuntimeId: "test-runtime" },
      },
    });
  });

  it("atomically settles source work and leaves destination work claimable", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    const out = await h.text("WorkflowTransition", { id: "1", outcome: "found", evidence: "Reproduced locally." });
    expect(out).toContain("investigate → fix");
    expect(out).toContain("Lease: unowned; claim it before continuing.");
    expect(h.store.get("1")?.workflow).toMatchObject({
      currentState: "fix",
      transitionSeq: 1,
      activeExecution: { id: "fix:1", status: "active", subject: "Fix regression" },
      executionHistory: [{ id: "investigate:0", status: "completed", evidence: "Reproduced locally." }],
    });
    expect(h.store.get("1")?.workflow?.activeExecution?.lease).toBeUndefined();
  });

  it("requires trusted blocker admission before a paused terminal transition", async () => {
    const definition = JSON.stringify({
      version: 1,
      initialState: "work",
      states: {
        work: { prompt: "Check release.", on: { blocked: "blocked" } },
        blocked: { prompt: "Report blocker.", terminal: "paused" },
      },
    });
    await h.text("WorkflowCreate", { goal: "Check release", definition });

    const rejected = await h.text("WorkflowTransition", { id: "1", outcome: "blocked" });

    expect(rejected).toContain("Admission: unresolved (claim_required)");
    expect(h.store.get("1")).toMatchObject({ status: "active", workflow: { currentState: "work" } });
  });

  it("admits a paused terminal transition through a trusted provider", async () => {
    const definition = JSON.stringify({
      version: 1,
      initialState: "work",
      states: {
        work: { prompt: "Check release.", on: { blocked: "blocked" } },
        blocked: { prompt: "Report blocker.", terminal: "paused" },
      },
    });
    h.admissionProviders.push({
      id: "test",
      sourceClass: "environmental",
      async observe({ claim, context, now }) {
        return [{
          fact: claim.fact,
          actual: true,
          sourceClass: "environmental",
          provider: "test",
          providerVersion: "1",
          observedAt: now,
          expiresAt: now + 1_000,
          context,
          status: "observed",
        }];
      },
    });
    await h.text("WorkflowCreate", { goal: "Check release", definition });

    const admitted = await h.text("WorkflowTransition", {
      id: "1",
      outcome: "blocked",
      claim: { class: "environmental", provider: "test", subject: "release", fact: "failed", expected: true },
    });

    expect(admitted).toContain("Workflow #1 paused");
    expect(h.store.get("1")?.pause?.kind).toBe("semantic_terminal");
    const listed = await h.text("LoopList", {});
    expect(listed).toContain("Pause cause: semantic_terminal");
    expect(listed).toContain("Admission: environmental · test:release.failed = true · test@1");

    const reissue = await h.text("WorkflowRevise", {
      id: "1",
      expectedRevision: 1,
      expectedState: "blocked",
      expectedTransitionSeq: 1,
      reason: "Do not reopen terminal work.",
      changes: [{ op: "reissue_state", stateId: "blocked", prompt: "Changed." }],
    });
    expect(reissue).toContain("Code: terminal_workflow");
    expect(reissue).not.toContain("Resume the workflow through /loop");
  });

  it("exposes typed workflow revision changes without raw replacement or ownership fields", () => {
    const revise = h.toolMap.get("WorkflowRevise") as any;

    expect(revise).toBeDefined();
    expect(revise.parameters.properties).toMatchObject({
      expectedRevision: expect.any(Object),
      expectedState: expect.any(Object),
      expectedTransitionSeq: expect.any(Object),
      reason: expect.any(Object),
      changes: expect.any(Object),
    });
    expect(revise.parameters.properties.definition).toBeUndefined();
    expect(revise.parameters.properties.actor).toBeUndefined();
    expect(revise.parameters.properties.claimId).toBeUndefined();
    expect(revise.description).toContain("typed CAS changes");
    expect(JSON.stringify(revise.parameters.properties.changes)).toContain("reissue_state");
    expect(revise.promptGuidelines.join("\n")).toContain("Non-task WorkflowRevise needs no claim");
    expect(revise.promptGuidelines.join("\n")).toContain("use WorkflowClaim only for unowned/expired task work");
    expect(revise.promptGuidelines.join("\n")).toContain("Keep phase revisions inside the workflow");
    expect(revise.promptGuidelines.join("\n")).toContain("Never park under ignored instructions");
  });

  it("routes attempted current-state mutation to explicit reissue", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });

    const out = await h.text("WorkflowRevise", {
      id: "1",
      expectedRevision: 1,
      expectedState: "investigate",
      expectedTransitionSeq: 0,
      reason: "The current prompt is stale.",
      changes: [{ op: "revise_state", stateId: "investigate", prompt: "Wait for Brick." }],
    });

    expect(out).toContain("Code: current_state_immutable");
    expect(out).toContain("Use reissue_state to atomically replace active instructions");
    expect(h.store.get("1")?.workflow?.definitionRevision).toBe(1);
  });

  it("reissues administrative pauses without waking, but rejects exhausted controllers", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    h.store.pause("1", "administrative", "Hold.");
    h.triggerSystem.add.mockClear();
    h.triggerSystem.remove.mockClear();
    h.onDynamicLoopActivated.mockClear();

    const out = await h.text("WorkflowRevise", {
      id: "1",
      expectedRevision: 1,
      expectedState: "investigate",
      expectedTransitionSeq: 0,
      reason: "Replace paused instructions.",
      changes: [{ op: "reissue_state", stateId: "investigate", prompt: "Changed." }],
    });

    expect(out).toContain("Reissued active state: investigate");
    expect(out).toContain("resume through /loop to wake the fresh instruction");
    expect(out).toContain("superseded prompt will not run");
    expect(h.store.get("1")).toMatchObject({
      status: "paused",
      workflow: { definitionRevision: 2, activeExecution: { id: "investigate:0:r2" } },
    });
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
    expect(h.triggerSystem.remove).not.toHaveBeenCalled();
    expect(h.onDynamicLoopActivated).not.toHaveBeenCalled();

    h.store.resume("1");
    h.store.pause("1", "controller_limit", "loop fire cap reached");
    const capped = await h.text("WorkflowRevise", {
      id: "1",
      expectedRevision: 2,
      expectedState: "investigate",
      expectedTransitionSeq: 0,
      reason: "Do not renew bounded work implicitly.",
      changes: [{ op: "reissue_state", stateId: "investigate", prompt: "Changed again." }],
    });
    expect(capped).toContain("controller fire cap is exhausted");
    expect(capped).toContain("Resuming does not renew the cap");
    expect(capped).not.toContain("Resume the workflow through /loop");
  });

  it("reissues active instructions, histories stale work, and wakes the fresh execution", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    const original = structuredClone(h.store.get("1")?.workflow?.activeExecution);
    h.triggerSystem.add.mockClear();
    h.triggerSystem.remove.mockClear();
    h.onDynamicLoopActivated.mockClear();

    const out = await h.text("WorkflowRevise", {
      id: "1",
      expectedRevision: 1,
      expectedState: "investigate",
      expectedTransitionSeq: 0,
      reason: "Wait for the upstream Brick change.",
      changes: [{
        op: "reissue_state",
        stateId: "investigate",
        prompt: "Wait for Brick; do not push.",
        task: { subject: "Wait for Brick", description: "Hold until the user confirms Brick is done." },
      }],
    });

    const entry = h.store.get("1");
    expect(out).toContain("Reissued active state: investigate");
    expect(out).toContain("Current execution replaced: investigate (investigate:0:r2)");
    expect(out).toContain("do not execute the superseded prompt");
    expect(entry?.workflow).toMatchObject({
      definitionRevision: 2,
      stateEnteredAt: expect.any(Number),
      definition: { states: { investigate: { prompt: "Wait for Brick; do not push." } } },
      activeExecution: {
        id: "investigate:0:r2",
        subject: "Wait for Brick",
        lease: original?.lease,
      },
      executionHistory: [{ id: "investigate:0", status: "cancelled", lease: undefined }],
    });
    expect(h.triggerSystem.remove).toHaveBeenCalledWith("1");
    expect(h.triggerSystem.add).toHaveBeenCalledWith(entry);
    expect(h.onDynamicLoopActivated).toHaveBeenCalledWith(entry);
  });

  it("renders authoritative paused state when reissue activation reaches its cap", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition, maxFires: 1 });
    h.triggerSystem.remove.mockClear();
    h.onDynamicLoopActivated.mockClear();
    h.onDynamicLoopActivated.mockImplementationOnce((entry) => {
      h.store.fire(entry.id);
      h.store.pause(entry.id, "controller_limit", "loop fire cap reached");
    });

    const result = await h.result("WorkflowRevise", {
      id: "1",
      expectedRevision: 1,
      expectedState: "investigate",
      expectedTransitionSeq: 0,
      reason: "Replace stale instructions.",
      changes: [{ op: "reissue_state", stateId: "investigate", prompt: "Use the fresh instruction." }],
    });
    const out = result.content[0].text as string;

    expect(h.store.get("1")?.status).toBe("paused");
    expect(out).toContain("Controller limit reached during activation");
    expect(out).not.toContain("resume through /loop");
    expect(result.details).toMatchObject({ tone: "warning" });
    expect(h.triggerSystem.remove).toHaveBeenCalledTimes(2);
    expect(h.triggerSystem.remove).toHaveBeenLastCalledWith("1");
  });

  it("requires the current execution lease before revising and preserves it after claim", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    await h.text("WorkflowTransition", { id: "1", outcome: "found", evidence: "Investigation complete." });
    const revision = {
      id: "1",
      expectedRevision: 1,
      expectedState: "fix",
      expectedTransitionSeq: 1,
      reason: "Clarify future retry work.",
      changes: [{ op: "revise_state", stateId: "investigate", prompt: "Investigate revised requirements." }],
    };

    expect(await h.text("WorkflowRevise", revision)).toContain("Code: execution_unowned");
    await h.text("WorkflowClaim", { id: "1" });
    const lease = structuredClone(h.store.get("1")?.workflow?.activeExecution?.lease);
    expect(await h.text("WorkflowRevise", revision)).toContain("revision 1 → 2");
    expect(h.store.get("1")?.workflow?.activeExecution?.lease).toEqual(lease);
    expect(h.store.get("1")?.workflow).toMatchObject({
      definitionRevision: 2,
      definition: { states: { investigate: { prompt: "Investigate revised requirements." } } },
    });
  });

  it("does not expose claim tokens in transition schema or guidance", () => {
    const transition = h.toolMap.get("WorkflowTransition") as any;
    expect(transition.description).toContain("never accepts a claim token");
    expect(transition.promptGuidelines.join("\n")).toContain("claimId is invalid");
    expect(transition.parameters.properties.claimId).toBeUndefined();
  });

  it("guides a fix when a state declares no outcomes", async () => {
    const noOutcomes = JSON.stringify({
      version: 1,
      initialState: "stuck",
      states: {
        stuck: { prompt: "No exits declared." },
      },
    });
    const out = await h.text("WorkflowCreate", { goal: "Fix the regression", definition: noOutcomes });
    expect(out).toContain("Plan gap: this state declares no outcomes");
    expect(out).toContain("Use WorkflowRevise with the displayed revision/state/sequence");
    expect(out).toContain("Persist it, then continue through its transition and claim when actionable");
    expect(out).toContain("do not stop or terminal-pause merely to report this gap");
    expect(out).not.toContain("Next: WorkflowTransition");
  });

  it("claims and renews the workflow execution lease through the tool", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });

    const out = await h.text("WorkflowClaim", { id: "1", leaseSeconds: 300 });
    const claimTool = h.toolMap.get("WorkflowClaim") as any;

    expect(out).toContain("lease active until");
    expect(h.store.get("1")?.workflow?.activeExecution?.lease?.ownerSessionId).toBe("test-session");
    expect(claimTool.renderCall).toBeTypeOf("function");
    expect(claimTool.description).toContain("Claim unowned workflow work");
    expect(claimTool.promptGuidelines.join("\n")).toContain("newly entered task phase");
  });

  it("rejects a claim for a missing workflow", async () => {
    expect(await h.text("WorkflowClaim", { id: "99" })).toContain("Loop #99 not found");
  });

  it("surfaces the failed outcome first among unavailable outcomes", () => {
    const entry = {
      id: "1",
      prompt: "Sort the blocked outcomes",
      trigger: { type: "dynamic" },
      status: "active",
      recurring: true,
      createdAt: 1,
      updatedAt: 1,
      expiresAt: 2,
      workflow: {
        definition: {
          version: 1,
          initialState: "investigate",
          states: {
            investigate: { prompt: "Investigate.", on: { to_aa: "aa_state", to_bb: "bb_state" } },
            aa_state: { prompt: "A.", maxAttempts: 1 },
            bb_state: { prompt: "B.", maxAttempts: 1 },
          },
        },
        currentState: "investigate",
        transitionSeq: 0,
        stateEnteredAt: 1,
        attemptsByState: { investigate: 1, aa_state: 1, bb_state: 1 },
        stateFireCounts: {},
      },
    } as any;

    const message = formatWorkflowSummary(entry, "heading", {
      code: "target_exhausted",
      outcome: "to_bb",
      targetState: "bb_state",
      maxAttempts: 1,
    });

    expect(message.indexOf("to_bb")).toBeLessThan(message.indexOf("to_aa"));
    expect(message).toContain("Route gap: all declared outcomes are unavailable");
    expect(message).toContain("use WorkflowRevise");
    expect(message).not.toContain("Next: WorkflowTransition");
  });

  it("routes a legacy unbounded self-loop rejection to revision without another transition", () => {
    const entry = {
      id: "1",
      prompt: "Await authority",
      trigger: { type: "dynamic" },
      status: "active",
      recurring: true,
      createdAt: 1,
      updatedAt: 1,
      expiresAt: 2,
      workflow: {
        definition: {
          version: 1,
          initialState: "wait",
          states: {
            wait: { prompt: "Wait.", on: { still_missing: "wait", received: "done" } },
            done: { prompt: "Done.", terminal: "completed" },
          },
        },
        definitionRevision: 1,
        revisionHistory: [],
        currentState: "wait",
        transitionSeq: 0,
        stateEnteredAt: 1,
        attemptsByState: { wait: 1 },
        stateFireCounts: {},
      },
    } as any;

    const message = formatWorkflowSummary(entry, "heading", {
      code: "unbounded_self_loop",
      outcome: "still_missing",
      targetState: "wait",
    });

    expect(message).toContain("Unsafe self-loop");
    expect(message).toContain("Use WorkflowRevise to add maxAttempts or redirect the outcome");
    expect(message).not.toContain("Next: WorkflowTransition");
  });

  it("does not let WorkflowTransition bypass a controller-limit self-loop pause", async () => {
    const boundedSelfLoop = JSON.stringify({
      version: 1,
      initialState: "wait",
      states: {
        wait: {
          prompt: "Wait for authority.",
          maxAttempts: 3,
          on: { still_missing: "wait", received: "done" },
        },
        done: { prompt: "Report.", terminal: "completed" },
      },
    });
    await h.text("WorkflowCreate", { goal: "Await authority", definition: boundedSelfLoop, maxFires: 1 });
    h.store.pause("1", "controller_limit", "loop fire cap reached");
    h.triggerSystem.add.mockClear();
    h.triggerSystem.remove.mockClear();
    h.onDynamicLoopActivated.mockClear();

    const out = await h.text("WorkflowTransition", {
      id: "1",
      outcome: "still_missing",
      evidence: "No authority change.",
    });

    expect(out).toContain("did not transition");
    expect(out).toContain("cannot bypass the controller limit");
    expect(out).toContain("Pause cause: controller_limit");
    expect(out).not.toContain("Next: WorkflowTransition");
    expect(h.store.get("1")).toMatchObject({
      status: "paused",
      workflow: { currentState: "wait", transitionSeq: 0, attemptsByState: { wait: 1 } },
    });
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
    expect(h.triggerSystem.remove).not.toHaveBeenCalled();
    expect(h.onDynamicLoopActivated).not.toHaveBeenCalled();
  });

  it("renders authoritative paused state after synchronous activation", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    h.triggerSystem.remove.mockClear();
    h.onDynamicLoopActivated.mockClear();
    h.onDynamicLoopActivated.mockImplementationOnce((entry) => {
      h.store.pause(entry.id, "controller_limit", "loop fire cap reached");
    });

    const result = await h.result("WorkflowTransition", {
      id: "1",
      outcome: "found",
      evidence: "Reproduced locally.",
    });
    const out = result.content[0].text as string;

    expect(h.store.get("1")).toMatchObject({ status: "paused", workflow: { currentState: "fix", transitionSeq: 1 } });
    expect(out).toContain("Workflow #1 — paused");
    expect(out).toContain("Pause cause: controller_limit");
    expect(out).not.toContain("Next: WorkflowClaim");
    expect(out).not.toContain("Next: WorkflowTransition");
    expect(result.details).toMatchObject({
      tone: "warning",
      expanded: expect.arrayContaining([expect.stringContaining("Activity: paused")]),
    });
    expect(h.triggerSystem.remove).toHaveBeenCalledTimes(2);
    expect(h.triggerSystem.remove).toHaveBeenLastCalledWith("1");
  });

  it("queues the next wake after transitioning into an ordinary no-loop phase", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    h.onDynamicLoopActivated.mockClear();
    await h.text("WorkflowTransition", { id: "1", outcome: "found", evidence: "Reproduced locally." });
    expect(h.onDynamicLoopActivated).toHaveBeenCalledTimes(1);
    expect(h.onDynamicLoopActivated).toHaveBeenCalledWith(
      expect.objectContaining({ workflow: expect.objectContaining({ currentState: "fix" }) }),
    );
  });

  it("keeps scheduled non-immediate cadence destinations dormant until their schedule", async () => {
    const cadencedDefinition = JSON.stringify({
      version: 1,
      initialState: "investigate",
      states: {
        investigate: {
          prompt: "Find the cause.",
          task: { subject: "Investigate regression", description: "Find the root cause." },
          on: { found: "fix" },
        },
        fix: {
          prompt: "Fix it.",
          task: { subject: "Fix regression", description: "Apply the fix." },
          loop: { schedule: "0 0 * * *", maxFires: 2, startImmediately: false },
          on: { passing: "done" },
        },
        done: { prompt: "Report completion.", terminal: "completed" },
      },
    });
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: cadencedDefinition });
    h.onDynamicLoopActivated.mockClear();
    await h.text("WorkflowTransition", { id: "1", outcome: "found", evidence: "Reproduced locally." });
    expect(h.onDynamicLoopActivated).not.toHaveBeenCalled();
  });

  it("directs WorkflowClaim before work and transition when the destination lease is unowned", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    const out = await h.text("WorkflowTransition", { id: "1", outcome: "found", evidence: "Reproduced locally." });
    expect(out).toContain('Next: WorkflowClaim({ id: "1" })');
    expect(out).toContain("then complete the work and call WorkflowTransition");
    expect(out).not.toMatch(/^Next: WorkflowTransition\(/m);
  });

  it("rejects an undeclared outcome without changing the workflow", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    const out = await h.text("WorkflowTransition", { id: "1", outcome: "ship_it" });
    expect(out).toContain('Outcome "ship_it" is not allowed from state "investigate"');
    expect(h.store.get("1")?.workflow?.transitionSeq).toBe(0);
  });

  it("completes a task-bearing workflow without TaskStore cleanup", async () => {
    await h.text("WorkflowCreate", { goal: "Fix the regression", definition: taskDefinition });
    await h.text("WorkflowTransition", { id: "1", outcome: "found" });
    await h.text("WorkflowClaim", { id: "1" });
    const result = await h.result("WorkflowTransition", { id: "1", outcome: "passing" });
    expect(result.content[0].text).toContain("Workflow #1 completed and deleted");
    expect(result.details.summary).toContain("stopped");
    expect(result.details.expanded).toContainEqual(expect.stringContaining("Activity: stopped"));
    expect(result.details.expanded).toContainEqual(expect.stringContaining("Workflow age:"));
    expect(result.details.expanded).toContainEqual(expect.stringContaining("State age:"));
    expect(h.store.get("1")).toBeUndefined();
  });

  it("documents embedded task definitions and outcome evidence", async () => {
    const create = h.toolMap.get("WorkflowCreate") as any;
    expect(create.description).toContain("embedded atomically");
    expect(create.promptGuidelines.join("\n")).toContain("maxAttempts");
    const transition = h.toolMap.get("WorkflowTransition") as any;
    expect(transition.parameters.properties.evidence).toBeDefined();
    expect(transition.parameters.properties.claim).toBeDefined();
    expect(transition.parameters.properties.contextDigest).toBeUndefined();
    expect(transition.parameters.properties.claim.properties.context).toBeUndefined();
    expect(await h.text("WorkflowCreate", { goal: "Fix the regression", definition })).toContain("Definition revision: 1");
    expect(await h.text("LoopList", {})).toContain("Transition sequence: 0");
  });
});

describe("LoopDelete", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(async () => {
    h = setup();
    await h.text("LoopCreate", { trigger: "5m", prompt: "x", triggerType: "cron" });
  });

  it("deletes a loop and removes its trigger", async () => {
    const out = await h.text("LoopDelete", { id: "1", action: "delete" });
    expect(out).toBe("Loop #1 deleted");
    expect(h.triggerSystem.remove).toHaveBeenCalledWith("1");
    expect(h.store.get("1")).toBeUndefined();
  });

  it("pauses a loop without removing it", async () => {
    const out = await h.text("LoopDelete", { id: "1", action: "pause" });
    expect(out).toBe("Loop #1 paused");
    expect(h.store.get("1")).toMatchObject({ status: "paused", pause: { kind: "administrative" } });
    expect(await h.text("LoopList", {})).toContain("[pause:administrative]");
  });

  it.each([false, true])("reports orchestration tool retention honestly (%s)", async (retained) => {
    if (retained) h.cancelOrchestration.mockResolvedValueOnce("retained");
    h.store.delete("1");
    h.store.create({ type: "dynamic" }, "Parallel review", {
      recurring: true,
      orchestration: {
        owner: { sessionId: "s", runtimeId: "r", generation: 1 },
        definition: { goal: "Parallel review", work: [{ prompt: "Inspect" }] },
      },
    });

    const output = await h.text("LoopDelete", { id: "2", action: "delete" });
    if (retained) {
      expect(output).toContain("retained and paused");
      expect(output).not.toContain("cancelled and deleted");
    } else expect(output).toBe("Orchestration #2 cancelled and deleted");
    expect(h.cancelOrchestration).toHaveBeenCalledWith("2", "delete");
  });

  it("reports auto-deletion tombstones for already deleted loops", async () => {
    h.store.recordDeletionTombstone("1", { reason: "task_backlog_empty", pendingCount: 0 });
    h.store.delete("1");

    expect(await h.text("LoopDelete", { id: "1", action: "delete" })).toBe("Loop #1 already auto-deleted: task_backlog_empty (pending: 0)");
  });

  it("reports auto-deletion tombstones consistently when pausing", async () => {
    h.store.recordDeletionTombstone("1", { reason: "task_backlog_empty", pendingCount: 0 });
    h.store.delete("1");

    expect(await h.text("LoopDelete", { id: "1", action: "pause" })).toBe("Loop #1 already auto-deleted: task_backlog_empty (pending: 0)");
  });

  it("reports not found for an unknown id", async () => {
    expect(await h.text("LoopDelete", { id: "99", action: "delete" })).toBe("Loop #99 not found");
  });
});

describe("Workflow tool runtime fencing", () => {
  const workflow = {
    version: 1 as const,
    initialState: "work",
    states: {
      work: { prompt: "Work.", on: { done: "complete" } },
      complete: { prompt: "Done.", terminal: "completed" as const },
    },
  };

  it("does not remove a replacement runtime's trigger when a transition continuation resumes after rebinding", async () => {
    const { pi, toolMap } = createMockPi();
    const oldStore = new LoopStore();
    const replacementStore = new LoopStore();
    const oldEntry = oldStore.create({ type: "dynamic" }, "Old session", { recurring: true, workflow });
    const replacementEntry = replacementStore.create({ type: "dynamic" }, "Replacement session", {
      recurring: true,
      workflow: { ...workflow, states: {
        ...workflow.states,
        work: { ...workflow.states.work, loop: { schedule: "*/5 * * * *", startImmediately: false } },
      } },
    });
    expect(oldEntry.id).toBe(replacementEntry.id);

    type TriggerSpy = Pick<TriggerSystem, "add" | "remove">;
    interface AuditRuntime {
      store: LoopStore;
      triggers: TriggerSpy;
      sessionId: string;
      digest: string;
    }

    const replacementScheduler = new CronScheduler(replacementStore, vi.fn());
    const replacementTriggers = new TriggerSystem(pi, replacementScheduler, replacementStore, vi.fn());
    replacementTriggers.add(replacementEntry);
    const scheduledAt = replacementScheduler.nextFire(replacementEntry.id);
    expect(scheduledAt).toBeGreaterThan(Date.now());
    let runtime: AuditRuntime = {
      store: oldStore,
      triggers: { add: vi.fn(), remove: vi.fn() },
      sessionId: "old-session",
      digest: "old-context",
    };
    registerWorkflowTools({
      pi,
      getStore: () => runtime.store,
      getTriggerSystem: () => runtime.triggers,
      getActor: () => ({ sessionId: runtime.sessionId, runtimeId: runtime.sessionId }),
      getAdmissionContextDigest: () => runtime.digest,
      getAdmissionProviders: () => [],
      updateWidget: vi.fn(),
    });

    const replacementRuntime: AuditRuntime = {
      store: replacementStore,
      triggers: replacementTriggers,
      sessionId: "replacement-session",
      digest: "replacement-context",
    };
    const transition = oldStore.transitionWorkflow.bind(oldStore);
    // Inject a rebind after commit. This tests the defensive boundary, not Pi's
    // normal UI-switch ordering, and does not depend on synchronous admission.
    const commit = vi.spyOn(oldStore, "transitionWorkflow").mockImplementation((...args) => {
      const result = transition(...args);
      if (result.applied) runtime = replacementRuntime;
      return result;
    });
    try {
      await toolMap.get("WorkflowTransition")!.execute!("transition-old", {
        id: oldEntry.id, outcome: "done", evidence: "Old session finished.",
      });
      expect(oldStore.get(oldEntry.id)).toBeUndefined();
      expect(replacementStore.get(replacementEntry.id)?.status).toBe("active");
      expect(replacementScheduler.nextFire(replacementEntry.id)).toBe(scheduledAt);
    } finally {
      commit.mockRestore();
      replacementTriggers.stop();
    }
  });

  it("fences a committed transition after the generation changes with the same runtime resources", async () => {
    const { pi, toolMap } = createMockPi();
    const store = new LoopStore();
    const entry = store.create({ type: "dynamic" }, "Work", { recurring: true, workflow });
    const triggers = { add: vi.fn(), remove: vi.fn() };
    const updateWidget = vi.fn();
    let generation = 1;
    registerWorkflowTools({
      pi, getStore: () => store, getTriggerSystem: () => triggers,
      getActor: () => ({ sessionId: "same-session", runtimeId: "same-runtime" }),
      getAdmissionContextDigest: () => "same-context",
      getSessionGeneration: () => generation,
      getAdmissionProviders: () => [], updateWidget,
    });
    const transition = store.transitionWorkflow.bind(store);
    const commit = vi.spyOn(store, "transitionWorkflow").mockImplementation((...args) => {
      const result = transition(...args);
      if (result.applied) generation++;
      return result;
    });
    try {
      await toolMap.get("WorkflowTransition")!.execute!("old-generation", { id: entry.id, outcome: "done" });
      expect(store.get(entry.id)).toBeUndefined();
      expect(triggers.remove).not.toHaveBeenCalled();
      expect(triggers.add).not.toHaveBeenCalled();
      expect(updateWidget).not.toHaveBeenCalled();
    } finally {
      commit.mockRestore();
    }
  });

  it("leaves a newer state's cadence armed when a transition's activation is superseded", async () => {
    const { pi, toolMap } = createMockPi();
    const store = new LoopStore();
    const entry = store.create({ type: "dynamic" }, "Prepare then poll", {
      recurring: true,
      workflow: { version: 1, initialState: "prepare", states: {
        prepare: { prompt: "Prepare.", on: { next: "review" } },
        review: { prompt: "Review.", on: { next: "poll" } },
        poll: { prompt: "Poll.", loop: { schedule: "*/5 * * * *", startImmediately: false }, on: { done: "done" } },
        done: { prompt: "Done.", terminal: "completed" },
      } },
    });
    const scheduler = new CronScheduler(store, vi.fn());
    const triggers = new TriggerSystem(pi, scheduler, store, vi.fn());
    const activate = vi.fn();
    registerWorkflowTools({
      pi, getStore: () => store, getTriggerSystem: () => triggers,
      getActor: () => ({ sessionId: "same-session", runtimeId: "same-runtime" }),
      getAdmissionContextDigest: () => "same-context", getAdmissionProviders: () => [],
      updateWidget: vi.fn(), onDynamicLoopActivated: activate,
    });
    const transition = store.transitionWorkflow.bind(store);
    let scheduledAt: number | undefined;
    const commit = vi.spyOn(store, "transitionWorkflow").mockImplementation((...args) => {
      const result = transition(...args);
      if (result.entry?.workflow?.currentState === "review") {
        const workflow = result.entry.workflow;
        const advanced = transition(entry.id, { outcome: "next" }, {
          currentState: workflow.currentState, transitionSeq: workflow.transitionSeq,
          definitionRevision: workflow.definitionRevision, activeExecutionId: workflow.activeExecution?.id,
        });
        expect(advanced.applied).toBe(true);
        triggers.add(advanced.entry!);
        scheduledAt = scheduler.nextFire(entry.id);
      }
      return result;
    });
    try {
      await toolMap.get("WorkflowTransition")!.execute!("superseded", { id: entry.id, outcome: "next" });
      expect(store.get(entry.id)?.workflow?.currentState).toBe("poll");
      expect(scheduledAt).toBeGreaterThan(Date.now());
      expect(scheduler.nextFire(entry.id)).toBe(scheduledAt);
      expect(activate).not.toHaveBeenCalled();
    } finally {
      commit.mockRestore();
      triggers.stop();
    }
  });

  it("does not immediately re-wake a cadenced state on a self-transition even when startImmediately is true", async () => {
    const h = setup();
    const cadencedSelfLoop = JSON.stringify({
      version: 1,
      initialState: "poll_ci",
      states: {
        poll_ci: {
          prompt: "Check CI status.",
          maxAttempts: 5,
          loop: { schedule: "*/2 * * * *", maxFires: 10, startImmediately: true },
          on: { pending: "poll_ci", next: "follow_up", passed: "done" },
        },
        follow_up: {
          prompt: "Check post-merge deploy.",
          maxAttempts: 3,
          loop: { schedule: "*/5 * * * *", maxFires: 5, startImmediately: true },
          on: { passed: "done" },
        },
        done: { prompt: "Summarize results.", terminal: "completed" },
      },
    });

    const created = await h.text("WorkflowCreate", { goal: "Monitor CI", definition: cadencedSelfLoop });
    // Control 1: initial entry into a startImmediately cadenced state still wakes immediately.
    expect(h.onDynamicLoopActivated).toHaveBeenCalledTimes(1);
    expect(created).toContain("State cadence: */2 * * * *");
    expect(created).not.toContain('Next: WorkflowTransition({ id: "1", outcome: "pending"');

    h.onDynamicLoopActivated.mockClear();
    h.triggerSystem.add.mockClear();

    // Defect repro: self-transition on a cadenced state must wait for the cron schedule, not busy-spin.
    const selfOut = await h.text("WorkflowTransition", { id: "1", outcome: "pending", evidence: "Still running." });
    expect(selfOut).toContain("advanced: poll_ci → poll_ci");
    expect(h.triggerSystem.add).toHaveBeenCalledTimes(1);
    expect(h.onDynamicLoopActivated).not.toHaveBeenCalled();
    expect(selfOut).toContain("State cadence: */2 * * * *");
    expect(selfOut).not.toContain('Next: WorkflowTransition({ id: "1", outcome: "pending"');

    // Control 2: transitioning to a DIFFERENT cadenced state with startImmediately still wakes immediately.
    h.onDynamicLoopActivated.mockClear();
    const nextOut = await h.text("WorkflowTransition", { id: "1", outcome: "next", evidence: "CI green; watch deploy." });
    expect(nextOut).toContain("advanced: poll_ci → follow_up");
    expect(h.onDynamicLoopActivated).toHaveBeenCalledTimes(1);
  });

  it("guides cadenced unowned-lease states to claim and wait, and suggests forward outcomes over self-loops", () => {
    const cadencedUnowned = {
      id: "2",
      prompt: "Watch CI",
      trigger: { type: "dynamic" },
      status: "active",
      recurring: true,
      createdAt: 1,
      updatedAt: 1,
      expiresAt: 2,
      workflow: {
        definition: {
          version: 1,
          initialState: "poll_ci",
          states: {
            poll_ci: {
              prompt: "Check CI.",
              maxAttempts: 5,
              loop: { schedule: "*/2 * * * *" },
              task: { subject: "Watch CI", description: "Wait for checks." },
              on: { pending: "poll_ci", passed: "done" },
            },
            done: { prompt: "Done.", terminal: "completed" },
          },
        },
        definitionRevision: 1,
        revisionHistory: [],
        currentState: "poll_ci",
        transitionSeq: 1,
        stateEnteredAt: 1,
        attemptsByState: { poll_ci: 1 },
        stateFireCounts: {},
        activeExecution: { id: "poll_ci:1", stateId: "poll_ci", subject: "Watch CI", description: "Wait for checks.", status: "pending", createdAt: 1, updatedAt: 1 },
      },
    } as any;
    const cadencedMsg = formatWorkflowSummary(cadencedUnowned, "heading");
    expect(cadencedMsg).toContain("State cadence: */2 * * * *");
    expect(cadencedMsg).toContain('WorkflowClaim({ id: "2" }) before acting');
    expect(cadencedMsg).toContain("end the turn without transitioning while still pending");

    const nonCadenced = structuredClone(cadencedUnowned);
    delete nonCadenced.workflow.definition.states.poll_ci.loop;
    delete nonCadenced.workflow.activeExecution;
    const nonCadencedMsg = formatWorkflowSummary(nonCadenced, "heading");
    expect(nonCadencedMsg).toContain('Next: WorkflowTransition({ id: "2", outcome: "passed", evidence: "..." })');
  });
});

describe("WorkflowTransition verified outcomes", () => {
  const definition = {
    version: 1,
    initialState: "build",
    states: {
      build: { prompt: "Build it.", on: { done: "ship", rework: "build" }, maxAttempts: 3, verify: { done: { command: "npm test", onFail: "rework" } } },
      ship: { prompt: "Ship.", terminal: "completed" },
    },
  };

  it("reports a failed check, its output, and the onFail outcome the harness took", async () => {
    const h = setup();
    await h.text("WorkflowCreate", { goal: "Build", definition: JSON.stringify(definition) });
    h.runVerify.mockResolvedValueOnce({ passed: false, exitCode: 1, durationMs: 3, output: "AssertionError: 2 !== 3" });
    const out = await h.text("WorkflowTransition", { id: "1", outcome: "done", evidence: "All tests pass." });
    expect(h.runVerify).toHaveBeenCalledWith("npm test");
    expect(out).toContain("advanced: build → build");
    expect(out).toContain('Verification: failed (exit 1); took onFail outcome "rework"');
    expect(out).toContain("AssertionError: 2 !== 3");
    expect(h.store.get("1")?.workflow?.lastTransition?.outcome).toBe("rework");
  });

  it("advances on a passing check", async () => {
    const h = setup();
    const created = await h.text("WorkflowCreate", { goal: "Build", definition: JSON.stringify(definition) });
    expect(created).toContain("Workflow #1");
    const out = await h.text("WorkflowTransition", { id: "1", outcome: "done" });
    expect(out).toContain("completed and deleted");
    expect(out).toContain("Verification: passed (exit 0)");
    expect(h.runVerify).toHaveBeenCalledTimes(1);
  });
});
