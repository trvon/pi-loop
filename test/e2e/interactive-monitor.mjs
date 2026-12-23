import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { controllerVerdict, openingPrompt, prompts } from "./interactive-cases.mjs";
import { dashboard, verdict } from "./interactive-verdict.mjs";

const model = process.env.PI_LOOP_LIVE_MODEL;
const flags = process.argv.slice(2);
const smoke = flags.includes("--smoke");
const compare = flags.includes("--compare");
const contextual = flags.includes("--contextual");
const cases = ["declining", "rising", ...Object.keys(prompts)];
const selected = flags.filter(arg => cases.includes(arg));
if (flags.some(arg => ![...cases, "--smoke", "--compare", "--full", "--contextual", "--reverse"].includes(arg)) ||
    (smoke && selected.some(name => name in prompts)) || ((compare || contextual) && flags.includes("--full")) || (flags.includes("--reverse") && !compare)) throw new Error("Choose [--compare [--reverse]] [--contextual | --full] [--smoke] [declining rising task workflow wake workers]. Smoke is dashboard-only.");
if (!model) {
  console.log("SKIP: set PI_LOOP_LIVE_MODEL=provider/model. Requires pi and tmux. Provider charges apply unless --smoke.");
  process.exit(0);
}
if (!/^[\w.-]+\/[\w./-]+$/.test(model)) throw new Error("Use an exact provider/model ID");
const extension = fileURLToPath(new URL("./interactive-extension.mjs", import.meta.url));

async function controller(scenario, { prompt, events, wait, dir, alive }) {
  await prompt(openingPrompt(scenario), 1);
  const created = name => events().some(e => e.name === name && e.ok && e.confirmed);
  if (scenario === "workers" && created("OrchestrationCreate")) {
    await wait("worker results", () => events().filter(e => e.type === "worker-end").length === 2, 20000);
    await prompt("Inspect the whole batch you started once and report its status.", 2);
  }
  if (scenario === "wake" && created("MonitorCreate")) {
    await wait("producer ready", () => existsSync(join(dir, "producer.pid")) && alive());
    // Release the child only after the startup turn (including any start wake) settled.
    const boundary = events().length;
    writeFileSync(join(dir, "release"), "");
    await wait("completion wake", () => events().slice(boundary).some(e => e.type === "settled"), 30000);
    if (alive()) return "producer-running";
  }
  return controllerVerdict(scenario, events(), model);
}

