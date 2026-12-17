import type { ExtensionAPI, ExtensionCommandContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import {
  createTask,
  deleteTask,
  releaseExpiredTaskClaim,
  type TaskBacklogResult,
  type TaskMutationContext,
  taskMutationRejectionMessage,
  updateTask,
} from "../runtime/task-mutations.js";
import { TaskStore } from "../task-store.js";
import type { LoopEntry } from "../types.js";


const RELEASE_ACTION = "* Release to pending";

function formatAge(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "under 1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export interface TasksCommandOptions {
  pi: ExtensionAPI;
  getNativeTaskStore: () => TaskStore | undefined;
  /** Read-only workflow snapshot for inline display under parent tasks. */
  getWorkflows?: () => readonly LoopEntry[];
  evaluateTaskBacklog: (taskStore: TaskStore, pendingCount: number) => Promise<TaskBacklogResult>;
  updateWidget: () => void;
}

export function registerTasksCommand(options: TasksCommandOptions): void {
  const { pi, getNativeTaskStore, getWorkflows, evaluateTaskBacklog, updateWidget } = options;

  function mutationContext(taskStore: TaskStore): TaskMutationContext {
    return { pi, taskStore, evaluateTaskBacklog, updateWidget };
  }

  async function createNativeTask(subject: string, description: string) {
    const taskStore = getNativeTaskStore();
    if (!taskStore) return undefined;
    return await createTask(mutationContext(taskStore), { subject, description });
  }

  async function createNativeTaskInteractively(ui: ExtensionUIContext) {
    const taskStore = getNativeTaskStore();
    if (!taskStore) {
      ui.notify("Native tasks are unavailable while pi-tasks is active", "warning");
      return;
    }

    const subject = await ui.input("Task subject");
    if (!subject) return;
    const description = await ui.input("Task description") || subject;
    const created = await createNativeTask(subject, description);
    if (!created) return;
    ui.notify(`Task #${created.entry.id} created`, "info");
    if (created.backlog.created && created.backlog.entry) {
      ui.notify(`Backlog worker loop #${created.backlog.entry.id} created`, "info");
    }
  }

  async function viewNativeTasks(ui: ExtensionUIContext): Promise<void> {
    const taskStore = getNativeTaskStore();
    if (!taskStore) {
      ui.notify("Native tasks are unavailable while pi-tasks is active", "warning");
      return;
    }

    const tasks = taskStore.list();
    const workflowsByTask = new Map<string, LoopEntry[]>();
    for (const loop of getWorkflows?.() ?? []) {
      const parentId = loop.workflow?.parentTaskId;
      if (!parentId || !loop.workflow) continue;
      const list = workflowsByTask.get(parentId) ?? [];
      list.push(loop);
      workflowsByTask.set(parentId, list);
    }
    const choices = tasks.map((task) => {
      const icon = task.status === "in_progress" ? ">" : task.status === "completed" ? "ok" : task.status === "closed" ? "x" : "*";
      const attached = workflowsByTask.get(task.id) ?? [];
      const wfBadge = attached.length > 0
        ? ` · ◆ wf #${attached[0]!.id} [${attached[0]!.workflow!.currentState}]${attached.length > 1 ? ` +${attached.length - 1}` : ""}`
        : "";
      return `${icon} #${task.id} [${task.status}] ${task.subject.slice(0, 50)}${wfBadge}`;
    });
    choices.unshift("+ Create task");
    choices.push("< Back");

    const selected = await ui.select("Tasks", choices);
    if (!selected || selected === "< Back") return;
    if (selected === "+ Create task") {
      await createNativeTaskInteractively(ui);
      return viewNativeTasks(ui);
    }

    const taskId = selected.match(/#(\d+)/)?.[1];
    if (!taskId) return viewNativeTasks(ui);

    const task = taskStore.get(taskId);
    if (!task) return viewNativeTasks(ui);

    const claimExpired = task.claim !== undefined && task.claim.leaseExpiresAt <= Date.now();
    const actions = ["x Delete"];
    if (task.status === "pending") {
      actions.unshift("x Close without completing");
      actions.unshift("ok Complete");
      actions.unshift("> Start");
    } else if (task.status === "in_progress") {
      actions.unshift("x Close without completing");
      actions.unshift("ok Complete");
      if (claimExpired) actions.unshift(RELEASE_ACTION);
    } else {
      actions.unshift("* Reopen");
    }
    actions.push("< Back");

    const claimNote = !task.claim
      ? ""
      : claimExpired
        ? `\n\nClaim lease expired ${formatAge(Date.now() - task.claim.leaseExpiresAt)} ago; the owner is presumed gone.`
        : "\n\nClaimed by a live owner; changes need its claim token.";
    const attachedWorkflows = workflowsByTask.get(task.id) ?? [];
    const workflowNote = attachedWorkflows.length > 0
      ? `\n\nWorkflows:\n${attachedWorkflows.map((wf) => `  ◆ #${wf.id} [${wf.status} · ${wf.workflow!.currentState}] ${wf.prompt.slice(0, 60)}`).join("\n")}`
      : "";
    const action = await ui.select(`#${task.id}: ${task.subject}\n\n${task.description}${workflowNote}${claimNote}`, actions);
    if (!action || action === "< Back") return viewNativeTasks(ui);

    // The menu can stay open for minutes: decide token versus override from the
    // claim as it is now, not as it was when the menu was drawn.
    const current = taskStore.get(task.id);
    const expiredNow = current?.claim !== undefined && current.claim.leaseExpiresAt <= Date.now();
    if (action === RELEASE_ACTION && !expiredNow) {
      ui.notify(`Task #${task.id} unchanged: its claim is no longer expired`, "warning");
      return viewNativeTasks(ui);
    }

    let claimId: string | undefined;
    if (expiredNow) {
      const confirmed = await ui.confirm(
        `Override expired claim on task #${task.id}?`,
        "The owner's lease has expired. This releases the claim as the operator; a live claim is never overridden.",
      );
      if (!confirmed) {
        ui.notify(`Task #${task.id} unchanged: expired-claim override declined`, "warning");
        return viewNativeTasks(ui);
      }
      const released = await releaseExpiredTaskClaim(mutationContext(taskStore), {
        id: task.id,
        toPending: action === RELEASE_ACTION,
      });
      if (!released.applied) {
        ui.notify(`Task #${task.id} unchanged: ${taskMutationRejectionMessage(task.id, released)}`, "warning");
        return viewNativeTasks(ui);
      }
      if (action === RELEASE_ACTION) {
        ui.notify(`Task #${task.id} released to pending`, "info");
        return viewNativeTasks(ui);
      }
    } else if (current?.claim) {
      claimId = await ui.input("Claim token required");
      if (!claimId) {
        ui.notify(`Task #${task.id} unchanged: claim token required`, "warning");
        return viewNativeTasks(ui);
      }
    }

    let changed = false;
    let rejection: string | undefined;
    if (action === "x Delete") {
      const result = await deleteTask(mutationContext(taskStore), { id: task.id, claimId });
      changed = result.applied;
      if (!result.applied) rejection = taskMutationRejectionMessage(task.id, result);
    } else {
      const status = action === "> Start"
        ? "in_progress"
        : action === "ok Complete"
          ? "completed"
          : action === "x Close without completing"
            ? "closed"
            : action === "* Reopen"
              ? "pending"
              : undefined;
      if (status) {
        const result = await updateTask(mutationContext(taskStore), { id: task.id, status, claimId });
        changed = result.applied;
        if (!result.applied) rejection = taskMutationRejectionMessage(task.id, result);
      }
    }

    if (!changed) {
      ui.notify(`Task #${task.id} unchanged: ${rejection ?? "operation rejected"}`, "warning");
      return viewNativeTasks(ui);
    }
    const pastTense = action === "x Delete" ? "deleted"
      : action === "> Start" ? "started"
        : action === "ok Complete" ? "completed"
          : action === "x Close without completing" ? "closed without completing"
            : "reopened";
    ui.notify(`Task #${task.id} ${pastTense}`, "info");
    return viewNativeTasks(ui);
  }

  pi.registerCommand("tasks", {
    description: "View or manage native pi-loop tasks when pi-tasks is not installed",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const trimmed = args.trim();
      const taskStore = getNativeTaskStore();
      if (!taskStore) {
        ctx.ui.notify("Native tasks are unavailable while pi-tasks is active", "warning");
        return;
      }
      if (trimmed) {
        const created = await createNativeTask(trimmed.slice(0, 80), trimmed);
        if (!created) return;
        ctx.ui.notify(`Task #${created.entry.id} created`, "info");
        if (created.backlog.created && created.backlog.entry) {
          ctx.ui.notify(`Backlog worker loop #${created.backlog.entry.id} created`, "info");
        }
        return;
      }
      await viewNativeTasks(ctx.ui);
    },
  });
}
