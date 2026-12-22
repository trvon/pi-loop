import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerLoopCommand } from "../src/commands/loop-command.js";
import { reduceView } from "../src/monitor/view.js";
import { CronScheduler } from "../src/scheduler.js";
import { LoopStore } from "../src/store.js";
import { createCtx, createMockPi } from "./helpers/mock-pi.js";
import { currentWorkflowIdentity } from "./helpers/workflow-identity.js";

function setup(inspectionOptions: Record<string, unknown> = {}) {
  const { pi, commandMap } = createMockPi();
  const store = new LoopStore(); // memory mode, no file I/O
  const triggerSystem = { add: vi.fn(), remove: vi.fn() };
  const updateWidget = vi.fn();
  const maybeBootstrapTaskLoop = vi.fn(async () => false);
  const onDynamicLoopActivated = vi.fn();
  const cancelOrchestration = vi.fn(async (id: string, action: "pause" | "delete") => {
    if (action === "delete") return store.delete(id) ? "deleted" as const : "retained" as const;
    return store.pause(id) !== undefined ? "paused" as const : "rejected" as const;
  });
  registerLoopCommand({
    pi,
    getStore: () => store as any,
    getTriggerSystem: () => triggerSystem as any,
    updateWidget,
    maybeBootstrapTaskLoop,
    onDynamicLoopActivated,
    cancelOrchestration,
    ...inspectionOptions,
  });
  const command = commandMap.get("loop")!;
  return { store, triggerSystem, updateWidget, maybeBootstrapTaskLoop, onDynamicLoopActivated, cancelOrchestration, command };
}

