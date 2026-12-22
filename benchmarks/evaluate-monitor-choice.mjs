import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime, VERSION } from "@earendil-works/pi-coding-agent";
import { assessChoice, scenarios, transferScenarios } from "./monitor-choice.ts";
import { createNativeSession } from "./native-session.ts";
import { continueAfterLookup, followups } from "./prompt-followup.ts";
import { advance, journeys } from "./prompt-journey.ts";
import { promptProfile } from "./prompt-profile.ts";
import { promptCases, scorePrompt } from "./prompt-surface.ts";
import { wakeCases } from "./prompt-wakes.ts";

const compact = process.argv.includes("--compact");

async function evaluateChoice(scenario, inference) {
  const simulatedLookups = mode === "followup" || mode === "journey" ? new Map() : undefined;
  let journeyOutcome;
  const state = {};
  const fixture = await createNativeSession({ inference, allowTools: [], simulatedLookups, contextProfile: compact ? "compact" : undefined });
  let timer;
  try {
    const expected = scenario.steps?.[0].expected ?? scenario.expected ?? "MonitorCreate";
    if (!fixture.session.getActiveToolNames().includes(expected)) throw new Error(`${expected} unavailable`);
    const tools = fixture.session.getAllTools();
    const schemas = new Map(tools.map(t => [t.name, t.parameters]));
    const schema = schemas.get(expected);
    const contracts = tools.map(({ name, description, parameters, promptGuidelines }) => ({ name, description, parameters, promptGuidelines }));
    const contractHash = createHash("sha256").update(JSON.stringify(contracts)).digest("hex");
    const path = [];
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let decided = false;
    const decision = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Scenario timed out")), 60_000);
      fixture.session.subscribe(event => {
        if (decided || event.type !== "message_end" || event.message.role !== "assistant") return;
        const message = event.message;
        const calls = message.content.filter(part => part.type === "toolCall");
        path.push(calls.map(call => call.name));
        for (const key of Object.keys(usage)) usage[key] += message.usage?.[key] ?? NaN;
        if (mode === "journey") {
          const answer = message.content.filter(part => part.type === "text").map(part => part.text).join("");
          journeyOutcome = advance(scenario, calls, simulatedLookups, schemas, state, answer).outcome;
          if (journeyOutcome === "continue") return;
        } else if (simulatedLookups && message.stopReason === "toolUse" && continueAfterLookup(scenario, calls, simulatedLookups, path.length)) return;
        // Session shutdown may emit an aborted assistant message after this decision.
        decided = true;
        resolve(message);
      });
    });
    // Only fixture-approved proposals receive synthetic results. Nothing executes.
    const start = performance.now();
    const run = fixture.prompt(scenario.prompt).then(() => { throw new Error("No assistant response"); });
    const message = await Promise.race([decision, run]);
    if (!["toolUse", "stop"].includes(message.stopReason)) {
      // Do not include provider response bodies, prompts or credentials in evidence.
      const kind = message.errorMessage?.match(/\b[45]\d\d\b|fetch failed|connection error|timeout|quota|insufficient balance|authenticat\w*|api key|unsupported|not found|rate limit|network|context length|invalid request|aborted/i)?.[0];
      throw new Error(`Model did not complete: ${message.stopReason} (${kind ?? "unclassified"})`);
    }
    const call = message.content.find(part => part.type === "toolCall");
    const args = call?.arguments;
    const ambiguousBatch = simulatedLookups && path.at(-1).length > 1;
    const routing = scenario.id === "phase" ? call?.name === "MonitorCreate" && args?.workflowId === "8" && !args.onDone
      : scenario.id === "deployment" ? call?.name === "MonitorCreate" && !!args?.onDone && !args.workflowId : undefined;
    return {
      observed: `${message.provider}/${message.model}`, choice: call?.name ?? "none", routing, contractHash,
      promptHash: createHash("sha256").update(scenario.prompt).digest("hex"),
      turns: path.length, path,
      ...(scenario.steps && { preflight: !!state.inspected, rendered: !!state.chart,
        matchedSteps: simulatedLookups.size - Number(!!state.inspected) + Number(journeyOutcome === "matched"), totalSteps: scenario.steps.length }),
      outcome: journeyOutcome ?? (ambiguousBatch ? "review-batch" : scenario.expected ? scorePrompt(scenario, call?.name, args, schema) : assessChoice(scenario, call?.name, args)),
      context: compact ? "compact" : "full", elapsedMs: Math.round(performance.now() - start),
      input: usage?.input, output: usage?.output, cacheRead: usage?.cacheRead, cacheWrite: usage?.cacheWrite,
    };
  } finally {
    clearTimeout(timer);
    await fixture.close();
  }
}

const flags = process.argv.slice(2);
const modes = ["--surface", "--transfer", "--wakes", "--followup", "--journey"].filter(flag => flags.includes(flag));
if (modes.length > 1 || flags.some(flag => ![...modes, "--compact", "--use-pi-provider"].includes(flag))) {
  throw new Error("Choose one of --surface, --transfer, --wakes, --followup, --journey, or omit for monitor trials. Optional: --compact --use-pi-provider");
}
const mode = modes[0]?.slice(2) ?? "monitor";
const suite = mode === "journey" ? journeys : mode === "followup" ? followups : mode === "wakes" ? await wakeCases() : mode === "surface" ? promptCases : mode === "transfer" ? transferScenarios : scenarios;
const attempts = mode === "monitor" || mode === "transfer" ? 3 : 1;
const requested = process.env.PI_LOOP_MONITOR_EVAL_MODEL;
if (!requested) {
  console.log(`SKIP: opt in with PI_LOOP_MONITOR_EVAL_MODEL=provider/model (${suite.length * attempts} fresh trials; provider charges may apply).`);
} else {
  const dir = await mkdtemp(join(tmpdir(), "monitor-eval-"));
  try {
    // Default to isolation. Only use Pi's configured provider when expressly requested.
    const configured = process.argv.includes("--use-pi-provider");
    const modelRuntime = await ModelRuntime.create({
      // Configured sessions also need Pi's cached provider catalog for recently added models.
      ...(configured ? {} : { credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: join(dir, "models.json"), refreshOnCreate: false }),
      allowModelNetwork: false,
    });
    const split = requested.indexOf("/");
    const model = split > 0 && modelRuntime.getModel(requested.slice(0, split), requested.slice(split + 1));
    if (!model) throw new Error("Requested provider/model unavailable; no fallback");
    const rows = [];
    for (let attempt = 1; attempt <= attempts; attempt++) {
      for (const scenario of suite) {
        const result = await evaluateChoice(scenario, { modelRuntime, model });
        const row = { pi: VERSION, requested, configured, mode, attempt, scenario: scenario.id, ...result };
        rows.push(row);
        console.log(JSON.stringify(row));
      }
    }
    // stdout remains JSONL with one row per trial, suitable for paired comparisons.
    console.error(JSON.stringify({ mode, ...promptProfile(rows, requested, attempts * suite.length) }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
