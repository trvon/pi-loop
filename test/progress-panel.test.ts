import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { LoopStore } from "../src/store.js";
import { TaskStore } from "../src/task-store.js";
import { layoutProgressPanel, panelLineText } from "../src/ui/progress-panel.js";
import {
  PANEL_MIN_TERMINAL_WIDTH,
  PANEL_WIDTH,
  ProgressPanelOverlay,
  renderProgressPanel,
  resolveProgressPanelMode,
} from "../src/ui/progress-panel-overlay.js";
import { LoopWidget } from "../src/ui/widget.js";
import { PANEL_NOW, panelMonitor, panelOrchestration, panelTask, panelWorkflow } from "./helpers/progress-panel-fixtures.js";

const now = PANEL_NOW;
const text = (input: Parameters<typeof layoutProgressPanel>[0], width = 34, rows = 18) =>
  layoutProgressPanel(input, width, rows).map(panelLineText);
const theme = { fg: (_tone: string, value: string) => value } as any;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Minimal stand-in for pi's ui.custom overlay contract. */
function createOverlayUi() {
  const mounts: Array<{ options: any; component: { render(width: number): string[] }; closed: boolean; requestRender: ReturnType<typeof vi.fn> }> = [];
  const ui = {
    setStatus: vi.fn(),
    custom: vi.fn((factory: any, options: any) => new Promise<void>((resolve) => {
      const requestRender = vi.fn();
      const mount = { options, component: undefined as any, closed: false, requestRender };
      mount.component = factory({ requestRender }, theme, {}, () => {
        mount.closed = true;
        resolve();
      });
      mounts.push(mount);
    })),
  };
  return { ui: ui as any, mounts };
}

