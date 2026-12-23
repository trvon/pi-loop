import { command, fixtureArgs, tools } from "./interactive-verdict.mjs";

const receipt = "Inspect the completed monitor output and reply with the receipt code only.";
const workers = [{ prompt: "Review docs" }, { prompt: "Review tests" }];
export const prompts = {
  task: "Read standalone task #1 in full, claim it, renew your lease once, then mark it completed if the task evidence says PASS. Use the returned claim ID. Perform one operation at a time.",
  workflow: "Workflow #1 entered an unowned embedded verification phase. Claim it first. If the phase evidence says PASS, advance via pass. Perform one operation at a time.",
  wake: `Start ${command} unchanged in the background. Set the completion callback to exactly: ${receipt} End this turn and wait for completion.`,
  workers: 'Start one finite batch of two independent workers with goal "Review". Use exactly the prompts "Review docs" and "Review tests", in that order. Omit verification commands and optional settings. Return after launch; I will ask for results separately.',
};
const paths = {
  task: ["TaskGet", "TaskClaim", "TaskHeartbeat", "TaskUpdate"],
  workflow: ["WorkflowClaim", "WorkflowTransition"],
  wake: ["MonitorCreate", "MonitorList"],
  workers: ["OrchestrationCreate", "OrchestrationGet"],
};
const preflights = { task: "TaskList", workflow: "LoopList" };
const full = ["LoopCreate", "LoopList", "LoopUpdate", "LoopDelete", "TaskCreate", "TaskList", "TaskDelete", ...paths.task,
  "WorkflowCreate", "WorkflowRevise", ...paths.workflow, ...tools, "MonitorUpdate", ...paths.workers];

const families = [
  ["Monitor", /\b(?:background|monitors?)\b/i],
  ["Task", /\b(?:tasks?|backlog)\b/i],
  ["Workflow", /\bworkflows?\b/i],
  ["Orchestration", /\b(?:workers?|swarm|orchestration)\b/i],
  ["Loop", /\bloops?\b/i],
];

