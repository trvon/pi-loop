/**
 * @trevonistrevon/pi-loop — A pi extension providing cron/event-based agent re-wake loops and background process monitoring.
 *
 * Tools:
 *   LoopCreate    — Create a scheduled or event-triggered re-wake loop
 *   LoopList      — List all active loops with status and next-fire times
 *   LoopUpdate    — Continue, pause, or complete a dynamic goal loop
 *   LoopDelete    — Delete or pause a loop by ID
 *   MonitorCreate — Start a background command that streams output via pi events
 *   MonitorList   — List running monitors
 *   MonitorStop   — Stop a running monitor
 *
 * Commands:
 *   /loop    — Schedule or manage re-wake loops, including /loop <goal>
 *   /tasks   — View or manage native fallback tasks when pi-tasks is absent
 */

import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerLoopCommand } from "./commands/loop-command.js";
import { resolveMinIdleCooldownMs } from "./idle-cooldown.js";
import { sameLoopActivation } from "./loop-activation.js";
import { resolveDefaultLoopExpiryMs } from "./loop-expiry.js";
import { atMaxFires } from "./loop-reducer.js";
import { MonitorManager } from "./monitor-manager.js";
import { rpcCall } from "./rpc/cross-extension-rpc.js";
import { buildLoopExpiredPayload } from "./runtime/loop-events.js";
import { createMonitorOnDoneRuntime } from "./runtime/monitor-ondone-runtime.js";
import {
  createNotificationRuntime,
  type LoopFireEvent,
} from "./runtime/notification-runtime.js";
import { resolveLoopStorageScope, resolveLoopStorePath, resolveTaskStorePath } from "./runtime/scope.js";
import { registerSessionRuntimeHooks } from "./runtime/session-runtime.js";
import { isStaleExtensionContextError } from "./runtime/stale-context.js";
import { createSubagentOrchestrationRuntime, type SubagentOrchestrationRuntime } from "./runtime/subagent-orchestration-runtime.js";
import { createSubagentProviderSelector, createSubagentsV1Provider, createSubagentsV2Provider } from "./runtime/subagent-provider.js";
import { createTaskBacklogRuntime } from "./runtime/task-backlog-runtime.js";
import { createTaskProviderRuntime, type TaskProviderRuntime } from "./runtime/task-provider-runtime.js";
import { createWorkflowVerifier } from "./runtime/verify-runner.js";
import { createMonitorWorkflowAdmissionProvider } from "./runtime/workflow-admission-providers.js";
import { CronScheduler } from "./scheduler.js";
import { createSessionCircuitBreaker, resolveSessionCircuitBreakerLimits } from "./session-circuit-breaker.js";
import { LoopStore } from "./store.js";
import { registerLoopTools } from "./tools/loop-tools.js";
import { registerMonitorTools } from "./tools/monitor-tools.js";
import { registerSubagentOrchestrationTools, resolveDefaultPacing } from "./tools/subagent-orchestration-tools.js";
import { createToolContextRegistration } from "./tools/tool-context.js";
import { registerWorkflowTools } from "./tools/workflow-tools.js";
import { TriggerSystem } from "./trigger-system.js";
import type { LoopEntry, LoopExpiryDisposition, LoopExpiryReason, LoopExpirySource, LoopFireOrigin, MonitorEntry, Trigger } from "./types.js";
import { detectGlyphTier, setGlyphTier } from "./ui/card-style.js";
import { resolveProgressPanelMode } from "./ui/progress-panel-overlay.js";
import { LoopWidget } from "./ui/widget.js";
import { atWorkflowStateFireLimit, getActiveWorkflowStateLoop, isTerminalWorkflowRun } from "./workflow-reducer.js";

const DEBUG = !!process.env.PI_LOOP_DEBUG;
function debug(...args: unknown[]) {
  if (DEBUG) console.error("[pi-loop]", ...args);
}

