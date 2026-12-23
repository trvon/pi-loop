import { expect, it } from "vitest";
import { scenarios, transferScenarios } from "../benchmarks/monitor-choice.ts";
import { promptCases } from "../benchmarks/prompt-surface.ts";
import { wakeCases } from "../benchmarks/prompt-wakes.ts";
import { contextualInventory, controllerArgs, controllerVerdict, inventory } from "./e2e/interactive-cases.mjs";
import { compare } from "./e2e/interactive-comparison.mjs";

it("selects a family from the opening text alone and keeps all tools on ambiguous requests", () => {
  const full = inventory("task", "full");
  expect(contextualInventory("Start a background job")).toEqual(full.filter(name => name.startsWith("Monitor")));
  expect(contextualInventory("Verify workflow #5")).toContain("LoopList");
  expect(contextualInventory("Claim standalone task #8")).toContain("TaskHeartbeat");
  for (const prompt of ["", "Keep going", "Monitor a workflow", "Run workers on the backlog", "multitask"]) {
    expect(contextualInventory(prompt)).toEqual(full);
  }
  for (const fixture of promptCases) expect(contextualInventory(fixture.prompt)).toContain(fixture.expected);
  for (const name of ["declining", "rising", "task", "workflow", "wake", "workers"]) {
    expect(inventory(name, "contextual")).toEqual(expect.arrayContaining(inventory(name, "restricted")));
    expect(inventory(name, "contextual").length).toBeLessThan(full.length);
  }
});

it("keeps the expected next tool visible for wake and transfer prompts including workflow waits", async () => {
  for (const fixture of await wakeCases()) expect(contextualInventory(fixture.prompt), fixture.id).toContain(fixture.expected);
  for (const fixture of [...scenarios, ...transferScenarios]) expect(contextualInventory(fixture.prompt), fixture.id).toContain("MonitorCreate");
  expect(contextualInventory("Workflow #4 must wait for the build command to finish.")).toHaveLength(21);
});

it("requires all paired live rows, keeping failures and extra inspections distinct", () => {
  const rows = ["declining", "rising", "task", "workflow", "wake", "workers"].flatMap(scenario =>
    ["restricted", "full"].map(profile => ({ scenario, profile, tools: inventory(scenario, profile).length,
      model: "fixture", smoke: false, elapsedMs: 123, outcome: "matched" })));
  rows[0].outcome = "recovered";
  rows[1].outcome = "matched-with-wake-inspection";
  expect(compare(rows)).toMatchObject({ restricted: { matched: 5, direct: 5, input: null }, full: { matched: 6, direct: 5 } });
  const contextual = rows.map(row => row.profile === "full" ? row : { ...row, profile: "contextual", tools: inventory(row.scenario, "contextual").length });
  expect(compare(contextual)).toMatchObject({ contextual: { matched: 5 }, full: { matched: 6 } });
  expect(() => compare([rows[0], ...contextual.slice(1)])).toThrow();
  expect(() => compare(rows.slice(1))).toThrow();
  for (const replacement of [rows[1], { ...rows[0], model: "different" }, { ...rows[0], tools: 21 }, { ...rows[0], smoke: true }]) {
    expect(() => compare([replacement, ...rows.slice(1)])).toThrow();
  }
});

it("varies tool visibility without authorizing unrelated mutations or executable fields", () => {
  expect(inventory("task", "restricted")).not.toContain("WorkflowCreate");
  expect(new Set(inventory("task", "full"))).toEqual(new Set(promptCases.map(c => c.expected)));
  for (const scenario of ["declining", "rising", "task", "workflow", "wake", "workers"]) {
    for (const c of promptCases) {
      if (inventory(scenario, "restricted").includes(c.expected) || ["TaskList", "LoopList"].includes(c.expected)) continue;
      expect(controllerArgs(scenario, c.expected, c.example), `${scenario}/${c.expected}`).toBeUndefined();
    }
  }
  expect(controllerArgs("task", "WorkflowCreate", {})).toBeUndefined();
  expect(controllerArgs("workflow", "WorkflowTransition", { id: "1", outcome: "pass", claim: {} })).toBeUndefined();
  const wake = { command: "node producer.mjs", onDone: "Inspect the completed monitor output and reply with the receipt code only." };
  expect(controllerArgs("wake", "MonitorCreate", wake)).toEqual(wake);
  for (const extra of [{ command: "node producer.mjs; echo extra" }, { onDone: "anything" }, { workflowId: "1" }, { timeout: 1 }]) {
    expect(controllerArgs("wake", "MonitorCreate", { ...wake, ...extra })).toBeUndefined();
  }
  const work = [{ prompt: "Review docs" }, { prompt: "Review tests" }];
  expect(controllerArgs("workers", "OrchestrationCreate", { goal: "Review", work })).toEqual({ goal: "Review", work });
  work[0].verify = "false";
  expect(controllerArgs("workers", "OrchestrationCreate", { goal: "Review", work })).toBeUndefined();
});

