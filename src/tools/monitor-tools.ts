import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { LoopEntry, MonitorEntry, MonitorProgress, MonitorWakeContext, Trigger, WorkflowMonitorWait, WorkflowRuntimeActor } from "../types.js";
import { renderToolCall, renderToolResult, toolArg } from "../ui/tool-renderer.js";
import { displayRows, textResult } from "./tool-result.js";

interface MonitorManagerLike {
  list(): MonitorEntry[];
  create(command: string, description?: string, timeout?: number): MonitorEntry;
  stop(id: string): Promise<boolean>;
  updateProgress(id: string, progress: Omit<MonitorProgress, "source" | "updatedAt">): MonitorEntry | undefined;
}

interface LoopStoreLike {
  get(id: string): LoopEntry | undefined;
  create(trigger: Trigger, prompt: string, opts: {
    recurring: boolean;
    autoTask?: boolean;
    taskBacklog?: boolean;
    readOnly?: boolean;
    maxFires?: number;
    expiresIn?: string;
    monitor?: MonitorWakeContext;
  }): LoopEntry;
  attachWorkflowMonitor(
    id: string,
    monitorId: string,
    expected: Pick<WorkflowMonitorWait, "stateId" | "transitionSeq"> & {
      definitionRevision: number;
      activeExecutionId?: string;
    },
    actor?: WorkflowRuntimeActor,
  ): LoopEntry | undefined;
}

interface TriggerSystemLike {
  remove(id: string): void;
}

export interface MonitorToolsOptions {
  pi: ExtensionAPI;
  registerTool?: ExtensionAPI["registerTool"];
  getStore: () => LoopStoreLike;
  getMonitorManager: () => MonitorManagerLike;
  getTriggerSystem: () => TriggerSystemLike;
  getActor: () => WorkflowRuntimeActor | undefined;
  updateWidget: () => void;
  handleMonitorDoneLoop: (doneLoop: LoopEntry, monitorId: string) => void;
  handleWorkflowMonitorWait: (entry: LoopEntry) => void;
}

const MAX_MONITOR_WAKE_COMMAND = 240;

/** Bounded copy of the monitored command, stored with the wake loop so a stale retirement notice can name it. */
function monitorWakeContext(monitor: MonitorEntry): MonitorWakeContext {
  const command = monitor.command.length > MAX_MONITOR_WAKE_COMMAND
    ? `${monitor.command.slice(0, MAX_MONITOR_WAKE_COMMAND - 3)}...`
    : monitor.command;
  return {
    monitorId: monitor.id,
    command,
    ...(monitor.description ? { description: monitor.description } : {}),
  };
}

function formatRemaining(ms: number): string {
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
  return `${Math.round(ms / 3600000)}h`;
}

function formatActivity(monitor: MonitorEntry): string | undefined {
  const now = Date.now();
  const lastActivityAt = Math.max(
    monitor.startedAt,
    monitor.lastActivityAt ?? 0,
    monitor.lastOutputAt ?? 0,
    monitor.progress?.updatedAt ?? 0,
  );
  const silence = now - lastActivityAt;
  if (silence >= 60000) return `quiet ${formatRemaining(silence)}`;
  if (monitor.lastOutputAt !== undefined && now - monitor.lastOutputAt < 60000 && monitor.outputRatePerMinute !== undefined) {
    return `${monitor.outputRatePerMinute} lines/min`;
  }
  return undefined;
}