export default function (pi: ExtensionAPI) {
  const registerTool = createToolContextRegistration(pi);
  const runtimeId = randomUUID();
  const runtimeProbeEvent = `pi-loop:runtime-probe:${runtimeId}`;
  const piLoopEnv = process.env.PI_LOOP;
  const piLoopScope = process.env.PI_LOOP_SCOPE as "memory" | "session" | "project" | undefined;
  let loopScope: "memory" | "session" | "project" = piLoopScope ?? "session";
  let sessionGeneration = 0;
  let _latestCtx: ExtensionContext | undefined;
  let _sessionId: string | undefined;
  let orchestrationRuntime: SubagentOrchestrationRuntime | undefined;

  const getScopeOptions = () => ({ piLoopEnv, loopScope });
  const defaultLoopExpiryMs = resolveDefaultLoopExpiryMs(process.env.PI_LOOP_EXPIRES_IN);
  const defaultMinIdleCooldownMs = resolveMinIdleCooldownMs(process.env.PI_LOOP_MIN_IDLE_COOLDOWN);
  const defaultOrchestrationPacing = resolveDefaultPacing(process.env.PI_LOOP_PACING);
  const circuitBreaker = createSessionCircuitBreaker(resolveSessionCircuitBreakerLimits(process.env));
  let substantiveToolUsedSinceWake = false;

  let store = new LoopStore(resolveLoopStorePath(getScopeOptions()), defaultLoopExpiryMs);
  const memoryLoopStores = new Map<string, LoopStore>();
  const monitorManager = new MonitorManager(pi);
  const monitorWorkflowAdmissionProvider = createMonitorWorkflowAdmissionProvider((id) => monitorManager.get(id));
  let scheduler: CronScheduler;
  let triggerSystem: TriggerSystem;
  setGlyphTier(detectGlyphTier());
  const widget = new LoopWidget(store, monitorManager, resolveProgressPanelMode(process.env.PI_LOOP_PANEL));
  // Repaint the status bar when a monitor finishes/prunes on its own (no tool
  // call), so stale monitors don't linger in the count between turns.
  monitorManager.setOnChange(() => widget.update());

  function createScheduler(loopStore: LoopStore): CronScheduler {
    return new CronScheduler(
      loopStore,
      (entry, origin) => onLoopFire(entry, undefined, origin),
      (entry, disposition) => emitLoopExpired(entry, disposition, "scheduler", "expires_at"),
      isCurrentExtensionContext,
    );
  }

  scheduler = createScheduler(store);
  triggerSystem = new TriggerSystem(pi, scheduler, store, (entry, origin) => onLoopFire(entry, undefined, origin));

  let taskProvider: TaskProviderRuntime | undefined;
  const activeTaskBacklogWakes = new Map<string, symbol>();
  const hasPendingTasks = () => taskProvider?.hasPendingTasks() ?? Promise.resolve(-1);
  const cleanDoneTasks = () => taskProvider?.cleanDoneTasks() ?? Promise.resolve();

  const notificationRuntime = createNotificationRuntime({
    pi,
    hasPendingTasks: () => hasPendingTasks(),
    cleanDoneTasks: () => cleanDoneTasks(),
    getHasPendingMessages: () => _latestCtx?.hasPendingMessages() ?? false,
    getLoop: (id) => store.get(id),
    onLoopNotificationDelivered: ({ loopId, orchestrationWakeSequence }) => {
      if (orchestrationWakeSequence !== undefined) orchestrationRuntime?.acknowledgeWake(loopId, orchestrationWakeSequence);
    },
    debug,
  });

  const monitorOnDoneRuntime = createMonitorOnDoneRuntime({
    monitorManager,
    getLoop: (id) => store.get(id),
    deleteLoop: (id) => {
      store.delete(id);
    },
    expireLoop: (id, now) => {
      const record = store.expireEntry(id, now);
      if (!record) return false;
      emitLoopExpired(record.entry, record.disposition, "monitor", record.reason);
      return true;
    },
    onLoopFire: (entry) => onLoopFire(entry, undefined, "monitor", entry.prompt),
    isContextCurrent: isCurrentExtensionContext,
    settleWorkflowMonitorWait: (id, expected, now, observation) => {
      const settlement = store.settleWorkflowMonitorWait(id, expected, now, observation);
      if (settlement.kind === "expired") {
        emitLoopExpired(settlement.entry, settlement.disposition, "monitor", settlement.reason);
      }
      return settlement;
    },
    rearmWorkflow: (entry) => {
      triggerSystem.add(entry);
    },
    wakeWorkflow: (entry, monitor) => {
      onLoopFire(entry, monitor);
    },
    debug,
  });


  function triggerHasEventSource(trigger: Trigger | string, source: string): boolean {
    if (typeof trigger === "string") return false;
    return trigger.type === "event"
      ? trigger.source === source
      : trigger.type === "hybrid"
        ? trigger.event.source === source
        : false;
  }

  async function maybeBootstrapTaskLoop(entry: LoopEntry): Promise<boolean> {
    if (!entry.recurring || !entry.taskBacklog) return false;
    if (!triggerHasEventSource(entry.trigger, "tasks:created")) return false;
    const operationStore = store;
    const operationGeneration = sessionGeneration;

    const pending = await hasPendingTasks();
    if (pending <= 0 || store !== operationStore || sessionGeneration !== operationGeneration) return false;
    const current = operationStore.get(entry.id);
    if (current?.createdAt !== entry.createdAt) return false;

    debug(`loop #${entry.id} — bootstrapping existing pending tasks (${pending})`);
    onLoopFire(entry);
    return true;
  }

  const taskBacklogRuntime = createTaskBacklogRuntime({
    getLoops: () => store.list(),
    deleteLoop: (id) => {
      store.delete(id);
    },
    updateLoopWorker: (id, prompt) => store.updateMetadata(id, { prompt, taskBacklog: true }).entry,
    recordDeletionTombstone: (id, tombstone) => {
      store.recordDeletionTombstone(id, tombstone);
    },
    removeTrigger: (id) => {
      triggerSystem.remove(id);
    },
    updateWidget: () => {
      widget.update();
    },
    hasPendingTasks: () => hasPendingTasks(),
    adoptLoop: (entry) => {
      onLoopFire(entry);
    },
    triggerHasEventSource,
    emitLoopAutodeleted: (payload) => {
      pi.events.emit("loops:autodeleted", payload);
    },
    emitTaskBacklogEmpty: (payload) => {
      pi.events.emit("tasks:backlog_empty", payload);
    },
    captureIsCurrent: () => {
      const operationStore = store;
      const operationGeneration = sessionGeneration;
      return () => store === operationStore && sessionGeneration === operationGeneration;
    },
    debug,
  });

  const flushPendingNotifications = notificationRuntime.flushPendingNotifications;
  const queueOrDeliverNotification = notificationRuntime.queueOrDeliverNotification;
  const queueOrDeliverMonitorStarted = notificationRuntime.queueOrDeliverMonitorStarted;
  const discardMonitorStarted = notificationRuntime.discardMonitorStarted;
  const migrateTaskBacklogLoops = taskBacklogRuntime.migrateAutoTaskWorkerPrompts;
  const cleanupTaskBacklogLoops = taskBacklogRuntime.cleanupTaskBacklogLoops;
  const adoptTaskBacklogLoops = taskBacklogRuntime.adoptTaskBacklogLoops;
  const evaluateTaskBacklog = taskBacklogRuntime.evaluateTaskBacklog;

  taskProvider = createTaskProviderRuntime({
    pi,
    registerTool,
    runtimeId,
    resolveStorePath: () => resolveTaskStorePath(getScopeOptions(), _sessionId),
    getSessionId: () => _sessionId,
    evaluateTaskBacklog,
    onReady: async (detectionGeneration) => {
      const generation = detectionGeneration ?? sessionGeneration;
      await adoptTaskBacklogLoops(undefined, () => generation === sessionGeneration);
    },
    getSessionGeneration: () => sessionGeneration,
    getWorkflows: () => store.list().filter((entry) => entry.workflow !== undefined),
    updateWidget: () => {
      widget.update();
    },
    isStaleExtensionContextError,
    debug,
  });
  widget.setTaskSummaryProvider(() => taskProvider?.summary() ?? { count: 0 });
  widget.setTaskListProvider(() => taskProvider?.listNativeTasks() ?? []);

  // ── Loop fire handler ──

  function isCurrentExtensionContext(): boolean {
    try {
      pi.events.emit(runtimeProbeEvent, { runtimeId, sessionGeneration });
      return true;
    } catch (error) {
      if (!isStaleExtensionContextError(error)) throw error;
      debug("extension context went stale, dropping runtime callback");
      return false;
    }
  }

  function emitLoopExpired(
    entry: LoopEntry,
    disposition: LoopExpiryDisposition,
    source: LoopExpirySource,
    reason: LoopExpiryReason,
    generation = sessionGeneration,
  ): void {
    if (generation !== sessionGeneration || !isCurrentExtensionContext()) return;
    triggerSystem.remove(entry.id);
    const payload = buildLoopExpiredPayload(entry, disposition, source, reason, Date.now());
    try {
      pi.events.emit("loops:expired", payload);
    } catch (error) {
      debug(`loops:expired #${entry.id} — event listener failed`, error);
    }
    void notificationRuntime.queueOrDeliverLoopExpired({ ...payload, sessionGeneration: generation })
      .catch((error) => debug(`loops:expired #${entry.id} — notification failed`, error));
  }

  function emitLoopFire(entry: LoopEntry, monitor?: MonitorEntry, orchestrationWakeSequence?: number): void {
    pi.events.emit("loop:fire", {
      loopId: entry.id,
      prompt: entry.prompt,
      trigger: entry.trigger,
      timestamp: Date.now(),
      expiresAt: entry.expiresAt,
      controllerCreatedAt: entry.createdAt,
      fireCount: entry.fireCount,
      readOnly: entry.readOnly,
      recurring: entry.recurring,
      persistent: entry.recurring,
      autoTask: entry.autoTask,
      taskBacklog: entry.taskBacklog,
      journal: entry.journal,
      dynamic: entry.dynamic,
      workflow: entry.workflow,
      controllerStatus: entry.status,
      orchestration: entry.orchestration,
      orchestrationWakeSequence,
      fireLimitReached: atMaxFires(entry),
      workflowStateFireLimitReached: !!entry.workflow && atWorkflowStateFireLimit(entry.workflow),
      sessionGeneration,
      monitorOutcome: monitor
        ? {
            monitorId: monitor.id,
            status: monitor.status,
            exitCode: monitor.exitCode,
            signal: monitor.signal,
            stopReason: monitor.stopReason,
            outputLines: monitor.outputLines,
          }
        : undefined,
    });
  }

  function onLoopFire(
    entry: LoopEntry,
    monitor?: MonitorEntry,
    origin: LoopFireOrigin = monitor ? "monitor" : "dynamic",
    promptOverride?: string,
  ): boolean {
    if (!isCurrentExtensionContext()) return false;
    if (circuitBreaker.isTripped()) {
      debug(`loop:fire #${entry.id} — suppressed by session circuit breaker`);
      return false;
    }
    const expirySource = origin === "monitor" ? "monitor" : "scheduler";
    const retireIfExpired = () => {
      const expired = store.expireEntry(entry.id, Date.now(), { createdAt: entry.createdAt, expiresAt: entry.expiresAt });
      if (!expired) return false;
      emitLoopExpired(expired.entry, expired.disposition, expirySource, expired.reason);
      return true;
    };
    const current = store.get(entry.id);
    if (!current) {
      triggerSystem.remove(entry.id);
      return false;
    }
    if (current.createdAt !== entry.createdAt) return false;
    if (current.status !== "active" || isTerminalWorkflowRun(current.workflow)) {
      triggerSystem.remove(entry.id);
      return false;
    }
    // Creation identity survives transitions/revisions. Never turn an old
    // activation into a new state's fire by rebuilding CAS from the reread.
    if (!sameLoopActivation(current, entry)) return false;
    if (retireIfExpired()) return false;
    debug(`loop:fire #${entry.id}`, { prompt: entry.prompt.slice(0, 50) });
    if (current.workflow?.waitingMonitor) {
      debug(`workflow #${entry.id} — waiting on monitor; suppressing cadence wake`);
      return false;
    }

    const isTaskBacklog = taskBacklogRuntime.isTaskBacklogLoop(current);
    if (isTaskBacklog && activeTaskBacklogWakes.has(entry.id)) {
      debug(`task backlog loop #${entry.id} — wake already active, adopting event into current wake`);
      return false;
    }

    if (atMaxFires(current)) {
      debug(`loop #${current.id} — reached maxFires ${current.maxFires}, retiring`);
      triggerSystem.remove(current.id);
      if (current.workflow || current.taskBacklog) store.pause(current.id, "controller_limit", "loop fire cap reached");
      else store.delete(current.id);
      widget.update();
      return false;
    }
    const fireResult = store.fireOrExpire(current.id, origin, undefined, {
      createdAt: current.createdAt,
      updatedAt: current.updatedAt,
      status: current.status,
      fireCount: current.fireCount ?? 0,
      workflowState: current.workflow?.currentState,
      workflowTransitionSeq: current.workflow?.transitionSeq,
      workflowDefinitionRevision: current.workflow?.definitionRevision,
      workflowExecutionId: current.workflow?.activeExecution?.id,
      workflowMonitorId: current.workflow?.waitingMonitor?.monitorId,
    });
    if (fireResult.kind === "expired") {
      emitLoopExpired(fireResult.record.entry, fireResult.record.disposition, expirySource, fireResult.record.reason);
      return false;
    }
    if (fireResult.kind === "ignored") return false;
    // Dispatch acceptance records the committed fire, not eventual delivery.
    // Superseded instructions must be suppressed without replaying its cadence.
    if (retireIfExpired()) return true;
    const fired = fireResult.entry;
    const wakeReservation = isTaskBacklog ? Symbol() : undefined;
    if (wakeReservation) activeTaskBacklogWakes.set(current.id, wakeReservation);
    const suppressDelivery = () => {
      // No emitted instruction means no agent_end will release this wake.
      // A reentrant turn may already have reserved a replacement instead.
      if (wakeReservation && activeTaskBacklogWakes.get(current.id) === wakeReservation) {
        activeTaskBacklogWakes.delete(current.id);
      }
      return true;
    };

    const firedAt = Date.now();
    const stateLoop = fired.workflow && getActiveWorkflowStateLoop(fired.workflow);
    let firedEntry = fired;
    if (fired.trigger.type === "dynamic" && !stateLoop) {
      substantiveToolUsedSinceWake = false;
      const updatedEntry = store.updateDynamic(fired.id, {
        dynamic: {
          awaitingUpdate: true,
          nextWakeAt: undefined,
          lastUpdatedAt: firedAt,
        },
      }, fired.workflow ? {
        createdAt: fired.createdAt,
        status: fired.status,
        currentState: fired.workflow.currentState,
        transitionSeq: fired.workflow.transitionSeq,
        definitionRevision: fired.workflow.definitionRevision,
        activeExecutionId: fired.workflow.activeExecution?.id,
      } : undefined);
      if (!updatedEntry) {
        if (fireResult.settlement !== "deleted_by_fire_limit") return suppressDelivery();
      } else {
        firedEntry = updatedEntry;
      }
    }
    if (retireIfExpired()) return suppressDelivery();

    const postFireEntry = store.get(firedEntry.id);
    if (postFireEntry ? !sameLoopActivation(postFireEntry, firedEntry) : fireResult.settlement !== "deleted_by_fire_limit") return suppressDelivery();
    if (postFireEntry?.status !== "active") {
      triggerSystem.remove(firedEntry.id);
      widget.update();
      if (postFireEntry && postFireEntry.pause?.kind !== "controller_limit") return suppressDelivery();
    }

    if (Date.now() >= firedEntry.expiresAt) {
      retireIfExpired();
      return suppressDelivery();
    }

    if (current.autoTask && !current.workflow) {
      taskProvider?.autoCreateTask(current).then((taskId) => {
        if (taskId) debug(`loop #${current.id} → task #${taskId}`);
      });
    }

    emitLoopFire({
      ...firedEntry,
      prompt: promptOverride ?? firedEntry.prompt,
    }, monitor);
    return true;
  }

  // ── Session lifecycle ──

  // Protocol v2 is preferred when both are installed; whichever answers first in that order is kept.
  const subagentProvider = createSubagentProviderSelector([
    createSubagentsV2Provider(pi.events, (channel, params, timeoutMs) => rpcCall(pi.events, channel, params, timeoutMs)),
    createSubagentsV1Provider(pi.events),
  ]);
  orchestrationRuntime = createSubagentOrchestrationRuntime({
    provider: subagentProvider,
    events: pi.events,
    getStore: () => store,
    getScope: () => loopScope,
    getPiLoopEnv: () => piLoopEnv,
    getActor: () => _sessionId ? { sessionId: _sessionId, runtimeId, generation: sessionGeneration } : undefined,
    getGeneration: () => sessionGeneration,
    rpcCall: (channel, params, timeoutMs) => rpcCall(pi.events, channel, params, timeoutMs),
    emitWake: (entry, wake) => emitLoopFire(entry, undefined, wake.sequence),
    onExpired: (entry, disposition) => emitLoopExpired(entry, disposition, "scheduler", "expires_at"),
    updateWidget: () => widget.update(),
    isContextCurrent: isCurrentExtensionContext,
    debug,
  });

  const workflowVerifier = createWorkflowVerifier(() => process.cwd());
  registerSessionRuntimeHooks({
    pi,
    getLoopScope: () => loopScope,
    getPiLoopEnv: () => piLoopEnv,
    getSessionGeneration: () => sessionGeneration,
    advanceSessionGeneration: () => ++sessionGeneration,
    recreateSessionStore: (sessionId: string) => {
      const previous = store;
      const isCachedMemory = Array.from(memoryLoopStores.values()).includes(previous);
      const path = resolveLoopStorePath(getScopeOptions(), sessionId);
      if (path) store = new LoopStore(path, defaultLoopExpiryMs);
      else {
        store = memoryLoopStores.get(sessionId) ?? new LoopStore(undefined, defaultLoopExpiryMs);
        memoryLoopStores.set(sessionId, store);
      }
      if (previous !== store && !isCachedMemory) previous.dispose();
      widget.setStore(store);
      scheduler = createScheduler(store);
      triggerSystem = new TriggerSystem(pi, scheduler, store, (entry, origin) => onLoopFire(entry, undefined, origin));
    },
    clearAllLoops: () => {
      store.clearAll({ preserveWorkflows: true });
    },
    getStore: () => store,
    getScheduler: () => scheduler,
    getTriggerSystem: () => triggerSystem,
    setLatestCtx: (ctx) => {
      _latestCtx = ctx;
    },
    setSessionId: (sessionId) => {
      _sessionId = sessionId;
    },
    widget,
    notificationRuntime,
    flushPendingNotifications,
    migrateTaskBacklogLoops,
    cleanupTaskBacklogLoops,
    adoptTaskBacklogLoops,
    releaseTaskBacklogWakes: () => {
      activeTaskBacklogWakes.clear();
    },
    clearWorkflowMonitorWaits: () => {
      store.clearWorkflowMonitorWaits();
    },
    recoverOrchestrations: () => orchestrationRuntime!.recover(),
    pumpOrchestrations: () => orchestrationRuntime!.pump(),
    shutdownOrchestrations: () => {
      workflowVerifier.abortAll();
      return orchestrationRuntime!.shutdown();
    },
    shutdownMonitors: () => monitorManager.shutdown(),
    closeStore: () => {
      if (!Array.from(memoryLoopStores.values()).includes(store)) {
        store.dispose();
        store = new LoopStore(undefined, defaultLoopExpiryMs);
        widget.setStore(store);
        scheduler = createScheduler(store);
        triggerSystem = new TriggerSystem(pi, scheduler, store, (entry, origin) => onLoopFire(entry, undefined, origin));
      }
    },
    hasPendingTasks,
    cleanDoneTasks,
    isContextCurrent: isCurrentExtensionContext,
    emitLoopExpired: (entry, disposition, reason, generation) => {
      emitLoopExpired(entry, disposition, "session_recovery", reason, generation);
    },
    onSubstantiveToolExecution: () => {
      substantiveToolUsedSinceWake = true;
    },
    onTurnEnd: (usage) => {
      const trip = circuitBreaker.recordTurn(usage);
      if (!trip) return;
      const reason = trip.kind === "turns"
        ? `session turn circuit breaker reached (${trip.observed}/${trip.limit})`
        : `session cache-token circuit breaker reached (${trip.observed}/${trip.limit})`;
      debug(`circuit breaker tripped: ${reason}`);
      for (const entry of store.list()) {
        if (entry.status !== "active" || entry.orchestration) continue;
        store.pause(entry.id, "controller_limit", reason);
        triggerSystem.remove(entry.id);
      }
      widget.update();
      try {
        pi.events.emit("loops:circuit_breaker", { ...trip, reason, sessionGeneration });
      } catch (error) {
        debug("loops:circuit_breaker — event listener failed", error);
      }
    },
    onSessionReset: () => {
      circuitBreaker.reset();
      substantiveToolUsedSinceWake = false;
    },
  });

  // Registered after the session runtime hooks so the session store is bound
  // when provider readiness adopts persisted backlog loops — the same order the
  // fallback timer sees, only before the first request instead of six seconds
  // in. See registerNativeTools in task-provider-runtime.ts for why the tools
  // must exist before the first request is built.
  pi.on("session_start", () => {
    taskProvider?.registerNativeTools("session_start");
  });

  // ── Loop fire handler — queues an in-memory notification, then injects a custom message when delivery is safe ──

  pi.events.on("loop:fire", async (event: unknown) => {
    await queueOrDeliverNotification(event as LoopFireEvent);
  });

  pi.events.on("monitor:started", async (event: unknown) => {
    const sourceGeneration = sessionGeneration;
    const data = event as {
      monitorId?: string;
      command?: string;
      description?: string;
      timestamp?: number;
    };
    if (!data.monitorId || !data.command) return;
    await queueOrDeliverMonitorStarted({
      monitorId: data.monitorId,
      command: data.command,
      description: data.description,
      timestamp: data.timestamp ?? Date.now(),
      sessionGeneration: sourceGeneration,
    });
  });

  pi.events.on("monitor:finished", (event: unknown) => {
    const data = event as { monitorId?: string };
    if (data.monitorId) discardMonitorStarted(data.monitorId);
  });

  registerLoopTools({
    pi,
    registerTool,
    getStore: () => store,
    getTriggerSystem: () => triggerSystem,
    getScheduler: () => scheduler,
    getMonitorManager: () => monitorManager,
    updateWidget: () => {
      widget.update();
    },
    maybeBootstrapTaskLoop,
    isTaskSystemReady: () => taskProvider?.isReady() ?? false,
    onDynamicLoopActivated: (entry) => {
      onLoopFire(entry);
    },
    cancelOrchestration: (id, action) => orchestrationRuntime!.cancel(id, action),
    minIdleCooldownMs: defaultMinIdleCooldownMs,
    consumeSubstantiveToolActivity: () => {
      const had = substantiveToolUsedSinceWake;
      substantiveToolUsedSinceWake = false;
      return had;
    },
  });

  // Orchestration cannot run without a compatible worker provider, so its tools
  // are offered only once one answers: a model shown a tool that always fails
  // tries it before the provider's own delegation tool. A provider may wire its
  // RPC during session_start and then announce readiness, so both cues probe.
  // Registration is one-way; persisted batches stay visible through LoopList
  // and cancellable through LoopDelete either way.
  const DETECTION_PROBE_MS = 250;
  let orchestrationToolsRegistered = false;
  function detectSubagentProvider(): void {
    if (orchestrationToolsRegistered) return;
    // Replies are in-process, so a short wait is enough to tell an absent provider from a present one
    // and keeps registration ahead of the first request.
    void subagentProvider.probe(DETECTION_PROBE_MS).then((compatible) => {
      if (!compatible || orchestrationToolsRegistered) return;
      try {
        registerSubagentOrchestrationTools({
          pi,
          registerTool,
          getStore: () => store,
          getScope: () => loopScope,
          getPiLoopEnv: () => piLoopEnv,
          getActor: () => _sessionId ? { sessionId: _sessionId, runtimeId, generation: sessionGeneration } : undefined,
          probeSubagents: () => subagentProvider.probe(1_000),
          getProvider: () => subagentProvider,
          updateWidget: () => widget.update(),
          defaultPacing: defaultOrchestrationPacing,
        });
        orchestrationToolsRegistered = true;
        debug(`orchestration tools registered (${subagentProvider.name})`);
        // Recovered batches held their pending work until a provider was selected.
        void orchestrationRuntime?.pump().catch((error) => debug("orchestration pump after provider selection failed", error));
      } catch (error) {
        if (!isStaleExtensionContextError(error)) throw error;
        debug("orchestration tool registration skipped: extension context went stale");
      }
    }).catch((error) => debug("orchestration provider detection failed", error));
  }
  detectSubagentProvider();
  pi.on("session_start", detectSubagentProvider);
  subagentProvider.onReady(detectSubagentProvider);

  registerWorkflowTools({
    pi,
    registerTool,
    getStore: () => store,
    getTriggerSystem: () => triggerSystem,
    updateWidget: () => {
      widget.update();
    },
    onDynamicLoopActivated: (entry) => {
      onLoopFire(entry);
    },
    getActor: () => _sessionId ? { sessionId: _sessionId, runtimeId } : undefined,
    getAdmissionContextDigest: () => resolveLoopStorePath(getScopeOptions(), _sessionId)
      ?? `memory:${process.cwd()}:${_sessionId ?? "unbound"}`,
    getSessionGeneration: () => sessionGeneration,
    getAdmissionProviders: () => [monitorWorkflowAdmissionProvider],
    runVerify: (command) => workflowVerifier.run(command),
    resolveActiveTaskId: () => {
      const active = (taskProvider?.listNativeTasks() ?? []).filter((task) => task.status === "in_progress");
      return active.length === 1 ? active[0]!.id : undefined;
    },
  });

  function handleMonitorDoneLoop(doneLoop: LoopEntry, monitorId: string): void {
    monitorOnDoneRuntime.register(doneLoop, monitorId);
  }

  function handleWorkflowMonitorWait(entry: LoopEntry): void {
    const wait = entry.workflow?.waitingMonitor;
    if (wait) monitorManager.linkWorkflow({ ...wait, workflowId: entry.id });
    monitorOnDoneRuntime.registerWorkflowWait(entry);
  }

  registerMonitorTools({
    pi,
    registerTool,
    getStore: () => store,
    getMonitorManager: () => monitorManager,
    getTriggerSystem: () => triggerSystem,
    getActor: () => _sessionId ? { sessionId: _sessionId, runtimeId } : undefined,
    updateWidget: () => {
      widget.update();
    },
    handleMonitorDoneLoop,
    handleWorkflowMonitorWait,
  });

  registerLoopCommand({
    pi,
    monitors: monitorManager,
    getStore: () => store,
    getTriggerSystem: () => triggerSystem,
    getStorageScope: () => resolveLoopStorageScope(getScopeOptions(), _sessionId),
    getNextFire: (id) => scheduler.nextFire(id),
    updateWidget: () => {
      widget.update();
    },
    maybeBootstrapTaskLoop,
    onDynamicLoopActivated: (entry) => {
      onLoopFire(entry);
    },
    cancelOrchestration: (id, action) => orchestrationRuntime!.cancel(id, action),
    getPanelMode: () => widget.getPanelMode(),
    setPanelMode: (mode) => widget.setPanelMode(mode),
  });

}
