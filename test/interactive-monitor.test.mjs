import { expect, it } from "vitest";
import { command, dashboard, fixtureArgs, verdict } from "./e2e/interactive-verdict.mjs";

it("substitutes only the fixed fixture and rejects extra shell, callback or target arguments", () => {
  const input = { command };
  expect(fixtureArgs("MonitorCreate", input)).toEqual(input);
  expect(fixtureArgs("MonitorCreate", input)).not.toBe(input);
  expect(fixtureArgs("MonitorCreate", { command, description: "trial" })).toEqual(input);
  for (const args of [{ command: `${command}; echo extra` }, { command, onDone: "wake" }, { command, workflowId: "1" }]) {
    expect(fixtureArgs("MonitorCreate", args)).toBeUndefined();
  }
  expect(fixtureArgs("bash", input)).toBeUndefined();
  expect(fixtureArgs("MonitorStop", { monitorId: "2" })).toBeUndefined();
});

it("requires an actual chart, status, latest value and controls together", () => {
  const screen = "#1 running\nthroughput 22\n3 samples · min 10 · max 30\n─╭╮\nq close";
  expect(dashboard(screen, 22, "running")).toBe(true);
  expect(dashboard(screen, 30, "running")).toBe(false);
  expect(dashboard(screen.replace("─╭╮", ""), 22, "running")).toBe(false);
  expect(dashboard(screen, 22, "stopped")).toBe(false);
});

it("distinguishes successful tools from proposals and checks the rising no-stop control", () => {
  const events = [
    { type: "call", phase: 1, name: "MonitorCreate", ok: true },
    { type: "call", phase: 2, name: "MonitorList", ok: true, chart: true },
    { type: "answer", model: "fixture", reportedPeak: true },
  ];
  expect(verdict(events, "fixture", true)).toBe("matched");
  expect(verdict(events, "fixture", false)).toBe("unexpected-path");
  expect(verdict(events, "other", true)).toBe("provider");
  const failed = { ...events[0], ok: false };
  expect(verdict([failed, ...events], "fixture", true)).toBe("tool-error");
  const rejection = { type: "rejected", phase: 1, run: 1 };
  expect(verdict([rejection, failed, ...events], "fixture", true)).toBe("recovered");
  expect(verdict([rejection, failed, ...events, failed], "fixture", true)).toBe("tool-error");
  const stop = { type: "call", phase: 2, name: "MonitorStop", ok: true };
  expect(verdict([...events, stop], "fixture", false)).toBe("matched");
  const inspected = [events[0], { ...events[1], phase: 1, run: 2 }, ...events.slice(1)];
  expect(verdict(inspected, "fixture", true)).toBe("matched-with-wake-inspection");
  expect(verdict([events[0], { ...events[1], phase: 1, run: 1 }, ...events.slice(1)], "fixture", true)).toBe("unexpected-path");
  expect(verdict([...events, { ...stop, batched: true }], "fixture", false)).toBe("batched");
  expect(verdict([events[0], { ...events[1], chart: false }, events[2]], "fixture", true)).toBe("missing-chart");
  expect(verdict([...events, stop], "fixture", true)).toBe("unexpected-path");
  expect(verdict([...events, { ...stop, ok: false }], "fixture", false)).toBe("tool-error");
});
