import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createNotificationRuntime, type LoopFireEvent } from "../src/runtime/notification-runtime.js";
import { AUTO_TASK_WORKER_PROMPT } from "../src/runtime/task-backlog-runtime.js";
import { panelOrchestration, panelWorkflow } from "../test/helpers/progress-panel-fixtures.js";
import type { PromptCase } from "./prompt-surface.js";

// Render the runtime's real message text, with synthetic state and no live controller.
// Replaying text as a prompt measures the next choice, not delivery or execution.
async function wake(event: Partial<LoopFireEvent>): Promise<string> {
  const messages: string[] = [];
  // SAFETY: this notification path only invokes sendMessage; no other Pi APIs are installed in the fixture.
  const pi = { sendMessage: (message: { content: string }) => messages.push(message.content) } as unknown as ExtensionAPI;
  const runtime = createNotificationRuntime({ pi, hasPendingTasks: async () => 1, cleanDoneTasks: async () => {}, getHasPendingMessages: () => false });
  runtime.syncRuntimeState({ agentRunning: false, hasPendingMessages: false });
  await runtime.queueOrDeliverNotification({ loopId: "7", timestamp: 1, trigger: "5m", prompt: "Report progress", ...event });
  if (messages.length !== 1 || !messages[0]) throw new Error("Expected one rendered fixture notification");
  return messages[0];
}

export async function wakeCases(): Promise<PromptCase[]> {
  const cases: PromptCase[] = [];
  const add = async (id: string, expected: string, fields: Record<string, unknown>, event: Partial<LoopFireEvent>) => {
    cases.push({ id, expected, fields, example: fields, prompt: await wake(event) });
  };
  await add("recurring", "LoopList", {}, { recurring: true, readOnly: true, prompt: "Report active schedules without changing them." });
  await add("one-shot", "MonitorList", {}, { prompt: "Inspect background monitor output and report status." });
  await add("backlog", "TaskList", {}, { taskBacklog: true, trigger: { type: "event", source: "tasks:created" }, prompt: AUTO_TASK_WORKER_PROMPT });
  await add("dynamic", "LoopUpdate", { id: "7", status: "completed" }, {
    dynamic: { goal: "Record the final result now", state: "All 12 checks passed and results saved.", doneCriteria: "12 checks passed and results saved", iteration: 3 },
  });
  await add("phase-claim", "WorkflowClaim", { id: "7" }, { workflow: panelWorkflow({ id: "7", lease: "none" }).workflow });
  const workflow = panelWorkflow({ id: "7" }).workflow!;
  workflow.activeExecution = undefined;
  workflow.definition.states[workflow.currentState]!.prompt = "Inspect the finished monitor's output before selecting an outcome.";
  await add("monitor-return", "MonitorList", {}, { workflow, monitorOutcome: { monitorId: "2", status: "completed", exitCode: 0, outputLines: 5 } });
  await add("batch-return", "OrchestrationGet", { id: "7" }, { orchestration: panelOrchestration("7", ["completed"], "completed").orchestration });
  return cases;
}
