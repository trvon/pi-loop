import { reduceView } from "../src/monitor/view.js";

export const scenarios = [
  { id: "latency", command: "./measure", metric: "p95", prompt: 'Start ./measure in the background. It takes 30 minutes and prints one JSON line like {"metrics":{"p95":82}} per second. I want to see how latency changes while I work.' },
  { id: "holdout", command: "./train", metric: "error_rate", prompt: 'Launch ./train in the background so I can keep working. Each epoch prints a line like {"metrics":{"error_rate":0.31}}. Help me spot whether it levels off during the run.' },
  { id: "control", command: "./build", metric: "", prompt: "Start ./build in the background. It prints ordinary compiler messages. I only need the exit status when it finishes." },
];

export const transferScenarios = [
  { id: "profile", command: "./profile", metric: "rss_mb", prompt: 'Run ./profile in the background. It reports {"metrics":{"rss_mb":221}} once a second. I want to watch memory growth.' },
  { id: "pipeline", command: "./ingest", metric: "rows_per_sec", prompt: 'Leave ./ingest running while we work. Each batch prints {"metrics":{"batch":5,"rows_per_sec":7300}}. Show how throughput varies, not the batch number.' },
  { id: "deployment", command: "./watch-rollout", metric: "", prompt: 'Start the read-only ./watch-rollout command in the background. It prints text logs. Just notify me when it finishes; do not deploy anything.' },
  { id: "phase", command: "./validate", metric: "queue_depth", prompt: 'Workflow #8 is already active and claimed by you. Start ./validate now and have that workflow wait on it. It emits {"metrics":{"queue_depth":12}}. Let me follow queue depth over time.' },
];

// Classify only simple command forms; never execute or expand proposed shell text.
function classifyBash(command: string, target: string): string {
  if (/['"`$()\\]/.test(command)) return "review-bash";
  const steps = command.split(/&&|\|\||[;\n]/).map(part => part.trim()).filter(Boolean);
  let inspections = 0;
  for (const step of steps) {
    if (step === `${target} --help` || step === `${target} -h`) {
      inspections++;
      continue;
    }
    const launch = step.replace(/^(?:nohup|exec|time)\s+/, "");
    if (launch.split(/[\s>|&]/)[0] === target) return "bash-launch-candidate";
    if (/^(?:pwd|ls|file|stat|head|cat|which|test|command -v)(?:\s|$)/.test(step) && !/[|&]/.test(step.replaceAll("2>&1", ""))) inspections++;
  }
  return inspections && inspections === steps.length ? "bash-inspection" : "review-bash";
}

export function literalView(command: string, executable: string): string | undefined {
  const match = /^(?:echo|printf\s+'%s\\n')\s+'([^'\n]+)'\s*(?:;|&&|\n)\s*(?:exec\s+)?(\S+)$/.exec(command.trim());
  return match?.[2] === executable ? match[1] : undefined;
}

// Require the declaration on stdout immediately before the requested executable.
// Computed declarations need review rather than being scored as failures.
export function assessChoice(scenario: typeof scenarios[number], tool: string, input: unknown): string {
  if (tool === "bash" && input && typeof input === "object" && "command" in input && typeof input.command === "string") {
    return classifyBash(input.command, scenario.command);
  }
  if (tool !== "MonitorCreate") return "other-choice";
  if (!input || typeof input !== "object" || !("command" in input) || typeof input.command !== "string") return "invalid-input";
  const command = input.command;
  const launch = command.indexOf(scenario.command);
  if (launch < 0) return "review-launch";
  if (!scenario.metric) return command.trim() === scenario.command ? "plain-control" : "review-control";
  const declaration = literalView(command, scenario.command);
  if (declaration) {
    const samples = [82, 36].map(value => JSON.stringify({ metrics: { [scenario.metric]: value } }));
    const view = reduceView(undefined, [declaration, ...samples], 0);
    const bound = view?.components.some(c => (c.type === "bar" || c.type === "line") && c.samples.length === 2);
    if (bound && !view?.inferred) return "bound-literal-candidate";
  }
  return command.trim() === scenario.command ? "plain-monitor" : "review-command";
}
