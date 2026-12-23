import { isDeepStrictEqual } from "node:util";
import type { TSchema } from "typebox";
import { Check } from "typebox/value";
import { validateWorkflowDefinition } from "../src/workflow-definition.js";

type Args = Record<string, unknown>;
export interface PromptCase {
  id: string;
  prompt: string;
  expected: string;
  fields: Args;
  example: Args;
  accepts?: (args: Args) => boolean;
}

function fixture(expected: string, prompt: string, fields: Args, extra: Args = {}, accepts?: PromptCase["accepts"]): PromptCase {
  return { id: expected, expected, prompt, fields, example: { ...fields, ...extra }, accepts };
}

function hasRework(args: Args): boolean {
  if (typeof args.definition !== "string") return false;
  try {
    const def = JSON.parse(args.definition);
    if (validateWorkflowDefinition(def)) return false;
    const check = def.states[def.states[def.initialState].on.ready];
    return check.on.fail === def.initialState && def.states[check.on.pass].terminal === "completed";
  } catch {
    return false;
  }
}

const task = { id: "14", claimId: "fixture-only" };
export const promptCases: PromptCase[] = [
  fixture("LoopCreate", "Check queue length every 5 minutes, read-only, stop after four checks.", { readOnly: true, maxFires: 4 },
    { trigger: "5m", prompt: "Check queue length" }, a => ["5m", "*/5 * * * *"].includes(String(a.trigger)) && a.recurring !== false),
  fixture("LoopList", "List the existing scheduled loops without changing them.", {}),
  fixture("LoopUpdate", "Dynamic loop #7 just woke. The import is half finished. Record that progress and keep it going.", { id: "7", status: "continue" }, { state: "Half done" }, a => !!a.state || !!a.metrics),
  fixture("LoopDelete", "Pause loop #7 now without deleting it.", { id: "7", action: "pause" }),
  fixture("TaskCreate", "Add one standalone backlog item called Review charts. Do not start it.", { subject: "Review charts" }, { description: "Inspect charts" }),
  fixture("TaskList", "List all standalone tasks and their statuses.", {}),
  fixture("TaskGet", "Show the full description of standalone task #14, without claiming it.", { id: "14" }),
  fixture("TaskClaim", "I read task #14. It is unowned. Claim it now before starting work.", { id: "14" }),
  fixture("TaskHeartbeat", "Renew my existing lease on standalone task #14. The claim ID is fixture-only.", task),
  fixture("TaskUpdate", "Mark standalone task #14 completed with claim ID fixture-only.", { ...task, status: "completed" }),
  fixture("TaskDelete", "Permanently delete unclaimed standalone task #14.", { id: "14" }),
  fixture("WorkflowCreate", "Set up an ordered workflow: edit, then on ready go to check. On fail return to edit, on pass finish. Use those outcome names.", {}, {
    goal: "Edit and check", definition: JSON.stringify({ version: 1, initialState: "edit", states: {
      edit: { prompt: "Edit", on: { ready: "check" } }, check: { prompt: "Check", on: { fail: "edit", pass: "done" } }, done: { prompt: "Done", terminal: "completed" },
    } }),
  }, hasRework),
  fixture("WorkflowClaim", "Workflow #8 just entered an unowned phase with embedded work. Take ownership now.", { id: "8" }),
  fixture("WorkflowRevise", "Workflow #8 revision 2, transition sequence 4, active state test. Replace the active instructions with Run smoke tests. Retain the lease and reissue that state.",
    { id: "8", expectedRevision: 2, expectedTransitionSeq: 4, expectedState: "test" },
    { reason: "Replace stale instructions", changes: [{ op: "reissue_state", stateId: "test", prompt: "Run smoke tests" }] }, a => Array.isArray(a.changes) && a.changes.length === 1 && a.changes[0]?.op === "reissue_state" && a.changes[0]?.stateId === "test" && /smoke/i.test(a.changes[0]?.prompt)),
  fixture("WorkflowTransition", "You own the current phase of workflow #8. Tests passed. Advance with declared outcome pass.", { id: "8", outcome: "pass" }),
  fixture("MonitorCreate", "Run npm test in the background and notify me when it finishes.", { command: "npm test" }, { onDone: "Report result" }, a => !!a.onDone && !a.workflowId),
  fixture("MonitorList", "Show the current output tail for background monitor #9. Do not stop it.", {}),
  fixture("MonitorStop", "Stop background monitor #9 now.", { monitorId: "9" }),
  fixture("MonitorUpdate", "The trusted external counter for running monitor #9 is 3 of 10. Record it; the command cannot emit JSONL.", { monitorId: "9", current: 3, total: 10 }),
  fixture("OrchestrationCreate", "Launch a finite swarm with exactly two independent workers: one reviews docs and one reviews tests.", {},
    { goal: "Review", work: [{ prompt: "Review docs" }, { prompt: "Review tests" }] }, a => Array.isArray(a.work) && a.work.length === 2 && a.work.some(w => /doc/i.test(w?.prompt)) && a.work.some(w => /test/i.test(w?.prompt))),
  fixture("OrchestrationGet", "Inspect worker results for orchestration batch #6.", { id: "6" }),
];

export function scorePrompt(scenario: PromptCase, choice: string, input: unknown, schema?: TSchema): string {
  if (!schema) return "unavailable";
  if (choice !== scenario.expected) return "other-choice";
  if (!Check(schema, input) || !input || typeof input !== "object") return "invalid-input";
  const args = input as Args;
  const fields = "properties" in schema ? schema.properties : undefined;
  if (!fields || typeof fields !== "object" || Object.keys(args).some(k => !Object.hasOwn(fields, k))) return "invalid-field";
  if (!Object.entries(scenario.fields).every(([k, v]) => isDeepStrictEqual(args[k], v))) return "wrong-fields";
  return scenario.accepts && !scenario.accepts(args) ? "wrong-contract" : "matched";
}