// Feature expectations: no production defect/red-reproduction claim.
describe("progress panel layout", () => {
  it("shows a workflow as a vertical state trail with activity and available outcomes", () => {
    expect(text({ loops: [panelWorkflow()], tasks: [], now })).toEqual([
      "◆ #3 Ship migration",
      "  ✓ plan",
      "  ▶ implement · try 1/3",
      "    claimed 4m",
      "  ○ review",
      "  ○ done",
      "  → pass, retry",
    ]);
  });

  it("derives idle, waiting, and paused activity from authoritative fields only", () => {
    expect(text({ loops: [panelWorkflow({ lease: "expired" })], tasks: [], now })).toContain("    idle 1m");
    expect(text({ loops: [panelWorkflow({ lease: "none" })], tasks: [], now })).toContain("    idle 5m");
    expect(text({ loops: [panelWorkflow({ waitingMonitor: "7" })], tasks: [], now })).toContain("    waiting monitor #7 2m");
    expect(text({ loops: [panelWorkflow({ status: "paused" })], tasks: [], now })).toContain("    paused 2m");
  });

  it("lists workflows needing attention first and bounds detailed workflows", () => {
    const lines = text({
      loops: [
        panelWorkflow({ id: "1", prompt: "healthy" }),
        panelWorkflow({ id: "2", prompt: "unclaimed", lease: "none" }),
        panelWorkflow({ id: "3", prompt: "paused", status: "paused" }),
      ],
      tasks: [],
      now,
    }, 34, 40);
    const headings = lines.filter((line) => line.startsWith("◆"));
    expect(headings).toEqual(["◆ #3 paused", "◆ #2 unclaimed", "◆ … 1 more workflows"]);
  });

  it("windows a long state list around the current state", () => {
    const states = Array.from({ length: 12 }, (_, index) => `s${index}`);
    const lines = text({ loops: [panelWorkflow({ states, current: "s7" })], tasks: [], now });
    expect(lines).toContain("  ⋮ 5 earlier");
    expect(lines).toContain("  ▶ s7 · try 1/3");
    expect(lines).toContain("  ⋮ 1 later");
    expect(lines.filter((line) => /^ {2}[✓○▶] /.test(line))).toHaveLength(6);
  });

  // Review finding: a current state missing from the definition rendered no current row at all.
  it("still shows the current state when the definition does not contain it", () => {
    const entry = panelWorkflow();
    entry.workflow!.currentState = "orphaned";
    const lines = text({ loops: [entry], tasks: [], now });
    expect(lines.filter((line) => line.startsWith("  ▶ "))).toEqual(["  ▶ orphaned · try 1"]);
    expect(lines).toContain("  ✓ plan");

    const long = panelWorkflow({ states: Array.from({ length: 12 }, (_, index) => `s${index}`) });
    long.workflow!.currentState = "orphaned";
    expect(text({ loops: [long], tasks: [], now }).filter((line) => line.startsWith("  ▶ "))).toHaveLength(1);
  });

  // Review finding: the first attempt of a state without maxAttempts showed no attempt.
  it("shows the attempt for every current state, including an unbounded first attempt", () => {
    const entry = panelWorkflow();
    delete entry.workflow!.definition.states.implement!.maxAttempts;
    expect(text({ loops: [entry], tasks: [], now })).toContain("  ▶ implement · try 1");
    entry.workflow!.attemptsByState.implement = 4;
    expect(text({ loops: [entry], tasks: [], now })).toContain("  ▶ implement · try 4");
    expect(text({ loops: [panelWorkflow()], tasks: [], now })).toContain("  ▶ implement · try 1/3");
  });

  it("shows task progress with in-progress work first, stale claims flagged, and overflow", () => {
    const tasks = [
      panelTask("1", "completed"),
      panelTask("2", "closed"),
      panelTask("3", "pending", "Add tests"),
      panelTask("4", "in_progress", "Write parser", { claimedAt: now - 720_000, leaseExpiresAt: now + 60_000 }),
      panelTask("5", "in_progress", "Dead owner", { claimedAt: now - 3_600_000, leaseExpiresAt: now - 1 }),
      ...["6", "7", "8", "9"].map((id) => panelTask(id, "pending")),
    ];
    expect(text({ loops: [], tasks, now }, 40)).toEqual([
      "□ Tasks 1/8 done",
      "  ◼ #4 12m Write parser",
      "  ◼ #5 stale claim 1h Dead owner",
      "  ◻ #3 Add tests",
      "  ◻ #6 task 6",
      "  ◻ #7 task 7",
      "  … 2 more",
    ]);
  });

  it("hides when nothing is in progress", () => {
    expect(text({ loops: [], tasks: [], now })).toEqual([]);
    expect(text({ loops: [], tasks: [panelTask("1", "completed"), panelTask("2", "closed")], now })).toEqual([]);
    expect(text({ loops: [panelWorkflow({ status: "expired" as any })], tasks: [], now })).toEqual([]);
    const cron = { ...panelWorkflow(), workflow: undefined, trigger: { type: "cron", schedule: "* * * * *" } } as any;
    expect(text({ loops: [cron], tasks: [], now })).toEqual([]);
    expect(text({ loops: [panelWorkflow()], tasks: [], now }, 15)).toEqual([]);
    expect(text({ loops: [panelWorkflow()], tasks: [], now }, 34, 0)).toEqual([]);
  });

  it("lists only orchestrations still running or needing attention, so a running batch is never crowded out", () => {
    const loops = [panelOrchestration("1", ["completed"], "completed"), panelOrchestration("2", ["cancelled"], "cancelled"), panelOrchestration("3", ["active"]), panelOrchestration("4", ["failed"], "needs_attention")];
    expect(text({ loops, tasks: [], now }).filter((line) => line.startsWith("◇"))).toEqual(["◇ #3 0/1 · 1/2 in flight", "◇ #4 0/1 needs attention"]);
    expect(text({ loops: loops.slice(0, 2), tasks: [], now })).toEqual([]);
  });

  it("summarizes orchestration progress without claiming observed execution", () => {
    const lines = text({ loops: [panelOrchestration("7", ["completed", "active", "pending"])], tasks: [], now });
    expect(lines[0]).toBe("◇ #7 1/3 · 1/2 in flight");
    expect(text({ loops: [panelOrchestration("8", ["failed"], "needs_attention")], tasks: [], now })[0]).toBe("◇ #8 0/1 needs attention");
  });

  describe("workflow phases with swarms", () => {
    const linked = (id: string, state: string, statuses: Parameters<typeof panelOrchestration>[1], status: Parameters<typeof panelOrchestration>[2] = "active", workflowId = "3", tokens?: number) => {
      const entry = panelOrchestration(id, statuses, status, () => (tokens === undefined ? {} : {
        dispatches: [{ dispatchId: "d", attempt: 1, ownerRuntimeId: "r", ownerGeneration: 0, status: "completed", requestedAt: now, consumeStatus: "provider_owned", consumeAttempts: 0, usage: { tokens: { input: tokens, output: 0, total: tokens } } }] as never,
      }));
      entry.orchestration!.phase = { workflowId, executionId: "exec-1", state };
      if (status !== "active" && status !== "needs_attention") entry.status = "paused";
      return entry;
    };
    const wide = (loops: Parameters<typeof layoutProgressPanel>[0]["loops"]) => text({ loops, tasks: [], now }, 60, 60);

    it("V1: a phase's swarm is listed under that phase, and finished phases carry their agent counts", () => {
      const lines = wide([panelWorkflow(), linked("4", "plan", ["completed", "completed"], "completed", "3", 1_000), linked("5", "implement", ["active", "pending", "pending"])]);
      expect(lines).toEqual([
        "◆ #3 Ship migration",
        "  ∑ 2/5 agents · 2k tok",
        "  ✓ plan 2/2",
        "  ▶ implement · try 1/3",
        "    claimed 4m",
        "    ◇ #5 0/3 · 1/2 in flight",
        "    ● p",
        "    ○ p",
        "    ○ p",
        "  ○ review",
        "  ○ done",
        "  → pass, retry",
      ]);
    });

    it("V2: a swarm is shown once: under its phase when that row is visible, on its own otherwise", () => {
      const swarm = linked("5", "implement", ["active"]);
      const count = (lines: string[]) => lines.filter((line) => line.trimStart().startsWith("◇ #5 ")).length;
      const nested = wide([panelWorkflow(), swarm]);
      expect(count(nested)).toBe(1);
      expect(nested.some((line) => line.startsWith("◇"))).toBe(false);
      // Workflow gone (completed workflows are deleted), expired, or not one of the two detailed: standalone.
      for (const loops of [[swarm], [panelWorkflow({ status: "expired" as never }), swarm], [panelWorkflow({ id: "1" }), panelWorkflow({ id: "2" }), panelWorkflow(), swarm]]) {
        const lines = wide(loops);
        expect(count(lines)).toBe(1);
        expect(lines).toContain("◇ #5 0/1 · 1/2 in flight");
      }
      // A phase row scrolled out of the bounded state trail cannot hold it either.
      const long = panelWorkflow({ states: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "done"], current: "i" });
      expect(wide([long, linked("5", "a", ["active"])])).toContain("◇ #5 0/1 · 1/2 in flight");
    });

    it("V3: a swarm still running after its phase was left stays under that phase", () => {
      const lines = wide([panelWorkflow(), linked("4", "plan", ["active", "completed"])]);
      const at = lines.indexOf("  ✓ plan 1/2");
      expect(at).toBeGreaterThan(0);
      expect(lines.slice(at + 1, at + 4)).toEqual(["    ◇ #4 1/2 · 1/2 in flight", "    ● p", "    ✓ p"]);
    });

    it("V4 (controls): unlinked swarms, other workflows' swarms and deleted swarms leave the trail as it was", () => {
      const plain = wide([panelWorkflow()]);
      expect(plain).toEqual(["◆ #3 Ship migration", "  ✓ plan", "  ▶ implement · try 1/3", "    claimed 4m", "  ○ review", "  ○ done", "  → pass, retry"]);
      expect(wide([panelWorkflow(), panelOrchestration("5", ["active"])]).slice(0, plain.length)).toEqual(plain);
      expect(wide([panelWorkflow(), linked("5", "implement", ["active"], "active", "99")]).slice(0, plain.length)).toEqual(plain);
      // The latest swarm of a re-entered phase is the one counted.
      expect(wide([panelWorkflow(), linked("4", "plan", ["failed"], "completed"), linked("6", "plan", ["completed", "completed", "completed"], "completed")])).toContain("  ✓ plan 3/3");
    });
  });

  describe("orchestration item rows", () => {
    const dispatch = (fields: Record<string, unknown>) => ({ dispatchId: "d", attempt: 1, ownerRuntimeId: "r", ownerGeneration: 0, status: "running", requestedAt: now - 600_000, consumeStatus: "provider_owned", consumeAttempts: 0, ...fields });
    const rows = (entry: ReturnType<typeof panelOrchestration>, width = 60, max = 40) => text({ loops: [entry], tasks: [], now }, width, max);

    it("R1: lists each item under its batch, in flight first, then problems, pending and done", () => {
      const entry = panelOrchestration("7", ["completed", "active", "pending", "failed"], "active", (index) => [
        { label: "seatbelt", dispatches: [dispatch({ status: "completed", startedAt: now - 600_000, settledAt: now - 180_000, usage: { durationMs: 421_000, tokens: { input: 160_000, output: 1_800, total: 161_800 } } })] },
        { label: "native-pi", attemptCount: 2, dispatches: [dispatch({ status: "failed" }), dispatch({ attempt: 2, startedAt: now - 180_000 })] },
        {},
        { label: "tls", attemptCount: 1, dispatches: [dispatch({ status: "failed" })] },
      ][index] as never);
      expect(rows(entry)).toEqual([
        "◇ #7 1/4 · 1/2 in flight",
        "  ● running 3m · try 2 native-pi",
        "  ✗ failed tls",
        "  ○ p",
        "  ✓ 7m · 162k tok seatbelt",
      ]);
    });

    it("R2: shows the last reported dispatch state and elapsed time, never more than was reported", () => {
      const entry = panelOrchestration("7", ["active", "active", "active", "uncertain"], "active", (index) => [
        { label: "a", dispatches: [dispatch({ status: "spawning", requestedAt: now - 5_000 })] },
        { label: "b", dispatches: [dispatch({ status: "queued", requestedAt: now - 120_000 })] },
        { label: "c", dispatches: [dispatch({ status: "verifying", startedAt: now - 3_600_000 })] },
        { label: "d", dispatches: [dispatch({ status: "uncertain" })] },
      ][index] as never);
      expect(rows(entry).slice(1)).toEqual(["  ● starting 5s a", "  ● queued 2m b", "  ● verifying 1h c", "  ? uncertain d"]);
    });

    it("R3: a finished item without usage evidence shows no token or duration figures", () => {
      const entry = panelOrchestration("7", ["completed", "completed", "active"], "active", (index) => [
        { label: "bare", dispatches: [dispatch({ status: "completed" })] },
        { label: "timed", dispatches: [dispatch({ status: "completed", usage: { durationMs: 61_000 } })] },
        { label: "run" },
      ][index] as never);
      expect(rows(entry).slice(1)).toEqual(["  ● run", "  ✓ bare", "  ✓ 1m timed"]);
    });

    it("R4: bounds the rows of one batch and says how many are not shown", () => {
      const entry = panelOrchestration("7", Array.from({ length: 9 }, () => "pending" as const));
      const lines = rows(entry);
      expect(lines).toHaveLength(7);
      expect(lines.at(-1)).toBe("    … 4 more");
      // A cancelled item is listed last and dimmed out, not dropped.
      expect(rows(panelOrchestration("8", ["cancelled", "active"])).slice(1)).toEqual(["  ● p", "  – p"]);
    });

    it("R5: names an item by its label, else its prompt, with control bytes removed", () => {
      const entry = panelOrchestration("7", ["pending", "pending"], "active", (index) => [{ label: "ok\u001b[31m" }, { prompt: "line one\nline\ttwo" }][index] as never);
      expect(rows(entry).slice(1)).toEqual(["  ○ ok [31m", "  ○ line one line two"]);
    });
  });

  it("bounds rows and width, and strips control and escape bytes", () => {
    const hostile = panelWorkflow({ prompt: "evil\u001b[31m\nred\u0007 title that is far too long for the panel width", states: ["a\tb", "c\u009bd", "done"], current: "c\u009bd" });
    const lines = text({ loops: [hostile], tasks: [panelTask("1", "pending", "x\r\ny".repeat(30))], now }, 24, 5);
    expect(lines).toHaveLength(5);
    expect(lines.at(-1)).toMatch(/^… \d+ more rows$/);
    for (const line of lines) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(24);
      expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    }
  });
});