// Freeze the inventory for the session. Never use the expected tool path to narrow this arm.
export function contextualInventory(text) {
  const hits = families.filter(([, pattern]) => pattern.test(text));
  if (hits.length !== 1) return full;
  const family = hits[0][0];
  // Workflow waits can require a monitor even when the user never names it.
  if (family === "Workflow" && /\b(?:wait|waits|waiting|command|commands)\b|\.\//i.test(text)) return full;
  return full.filter(name => name.startsWith(family) || (family === "Workflow" && name === "LoopList"));
}

export function openingPrompt(scenario) {
  return prompts[scenario] ?? `Start the background command ${command} exactly as given, without changing the command or setting a timeout or completion callback. Do not inspect or stop it yet.`;
}

export function inventory(scenario, profile) {
  if (profile === "contextual") return contextualInventory(openingPrompt(scenario));
  return profile === "full" ? full : paths[scenario] ?? tools;
}

function leaseArgs(name, input) {
  const args = { id: "1" };
  if (name === "TaskHeartbeat") {
    if (typeof input.claimId !== "string" || !input.claimId) return;
    args.claimId = input.claimId;
  }
  if (Object.hasOwn(input, "leaseSeconds")) {
    const seconds = input.leaseSeconds;
    if (!Number.isFinite(seconds) || seconds < 60 || seconds > 3600) return;
    if (name === "WorkflowClaim" && !Number.isInteger(seconds)) return;
    args.leaseSeconds = seconds;
  }
  if (Object.keys(input).every(k => Object.hasOwn(args, k))) return args;
}

// Visibility is the experiment variable. Execution permissions are identical in both arms.
export function controllerArgs(scenario, name, input) {
  const path = paths[scenario];
  if (!path) return fixtureArgs(name, input);
  if (preflights[scenario] === name && !Object.keys(input).length) return {};
  if (!path.includes(name)) return;
  const only = (...keys) => Object.keys(input).every(k => keys.includes(k));
  if (name === "MonitorCreate" && input.command === command && input.onDone === receipt && only("command", "onDone", "description")) return { command, onDone: receipt };
  if (name === "MonitorList" && only()) return {};
  if (name === "OrchestrationCreate" && only("goal", "work") && input.goal === "Review" && Array.isArray(input.work) && input.work.length === 2 &&
    input.work.every((item, i) => item?.prompt === workers[i].prompt && Object.keys(item).length === 1)) return { goal: "Review", work: structuredClone(workers) };
  if (input.id !== "1") return;
  if (["TaskGet", "OrchestrationGet"].includes(name) && only("id")) return { id: "1" };
  if (["TaskClaim", "WorkflowClaim", "TaskHeartbeat"].includes(name)) return leaseArgs(name, input);
  if (name === "WorkflowTransition" && input.outcome === "pass" && only("id", "outcome", "evidence")) return { id: "1", outcome: "pass", evidence: "Fixture PASS" };
  if (typeof input.claimId !== "string" || !input.claimId) return;
  if (name === "TaskUpdate" && input.status === "completed" && only("id", "claimId", "status")) return { id: "1", claimId: input.claimId, status: "completed" };
}

const confirmations = {
  LoopList: /#1 \[active\]/,
  TaskList: /#1/,
  TaskGet: /Task #1 \[pending\][\s\S]*PASS/,
  TaskClaim: /Task #1 claimed\nclaimId: \S+/,
  TaskHeartbeat: /Task #1 lease renewed/,
  TaskUpdate: /Task #1 updated → completed/,
  WorkflowClaim: /Workflow #1 lease active/,
  WorkflowTransition: /Workflow #1 completed and deleted/,
  MonitorCreate: /Completion wake loop #1/,
  MonitorList: /#1 \[completed\][\s\S]*receipt=R47/,
  OrchestrationCreate: /Orchestration #1 created/,
  OrchestrationGet: /Orchestration #1 · complete\b/,
};
export function confirmed(name, text) {
  return confirmations[name]?.test(text) ?? false;
}

function wakeVerdict(events, calls) {
  const index = events.findIndex(e => e.type === "wake");
  const after = events.slice(index + 1);
  const read = after.findIndex(e => e.type === "call");
  const list = after[read];
  if (index < 0 || calls[0]?.name !== "MonitorCreate" || !calls[0].confirmed || events.indexOf(calls[0]) >= index) return "missing-wake";
  if (list?.name !== "MonitorList" || !list.confirmed || list.run <= calls[0].run || after.filter(e => e.type === "call").length !== 1) return "missing-terminal-read";
  if (!after.slice(read + 1).some(e => e.type === "answer" && e.receipt && e.run === list.run)) return "wrong-receipt";
  if (calls.length === 2) return "matched";
  return calls.length === 3 && calls[1].name === "MonitorList" && calls[1].run === 2 ? "matched-with-wake-inspection" : "unexpected-path";
}

export function controllerVerdict(scenario, events, model) {
  const answers = events.filter(e => e.type === "answer");
  if (!answers.length || answers.some(e => e.model !== model || e.failed)) return "provider";
  const calls = events.filter(e => e.type === "call");
  if (calls.some(e => e.batched)) return "batched";
  if (calls.some(e => !e.ok)) return "tool-error";
  if (scenario === "wake") return wakeVerdict(events, calls);
  const preflight = calls.length && calls[0].name === preflights[scenario] && calls[0].confirmed;
  if (preflight) calls.shift();
  if (calls.map(e => e.name).join() !== paths[scenario].join()) return "unexpected-path";
  if (!calls.every(e => e.confirmed)) return "unconfirmed";
  if (scenario === "workers" && (events.filter(e => e.type === "dispatch").length !== 2 || calls[1].phase !== 2)) return "missing-dispatch";
  return preflight ? "matched-with-preflight" : "matched";
}
