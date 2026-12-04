import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LoopStore } from "../../src/store.js";
import type { WorkflowDefinition } from "../../src/types.js";
import { diagnoseWorkflowGraph } from "../../src/workflow-graph.js";
import { propertyOptions } from "./config.js";

describe("workflow graph warning properties", () => {
  it("matches a bounded reachability oracle for closed cycles, dead ends, and exhausted routes", () => {
    const stateSpec = fc.record({
      mask: fc.integer({ min: 0, max: 255 }),
      terminal: fc.constantFrom<undefined | "completed" | "paused">(undefined, undefined, undefined, "completed", "paused"),
      maxAttempts: fc.integer({ min: 1, max: 4 }),
      exhausted: fc.boolean(),
    });
    fc.assert(fc.property(fc.array(stateSpec, { minLength: 2, maxLength: 8 }), (specs) => {
      const ids = specs.map((_, i) => `s${i}`);
      const states: WorkflowDefinition["states"] = {};
      // Keep every state reachable from s0 via a chain through preceding nonterminal states
      // (so terminals can sit behind attempt-bounded nonterminals and exercise exhausted_route).
      const chainParent = new Map<number, number>();
      let lastNonTerminal = 0;
      for (let i = 1; i < ids.length; i++) {
        chainParent.set(i, lastNonTerminal);
        if (!specs[i]!.terminal) lastNonTerminal = i;
      }
      const adjacency = specs.map((spec, from) =>
        spec.terminal && from > 0
          ? ids.map(() => false)
          : ids.map((_, to) => chainParent.get(to) === from || (spec.mask & (1 << to)) !== 0),
      );
      for (const [i, id] of ids.entries()) {
        const spec = specs[i]!;
        if (spec.terminal && i > 0) {
          states[id] = { prompt: id, terminal: spec.terminal };
        } else {
          states[id] = {
            prompt: id,
            maxAttempts: spec.maxAttempts,
            on: Object.fromEntries(ids.filter((_, j) => adjacency[i]![j]).map((target) => [`to-${target}`, target])),
          };
        }
      }
      const run = new LoopStore().create({ type: "dynamic" }, "graph", { recurring: true, workflow: { version: 1, initialState: "s0", states } }).workflow!;
      for (const [i, id] of ids.entries()) {
        const spec = specs[i]!;
        if (!states[id]?.terminal && spec.exhausted) {
          run.attemptsByState[id] = spec.maxAttempts;
        }
      }
      const before = structuredClone(run);

      const paths = adjacency.map((row, i) => row.map((edge, j) => edge || i === j));
      for (let k = 0; k < ids.length; k++) for (let i = 0; i < ids.length; i++) for (let j = 0; j < ids.length; j++) paths[i]![j] ||= paths[i]![k]! && paths[k]![j]!;

      const expected: Array<{ code: "closed_cycle" | "dead_end" | "exhausted_route"; states: string[] }> = [];
      const covered = new Set<number>();
      for (let i = 0; i < ids.length; i++) {
        if (covered.has(i)) continue;
        const members = ids.map((_, j) => j).filter((j) => paths[i]![j] && paths[j]![i]);
        for (const j of members) covered.add(j);
        if (members.some((idx) => Boolean(states[ids[idx]!]?.terminal))) continue;
        if (members.every((from) => adjacency[from]!.every((edge, to) => !edge || members.includes(to)))) {
          const isCycle = members.length > 1 || adjacency[members[0]!]![members[0]!]!;
          expected.push({ code: isCycle ? "closed_cycle" : "dead_end", states: members.map((j) => ids[j]!).sort() });
        }
      }

      const terminalIndices = ids.map((_, i) => i).filter((i) => Boolean(states[ids[i]!]?.terminal));
      const canReachTerminal = terminalIndices.some((t) => paths[0]![t]);
      const livePaths = adjacency.map((row, i) => row.map((edge, j) => {
        if (i === j) return true;
        if (!edge) return false;
        const target = states[ids[j]!]!;
        return target.maxAttempts === undefined || (run.attemptsByState[ids[j]!] ?? 0) < target.maxAttempts;
      }));
      for (let k = 0; k < ids.length; k++) for (let i = 0; i < ids.length; i++) for (let j = 0; j < ids.length; j++) livePaths[i]![j] ||= livePaths[i]![k]! && livePaths[k]![j]!;
      const canReachTerminalLive = terminalIndices.some((t) => livePaths[0]![t]);
      if (canReachTerminal && !canReachTerminalLive) {
        expected.push({ code: "exhausted_route", states: ["s0"] });
      }

      expected.sort((a, b) => `${a.code}:${a.states.join(",")}`.localeCompare(`${b.code}:${b.states.join(",")}`));
      const warnings = diagnoseWorkflowGraph(run);
      expect(warnings.map(({ code, states: group }) => ({ code, states: group }))).toEqual(expected);
      expect(run).toEqual(before);
      const reordered = structuredClone(run);
      reordered.definition.states = Object.fromEntries(Object.entries(states).reverse());
      expect(diagnoseWorkflowGraph(reordered)).toEqual(warnings);
    }), propertyOptions());
  });
});
