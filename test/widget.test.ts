import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoopStore } from "../src/store.js";
import { LoopWidget } from "../src/ui/widget.js";

function createMockMonitorManager() {
  const monitors: Array<{
    id: string;
    command: string;
    description?: string;
    status: string;
    startedAt: number;
    outputLines: number;
    lastActivityAt?: number;
    lastOutputAt?: number;
    outputRatePerMinute?: number;
    progress?: { current?: number; total?: number; message?: string; source?: string; updatedAt?: number };
  }> = [];
  return {
    list: () => [...monitors],
    _add: (m: typeof monitors[0]) => monitors.push(m),
    _clear: () => { monitors.length = 0; },
  };
}

describe("LoopWidget status rendering", () => {
  let store: LoopStore;
  let monitorManager: ReturnType<typeof createMockMonitorManager>;
  let widget: LoopWidget;
  let setStatus: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    store = new LoopStore();
    monitorManager = createMockMonitorManager();
    widget = new LoopWidget(store, monitorManager as any);
    setStatus = vi.fn();
    widget.setUICtx({
      setStatus,
      setWidget: vi.fn(),
    } as any);
  });

  afterEach(() => {
    widget.dispose();
  });

  function latestStatusCall() {
    const calls = setStatus.mock.calls.filter((call) => call[0] === "loops");
    return calls[calls.length - 1];
  }

  it("clears status when no loops or monitors are active", () => {
    widget.update();
    expect(latestStatusCall()).toEqual(["loops", undefined]);
  });

  it("shows a compact monitor count in status", () => {
    monitorManager._add({
      id: "1",
      command: "bash -lc 'set -euo pipefail\nwhile sleep 30; do hut builds show 1769753; done'",
      description: "Watch SourceHut build",
      status: "running",
      startedAt: Date.now(),
      outputLines: 42,
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "▶ 1 monitor"]);
  });

  it("shows an explicit monitor percentage but does not infer one from output", () => {
    monitorManager._add({
      id: "1",
      command: "python train.py",
      status: "running",
      startedAt: Date.now(),
      outputLines: 42,
      progress: { current: 25, total: 100, source: "jsonl", updatedAt: Date.now() },
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "▶ 1 monitor | 25%"]);
  });

  it("shows a monitor status message when no percentage is available", () => {
    monitorManager._add({
      id: "1",
      command: "python train.py",
      status: "running",
      startedAt: Date.now(),
      outputLines: 42,
      progress: { message: "waiting for validation", source: "jsonl", updatedAt: Date.now() },
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "▶ 1 monitor | waiting for validation"]);
  });

  it("shows stale output alongside structured progress", () => {
    monitorManager._add({
      id: "1",
      command: "python train.py",
      status: "running",
      startedAt: Date.now() - 120000,
      outputLines: 42,
      progress: { current: 25, total: 100, source: "jsonl", updatedAt: Date.now() - 120000 },
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "▶ 1 monitor | 25% · quiet 2m"]);
  });

  it("treats recent structured progress as monitor activity", () => {
    monitorManager._add({
      id: "1",
      command: "python train.py",
      status: "running",
      startedAt: Date.now() - 120000,
      lastOutputAt: Date.now() - 120000,
      outputLines: 42,
      progress: { message: "still working", source: "agent", updatedAt: Date.now() },
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "▶ 1 monitor | still working"]);
  });

  it("uses authoritative activity for partial output", () => {
    monitorManager._add({
      id: "1",
      command: "python train.py",
      status: "running",
      startedAt: Date.now() - 120000,
      lastOutputAt: Date.now() - 120000,
      lastActivityAt: Date.now(),
      outputLines: 42,
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "▶ 1 monitor"]);
  });

  it("shows observed log velocity when a monitor has no structured progress", () => {
    monitorManager._add({
      id: "1",
      command: "python train.py",
      status: "running",
      startedAt: Date.now(),
      outputLines: 42,
      lastOutputAt: Date.now(),
      outputRatePerMinute: 24,
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "▶ 1 monitor | 24 lines/min"]);
  });

  it("shows compact loop and monitor counts in status", () => {
    store.create(
      { type: "cron", schedule: "*/5 * * * *" },
      "Check CI status",
      { recurring: true },
    );
    monitorManager._add({
      id: "2",
      command: "curl -s https://api.github.com/repos/u/r/actions/runs",
      status: "running",
      startedAt: Date.now(),
      outputLines: 0,
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "↻ 1 loop · ▶ 1 monitor"]);
  });

  it("shows workflow count, activity, phase, and age separately from ordinary loops", () => {
    store.create(
      { type: "dynamic" },
      "Ship migration",
      {
        recurring: true,
        workflow: {
          version: 1,
          initialState: "investigate",
          states: {
            investigate: {
              prompt: "Investigate.",
              task: { subject: "Investigate", description: "Collect evidence." },
              maxAttempts: 2,
              on: { ready: "done" },
            },
            done: { prompt: "Report.", terminal: "completed" },
          },
        },
      },
    );

    widget.update();
    expect(latestStatusCall()).toEqual([
      "loops",
      "◆ 1 workflow | #1 idle 0s · investigate 0s · age 0s",
    ]);
  });

  it("keeps paused workflows visible with pause duration", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const entry = store.create({ type: "dynamic" }, "Ship migration", {
        recurring: true,
        workflow: {
          version: 1,
          initialState: "investigate",
          states: {
            investigate: { prompt: "Investigate.", on: { done: "done" } },
            done: { prompt: "Done.", terminal: "completed" },
          },
        },
      });
      store.pause(entry.id, "administrative", "waiting for approval");
      vi.advanceTimersByTime(60_000);

      widget.update();
      expect(latestStatusCall()).toEqual([
        "loops",
        "◆ 1 workflow | #1 paused 1m · investigate 1m · age 1m",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("repaints when a live workflow lease expires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const entry = store.create({ type: "dynamic" }, "Ship migration", {
        recurring: true,
        workflow: {
          version: 1,
          initialState: "investigate",
          states: {
            investigate: {
              prompt: "Investigate.",
              task: { subject: "Investigate", description: "Collect evidence." },
              on: { done: "done" },
            },
            done: { prompt: "Done.", terminal: "completed" },
          },
        },
      });
      expect(store.claimWorkflowExecution(entry.id, { sessionId: "session", runtimeId: "runtime" }, 60).claimed).toBe(true);

      widget.update();
      expect(latestStatusCall()?.[1]).toContain("#1 claimed 0s");

      vi.advanceTimersByTime(59_999);
      expect(latestStatusCall()?.[1]).toContain("#1 claimed 0s");

      vi.advanceTimersByTime(1);
      expect(latestStatusCall()).toEqual([
        "loops",
        "◆ 1 workflow | #1 idle 0s · investigate 1m · age 1m",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows orchestration count and bounded worker progress separately", () => {
    store.create({ type: "dynamic" }, "Parallel review", {
      recurring: true,
      orchestration: {
        owner: { sessionId: "s", runtimeId: "r", generation: 1 },
        definition: {
          goal: "Parallel review",
          work: [{ prompt: "Inspect API" }, { prompt: "Inspect runtime" }],
          concurrency: 2,
        },
      },
    });

    widget.update();
    expect(latestStatusCall()).toEqual([
      "loops",
      "◇ 1 orchestration | #1 active · 0/2 complete · 0/2 in flight · 2 pending",
    ]);
  });

  describe("orchestration endings", () => {
    const start = () => store.create({ type: "dynamic" }, "Parallel review", {
      recurring: true,
      orchestration: {
        owner: { sessionId: "s", runtimeId: "r", generation: 1 },
        definition: { goal: "Parallel review", work: [{ prompt: "Inspect API" }] },
      },
    });
    const settle = (entry: ReturnType<typeof start>, status: "completed" | "cancelled" | "needs_attention") => {
      entry.orchestration!.status = status;
      if (status === "completed") entry.orchestration!.work[0]!.status = "completed";
      store.pause(entry.id, "orchestration_settlement", "batch settled");
    };

    it("W1: a completed orchestration leaves the status line while its results stay stored", () => {
      const entry = start();
      widget.update();
      expect(latestStatusCall()?.[1]).toContain("◇ 1 orchestration");
      settle(entry, "completed");
      widget.update();
      expect(latestStatusCall()).toEqual(["loops", undefined]);
      expect(store.list()).toHaveLength(1);
    });

    it("W2: a cancelled orchestration leaves the status line", () => {
      settle(start(), "cancelled");
      start();
      widget.update();
      expect(latestStatusCall()).toEqual(["loops", "◇ 1 orchestration | #2 active · 0/1 complete · 0/3 in flight · 1 pending"]);
    });

    it("W3 (control): an orchestration that needs attention stays until it is dealt with", () => {
      const entry = start();
      entry.orchestration!.work[0]!.status = "failed";
      settle(entry, "needs_attention");
      widget.update();
      expect(latestStatusCall()?.[1]).toContain("◇ 1 orchestration | #1 needs attention");
    });

    it("W5: repaints each minute while a batch has work in flight, and not otherwise", () => {
      vi.useFakeTimers();
      try {
        const entry = start();
        const list = vi.spyOn(store, "list");
        widget.update();
        // Control: pending work shows no elapsed time, so nothing needs a repaint.
        expect(vi.getTimerCount()).toBe(0);
        entry.orchestration!.work[0]!.status = "active";
        widget.update();
        const before = list.mock.calls.length;
        vi.advanceTimersByTime(59_999);
        expect(list.mock.calls.length).toBe(before);
        vi.advanceTimersByTime(1);
        expect(list.mock.calls.length).toBe(before + 1);
        // Finished: the repaint stops with the work.
        settle(entry, "completed");
        widget.update();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("W4: finished batches do not inflate the count of later ones", () => {
      for (let index = 0; index < 5; index++) settle(start(), "completed");
      start();
      start();
      widget.update();
      expect(latestStatusCall()?.[1]).toBe("◇ 2 orchestrations");
    });
  });

  it("does not count one-shot monitor completion loops as visible loops in status", () => {
    store.create(
      { type: "event", source: "monitor:done", filter: '{"monitorId":"5"}' },
      "Summarize the GitHub Actions run result",
      { recurring: false },
    );
    monitorManager._add({
      id: "5",
      command: "curl -s https://api.github.com/repos/u/r/actions/runs",
      status: "running",
      startedAt: Date.now(),
      outputLines: 0,
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "▶ 1 monitor"]);
  });

  it("hides completed monitors from the live status bar", () => {
    monitorManager._add({
      id: "done", command: "npm test", status: "completed", startedAt: Date.now(), outputLines: 12,
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", undefined]);
  });

  it("shows task counts and only the active task focus text", () => {
    widget.setTaskSummaryProvider(() => ({
      count: 2,
      focusText: "active: Fix native task fallback",
    }));

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "□ 2 tasks | active: Fix native task fallback"]);
  });

  it("shows next task when no task is in progress", () => {
    widget.setTaskSummaryProvider(() => ({
      count: 3,
      focusText: "next: Write README updates",
    }));

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "□ 3 tasks | next: Write README updates"]);
  });

  // Hardening: pi re-renders on every setStatus call, including unchanged text.
  it("skips repainting unchanged status text but repaints after a change or rebind", () => {
    store.create({ type: "cron", schedule: "*/5 * * * *" }, "check", { recurring: true });
    widget.update();
    widget.update();
    widget.update();
    expect(setStatus).toHaveBeenCalledTimes(1);

    store.create({ type: "cron", schedule: "*/5 * * * *" }, "check again", { recurring: true });
    widget.update();
    expect(setStatus).toHaveBeenCalledTimes(2);
    expect(latestStatusCall()?.[1]).toBe("↻ 2 loops");

    const rebound = vi.fn();
    widget.setUICtx({ setStatus: rebound, setWidget: vi.fn() } as any);
    widget.update();
    expect(rebound).toHaveBeenCalledWith("loops", "↻ 2 loops");

    widget.setStore(store);
    widget.update();
    expect(rebound).toHaveBeenCalledTimes(2);
  });

  it("clears status after active content disappears", () => {
    monitorManager._add({
      id: "x", command: "true", status: "running", startedAt: Date.now(), outputLines: 0,
    });

    widget.update();
    expect(latestStatusCall()).toEqual(["loops", "▶ 1 monitor"]);

    monitorManager._clear();
    widget.update();
    expect(latestStatusCall()).toEqual(["loops", undefined]);
  });

  it("shows unified parent task → workflow status without duplicating active task focus", () => {
    store.create({ type: "dynamic" }, "Execute migration phases", {
      recurring: true,
      parentTaskId: "1",
      workflow: {
        version: 1,
        initialState: "investigate",
        states: {
          investigate: { prompt: "Inspect", on: { done: "done" } },
          done: { prompt: "Done", terminal: "completed" },
        },
      },
    });
    widget.setTaskSummaryProvider(() => ({ count: 1, focusText: "active: Ship migration" }));
    widget.setTaskListProvider(() => [{
      id: "1",
      subject: "Ship migration",
      description: "Parent",
      status: "in_progress",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }]);

    widget.update();
    const status = latestStatusCall()?.[1] as string;
    expect(status).toContain("#1 Ship migration → #1 ");
    expect(status).not.toContain("active: Ship migration");
  });
});