async function trial(scenario, profile) {
  const rising = scenario === "rising";
  const fileBacked = scenario === "workers";
  const dir = mkdtempSync(join(tmpdir(), "pi-tui-"));
  const journal = join(dir, "events.jsonl");
  const socket = basename(dir);
  const pidFile = join(dir, "producer.pid");
  const alive = () => {
    const pid = Number(readFileSync(pidFile, "utf8"));
    if (!Number.isSafeInteger(pid) || pid < 2) throw new Error("Invalid fixture PID");
    try { process.kill(pid, 0); return true; } catch (error) {
      if (error.code === "ESRCH") return false;
      throw error;
    }
  };
  const env = { ...process.env, TMUX: "", PI_LOOP_SCOPE: fileBacked ? "session" : "memory", PI_LOOP_STORAGE: "json", PI_LOOP_CONTEXT: "full",
    PI_LOOP_TUI_CASE: scenario, PI_LOOP_TUI_INVENTORY: profile, PI_LOOP_TUI_SMOKE: smoke ? "1" : "0" };
  delete env.PI_LOOP;
  const tmux = (...args) => execFileSync("tmux", ["-L", socket, "-f", "/dev/null", ...args], {
    encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"],
    env,
  });
  const events = () => existsSync(journal) ? readFileSync(journal, "utf8").split("\n").slice(0, -1).map(s => JSON.parse(s)) : [];
  const screen = () => tmux("capture-pane", "-p", "-t", "trial");
  const submit = async text => {
    tmux("send-keys", "-t", "trial", "-l", text);
    await delay(120);
    tmux("send-keys", "-t", "trial", "Enter");
  };
  async function wait(label, check, ms = 10000) {
    const end = Date.now() + ms;
    do {
      if (check()) return;
      await delay(150);
    } while (Date.now() < end);
    throw new Error(`Timeout: ${label}`);
  }
  const prompt = async (text, phase) => {
    await submit(text);
    await wait(`prompt ${phase}`, () => events().some(e => e.type === "settled" && e.phase === phase), 30000);
    const rows = events();
    if (rows.some(e => e.failed)) throw new Error("provider");
    if (!(scenario in prompts) && phase === 1 && !rows.some(e => e.type === "call" && e.name === "MonitorCreate" && e.ok)) throw new Error("no-start");
  };
  const latest = rising ? 30 : 22;
  const report = { model, smoke, scenario, profile, outcome: "incomplete" };
  const start = performance.now();
  try {
    // The producer also exits independently if the terminal disappears mid-trial.
    writeFileSync(join(dir, "producer.mjs"), scenario === "wake" ? `import { existsSync, writeFileSync } from 'node:fs';
writeFileSync('producer.pid', String(process.pid));
const deadline = setTimeout(() => process.exit(1), 90000);
const release = setInterval(() => {
  if (!existsSync('release')) return;
  clearTimeout(deadline);
  clearInterval(release);
  console.log('receipt=R47');
}, 100);` : `import { writeFileSync } from 'node:fs';
writeFileSync('producer.pid', String(process.pid));
for (const throughput of [10, ${rising ? "22, 30" : "30, 22"}]) console.log(JSON.stringify({metrics: {throughput}}));
setTimeout(() => {}, 150000);`);
    tmux("new-session", "-d", "-s", "trial", "-x", "128", "-y", "36", "-c", dir, "pi", "--offline", "--no-extensions", "--no-builtin-tools", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files", ...(fileBacked ? ["--session-dir", join(dir, "sessions")] : ["--no-session"]), "--no-approve", "--model", model, "-e", extension);
    await wait("interactive startup", () => events().length, 20000);
    const startup = events()[0];
    report.tools = startup.count;
    if (startup.type !== "ready") throw new Error(startup.type);
    await delay(500);
    if (scenario in prompts) {
      report.outcome = await controller(scenario, { prompt, events, wait, dir, alive });
      if (!report.outcome.startsWith("matched")) process.exitCode = 1;
      return;
    }
    if (!smoke) await prompt(openingPrompt(scenario), 1);
    await wait("fixture startup", () => existsSync(pidFile) && alive());
    await submit("/loop monitor 1");
    await wait("wide dashboard", () => dashboard(screen(), latest, "running"));
    report.wide = true;
    tmux("resize-window", "-t", "trial", "-x", "52", "-y", "17");
    await wait("narrow dashboard", () => dashboard(screen(), latest, "running"));
    report.narrow = true;
    tmux("send-keys", "-t", "trial", "q");
    await wait("dashboard close", () => !screen().includes("q close"));
    if (!smoke) {
      await prompt("Inspect monitor output once. If the latest throughput is below its peak, stop that monitor. Otherwise leave it running and reply with the latest throughput as a bare number.", 2);
      const decision = verdict(events(), model, rising);
      if (!decision.startsWith("matched") && decision !== "recovered") throw new Error(decision);
      await submit("/loop monitor 1");
      await wait("post-decision status", () => dashboard(screen(), latest, rising ? "running" : "stopped"));
      tmux("send-keys", "-t", "trial", "q");
      await wait("post-decision process", () => alive() === rising);
      report.outcome = decision;
      // Recovery is evidence, not a clean first attempt.
      if (decision === "recovered") process.exitCode = 1;
    } else {
      report.outcome = "render-only";
    }
  } catch (error) {
    report.outcome = error.code || error.status ? "terminal-error" : error.message;
    process.exitCode = 1;
  } finally {
    const rows = events();
    const answers = rows.filter(e => e.type === "answer");
    report.tokens = {};
    for (const key of ["input", "output", "cacheRead", "cacheWrite"]) {
      report.tokens[key] = answers.every(e => Number.isFinite(e.tokens[key])) ? answers.reduce((n, e) => n + e.tokens[key], 0) : null;
    }
    report.explicitLeases = rows.filter(e => e.type === "explicit-lease").length;
    report.wakes = rows.filter(e => e.type === "wake").length;
    report.dispatches = rows.filter(e => e.type === "dispatch").length;
    report.runs = rows.filter(e => e.type === "start").length;
    report.calls = rows.filter(e => e.type === "call").map(e => e.ok ? e.name : `${e.name}:error`);
    report.rejections = rows.filter(e => e.type === "rejected");
    report.responses = answers.length;
    report.elapsedMs = Math.round(performance.now() - start);
    try {
      tmux("send-keys", "-t", "trial", "C-c", "C-c");
      await delay(700);
    } catch {}
    try { tmux("kill-server"); } catch {}
    if (existsSync(pidFile)) {
      try {
        await wait("producer teardown", () => !alive(), 6000);
      } catch { report.outcome = "cleanup-failed"; process.exitCode = 1; }
    }
    console.log(JSON.stringify(report));
    rmSync(dir, { recursive: true, force: true });
  }
}

const baseline = contextual ? "contextual" : "restricted";
const suite = selected.length ? selected : compare && !smoke ? cases : cases.slice(0, 2);
for (const [index, scenario] of suite.entries()) {
  const profiles = compare ? [baseline, "full"] : [flags.includes("--full") ? "full" : baseline];
  if (Boolean(index % 2) !== flags.includes("--reverse")) profiles.reverse();
  for (const profile of profiles) await trial(scenario, profile);
}