describe("registerLoopCommand", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
  });

  it("compares a frozen baseline across repaints and closes on service teardown", async () => {
    const view = (loss: number) => reduceView(undefined, [JSON.stringify({ metrics: { loss } })], 0);
    const first = { id: "7", status: "running", view: view(10) };
    const unsubscribe = vi.fn();
    const subscribe = vi.fn((_refresh: () => void, _close: () => void) => unsubscribe);
    const { command } = setup({ monitors: { list: () => [first, { id: "8", status: "completed", view: view(4) }], subscribe } });
    const ctx = createCtx();
    const custom = vi.fn(async factory => {
      const done = vi.fn();
      const requestRender = vi.fn();
      const panel = factory({ terminal: { rows: 24 }, requestRender }, null, null, done);
      const [refresh, close] = subscribe.mock.calls[0]!;
      panel.handleInput("c");
      first.view = view(9);
      requestRender.mockClear();
      refresh();
      expect(requestRender).toHaveBeenCalledOnce();
      panel.handleInput("\t");
      expect(panel.render(52)).toContain("Baseline #7 → #8");
      expect(panel.render(52)).toContain("10 → 4 (-6)");
      panel.handleInput("c");
      expect(panel.render(52).join("\n")).not.toContain("Baseline");
      close();
      expect(done).toHaveBeenCalledOnce();
    });
    await command.handler!("monitor", { ...ctx, hasUI: true, ui: { ...ctx.ui, custom } });
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("keeps dashboard controls above the Pi footer at 52×17", async () => {
    const monitors = {
      list: () => [{ id: "7", command: "trial", status: "running", outputBuffer: Array(30).fill("sample") }],
      subscribe: () => vi.fn(),
    };
    const { command } = setup({ monitors });
    const ctx = createCtx();
    const custom = vi.fn(async factory => {
      const panel = factory({ terminal: { rows: 17 } }, null, null, vi.fn());
      // Pi reserves three footer lines and a spacer in this layout.
      expect(panel.render(52).slice(0, 13).at(-1)).toContain("q close");
    });
    await command.handler!("monitor 7", { ...ctx, hasUI: true, ui: { ...ctx.ui, custom } });
    expect(custom).toHaveBeenCalledOnce();
  });

  it("opens the live monitor view without creating loops and releases its subscription", async () => {
    const unsubscribe = vi.fn();
    let status = "running";
    const monitors = {
      list: () => [{ id: "7", command: "trial", status, outputBuffer: ["hello"] }],
      subscribe: vi.fn(() => unsubscribe),
    };
    const { command, store } = setup({ monitors });
    const ctx = createCtx();
    const custom = vi.fn(async factory => {
      const done = vi.fn();
      const panel = factory({ terminal: { rows: 24 } }, null, null, done);
      expect(panel.render(36)[0]).toContain("running");
      status = "completed";
      expect(panel.render(36)[0]).toContain("completed");
      panel.handleInput("q");
      expect(done).toHaveBeenCalledOnce();
    });
    await command.handler!("monitor 7", { ...ctx, hasUI: true, ui: { ...ctx.ui, custom } });
    expect(custom).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(store.list()).toEqual([]);
  });

  it("registers a loop command with a description", () => {
    expect(h.command).toBeDefined();
    expect(h.command.description).toContain("dynamic goal loop");
  });

  // Feature expectations: /loop panel toggles presentation only.
  describe("panel toggle", () => {
    function panelSetup(initial: "auto" | "off" = "auto") {
      let mode = initial;
      const setPanelMode = vi.fn((next: "auto" | "off") => { mode = next; });
      const harness = setup({ getPanelMode: () => mode, setPanelMode });
      return { harness, setPanelMode, mode: () => mode };
    }

    it("toggles, and accepts explicit on/off", async () => {
      const p = panelSetup();
      const ctx = createCtx();
      await p.harness.command.handler!("panel", ctx);
      expect(p.mode()).toBe("off");
      await p.harness.command.handler!("panel", ctx);
      expect(p.mode()).toBe("auto");
      await p.harness.command.handler!("panel off", ctx);
      await p.harness.command.handler!("  PANEL   On ", ctx);
      expect(p.setPanelMode.mock.calls.map((call) => call[0])).toEqual(["off", "auto", "off", "auto"]);
      expect(ctx.notifications.at(-1)?.message).toContain("Progress panel on");
    });

    it("never creates a loop, schedules a trigger, or changes mode for panel input", async () => {
      const p = panelSetup();
      const ctx = createCtx();
      await p.harness.command.handler!("panel sideways", ctx);
      await p.harness.command.handler!("panel", ctx);
      expect(p.setPanelMode).toHaveBeenCalledTimes(1);
      expect(p.harness.store.list()).toEqual([]);
      expect(p.harness.triggerSystem.add).not.toHaveBeenCalled();
      expect(p.harness.onDynamicLoopActivated).not.toHaveBeenCalled();
      expect(ctx.notifications[0]).toEqual({ message: "Use /loop panel, /loop panel on, or /loop panel off.", level: "warning" });
    });

    it("reports an unavailable panel without creating a goal loop", async () => {
      const ctx = createCtx();
      await h.command.handler!("panel", ctx);
      expect(h.store.list()).toEqual([]);
      expect(ctx.notifications).toEqual([{ message: "The progress panel is unavailable in this runtime.", level: "warning" }]);
    });

    it("still treats goals that merely start with the word as dynamic loops (control)", async () => {
      const p = panelSetup();
      await p.harness.command.handler!("panelize the dashboard", createCtx());
      expect(p.harness.store.list()).toHaveLength(1);
      expect(p.setPanelMode).not.toHaveBeenCalled();
    });
  });

  it("creates a cron loop from an interval + prompt argument string", async () => {
    const ctx = createCtx();
    await h.command.handler!("5m check the deploy", ctx);

    expect(h.store.list()).toHaveLength(1);
    const entry = h.store.get("1");
    expect(entry?.prompt).toBe("check the deploy");
    expect(entry?.trigger.type).toBe("cron");
    expect(entry?.recurring).toBe(true);
    expect(h.triggerSystem.add).toHaveBeenCalledTimes(1);
    expect(h.updateWidget).toHaveBeenCalledTimes(1);
    expect(ctx.notifications).toHaveLength(1);
    expect(ctx.notifications[0].message).toContain("Loop #1 created");
    expect(ctx.notifications[0].level).toBe("info");
  });

  it("applies a leading expiration override", async () => {
    const ctx = createCtx();
    await h.command.handler!("--expires-in 14d 5m check the deploy", ctx);

    const entry = h.store.get("1")!;
    expect(entry.expiresAt - entry.createdAt).toBe(14 * 24 * 60 * 60 * 1000);
  });

  it.each([
    ["--expires-in 2d event deploy:completed summarize the release", "event", 2 * 24 * 60 * 60 * 1000],
    ["--expires-in 12h investigate flaky tests", "dynamic", 12 * 60 * 60 * 1000],
  ])("applies expiration override to %s", async (args, triggerType, expectedLifetime) => {
    const ctx = createCtx();
    await h.command.handler!(args, ctx);

    const entry = h.store.get("1")!;
    expect(entry.trigger.type).toBe(triggerType);
    expect(entry.expiresAt - entry.createdAt).toBe(expectedLifetime);
  });

  it.each([
    "--expires-in forever 5m check the deploy",
    "--expires-in forever event deploy:completed summarize",
    "--expires-in forever investigate flaky tests",
  ])("rejects an invalid expiration override without creating a loop: %s", async (args) => {
    const ctx = createCtx();
    await h.command.handler!(args, ctx);

    expect(h.store.list()).toHaveLength(0);
    expect(ctx.notifications[0]).toMatchObject({ level: "error" });
    expect(ctx.notifications[0].message).toContain('Invalid loop expiration "forever"');
  });

  it("warns when an interval is given without a prompt", async () => {
    const ctx = createCtx();
    await h.command.handler!("5m", ctx);

    expect(h.store.list()).toHaveLength(0);
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
    expect(ctx.notifications).toHaveLength(1);
    expect(ctx.notifications[0].level).toBe("warning");
    expect(ctx.notifications[0].message).toContain("Provide a prompt after the interval");
  });

  it("creates a cron loop from a full cron expression + prompt", async () => {
    const ctx = createCtx();
    await h.command.handler!("*/15 * * * * check metrics", ctx);

    expect(h.store.list()).toHaveLength(1);
    expect(h.store.get("1")?.trigger).toEqual({ type: "cron", schedule: "*/15 * * * *" });
    expect(h.store.get("1")?.prompt).toBe("check metrics");
    expect(h.triggerSystem.add).toHaveBeenCalledTimes(1);
  });

  it("no-args invocation opens the Loop menu and creates nothing without a selection", async () => {
    const ui = {
      select: vi.fn(async () => undefined),
      input: vi.fn(async () => undefined),
      notify: vi.fn(),
    };
    const ctx = { ui } as any;

    await h.command.handler!("", ctx);

    expect(ui.select).toHaveBeenCalledWith("Loop", [
      "Create scheduled loop",
      "Create event-triggered loop",
      "View loops",
      "Settings",
    ]);
    expect(h.store.list()).toHaveLength(0);
  });

  it("no-args invocation with 'Settings' reports active/total loop counts", async () => {
    const ui = {
      select: vi.fn(async () => "Settings"),
      input: vi.fn(async () => undefined),
      notify: vi.fn(),
    };
    const ctx = { ui } as any;

    await h.command.handler!("", ctx);

    expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("active loops (max 25)"), "info");
  });

  it("no-args invocation with 'View loops' reports no loops configured when empty", async () => {
    const ui = {
      select: vi.fn(async (title: string) => (title === "Loop" ? "View loops" : undefined)),
      input: vi.fn(async () => undefined),
      notify: vi.fn(),
    };
    const ctx = { ui } as any;

    await h.command.handler!("", ctx);

    expect(ui.select).toHaveBeenCalledWith("No loops configured", ["< Back"]);
  });

  it("shows workflow state, ownership, and outcomes in the interactive detail view", async () => {
    h.store.create({ type: "dynamic" }, "Ship the migration", {
      recurring: true,
      workflow: {
        version: 1,
        initialState: "investigate",
        states: {
          investigate: {
            prompt: "Investigate evidence.",
            task: { subject: "Investigate", description: "Collect evidence." },
            on: { ready: "done", retry: "blocked" },
            maxAttempts: 2,
          },
          blocked: { prompt: "Retry later.", maxAttempts: 1, on: { resume: "investigate" } },
          done: { prompt: "Report.", terminal: "completed" },
        },
      },
    });
    h.store.get("1")!.workflow!.attemptsByState.blocked = 1;
    let loopListVisits = 0;
    let detailTitle = "";
    const ui = {
      select: vi.fn(async (title: string, options: string[]) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") return loopListVisits++ === 0 ? options[0] : undefined;
        detailTitle = title;
        return "< Back";
      }),
      input: vi.fn(async () => undefined),
      notify: vi.fn(),
    };

    await h.command.handler!("", { ui } as any);

    const loopChoices = ui.select.mock.calls.find(([title]) => title === "Loops")?.[1] as string[];
    expect(loopChoices[0]).toContain("[active] Ship the migration");
    expect(loopChoices[0]).toContain("[activity:idle 0s]");
    expect(detailTitle).toContain("Activity: idle");
    expect(detailTitle).toContain("Workflow age:");
    expect(detailTitle).toContain("State age:");
    expect(detailTitle).toContain("State: investigate · attempt 1/2");
    expect(detailTitle).toContain("Revision: 1 · transition: 0");
    expect(detailTitle).toContain("Lease: unowned");
    expect(detailTitle).toContain("Outcomes: ready");
    expect(detailTitle).toContain("Unavailable: retry (blocked exhausted 1)");
  });

  it("feature: shows resolved storage, lifetime, next fire and accounting without mutating the controller", async () => {
    const next = Date.now() + 300_000;
    const getNextFire = vi.fn(() => next);
    h = setup({ getStorageScope: () => "project", getNextFire });
    const entry = h.store.create({ type: "cron", schedule: "*/5 * * * *" }, "Observe the build", {
      recurring: true, maxFires: 4,
    });
    const before = structuredClone(h.store.list());
    const pause = vi.spyOn(h.store, "pause");
    const resume = vi.spyOn(h.store, "resume");
    const remove = vi.spyOn(h.store, "delete");
    const fire = vi.spyOn(h.store, "fire");
    let visits = 0;
    let detail = "";
    const ui = {
      select: vi.fn(async (title: string, choices: string[]) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") return visits++ === 0 ? choices[0] : "< Back";
        detail = title;
        return "< Back";
      }), input: vi.fn(), notify: vi.fn(),
    };

    await h.command.handler!("", { ui } as any);

    expect(detail).toContain("Kind: scheduled loop");
    expect(detail).toContain("Storage: project file (shared; no scheduler owner election)");
    expect(detail).toContain(`Expires at: ${new Date(entry.expiresAt).toISOString()}`);
    expect(detail).toContain(`Next fire: ${new Date(next).toISOString()}`);
    expect(detail).toContain("Fires: 0/4 (accounted, not delivered wakes)");
    expect(detail).toContain("Next action:");
    expect(getNextFire).toHaveBeenCalledWith(entry.id);
    expect(h.store.list()).toEqual(before);
    for (const fn of [pause, resume, remove, fire, h.triggerSystem.add, h.triggerSystem.remove, h.updateWidget, h.onDynamicLoopActivated]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it("reads a real scheduler deadline without pumping, rearming, or changing state", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:01Z"));
    h = setup({ getNextFire: (id: string) => scheduler.nextFire(id) });
    const onFire = vi.fn(() => true);
    const scheduler = new CronScheduler(h.store, onFire);
    try {
      const entry = h.store.create({ type: "cron", schedule: "*/5 * * * *" }, "Read deadline", { recurring: true });
      scheduler.add(entry);
      const deadline = scheduler.nextFire(entry.id)!;
      expect(Number.isFinite(deadline)).toBe(true);
      const snapshot = structuredClone(h.store.list());
      const add = vi.spyOn(scheduler, "add");
      const remove = vi.spyOn(scheduler, "remove");
      const pump = vi.spyOn(scheduler, "pump");
      let visits = 0;
      let detail = "";
      const ui = {
        select: vi.fn(async (title: string, choices: string[]) => {
          if (title === "Loop") return "View loops";
          if (title === "Loops") return visits++ === 0 ? choices[0] : "< Back";
          detail = title;
          return "< Back";
        }), input: vi.fn(), notify: vi.fn(),
      };
      await h.command.handler!("", { ui } as any);
      expect(detail).toContain(`Next fire: ${new Date(deadline).toISOString()}`);
      expect(scheduler.nextFire(entry.id)).toBe(deadline);
      expect(h.store.list()).toEqual(snapshot);
      for (const fn of [pump, add, remove, onFire, h.triggerSystem.add, h.triggerSystem.remove, h.updateWidget]) {
        expect(fn).not.toHaveBeenCalled();
      }
    } finally {
      scheduler.stop();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it.each([false, true])("bug: does not offer unsupported resume after a workflow %s fire cap", async (stateCap) => {
    h.store.create({ type: "dynamic" }, "Bounded review", {
      recurring: true, maxFires: stateCap ? 10 : 1,
      workflow: {
        version: 1, initialState: "work",
        states: {
          work: { prompt: "Review.", on: { done: "done" }, ...(stateCap ? { loop: { schedule: "*/5 * * * *", maxFires: 1 } } : {}) },
          done: { prompt: "Report.", terminal: "completed" },
        },
      },
    });
    h.store.fire("1");
    expect(h.store.get("1")?.pause?.kind).toBe("controller_limit");
    expect(h.store.resume("1")).toBeUndefined();
    const before = structuredClone(h.store.get("1"));
    let visits = 0;
    let actions: string[] = [];
    const ui = {
      select: vi.fn(async (title: string, choices: string[]) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") return visits++ === 0 ? choices[0] : "< Back";
        actions = choices;
        return "< Back";
      }), input: vi.fn(), notify: vi.fn(),
    };
    await h.command.handler!("", { ui } as any);
    expect(actions).not.toContain("* Resume");
    expect(h.store.get("1")).toEqual(before);
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
  });

  it("control: still offers explicit resume for an administrative pause below its budget", async () => {
    h.store.create({ type: "dynamic" }, "Continue review", { recurring: true, maxFires: 3 });
    h.store.pause("1");
    let visits = 0;
    let actions: string[] = [];
    const ui = {
      select: vi.fn(async (title: string, choices: string[]) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") return visits++ === 0 ? choices[0] : "< Back";
        actions = choices;
        return "< Back";
      }), input: vi.fn(), notify: vi.fn(),
    };
    await h.command.handler!("", { ui } as any);
    expect(actions).toContain("* Resume");
    expect(h.store.get("1")?.status).toBe("paused");
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
  });

  it("no-args invocation with 'Create scheduled loop' prompts for prompt + interval and creates a loop", async () => {
    const ui = {
      select: vi.fn(async () => "Create scheduled loop"),
      input: vi.fn()
        .mockResolvedValueOnce("watch the build") // prompt
        .mockResolvedValueOnce("10m"), // interval
      notify: vi.fn(),
    };
    const ctx = { ui } as any;

    await h.command.handler!("", ctx);

    expect(h.store.list()).toHaveLength(1);
    expect(h.store.get("1")?.prompt).toBe("watch the build");
    expect(h.store.get("1")?.trigger.type).toBe("cron");
    expect(h.triggerSystem.add).toHaveBeenCalledTimes(1);
    expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("Loop #1 created"), "info");
  });

  it("edge: an unparseable interval typed interactively surfaces a notify error and creates nothing", async () => {
    const ui = {
      select: vi.fn(async () => "Create scheduled loop"),
      input: vi.fn()
        .mockResolvedValueOnce("watch the build")
        .mockResolvedValueOnce("not-an-interval"),
      notify: vi.fn(),
    };
    const ctx = { ui } as any;

    await h.command.handler!("", ctx);

    expect(h.store.list()).toHaveLength(0);
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
    expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("Cannot parse interval"), "error");
  });

  it("no-args invocation with 'Create event-triggered loop' creates a non-recurring event loop", async () => {
    const ui = {
      select: vi.fn(async () => "Create event-triggered loop"),
      input: vi.fn()
        .mockResolvedValueOnce("react to tool calls") // prompt
        .mockResolvedValueOnce("tool_execution_start"), // event source
      notify: vi.fn(),
    };
    const ctx = { ui } as any;

    await h.command.handler!("", ctx);

    expect(h.store.list()).toHaveLength(1);
    expect(h.store.get("1")?.trigger).toEqual({ type: "event", source: "tool_execution_start" });
    expect(h.triggerSystem.add).toHaveBeenCalledTimes(1);
    expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("Event loop #1 created"), "info");
  });

  it("free-text input defaults to a dynamic goal loop without prompting for mode", async () => {
    const ctx = createCtx();

    await h.command.handler!("finish the monitor wake fix", ctx);

    expect(h.store.list()).toHaveLength(1);
    expect(h.store.get("1")?.trigger).toEqual({ type: "dynamic" });
    expect(h.store.get("1")?.prompt).toBe("finish the monitor wake fix");
    expect(h.store.get("1")?.recurring).toBe(true);
    expect(h.store.get("1")?.maxFires).toBeUndefined();
    expect(h.store.get("1")?.dynamic).toMatchObject({
      goal: "finish the monitor wake fix",
      iteration: 0,
    });
    expect(h.store.get("1")?.dynamic?.nextWakeAt).toBeUndefined();
    expect(h.triggerSystem.add).toHaveBeenCalledTimes(1);
    expect(h.onDynamicLoopActivated).toHaveBeenCalledWith(h.store.get("1"));
    expect(ctx.notifications[0].message).toContain("Dynamic loop #1 created");
  });

  it("keeps same-store loop identities monotonic after explicit deletion", async () => {
    const ctx = createCtx();

    await h.command.handler!("first goal", ctx);
    expect(h.store.delete("1")).toBe(true);
    await h.command.handler!("second goal", ctx);

    expect(h.store.get("1")).toBeUndefined();
    expect(h.store.get("2")?.prompt).toBe("second goal");
  });

  it("keeps numeric free-text goals in dynamic mode", async () => {
    const ctx = createCtx();

    await h.command.handler!("2026 release must ship by Friday", ctx);

    expect(h.store.list()).toHaveLength(1);
    expect(h.store.get("1")?.trigger).toEqual({ type: "dynamic" });
    expect(h.store.get("1")?.prompt).toBe("2026 release must ship by Friday");
    expect(h.onDynamicLoopActivated).toHaveBeenCalledWith(h.store.get("1"));
    expect(ctx.notifications[0].message).toContain("Dynamic loop #1 created");
  });

  it("rejects cron-shaped invalid expressions without persisting a loop", async () => {
    const ctx = createCtx();

    await h.command.handler!("99 * * * * check metrics", ctx);

    expect(h.store.list()).toHaveLength(0);
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
    expect(ctx.notifications).toEqual([
      expect.objectContaining({
        level: "error",
        message: expect.stringContaining("Invalid cron expression"),
      }),
    ]);
  });

  it("rolls back a cron loop when trigger registration fails", async () => {
    const ctx = createCtx();
    h.triggerSystem.add.mockImplementationOnce(() => {
      throw new Error("arm failed");
    });

    await h.command.handler!("5m check metrics", ctx);

    expect(h.store.list()).toHaveLength(0);
    expect(h.triggerSystem.remove).toHaveBeenCalledWith("1");
    expect(ctx.notifications[0]).toEqual({
      level: "error",
      message: "arm failed",
    });
  });

  it("explicit event syntax creates an event loop without mode selection", async () => {
    const ctx = createCtx();

    await h.command.handler!("event tasks:created process new tasks", ctx);

    expect(h.store.list()).toHaveLength(1);
    expect(h.store.get("1")?.trigger).toEqual({ type: "event", source: "tasks:created" });
    expect(h.store.get("1")?.prompt).toBe("process new tasks");
    expect(h.store.get("1")?.taskBacklog).toBe(true);
    expect(h.store.get("1")?.maxFires).toBe(25);
    expect(h.triggerSystem.add).toHaveBeenCalledTimes(1);
    expect(h.maybeBootstrapTaskLoop).toHaveBeenCalledWith(h.store.get("1"));
  });

  it("reports when a slash-created task worker adopts an existing backlog", async () => {
    h.maybeBootstrapTaskLoop.mockResolvedValueOnce(true);
    const ctx = createCtx();

    await h.command.handler!("event tasks:created process existing tasks", ctx);

    expect(ctx.notifications[0].message).toContain("adopts unfinished tasks");
    expect(ctx.notifications[0].message).toContain("initial wake queued");
  });

  it("no-args 'View loops' -> select entry -> Delete removes the loop and its trigger", async () => {
    await h.command.handler!("5m check the deploy", createCtx());
    expect(h.store.list()).toHaveLength(1);

    const ui = {
      select: vi.fn(async (title: string) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") {
          return h.store.get("1")
            ? "* #1 [active] check the deploy (cron: */5 * * * *)"
            : "< Back";
        }
        if (title.startsWith("#1")) return "x Delete";
        return "< Back";
      }),
      input: vi.fn(),
      notify: vi.fn(),
    };
    const ctx = { ui } as any;

    await h.command.handler!("", ctx);

    expect(h.store.get("1")).toBeUndefined();
    expect(h.triggerSystem.remove).toHaveBeenCalledWith("1");
    expect(ui.notify).toHaveBeenCalledWith("Loop #1 deleted", "info");
  });

  it.each([false, true])("reports orchestration command retention honestly (%s)", async (retained) => {
    if (retained) h.cancelOrchestration.mockResolvedValueOnce("retained");
    h.store.create({ type: "dynamic" }, "Parallel review", {
      recurring: true,
      orchestration: {
        owner: { sessionId: "s", runtimeId: "r", generation: 1 },
        definition: { goal: "Parallel review", work: [{ prompt: "Inspect" }] },
      },
    });
    let loopVisits = 0;
    let selectedChoice = "";
    let detail = "";
    const ui = {
      select: vi.fn(async (title: string, choices?: string[]) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") {
          selectedChoice = choices?.find((choice) => choice.includes("#1")) ?? "";
          return loopVisits++ === 0 ? selectedChoice : "< Back";
        }
        if (title.startsWith("Orchestration #1")) {
          detail = title;
          return "x Delete";
        }
        return "< Back";
      }),
      input: vi.fn(),
      notify: vi.fn(),
    };

    await h.command.handler!("", { ui } as any);

    expect(selectedChoice).toContain("[active: 0/1 complete · 0/3 in flight · 1 pending]");
    expect(detail).toContain("Orchestration #1 · active");
    expect(detail).toContain("Progress: 0/1 complete · 0/3 in flight · 1 pending");
    expect(detail).not.toContain('Trigger: {"type":"dynamic"}');
    expect(h.cancelOrchestration).toHaveBeenCalledWith("1", "delete");
    if (retained) {
      expect(h.store.get("1")).toBeDefined();
      expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("termination is unconfirmed"), "warning");
    } else {
      expect(h.store.get("1")).toBeUndefined();
      expect(ui.notify).toHaveBeenCalledWith("Orchestration #1 cancelled and deleted", "info");
    }
  });

  it.each(["x Delete", "- Pause"])("reports rejected orchestration %s as an error without mutation", async (action) => {
    h.cancelOrchestration.mockResolvedValueOnce("rejected");
    h.store.create({ type: "dynamic" }, "Parallel review", {
      recurring: true,
      orchestration: { owner: { sessionId: "s", runtimeId: "r", generation: 1 }, definition: { goal: "Parallel review", work: [{ prompt: "Inspect" }] } },
    });
    const before = structuredClone(h.store.get("1"));
    let visits = 0;
    const ui = {
      select: vi.fn(async (title: string, choices?: string[]) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") return visits++ === 0 ? choices?.find((choice) => choice.includes("#1")) : "< Back";
        if (title.startsWith("Orchestration #1")) return action;
        return "< Back";
      }),
      input: vi.fn(), notify: vi.fn(),
    };
    await h.command.handler!("", { ui } as any);
    expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("cancellation failed"), "error");
    expect(h.cancelOrchestration).toHaveBeenCalledWith("1", action === "x Delete" ? "delete" : "pause");
    expect(h.store.get("1")).toEqual(before);
    expect(h.triggerSystem.remove).not.toHaveBeenCalled();
    expect(h.updateWidget).not.toHaveBeenCalled();
  });

  it("deletes a workflow loop and its trigger from the command", async () => {
    h.store.create({ type: "dynamic" }, "workflow", {
      recurring: true,
      workflow: {
        version: 1,
        initialState: "work",
        states: { work: { prompt: "Work.", task: { subject: "Work", description: "Do it." }, on: { done: "done" } }, done: { prompt: "Done.", terminal: "completed" } },
      },
    });
    let loopVisits = 0;
    const ui = {
      select: vi.fn(async (title: string) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") return loopVisits++ === 0 ? "* #1 [active] workflow (dynamic)" : "< Back";
        if (title.startsWith("#1")) return "x Delete";
        return "< Back";
      }),
      input: vi.fn(),
      notify: vi.fn(),
    };

    await h.command.handler!("", { ui } as any);

    expect(h.store.get("1")).toBeUndefined();
    expect(h.triggerSystem.remove).toHaveBeenCalledWith("1");
  });

  it("no-args 'View loops' -> select entry -> Pause pauses without deleting", async () => {
    await h.command.handler!("5m check the deploy", createCtx());

    const ui = {
      select: vi.fn(async (title: string) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") {
          return h.store.get("1")?.status === "paused"
            ? "< Back"
            : "* #1 [active] check the deploy (cron: */5 * * * *)";
        }
        if (title.startsWith("#1")) return "- Pause";
        return "< Back";
      }),
      input: vi.fn(),
      notify: vi.fn(),
    };
    const ctx = { ui } as any;

    await h.command.handler!("", ctx);

    expect(h.store.get("1")?.status).toBe("paused");
    expect(h.triggerSystem.remove).toHaveBeenCalledWith("1");
    expect(ui.notify).toHaveBeenCalledWith("Loop #1 paused", "info");
  });

  it("does not offer resume for a workflow paused in a terminal state", async () => {
    h.store.create({ type: "dynamic" }, "Investigate", {
      recurring: true,
      workflow: {
        version: 1,
        initialState: "investigate",
        states: {
          investigate: { prompt: "Find the blocker.", on: { blocked: "blocked" } },
          blocked: { prompt: "Report the blocker.", terminal: "paused" },
        },
      },
    });
    h.store.transitionWorkflow("1", {
      outcome: "blocked",
      admission: {
        claimClass: "environmental",
        provider: "test",
        subject: "release",
        fact: "failed",
        expected: true,
        observations: ["test@1"],
        decidedAt: 1,
      },
    }, currentWorkflowIdentity(h.store, "1"));
    h.store.pause("1");

    const actionChoices: string[][] = [];
    let loopVisits = 0;
    const ui = {
      select: vi.fn(async (title: string, choices: string[]) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") {
          loopVisits++;
          return loopVisits === 1
            ? "- #1 [paused] Investigate (dynamic)"
            : "< Back";
        }
        if (title.startsWith("#1")) {
          actionChoices.push(choices);
          return "< Back";
        }
        return undefined;
      }),
      input: vi.fn(),
      notify: vi.fn(),
    };

    await h.command.handler!("", { ui } as any);

    expect(actionChoices).toEqual([["x Delete", "< Back"]]);
    expect(h.store.get("1")?.status).toBe("paused");
    expect(h.triggerSystem.add).not.toHaveBeenCalled();
    expect(h.onDynamicLoopActivated).not.toHaveBeenCalled();
  });

  it("resumes a blocked dynamic loop and clears its awaiting-update gate", async () => {
    await h.command.handler!("finish release", createCtx());
    h.store.updateDynamic("1", { dynamic: { awaitingUpdate: true } });
    h.store.pause("1");

    const ui = {
      select: vi.fn(async (title: string) => {
        if (title === "Loop") return "View loops";
        if (title === "Loops") {
          return h.store.get("1")?.status === "paused"
            ? "- #1 [paused] finish release (dynamic)"
            : "< Back";
        }
        if (title.startsWith("#1")) return "* Resume";
        return undefined;
      }),
      input: vi.fn(),
      notify: vi.fn(),
    };

    await h.command.handler!("", { ui } as any);

    const resumed = h.store.get("1");
    expect(resumed?.status).toBe("active");
    expect(resumed?.dynamic?.awaitingUpdate).toBe(false);
    expect(h.triggerSystem.add).toHaveBeenLastCalledWith(resumed);
    expect(h.onDynamicLoopActivated).toHaveBeenLastCalledWith(resumed);
    expect(ui.notify).toHaveBeenCalledWith("Loop #1 resumed", "info");
  });
});