export function registerMonitorTools(options: MonitorToolsOptions): void {
  const registerTool: ExtensionAPI["registerTool"] = options.registerTool ?? (definition => options.pi.registerTool(definition));
  const {
    getStore,
    getMonitorManager,
    getTriggerSystem,
    getActor,
    updateWidget,
    handleMonitorDoneLoop,
    handleWorkflowMonitorWait,
  } = options;

  registerTool({ name: "MonitorCreate", label: "MonitorCreate",
  renderCall: renderToolCall("Monitor", (args) => `start · ${String(toolArg(args, "description") ?? toolArg(args, "command") ?? "background command").slice(0, 56)}`),
  renderResult: renderToolResult, description: `Run a long command in the background while the agent continues. Use MonitorList for status/output; do not poll with shell sleep loops.\n\nThe timeout measures inactivity, not total runtime: output or structured progress renews it. Stale-monitor wakes require an unexpired callback. Pass onDone for a completion wake, or workflowId to pause a workflow until terminal. Commands may emit JSONL progress as {"progress":{...}}; otherwise use MonitorUpdate.`, promptGuidelines: ["Use MonitorCreate for builds, CI checks, experiments, and other commands that need not block the turn.", "Use onDone for terminal wakes; timeout alerts require an unexpired callback.", "For an active workflow, use workflowId instead of onDone and await its completion wake."], parameters: Type.Object({
    command: Type.String({ description: "Shell command to run in background" }),
    description: Type.Optional(Type.String({ description: "Human-readable description" })),
    timeout: Type.Optional(Type.Number({ description: "Stop after N ms without output or progress (default: 300000, 0 = disabled)", default: 300000, minimum: 0 })),
    onDone: Type.Optional(Type.String({ description: "Prompt to run when the monitor completes. Auto-creates a one-shot completion wake — no need for a separate LoopCreate." })),
    expiresIn: Type.Optional(Type.String({ description: "Callback lifetime (e.g. 12h); overrides PI_LOOP_EXPIRES_IN" })),

    workflowId: Type.Optional(Type.String({ description: "Active workflow loop to pause until this monitor reaches a terminal status" })),
  }),
  async execute(_toolCallId, params) {
    if (params.workflowId && params.onDone) {
      return Promise.resolve(textResult("workflowId cannot be combined with onDone; workflow completion already delivers one terminal wake.", {
        kind: "monitor", action: "create", tone: "error", summary: "Choose workflowId or onDone", expanded: [],
      }));
    }
    const manager = getMonitorManager();
    if (manager.list().filter((m) => m.status === "running").length >= 25) {
      return Promise.resolve(textResult("Maximum of 25 running monitors reached. Stop some before creating new ones.", {
        kind: "monitor", action: "create", tone: "error", summary: "Monitor limit reached", expanded: ["Stop a running monitor before starting another."],
      }));
    }

    const store = getStore();
    const workflow = params.workflowId ? store.get(params.workflowId) : undefined;
    if (params.workflowId && (!workflow?.workflow || workflow.status !== "active")) {
      return Promise.resolve(textResult(`Workflow #${params.workflowId} is not active. Inspect LoopList and retry.`, {
        kind: "monitor", action: "create", tone: "error", summary: `Workflow #${params.workflowId} unavailable`, expanded: [],
      }));
    }
    if (workflow?.workflow?.definition.states[workflow.workflow.currentState]?.terminal) {
      return Promise.resolve(textResult(`Workflow #${workflow.id} is already terminal.`, {
        kind: "monitor", action: "create", tone: "error", summary: `Workflow #${workflow.id} is terminal`, expanded: [],
      }));
    }
    if (workflow?.workflow?.waitingMonitor) {
      return Promise.resolve(textResult(`Workflow #${workflow.id} is already waiting on monitor #${workflow.workflow.waitingMonitor.monitorId}.`, {
        kind: "monitor", action: "create", tone: "error", summary: `Workflow #${workflow.id} already waiting`, expanded: [],
      }));
    }

    const workflowId = workflow?.id;
    const expected = workflow?.workflow ? {
      stateId: workflow.workflow.currentState,
      transitionSeq: workflow.workflow.transitionSeq,
      definitionRevision: workflow.workflow.definitionRevision,
      activeExecutionId: workflow.workflow.activeExecution?.id,
    } : undefined;
    const lifetime = workflow ? { createdAt: workflow.createdAt, expiresAt: workflow.expiresAt } : undefined;
    const observedActor = getActor();
    const actor = observedActor ? { sessionId: observedActor.sessionId, runtimeId: observedActor.runtimeId } : undefined;
    const resourcesCurrent = () => {
      const currentActor = getActor();
      return getStore() === store && getMonitorManager() === manager
        && currentActor?.sessionId === actor?.sessionId && currentActor?.runtimeId === actor?.runtimeId;
    };
    const entry = manager.create(params.command, params.description, params.timeout);
    let workflowMsg = "";
    if (workflowId && expected) {
      const attach = (definitionRevision: number) => store.attachWorkflowMonitor(workflowId, entry.id, {
        ...expected, definitionRevision,
      }, actor ? { ...actor } : undefined);
      let attached = resourcesCurrent() ? attach(expected.definitionRevision) : undefined;
      if (!attached && expected.activeExecutionId && resourcesCurrent()) {
        const current = store.get(workflowId);
        const run = current?.workflow;
        if (current?.status === "active" && run && !run.waitingMonitor
          && !run.definition.states[run.currentState]?.terminal
          && current.createdAt === lifetime?.createdAt && current.expiresAt === lifetime?.expiresAt
          && run.currentState === expected.stateId && run.transitionSeq === expected.transitionSeq
          && run.activeExecution?.id === expected.activeExecutionId && run.activeExecution.status === "active"
          && run.definitionRevision > expected.definitionRevision && resourcesCurrent()) {
          // Re-resolve one revision-only race; the locked store still validates
          // current ownership/CAS. Never repeat the command or attach replacement work.
          attached = attach(run.definitionRevision);
        }
      }
      if (!attached) {
        let stopped = false;
        try {
          stopped = await manager.stop(entry.id);
        } catch {
          // Refusal remains authoritative when process cleanup cannot be confirmed.
        }
        if (resourcesCurrent()) updateWidget();
        return textResult(stopped
          ? `Monitor #${entry.id} stopped because workflow #${workflowId} changed before ownership could be attached.`
          : `Monitor #${entry.id} cleanup could not be confirmed after workflow #${workflowId} changed before ownership could be attached. Inspect MonitorList before retrying.`, {
          kind: "monitor", action: "create", tone: "error", summary: `Workflow #${workflowId} changed`, expanded: [],
        });
      }
      getTriggerSystem().remove(attached.id);
      handleWorkflowMonitorWait(attached);
      workflowMsg = `\nWorkflow #${attached.id} is waiting on monitor #${entry.id} — no polling needed`;
    }
    updateWidget();

    let onDoneMsg = "";
    try {
      if (params.onDone) {
        const doneTrigger: Trigger = { type: "event", source: "monitor:done", filter: JSON.stringify({ monitorId: entry.id }) };
        const doneLoop = store.create(doneTrigger, params.onDone, {
          recurring: false,
          expiresIn: params.expiresIn,
          monitor: monitorWakeContext(entry),
        });
        handleMonitorDoneLoop(doneLoop, entry.id);
        onDoneMsg = `\nCompletion wake loop #${doneLoop.id}: fires when the monitor completes — no polling needed`;
      } else if (!workflow) {
        const timeoutTrigger: Trigger = { type: "event", source: "monitor:timeout", filter: JSON.stringify({ monitorId: entry.id }) };
        const timeoutLoop = store.create(
          timeoutTrigger,
          `${entry.timeout > 0
            ? `Monitor #${entry.id} became stale after ${entry.timeout}ms without output or progress, or exited with a failure.`
            : `Monitor #${entry.id} exited with a failure.`} Inspect MonitorList, report the failure, and decide whether to retry or recover the command.`,
          { recurring: false, expiresIn: params.expiresIn, monitor: monitorWakeContext(entry) },
        );
        handleMonitorDoneLoop(timeoutLoop, entry.id);
        onDoneMsg = `\nFailure alert loop #${timeoutLoop.id}: wakes the agent only if the monitor fails or times out`;
      }
    } catch (error) {
      let cleanupConfirmed = false;
      try {
        cleanupConfirmed = await manager.stop(entry.id);
      } catch {
        // The creation error remains authoritative even if process cleanup cannot be confirmed.
      }
      updateWidget();
      const message = error instanceof Error ? error.message : String(error);
      return textResult(message, {
        kind: "monitor",
        action: "create",
        tone: "error",
        summary: "Monitor wake was not created",
        expanded: [
          cleanupConfirmed
            ? `Monitor #${entry.id} was stopped after wake creation failed.`
            : `Monitor #${entry.id} cleanup could not be confirmed after wake creation failed. Inspect MonitorList before retrying.`,
          message,
        ],
      });
    }

    return Promise.resolve(textResult(
      `Monitor #${entry.id} started: ${entry.command.slice(0, 60)}\n` +
      `Progress: MonitorList shows the live output tail; monitor:output is rate-limited (monitorId: ${entry.id})\n` +
      `Inactivity timeout: ${entry.timeout > 0 ? `${entry.timeout / 1000}s` : "none"}${workflowMsg}${onDoneMsg}`,
      {
        kind: "monitor",
        action: "create",
        tone: "success",
        summary: `Monitor #${entry.id} running · ${params.description ?? entry.command.slice(0, 48)}`,
        expanded: [
          `Command: ${entry.command}`,
          `Inactivity timeout: ${entry.timeout > 0 ? `${entry.timeout / 1000}s` : "none"}`,
          workflow ? `Workflow #${workflow.id}: waiting for terminal monitor outcome` : params.onDone ? "Completion wake: enabled" : "Failure alert: enabled",
        ],
      },
    ));
  }, });

  registerTool({
    name: "MonitorList",
    label: "MonitorList",
    renderCall: renderToolCall("Monitor", () => "status"),
    renderResult: renderToolResult,
    description: "List all monitors with their status, command, exit code, output line count, and last 5 lines of buffered output.",
    parameters: Type.Object({}),
    execute() {
      const monitors = getMonitorManager().list();
      if (monitors.length === 0) {
        return Promise.resolve(textResult("No monitors.", {
          kind: "monitor", action: "list", tone: "info", summary: "No monitors", expanded: ["Use MonitorCreate for long-running background work."],
        }));
      }

      const lines: string[] = [];
      for (const m of monitors) {
        const icon = m.status === "running" ? ">" : m.status === "completed" ? "ok" : "x";
        const age = Date.now() - m.startedAt;
        const ageStr = formatRemaining(age);
        let line = `${icon} #${m.id} [${m.status}] ${m.command.slice(0, 60)} — ${m.outputLines} lines (${ageStr})`;
        if (m.exitCode !== undefined) line += ` exit=${m.exitCode}`;
        if (m.signal) line += ` signal=${m.signal}`;
        if (m.stopReason) line += ` reason=${m.stopReason}`;
        if (m.progress) line += ` · ${formatProgress(m.progress)}`;
        const activity = m.status === "running" ? formatActivity(m) : undefined;
        if (activity) line += ` · ${activity}`;
        lines.push(line);

        if (m.outputBuffer.length > 0) {
          const tail = m.outputBuffer.slice(-5);
          for (const out of tail) {
            lines.push(`  | ${out.slice(0, 100)}`);
          }
        }
      }

      const running = monitors.filter((monitor) => monitor.status === "running").length;
      return Promise.resolve(textResult(lines.join("\n"), {
        kind: "monitor",
        action: "list",
        tone: "info",
        summary: `${monitors.length} monitor${monitors.length === 1 ? "" : "s"} · ${running} running`,
        expanded: displayRows(lines),
      }));
    },
  });

  registerTool({
    name: "MonitorUpdate",
    label: "MonitorUpdate",
    renderCall: renderToolCall("Monitor", (args) => `update · #${String(toolArg(args, "monitorId") ?? "?")}`),
    renderResult: renderToolResult,
    description: "Set trustworthy structured progress for a running monitor that cannot emit JSONL. This renews its inactivity timeout. Pass monitorId and current/total or message. Do not use it for raw output or polling; use MonitorList.",
    parameters: Type.Object({
      monitorId: Type.String({ description: "Monitor ID to update" }),
      current: Type.Optional(Type.Number({ description: "Completed work units" })),
      total: Type.Optional(Type.Number({ description: "Total work units" })),
      message: Type.Optional(Type.String({ description: "Short progress status" })),
    }, { additionalProperties: false, minProperties: 2 }),
    execute(_toolCallId, params) {
      const entry = getMonitorManager().updateProgress(params.monitorId, {
        current: params.current,
        total: params.total,
        message: params.message,
      });
      if (!entry) {
        return Promise.resolve(textResult(`Monitor #${params.monitorId} not found or not running`, {
          kind: "monitor", action: "update", tone: "error", summary: `Monitor #${params.monitorId} unavailable`, expanded: [],
        }));
      }
      updateWidget();
      return Promise.resolve(textResult(`Monitor #${entry.id} progress updated: ${formatProgress(entry.progress!)}`, {
        kind: "monitor", action: "update", tone: "success", summary: `Monitor #${entry.id} · ${formatProgress(entry.progress!)}`, expanded: [],
      }));
    },
  });

  registerTool({
    name: "MonitorStop",
    label: "MonitorStop",
    renderCall: renderToolCall("Monitor", (args) => `stop · #${String(toolArg(args, "monitorId") ?? "?")}`),
    renderResult: renderToolResult,
    description: `Stop a running monitor. Sends SIGTERM, waits 5s, then SIGKILL.

Use MonitorList to find the monitor ID, then stop it with this tool.`,
    parameters: Type.Object({
      monitorId: Type.String({ description: "Monitor ID to stop" }),
    }),
    async execute(_toolCallId, params) {
      const stopped = await getMonitorManager().stop(params.monitorId);
      updateWidget();
      if (stopped) {
        return textResult(`Monitor #${params.monitorId} stopped`, {
          kind: "monitor", action: "stop", tone: "success", summary: `Monitor #${params.monitorId} stopped`, expanded: [],
        });
      }

      return textResult(`Monitor #${params.monitorId} not found or not running`, {
        kind: "monitor", action: "stop", tone: "error", summary: `Monitor #${params.monitorId} unavailable`, expanded: ["Use MonitorList to find running monitor IDs."],
      });
    },
  });
}

function formatProgress(progress: MonitorProgress): string {
  const ratio = progress.current !== undefined && progress.total !== undefined && progress.total > 0
    ? `${Math.round((progress.current / progress.total) * 100)}% (${progress.current}/${progress.total})`
    : progress.current !== undefined
      ? String(progress.current)
      : "";
  return [ratio, progress.message].filter(Boolean).join(" · ") || "updated";
}
