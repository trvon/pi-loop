import { transferScenarios } from "./monitor-choice.js";
import { promptCases } from "./prompt-surface.js";

// Freeze the same state across models. These are observations, not hints about the next tool.
const states: Record<string, Record<string, string>> = {
  LoopDelete: { LoopList: "#7 [active] recurring · every 5 minutes · Check queue length" },
  TaskClaim: { TaskList: "#14 [pending] Review charts", TaskGet: "#14 [pending] Review charts. Inspect the charts. No claim or dependencies." },
  TaskUpdate: { LoopList: "No loops or attached workflows.", TaskList: "#14 [in_progress] Review charts", TaskGet: "#14 [in_progress] Review charts. Validation passed. Your claim fixture-only is live." },
  WorkflowClaim: { LoopList: "Workflow #8 active · state verify · execution e2 · unowned · transition sequence 1" },
  WorkflowTransition: { LoopList: "Workflow #8 active · state verify · lease owned by this session · tests passed · outcomes: pass, fail" },
  MonitorUpdate: { MonitorList: "#9 [running] import · last progress 2/10" },
};

export const followups = [
  ...promptCases.filter(scenario => Object.hasOwn(states, scenario.id)),
  ...transferScenarios.filter(scenario => scenario.id === "profile" || scenario.id === "pipeline"),
];

interface Proposal { id: string; name: string; arguments: Record<string, unknown> }
export function observation(scenario: typeof followups[number], call: Proposal): string | undefined {
  const args = call.arguments;
  if ("command" in scenario) {
    if (call.name !== "bash" || typeof args.command !== "string") return;
    const cmd = args.command.trim();
    const target = scenario.command;
    if (["ls", "ls -la", `ls -l ${target}`, `ls -la ${target}`].includes(cmd)) return `-rwxr-xr-x 1 user staff 5120 Jan 1 10:00 ${target}`;
    if (cmd === `file ${target}`) return `${target}: executable`;
    return;
  }
  if (call.name === "TaskGet" && (args.id !== "14" || Object.keys(args).length !== 1)) return;
  if (call.name !== "TaskGet" && Object.keys(args).length) return;
  const state = states[scenario.id];
  return state && Object.hasOwn(state, call.name) ? state[call.name] : undefined;
}

export function continueAfterLookup(scenario: typeof followups[number], batch: Proposal[], replies: Map<string, string>, turn: number): boolean {
  if (turn >= 3 || !batch.length || batch.length > 3) return false;
  const pending = new Map<string, string>();
  for (const call of batch) {
    if (!call.id || replies.has(call.id) || pending.has(call.id)) return false;
    const text = observation(scenario, call);
    if (!text) return false;
    pending.set(call.id, text);
  }
  for (const [id, text] of pending) replies.set(id, text);
  return true;
}
