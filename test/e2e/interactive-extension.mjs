import { appendFileSync } from "node:fs";
import loop from "../../dist/index.js";
import { confirmed, controllerArgs, inventory } from "./interactive-cases.mjs";
import { command } from "./interactive-verdict.mjs";

const scenario = process.env.PI_LOOP_TUI_CASE;
const tools = inventory(scenario, process.env.PI_LOOP_TUI_INVENTORY);
const textOf = result => result?.content?.find(c => c.type === "text")?.text ?? "";

// Only the RPC worker boundary is scripted. Pi-loop must dispatch both items and
// persist both terminal events before its own inspection tool can see them.
function workers(bus, record) {
  let count = 0;
  for (const action of ["ping", "spawn", "stop", "consume"]) {
    const channel = `subagents:rpc:${action}`;
    bus.on(channel, ({ requestId }) => {
      const id = action === "spawn" ? `fixture-${++count}` : undefined;
      bus.emit(`${channel}:reply:${requestId}`, { success: true, data: id ? { id } : { version: 2 } });
      if (id) {
        record({ type: "dispatch" });
        setTimeout(() => {
          bus.emit("subagents:completed", { id, status: "completed", result: `${id} PASS` });
          record({ type: "worker-end" });
        }, 100);
      }
    });
  }
}

async function seed(execute) {
  if (scenario === "task") await execute("TaskCreate", { subject: "Check report", description: "Report evidence: PASS. Complete if PASS." });
  if (scenario !== "workflow") return;
  // Cadence keeps the fixture parked until the explicit user input.
  const loop = { schedule: "0 0 1 1 *", maxFires: 1 };
  const definition = { version: 1, initialState: "prepare", states: {
    prepare: { prompt: "Prepare", loop, on: { ready: "verify" } },
    verify: { prompt: "Verification evidence: PASS", loop, task: { subject: "Verify", description: "Evidence: PASS" }, on: { pass: "done" } },
    done: { prompt: "Done", terminal: "completed" },
  } };
  await execute("WorkflowCreate", { goal: "Verify report", definition: JSON.stringify(definition) });
  await execute("WorkflowTransition", { id: "1", outcome: "ready" });
}

export default function interactive(pi) {
  let phase = 0;
  let run = 0;
  let batched = false;
  const started = new Set();
  const definitions = new Map();
  const record = event => appendFileSync("events.jsonl", `${JSON.stringify({ ...event, phase, run })}\n`);
  const execute = async (name, args) => {
    const result = await definitions.get(name).execute("fixture", args);
    if (result.details?.tone === "error") throw new Error("Fixture setup failed");
    return textOf(result);
  };
  workers(pi.events, record);
  loop({ ...pi, registerTool(tool) {
    definitions.set(tool.name, tool);
    if (!tools.includes(tool.name)) return;
    pi.registerTool({ ...tool, async execute(id, input, ...rest) {
      const args = controllerArgs(scenario, tool.name, input);
      if (!args || started.has(tool.name)) {
        record({ type: "rejected", exact: input.command === command, fields: Object.keys(input).filter(k => ["timeout", "description", "workflowId", "onDone", "monitorId", "command", "leaseSeconds", "id", "status"].includes(k)) });
        throw new Error("Outside fixture contract");
      }
      if (Object.hasOwn(args, "leaseSeconds")) record({ type: "explicit-lease" });
      if (tool.name.endsWith("Create")) started.add(tool.name);
      const result = await tool.execute(id, args, ...rest);
      if (tool.name === "OrchestrationGet" && confirmed(tool.name, textOf(result))) {
        for (const workId of ["1", "2"]) {
          const detail = await execute("OrchestrationGet", { id: "1", workId });
          if (!detail.includes(`Result: fixture-${workId} PASS`)) throw new Error("Missing worker result");
        }
      }
      return result;
    } });
  } });
  pi.on("session_start", async (_event, ctx) => {
    const model = `${ctx.model?.provider}/${ctx.model?.id}`;
    const active = pi.getActiveTools();
    if (!ctx.hasUI || active.length !== tools.length || tools.some(name => !active.includes(name)) || model !== process.env.PI_LOOP_LIVE_MODEL) {
      record({ type: "mismatch", count: active.length });
      return;
    }
    try {
      await seed(execute);
      if (process.env.PI_LOOP_TUI_SMOKE === "1") await execute("MonitorCreate", { command });
      record({ type: "ready", count: active.length });
    } catch { record({ type: "setup-failed" }); }
  });
  pi.on("input", event => {
    if (event.source === "interactive" && !event.text.startsWith("/")) phase++;
  });
  pi.on("agent_start", (_event, ctx) => {
    if (process.env.PI_LOOP_TUI_SMOKE === "1") ctx.abort();
    run++;
    record({ type: "start" });
  });
  pi.on("tool_execution_end", event => {
    const text = textOf(event.result);
    record({ type: "call", batched, name: tools.includes(event.toolName) ? event.toolName : "other", confirmed: confirmed(event.toolName, text),
      ok: !event.isError && event.result?.details?.tone !== "error", chart: /▁█▅|▁▅█/u.test(text) });
  });
  let turns = 0;
  pi.on("message_end", ({ message }, ctx) => {
    if (message.role === "custom" && String(message.content).includes("Monitor #1 outcome: status=completed; exitCode=0")) record({ type: "wake" });
    if (message.role !== "assistant") return;
    batched = message.content.filter(c => c.type === "toolCall").length > 1;
    const answer = message.content.filter(c => c.type === "text").map(c => c.text).join("").trim();
    const { input, output, cacheRead, cacheWrite } = message.usage ?? {};
    record({ type: "answer", tokens: { input, output, cacheRead, cacheWrite }, model: `${message.provider}/${message.model}`, receipt: answer === "R47", reportedPeak: answer === "30", failed: !["stop", "toolUse"].includes(message.stopReason) });
    if (++turns >= 8) ctx.abort();
  });
  pi.on("agent_settled", () => record({ type: "settled" }));
}