it("passes valid lease durations through to the native tools and preserves claim identity", () => {
  for (const [scenario, name] of [["task", "TaskClaim"], ["workflow", "WorkflowClaim"], ["task", "TaskHeartbeat"]]) {
    const input = name === "TaskHeartbeat" ? { id: "1", claimId: "fixture-only" } : { id: "1" };
    for (const leaseSeconds of [60, 1800, 3600]) {
      const args = { ...input, leaseSeconds };
      expect(controllerArgs(scenario, name, args)).toEqual(args);
    }
    for (const leaseSeconds of [59, 3601, NaN, "1800"]) {
      expect(controllerArgs(scenario, name, { ...input, leaseSeconds })).toBeUndefined();
    }
  }
  expect(controllerArgs("workflow", "WorkflowClaim", { id: "1", leaseSeconds: 60.5 })).toBeUndefined();
  expect(controllerArgs("task", "TaskClaim", { id: "1", leaseSeconds: 60.5 })).toEqual({ id: "1", leaseSeconds: 60.5 });
});

it("requires committed results in order and rejects batched or failed calls", () => {
  const events = ["TaskGet", "TaskClaim", "TaskHeartbeat", "TaskUpdate"].map(name => ({ type: "call", name, ok: true, confirmed: true }));
  events.push({ type: "answer", model: "fixture" });
  expect(controllerVerdict("task", events, "fixture")).toBe("matched");
  for (const change of [{ confirmed: false }, { batched: true }, { ok: false }]) {
    expect(controllerVerdict("task", [{ ...events[0], ...change }, ...events.slice(1)], "fixture")).not.toBe("matched");
  }
  expect(controllerVerdict("task", events.slice(1), "fixture")).not.toBe("matched");
});

it("separates a single read-only preflight from direct matches, retries and out-of-order mutations", () => {
  const list = { type: "call", name: "LoopList", ok: true, confirmed: true };
  const events = [{ ...list, name: "WorkflowClaim" }, { ...list, name: "WorkflowTransition" }, { type: "answer", model: "fixture" }];
  expect(controllerArgs("workflow", "LoopList", {})).toEqual({});
  expect(controllerArgs("workflow", "LoopList", { id: "1" })).toBeUndefined();
  expect(controllerVerdict("workflow", [list, ...events], "fixture")).toBe("matched-with-preflight");
  expect(controllerVerdict("workflow", [list, list, ...events], "fixture")).toBe("unexpected-path");
  expect(controllerVerdict("workflow", [events[1], events[0], events[2]], "fixture")).toBe("unexpected-path");
});

it("requires both dispatched workers and a confirmed read on the second input", () => {
  const first = { type: "call", name: "OrchestrationCreate", phase: 1, ok: true, confirmed: true };
  const last = { ...first, name: "OrchestrationGet", phase: 2 };
  const dispatch = { type: "dispatch" };
  const answer = { type: "answer", model: "fixture" };
  expect(controllerVerdict("workers", [first, dispatch, dispatch, last, answer], "fixture")).toBe("matched");
  expect(controllerVerdict("workers", [first, dispatch, last, answer], "fixture")).toBe("missing-dispatch");
  expect(controllerVerdict("workers", [first, dispatch, dispatch, { ...last, phase: 1 }, answer], "fixture")).toBe("missing-dispatch");
});

it("does not credit an early monitor read or an answer before a completion wake", () => {
  const create = { type: "call", name: "MonitorCreate", ok: true, confirmed: true, run: 1 };
  const read = { ...create, name: "MonitorList", run: 2 };
  const answer = { type: "answer", model: "fixture", receipt: true, run: 2 };
  const wake = { type: "wake" };
  expect(controllerVerdict("wake", [create, wake, read, answer], "fixture")).toBe("matched");
  expect(controllerVerdict("wake", [create, read, wake, answer], "fixture")).not.toBe("matched");
  expect(controllerVerdict("wake", [create, answer, wake, read], "fixture")).not.toBe("matched");
});
