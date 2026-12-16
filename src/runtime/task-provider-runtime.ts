import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerTasksCommand } from "../commands/tasks-command.js";
import { TaskStore } from "../task-store.js";
import type { TaskEntry } from "../task-types.js";
import { registerNativeTaskTools } from "../tools/native-task-tools.js";
import type { LoopEntry } from "../types.js";
import { registerNativeTaskRpc } from "./native-task-rpc.js";
import type { TaskBacklogResult } from "./task-mutations.js";
import { createTaskRuntimeBridge } from "./task-rpc.js";

export interface TaskProviderSummary {
  count: number;
  focusText?: string;
}

export interface TaskProviderRuntimeOptions {
  pi: ExtensionAPI;
  registerTool?: ExtensionAPI["registerTool"];
  runtimeId: string;
  resolveStorePath: () => string | undefined;
  getSessionId: () => string | undefined;
  evaluateTaskBacklog: (taskStore: TaskStore, pendingCount: number) => Promise<TaskBacklogResult>;
  onReady?: (detectionGeneration?: number) => Promise<void> | void;
  getSessionGeneration?: () => number;
  getWorkflows?: () => readonly LoopEntry[];
  updateWidget: () => void;
  isStaleExtensionContextError: (error: unknown) => boolean;
  debug?: (...args: unknown[]) => void;
  fallbackDelayMs?: number;
}

export type NativeToolsTrigger = "session_start" | "fallback_timer";

export interface TaskProviderRuntime {
  autoCreateTask: ReturnType<typeof createTaskRuntimeBridge>["autoCreateTask"];
  hasPendingTasks: ReturnType<typeof createTaskRuntimeBridge>["hasPendingTasks"];
  cleanDoneTasks: ReturnType<typeof createTaskRuntimeBridge>["cleanDoneTasks"];
  isReady(): boolean;
  summary(): TaskProviderSummary;
  /** Read-only native task snapshot; empty while an external provider owns tasks. */
  listNativeTasks(): readonly TaskEntry[];
  getNativeTaskStore(): TaskStore | undefined;
  /**
   * Register the native task tools and `/tasks` now unless an external provider
   * owns the task channels. Idempotent; returns whether the native tools exist.
   */
  registerNativeTools(trigger: NativeToolsTrigger): boolean;
}