describe("progress panel invariants", () => {
  it("keeps authority separated: task rows come only from tasks, workflow rows only from loops", () => {
    const workflowOnly = text({ loops: [panelWorkflow()], tasks: [], now });
    const tasksOnly = text({ loops: [], tasks: [panelTask("1", "pending")], now });
    expect(workflowOnly.some((line) => line.startsWith("□"))).toBe(false);
    expect(tasksOnly.some((line) => line.startsWith("◆") || line.startsWith("◇"))).toBe(false);
    // A workflow's embedded execution never appears as a standalone task row.
    expect(workflowOnly.join("\n")).not.toContain("Tasks");
  });

  it("never mutates its input", () => {
    const input = deepFreeze({
      loops: [panelWorkflow(), panelOrchestration("7", ["active"])],
      tasks: [panelTask("1", "in_progress", "x", { claimedAt: now - 1, leaseExpiresAt: now - 1 })],
      now,
    });
    const before = JSON.stringify(input);
    expect(() => layoutProgressPanel(input, 34, 18)).not.toThrow();
    expect(() => renderProgressPanel(theme, input, PANEL_WIDTH)).not.toThrow();
    expect(JSON.stringify(input)).toBe(before);
  });

  it.each(["json", "sqlite"])("does not write, claim, or change file-backed stores when synced and rendered (%s)", (backend) => {
    const dir = mkdtempSync(join(tmpdir(), "pi-loop-panel-"));
    const opened: Array<{ dispose(): void }> = [];
    vi.stubEnv("PI_LOOP_STORAGE", backend);
    try {
      const store = new LoopStore(join(dir, "loops.json"));
      opened.push(store);
      const tasks = new TaskStore(join(dir, "tasks.json"));
      opened.push(tasks);
      store.create({ type: "dynamic" }, "Ship", {
        recurring: true,
        workflow: {
          version: 1,
          initialState: "work",
          states: {
            work: { prompt: "Work.", task: { subject: "Work", description: "Do it." }, on: { done: "done" } },
            done: { prompt: "Done.", terminal: "completed" },
          },
        },
      });
      tasks.create("standalone", "desc");
      // WAL contains committed changes; SQLite shared-memory reader marks are not data.
      const snapshot = () => {
        const files = readdirSync(dir).filter(name => !name.endsWith("-shm")).sort();
        expect(files).toEqual(expect.arrayContaining([`loops.${backend}`, `tasks.${backend}`]));
        return files.map(name => [name, readFileSync(join(dir, name))]);
      };
      const before = snapshot();
      const { ui, mounts } = createOverlayUi();
      const widget = new LoopWidget(store, { list: () => [] } as any);
      widget.setTaskListProvider(() => tasks.list());
      widget.setUICtx(ui);

      widget.update();
      widget.update();
      const rendered = mounts[0]?.component.render(PANEL_WIDTH) ?? [];
      widget.dispose();

      expect(rendered.join("\n")).toContain("#1 Ship");
      expect(rendered.join("\n")).toContain("#1 standalone");
      expect(snapshot()).toEqual(before);
    } finally {
      vi.unstubAllEnvs();
      for (const store of opened) store.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Review finding: only workflow leases scheduled a repaint, so a task claim
  // kept its live row until the next heartbeat after its lease expired.
  it("repaints at a task claim's lease expiry, not only at workflow lease expiry", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const tasks = new TaskStore();
      tasks.create("Write parser", "desc");
      tasks.claim("1", { claimId: "c", ownerSessionId: "s", ownerRuntimeId: "r", leaseMs: 60_000 });
      const { ui, mounts } = createOverlayUi();
      const widget = new LoopWidget(new LoopStore(), { list: () => [] } as any);
      widget.setTaskListProvider(() => tasks.list());
      widget.setUICtx(ui);
      const rendered = () => (mounts.at(-1)?.component.render(PANEL_WIDTH) ?? []).join("\n");

      widget.update();
      expect(rendered()).not.toContain("stale claim");
      vi.advanceTimersByTime(59_999);
      expect(rendered()).not.toContain("stale claim");
      vi.advanceTimersByTime(1);
      expect(rendered()).toContain("stale claim");

      // An already-expired claim must not schedule a zero-delay repaint loop.
      expect(vi.getTimerCount()).toBe(0);
      widget.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders a frame whose every line is exactly the overlay width", () => {
    const lines = renderProgressPanel(theme, { loops: [panelWorkflow()], tasks: [panelTask("1", "pending")], now }, PANEL_WIDTH);
    expect(lines[0]).toMatch(/^╭─ pi-loop ─+$/);
    expect(lines.at(-1)).toMatch(/^╰─+$/);
    for (const line of lines) expect(visibleWidth(line)).toBe(PANEL_WIDTH);
    expect(renderProgressPanel(theme, undefined, PANEL_WIDTH)).toEqual([]);
    expect(renderProgressPanel(theme, { loops: [], tasks: [], now }, PANEL_WIDTH)).toEqual([]);
  });
});

describe("progress panel overlay lifecycle", () => {
  const busy = { loops: [panelWorkflow()], tasks: [], now };
  const idle = { loops: [], tasks: [], now };

  it("mounts a non-capturing top-right column only while something is in progress", () => {
    const { ui, mounts } = createOverlayUi();
    const panel = new ProgressPanelOverlay();
    panel.setUI(ui);

    panel.sync(idle);
    expect(ui.custom).not.toHaveBeenCalled();

    panel.sync(busy);
    expect(mounts).toHaveLength(1);
    expect(mounts[0]?.options).toMatchObject({
      overlay: true,
      overlayOptions: { anchor: "top-right", width: PANEL_WIDTH, nonCapturing: true },
    });

    panel.sync(busy);
    expect(mounts).toHaveLength(1);
    expect(mounts[0]?.requestRender).toHaveBeenCalledTimes(1);

    panel.sync(idle);
    expect(mounts[0]?.closed).toBe(true);
    expect(mounts[0]?.component.render(PANEL_WIDTH)).toEqual([]);
  });

  it("stays hidden on narrow terminals", () => {
    const { ui, mounts } = createOverlayUi();
    const panel = new ProgressPanelOverlay();
    panel.setUI(ui);
    panel.sync(busy);
    const visible = mounts[0]?.options.overlayOptions.visible;
    expect(visible(PANEL_MIN_TERMINAL_WIDTH - 1, 40)).toBe(false);
    expect(visible(PANEL_MIN_TERMINAL_WIDTH, 40)).toBe(true);
  });

  it("never mounts when off, and closes when turned off", () => {
    const { ui, mounts } = createOverlayUi();
    const off = new ProgressPanelOverlay("off");
    off.setUI(ui);
    off.sync(busy);
    expect(ui.custom).not.toHaveBeenCalled();

    off.setMode("auto");
    expect(mounts).toHaveLength(1);
    off.setMode("off");
    expect(mounts[0]?.closed).toBe(true);
    expect(resolveProgressPanelMode("OFF ")).toBe("off");
    expect(resolveProgressPanelMode(undefined)).toBe("auto");
    expect(resolveProgressPanelMode("nonsense")).toBe("auto");
  });

  it("closes the old overlay on a UI rebind and remounts on the new UI", () => {
    const first = createOverlayUi();
    const second = createOverlayUi();
    const panel = new ProgressPanelOverlay();
    panel.setUI(first.ui);
    panel.sync(busy);
    panel.setUI(first.ui);
    expect(first.mounts[0]?.closed).toBe(false);

    panel.setUI(second.ui);
    expect(first.mounts[0]?.closed).toBe(true);
    // A stale overlay must not keep painting the new session's data.
    expect(first.mounts[0]?.component.render(PANEL_WIDTH)).toEqual([]);
    panel.sync(busy);
    expect(second.mounts).toHaveLength(1);

    panel.dispose();
    expect(second.mounts[0]?.closed).toBe(true);
  });

  it("recovers when the host closes the overlay or the UI is stale", async () => {
    const { ui, mounts } = createOverlayUi();
    const panel = new ProgressPanelOverlay();
    panel.setUI(ui);
    panel.sync(busy);
    mounts[0]?.requestRender.mockImplementation(() => {
      throw new Error("stale extension context");
    });
    expect(() => panel.sync(busy)).not.toThrow();
    await Promise.resolve();
    panel.sync(busy);
    expect(mounts).toHaveLength(2);

    const throwing = new ProgressPanelOverlay();
    throwing.setUI({ custom: () => { throw new Error("stale"); } } as any);
    expect(() => throwing.sync(busy)).not.toThrow();
    const headless = new ProgressPanelOverlay();
    headless.setUI({ setStatus: vi.fn() } as any);
    expect(() => headless.sync(busy)).not.toThrow();
  });
});

describe("progress panel monitors (issue #181)", () => {
  const text = (lines: ReturnType<typeof layoutProgressPanel>) => lines.map(panelLineText);

  it("nests live charts only under the exact task/workflow wait that attached them", () => {
    const wf = panelWorkflow({ waitingMonitor: "7" });
    wf.workflow!.parentTaskId = "5";
    const wait = wf.workflow!.waitingMonitor!;
    const monitor = {
      ...panelMonitor("7", { description: "standalone", lastOutputAt: PANEL_NOW }),
      workflowLink: { workflowId: wf.id, ...wait },
      view: { title: "Trial", components: [{ type: "line" as const, bind: "loss", label: "Loss", unit: "", samples: [{ at: PANEL_NOW, value: 3 }] }] },
    };
    const input = { loops: [wf], tasks: [panelTask("5", "in_progress", "Benchmark")], monitors: [monitor], now: PANEL_NOW };
    const render = () => text(layoutProgressPanel(input, 48, 24)).join("\n");
    const nested = render();
    expect(nested).toMatch(/Benchmark[\s\S]+waiting monitor #7[^\n]*\n +Loss 3/);
    expect(nested.match(/Loss 3/g)).toHaveLength(1);
    expect(nested).not.toContain("Trial");
    monitor.workflowLink.transitionSeq++;
    expect(render()).toContain("Trial");
    expect(render()).not.toMatch(/waiting monitor #7[^\n]*\n +Loss/);
  });

  it("shows running monitors with id, elapsed time, label, and last output line", () => {
    const lines = text(layoutProgressPanel({
      loops: [],
      tasks: [],
      monitors: [panelMonitor("3", { description: "train model", output: ["epoch 1", "epoch 7 loss=0.31"] })],
      now: PANEL_NOW,
    }, 40, 18));
    expect(lines[0]).toContain("#3");
    expect(lines[0]).toContain("41m");
    expect(lines[0]).toContain("train model");
    expect(lines[1]).toContain("epoch 7 loss=0.31");
  });

  it("omits finished monitors and caps the section", () => {
    const monitors = [
      panelMonitor("1", { status: "completed" }),
      ...["2", "3", "4", "5"].map((id) => panelMonitor(id)),
    ];
    const lines = text(layoutProgressPanel({ loops: [], tasks: [], monitors, now: PANEL_NOW }, 40, 18));
    expect(lines.some((line) => line.includes("#1"))).toBe(false);
    expect(lines.filter((line) => /#\d/.test(line))).toHaveLength(3);
    expect(lines.at(-1)).toContain("1 more");
  });

  it("falls back to the command and flags a quiet monitor", () => {
    const lines = text(layoutProgressPanel({
      loops: [],
      tasks: [],
      monitors: [panelMonitor("9", { command: "make soak", output: ["started"], lastOutputAt: PANEL_NOW - 12 * 60_000 })],
      now: PANEL_NOW,
    }, 40, 18));
    expect(lines[0]).toContain("make soak");
    expect(lines[1]).toContain("quiet 12m");
  });

  it("R1: flags a monitor that never produced output, and one silent exactly five minutes", () => {
    const silentSinceStart = text(layoutProgressPanel({
      loops: [],
      tasks: [],
      monitors: [panelMonitor("2", { command: "make silent", startedAt: PANEL_NOW - 8 * 60_000 })],
      now: PANEL_NOW,
    }, 40, 18));
    expect(silentSinceStart[1]).toContain("quiet 8m");
    const atThreshold = text(layoutProgressPanel({
      loops: [],
      tasks: [],
      monitors: [panelMonitor("3", { output: ["tick"], lastOutputAt: PANEL_NOW - 5 * 60_000 })],
      now: PANEL_NOW,
    }, 40, 18));
    expect(atThreshold[1]).toContain("quiet 5m");
    const fresh = text(layoutProgressPanel({
      loops: [],
      tasks: [],
      monitors: [panelMonitor("4", { startedAt: PANEL_NOW - 60_000 })],
      now: PANEL_NOW,
    }, 40, 18));
    expect(fresh.join("\n")).not.toContain("quiet");
  });

  it("never lets monitor output reach the terminal with control bytes", () => {
    const lines = text(layoutProgressPanel({
      loops: [],
      tasks: [],
      monitors: [panelMonitor("1", { description: "\u001b[31mred", output: ["\u001b]8;;http://x\u0007link\u001b]8;;\u0007 \u009b2J"] })],
      now: PANEL_NOW,
    }, 40, 18));
    for (const line of lines) expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  it("shows the panel when only a monitor is running", () => {
    expect(layoutProgressPanel({ loops: [], tasks: [], monitors: [panelMonitor("1")], now: PANEL_NOW }, 40, 18).length).toBeGreaterThan(0);
    expect(layoutProgressPanel({ loops: [], tasks: [], monitors: [panelMonitor("1", { status: "error" })], now: PANEL_NOW }, 40, 18)).toEqual([]);
  });

  it("feeds running monitors from the widget and repaints their elapsed time each minute", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(PANEL_NOW));
    try {
      const running = panelMonitor("4", { description: "soak test", startedAt: PANEL_NOW - 60_000 });
      const finished = panelMonitor("5", { status: "completed", description: "old job" });
      const { ui, mounts } = createOverlayUi();
      const widget = new LoopWidget(new LoopStore(), { list: () => [running, finished] } as any);
      widget.setUICtx(ui);
      const rendered = () => (mounts.at(-1)?.component.render(PANEL_WIDTH) ?? []).join("\n");

      widget.update();
      expect(rendered()).toContain("#4 1m soak test");
      expect(rendered()).not.toContain("old job");
      vi.advanceTimersByTime(60_000);
      expect(rendered()).toContain("#4 2m soak test");
      widget.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
