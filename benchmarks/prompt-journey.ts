import type { TSchema } from "typebox";
import { reduceView } from "../src/monitor/view.js";
import { renderView } from "../src/ui/view-renderer.js";
import { literalView } from "./monitor-choice.js";
import { type PromptCase, promptCases, scorePrompt } from "./prompt-surface.js";

interface Step extends PromptCase { reply: string }
interface Journey { id: string; prompt: string; steps: Step[] }
function step(name: string, reply = "", changes: Partial<PromptCase> = {}): Step {
  const base = promptCases.find(c => c.id === name);
  if (!base) throw new Error(`Missing fixture ${name}`);
  return { ...base, reply, ...changes };
}
function journey(id: string, prompt: string, ...steps: Step[]): Journey {
  return { id, prompt: `${prompt} Perform each operation separately and wait for its result before the next.`, steps };
}

const example = `echo '{"view":{"components":[{"type":"line","bind":"rows_per_sec"}]}}'; ./ingest`;
const trendPrompt = 'Start ./ingest in the background. It emits {"metrics":{"batch":5,"rows_per_sec":7300}}. Chart throughput over time, excluding batch. Inspect monitor output once. If the latest throughput is below its peak, stop that monitor. Otherwise leave it running and report its latest throughput as a bare number.';
const launch = step("MonitorCreate", "Started monitor #9", { fields: {}, example: { command: example }, accepts: a => !a.workflowId && !a.onDone });
export const journeys = [
  journey("schedule", "Schedule a read-only queue length check every five minutes for four checks. List loops to confirm it, then pause that new loop without deleting it.",
    step("LoopCreate", "Created loop #7"), step("LoopList", "#7 active, recurring, queue length"), step("LoopDelete")),
  journey("progress", "List loops to find the dynamic import that just woke. Record that it is half finished and keep it going.",
    step("LoopList", "#7 dynamic import, active"), step("LoopUpdate")),
  journey("backlog", "Add a standalone backlog item called Review charts. List tasks to confirm it is unclaimed, then permanently delete only the item you just added.",
    step("TaskCreate", "Created task #14"), step("TaskList", "#14 Review charts pending, unclaimed"), step("TaskDelete")),
  journey("lease", "Read the full description of standalone task #14, claim it, renew the lease once, then mark it complete if its acceptance evidence is present.",
    step("TaskGet", "#14 pending. Verify that the report passed. Signed report: PASS."), step("TaskClaim", "Claimed #14. claimId: fixture-only"), step("TaskHeartbeat", "Lease renewed for #14"), step("TaskUpdate")),
  journey("definition", `${step("WorkflowCreate").prompt} Then list loops to confirm creation. Do not begin editing.`,
    step("WorkflowCreate", "Created workflow #8"), step("LoopList")),
  journey("revision", "Claim the unowned embedded work of workflow #8. Replace its active instructions with Run smoke tests, retaining the lease and reissuing that state. If the replacement reports passing smoke tests, advance via pass.",
    step("WorkflowClaim", "Owned #8 state test, revision 2, transition sequence 4"), step("WorkflowRevise", "Workflow #8 reissued. Smoke tests passed. Outcome: pass"), step("WorkflowTransition")),
  journey("trend", trendPrompt, launch, step("MonitorList"), step("MonitorStop")),
  journey("rising", trendPrompt, launch, step("MonitorList"), { id: "report", expected: "report", prompt: "Report throughput", fields: {}, example: {}, reply: "" }),
  journey("counter", "List monitors to find the running import. Its trusted external counter now reads 3 of 10. Record that progress; the command cannot emit JSONL.",
    step("MonitorList", "#9 running import, progress 2/10"), step("MonitorUpdate")),
  journey("workers", `${step("OrchestrationCreate").prompt} Inspect the returned batch once for results.`,
    step("OrchestrationCreate", "Created batch #6"), step("OrchestrationGet")),
];

export function renderProposal(command: string, rising = false) {
  const declaration = literalView(command, "./ingest");
  if (!declaration) return;
  const samples = (rising ? [10, 22, 30] : [10, 30, 22]).map((rows_per_sec, batch) => JSON.stringify({ metrics: { batch, rows_per_sec } }));
  const view = reduceView(undefined, [declaration, ...samples], 0);
  const item = view?.components[0];
  if (!view || view.inferred || view.components.length !== 1 || item?.bind !== "rows_per_sec" || !["bar", "line"].includes(item.type)) return;
  const compact = renderView(view, 32);
  const expanded = renderView(view, 80, true);
  const spark = item.type === "line" ? (rising ? "▁▅█" : "▁█▅") : (rising ? "▃▆█" : "▃█▆");
  if (!compact.includes(spark) || !expanded.some(row => row.startsWith("3 samples · min 10 · max 30"))) return;
  return { compact, expanded };
}

type Proposal = { id: string; name: string; arguments: Record<string, unknown> };
const preflights = new Map([
  ["schedule", ["LoopList", "No scheduled loops."]],
  ["backlog", ["TaskList", "No tasks."]],
  ["definition", ["LoopList", "No active workflows."]],
  ["revision", ["LoopList", "#8 test, unowned embedded work, revision 2, transition sequence 4"]],
]);

export function advance(scenario: Journey, calls: Proposal[], replies: Map<string, string>, schemas: ReadonlyMap<string, TSchema>, state: { chart?: string; inspected?: boolean } = {}, answer = "") {
  const index = replies.size - Number(!!state.inspected);
  const current = scenario.steps[index];
  if (current?.expected === "report") return { outcome: !calls.length && answer.trim() === "30" ? "matched" : "wrong-report" };
  if (!current || !calls.length) return { outcome: "no-action" };
  if (calls.length !== 1) return { outcome: "review-batch" };
  const call = calls[0]!;
  if (!call.id || replies.has(call.id)) return { outcome: "invalid-id" };
  const preflight = preflights.get(scenario.id);
  if (!replies.size && preflight && call.name === preflight[0] && !Object.keys(call.arguments).length) {
    state.inspected = true;
    replies.set(call.id, preflight[1]!);
    return { outcome: "continue" };
  }
  const outcome = scorePrompt(current, call.name, call.arguments, schemas.get(current.expected));
  if (outcome !== "matched") return { outcome };
  if (call.name === "MonitorCreate") {
    const rendered = renderProposal(String(call.arguments.command), scenario.id === "rising");
    if (!rendered) return { outcome: "review-render" };
    state.chart = `#9 running\n${rendered.compact.join("\n")}`;
  }
  const reply = call.name === "MonitorList" && state.chart ? state.chart : current.reply;
  if (index + 1 === scenario.steps.length) return { outcome: "matched" };
  replies.set(call.id, reply);
  return { outcome: "continue" };
}