export function createTaskProviderRuntime(options: TaskProviderRuntimeOptions): TaskProviderRuntime {
  const {
    pi,
    runtimeId,
    resolveStorePath,
    getSessionId,
    evaluateTaskBacklog,
    onReady,
    getSessionGeneration,
    updateWidget,
    isStaleExtensionContextError,
    debug,
    fallbackDelayMs = 6_000,
  } = options;

  let tasksAvailable = false;
  let detectionSettled = false;
  let nativeTaskStore: TaskStore | undefined;
  const nativeTaskStores = new Map<string, TaskStore>();
  let nativeToolsRegistered = false;
  let readyNotified = false;
  let shutDown = false;
  let detectionGeneration = getSessionGeneration?.();

  function notifyReady(): void {
    if (readyNotified) return;
    readyNotified = true;
    Promise.resolve()
      .then(() => onReady?.(detectionGeneration))
      .catch((error) => debug?.("task provider ready callback failed", error));
  }

  function getOrCreateNativeTaskStore(): TaskStore | undefined {
    if (tasksAvailable || shutDown) return undefined;
    const storePath = resolveStorePath();
    const storeKey = storePath ?? `memory:${getSessionId() ?? "unbound"}`;
    let taskStore = nativeTaskStores.get(storeKey);
    if (!taskStore) {
      taskStore = new TaskStore(storePath);
      nativeTaskStores.set(storeKey, taskStore);
    }
    nativeTaskStore = taskStore;
    return taskStore;
  }

  const bridge = createTaskRuntimeBridge({
    pi,
    isTasksAvailable: () => tasksAvailable,
    setTasksAvailable: (available) => {
      if (available && !nativeToolsRegistered) {
        tasksAvailable = true;
        notifyReady();
      }
    },
    getNativeTaskStore: () => (nativeToolsRegistered || nativeTaskStore) ? getOrCreateNativeTaskStore() : undefined,
    onNativeTaskCreated: updateWidget,
    onNativeTasksPruned: async (taskStore) => {
      updateWidget();
      await evaluateTaskBacklog(taskStore, taskStore.pendingCount());
    },
    onDetectionStarted: () => {
      detectionSettled = false;
      detectionGeneration = getSessionGeneration?.();
    },
    onDetectionSettled: () => {
      detectionSettled = true;
    },
    debug,
  });

  registerNativeTaskRpc({
    pi,
    getNativeTaskStore: getOrCreateNativeTaskStore,
    isEnabled: () => !tasksAvailable,
    isDetectionSettled: () => detectionSettled,
    evaluateTaskBacklog,
    updateWidget,
    debug,
  });

  bridge.checkTasksVersion();
  pi.events.on("tasks:ready", () => {
    if (!nativeToolsRegistered) bridge.checkTasksVersion();
  });

  // Tool registration is part of the request prefix: pi bakes tool schemas and
  // TaskCreate's prompt guidelines into the system block, so registering after
  // the first request invalidates the provider's prompt cache once per session
  // (a full ~22k-token re-prefill on llama-server). The extension entry calls
  // this from session_start, which runs after every extension factory has
  // finished — an in-process pi-tasks has answered the ping by then — so the
  // first request already carries the final tool set. The timer is the backstop
  // for hosts that never emit session_start.
  function registerNativeTools(trigger: NativeToolsTrigger): boolean {
    if (nativeToolsRegistered) return true;
    if (tasksAvailable) return false;
    const taskStore = getOrCreateNativeTaskStore();
    if (!taskStore) return false;

    try {
      registerTasksCommand({
        pi,
        getNativeTaskStore: getOrCreateNativeTaskStore,
        getWorkflows: options.getWorkflows,
        evaluateTaskBacklog,
        updateWidget,
      });
      registerNativeTaskTools({
        pi,
        registerTool: options.registerTool,
        getTaskStore: () => getOrCreateNativeTaskStore() ?? new TaskStore(),
        getWorkflows: options.getWorkflows,
        evaluateTaskBacklog,
        getTaskOwner: () => ({
          sessionId: getSessionId() ?? "unbound",
          runtimeId,
        }),
        updateWidget,
      });
    } catch (error) {
      if (isStaleExtensionContextError(error)) {
        debug?.(`native task fallback skipped on ${trigger}: extension context went stale`);
        return false;
      }
      throw error;
    }

    nativeToolsRegistered = true;
    // The first paint ran before this store existed; persisted tasks only
    // become listable now, so the status and panel need one repaint.
    updateWidget();
    notifyReady();
    debug?.(`native task tools registered on ${trigger} (pi-tasks not detected)`);
    return true;
  }

  const fallbackTimer = setTimeout(() => {
    registerNativeTools("fallback_timer");
  }, fallbackDelayMs);

  pi.on("session_start", () => {
    shutDown = false;
  });

  pi.on("session_switch" as never, () => {
    for (const [key, store] of [...nativeTaskStores.entries()]) {
      if (!key.startsWith("memory:")) {
        store.dispose();
        nativeTaskStores.delete(key);
      }
    }
    nativeTaskStore = undefined;
  });

  pi.on("session_shutdown", () => {
    shutDown = true;
    clearTimeout(fallbackTimer);
    for (const store of nativeTaskStores.values()) store.dispose();
    nativeTaskStores.clear();
    nativeTaskStore = undefined;
  });

  function summary(): TaskProviderSummary {
    if (tasksAvailable || (!nativeToolsRegistered && !nativeTaskStore)) return { count: 0 };
    const taskStore = getOrCreateNativeTaskStore();
    if (!taskStore) return { count: 0 };
    let count = 0;
    let activeSubject: string | undefined;
    let nextSubject: string | undefined;
    for (const task of taskStore.list()) {
      if (task.status === "in_progress") {
        count++;
        activeSubject ??= task.subject;
      } else if (task.status === "pending") {
        count++;
        nextSubject ??= task.subject;
      }
    }
    const focusText = activeSubject
      ? `active: ${activeSubject.slice(0, 50)}`
      : nextSubject
        ? `next: ${nextSubject.slice(0, 50)}`
        : undefined;
    return { count, focusText };
  }

  function listNativeTasks(): readonly TaskEntry[] {
    if (tasksAvailable || (!nativeToolsRegistered && !nativeTaskStore)) return [];
    return getOrCreateNativeTaskStore()?.list() ?? [];
  }

  return {
    listNativeTasks,
    autoCreateTask: bridge.autoCreateTask,
    hasPendingTasks: bridge.hasPendingTasks,
    cleanDoneTasks: bridge.cleanDoneTasks,
    isReady: () => tasksAvailable || nativeToolsRegistered,
    summary,
    getNativeTaskStore: () => getOrCreateNativeTaskStore(),
    registerNativeTools,
  };
}
