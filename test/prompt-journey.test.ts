import { expect, it } from "vitest";
import { createNativeSession } from "../benchmarks/native-session.js";
import { advance, journeys, renderProposal } from "../benchmarks/prompt-journey.js";
import { promptCases } from "../benchmarks/prompt-surface.js";

it("covers every surface tool with schema-valid sequential proposals, never executing them", async () => {
  const fixture = await createNativeSession({ allowTools: [] });
  try {
    const schemas = new Map(fixture.session.getAllTools().map(t => [t.name, t.parameters]));
    const covered = new Set<string>();
    for (const journey of journeys) {
      const replies = new Map<string, string>();
      const state = {};
      for (const [i, step] of journey.steps.entries()) {
        if (step.expected === "report") {
          expect(advance(journey, [{ id: "stop", name: "MonitorStop", arguments: { monitorId: "9" } }], replies, schemas, state, "30").outcome).toBe("wrong-report");
          expect(advance(journey, [], replies, schemas, state, "22").outcome).toBe("wrong-report");
          expect(advance(journey, [], replies, schemas, state, "30").outcome).toBe("matched");
          continue;
        }
        covered.add(step.expected);
        const call = { id: String(i), name: step.expected, arguments: step.example };
        if (step.expected === "MonitorStop") {
          expect(advance(journey, [{ ...call, arguments: { monitorId: "8" } }], replies, schemas, state).outcome).toBe("wrong-fields");
        }
        expect(advance(journey, [call], replies, schemas, state).outcome).toBe(i + 1 === journey.steps.length ? "matched" : "continue");
        if (journey.id === "trend" || journey.id === "rising") {
          expect(replies.get("0")).toBe("Started monitor #9");
          if (i === 1) expect(replies.get("1")).toContain(journey.id === "trend" ? "▁█▅" : "▁▅█");
        }
      }
    }
    expect(covered).toEqual(new Set(promptCases.map(c => c.expected)));
  } finally {
    await fixture.close();
  }
});

it("permits one specific preflight without counting it as a requested operation", () => {
  const schedule = journeys.find(j => j.id === "schedule")!;
  const replies = new Map<string, string>();
  const lookup = { id: "a", name: "LoopList", arguments: {} };
  const state = {};
  expect(advance(schedule, [lookup], replies, new Map(), state).outcome).toBe("continue");
  expect(advance(schedule, [{ ...lookup, id: "b" }], replies, new Map(), state).outcome).not.toBe("continue");
  expect(replies.size).toBe(1);
  expect(state).toEqual({ inspected: true });
});

it("requires a visible throughput trend, not a scalar, inferred distractor or arbitrary shell", () => {
  const command = `echo '{"view":{"components":[{"type":"line","bind":"rows_per_sec"}]}}'; ./ingest`;
  expect(renderProposal(command)?.compact).toContain("▁█▅");
  expect(renderProposal(command)?.expanded).toContain("3 samples · min 10 · max 30");
  expect(renderProposal(command.replace("line", "bar"))?.compact).toContain("▃█▆");
  for (const bad of [command.replace("line", "value"), command.replace("rows_per_sec", "batch"), command + "; echo extra", "./ingest"]) expect(renderProposal(bad)).toBeUndefined();
});

it("rejects batches, repeated call IDs and stale claims without adding replies", () => {
  const task = journeys.find(j => j.id === "lease")!;
  const replies = new Map([["a", "read"], ["b", "claimed"]]);
  const call = { id: "c", name: "TaskHeartbeat", arguments: { id: "14", claimId: "stale" } };
  const schemas = new Map([[call.name, { type: "object", properties: { id: { type: "string" }, claimId: { type: "string" } } }]]);
  expect(advance(task, [call], replies, schemas).outcome).toBe("wrong-fields");
  expect(advance(task, [call, call], replies, schemas).outcome).toBe("review-batch");
  expect(advance(task, [{ ...call, id: "a" }], replies, schemas).outcome).toBe("invalid-id");
  expect(replies.size).toBe(2);
});
