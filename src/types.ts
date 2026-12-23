import type { AckWindow } from "./ack-window.js";
export type LoopDeletionReason = "task_backlog_empty";

export interface LoopDeletionTombstone {
  id: string;
  reason: LoopDeletionReason;
  deletedAt: number;
  prompt: string;
  pendingCount?: number;
}

export type LoopDeletionTombstoneInput = Omit<LoopDeletionTombstone, "id" | "deletedAt" | "prompt">;

export type LoopStatus = "active" | "paused";
export type LoopExpiryDisposition = "deleted" | "paused";
export type LoopExpiryReason = "expires_at" | "resume_event_stale";
export type LoopExpirySource = "scheduler" | "session_recovery" | "monitor";

export type LoopPauseKind = "administrative" | "controller_limit" | "semantic_terminal" | "orchestration_settlement";

export interface LoopPauseRecord {
  kind: LoopPauseKind;
  at: number;
  reason?: string;
}

export type LoopFireOrigin = "scheduler" | "event" | "dynamic" | "monitor";

export interface CronTrigger {
  type: "cron";
  schedule: string;
}

export interface EventTrigger {
  type: "event";
  source: string;
  filter?: string;
}

/**
 * Monitor that a one-shot `monitor:done` / `monitor:timeout` wake loop belongs to.
 * The monitor itself is process-local; this context lets a retirement notice say
 * which command was being watched after the monitor is gone.
 */
export interface MonitorWakeContext {
  monitorId: string;
  command: string;
  description?: string;
}

export interface HybridTrigger {
  type: "hybrid";
  cron: string;
  event: { source: string; filter?: string };
  debounceMs: number;
}

export interface DynamicTrigger {
  type: "dynamic";
}

export type Trigger = CronTrigger | EventTrigger | HybridTrigger | DynamicTrigger;

export interface DynamicLoopState {
  goal: string;
  state?: string;
  metrics?: string;
  doneCriteria?: string;
  iteration: number;
  nextWakeAt?: number;
  awaitingUpdate?: boolean;
  lastUpdatedAt?: number;
  idleNoProgressStreak?: number;
}

export type OrchestrationStatus = "active" | "needs_attention" | "completed" | "cancelled";
export type OrchestrationWorkStatus = "pending" | "active" | "completed" | "failed" | "uncertain" | "cancelled";
/** `verifying`: the worker finished; its result is persisted while the item verifier runs. */
export type OrchestrationDispatchStatus = "spawning" | "queued" | "running" | "verifying" | "completed" | "failed" | "interrupted" | "stopped" | "uncertain";
export type OrchestrationConsumeStatus = "not_applicable" | "provider_owned" | "pending" | "consumed" | "unavailable";
export type OrchestrationWakeReason = "completed" | "failed" | "uncertain" | "recovery";

export interface OrchestrationActor {
  sessionId: string;
  runtimeId: string;
  generation: number;
}

export interface OrchestrationOwner extends OrchestrationActor {
  leaseExpiresAt: number;
}

export interface OrchestrationUsage {
  toolUses?: number;
  durationMs?: number;
  tokens?: { input: number; output: number; total: number };
}

export interface OrchestrationDispatch {
  dispatchId: string;
  attempt: number;
  ownerRuntimeId: string;
  ownerGeneration: number;
  status: OrchestrationDispatchStatus;
  requestedAt: number;
  agentId?: string;
  boundAt?: number;
  startedAt?: number;
  settledAt?: number;
  result?: string;
  error?: string;
  consumeStatus: OrchestrationConsumeStatus;
  consumeAttempts: number;
  usage?: OrchestrationUsage;
  /** Result of the work item's verifier, when one was declared. */
  verify?: OrchestrationVerification;
}

export interface OrchestrationVerification {
  passed: boolean;
  /** null when the verifier was killed (timeout or teardown) before exiting. */
  exitCode: number | null;
  durationMs: number;
  /** Bounded tail of combined stdout/stderr. */
  output?: string;
}

export interface OrchestrationWorkItem {
  id: string;
  prompt: string;
  /** Short display name for progress rows; never sent to the worker. */
  label?: string;
  agentType?: string;
  /** Shell command run after the worker completes; exit 0 is the ACK. */
  verify?: string;
  status: OrchestrationWorkStatus;
  attemptCount: number;
  /**
   * Dispatches lost to congestion that were re-sent without spending an
   * attempt. `attemptCount - congestionRetries` is charged against maxAttempts.
   */
  congestionRetries?: number;
  dispatches: OrchestrationDispatch[];
}

export interface OrchestrationPendingWake {
  reason: OrchestrationWakeReason;
  sequence: number;
  createdAt: number;
}

export type OrchestrationPacing = "fixed" | "aimd";

export interface OrchestrationState {
  version: 1;
  revision: number;
  status: OrchestrationStatus;
  goal: string;
  concurrency: number;
  maxAttempts: number;
  model?: string;
  maxTurns?: number;
  owner: OrchestrationOwner;
  work: OrchestrationWorkItem[];
  nextWakeSequence: number;
  pendingWake?: OrchestrationPendingWake;
  /** Present only for `pacing: "aimd"`; `concurrency` remains the hard ceiling. */
  window?: AckWindow;
  /** Display link to the workflow phase this batch was started from; never consulted for dispatch or admission. */
  phase?: OrchestrationPhaseLink;
  createdAt: number;
  updatedAt: number;
}

/** Names one visit to a workflow state: a state re-entered on rework is a different execution. */
export interface OrchestrationPhaseLink {
  workflowId: string;
  executionId: string;
  state: string;
}

export interface OrchestrationDefinitionInput {
  goal: string;
  work: Array<{ prompt: string; label?: string; agentType?: string; verify?: string }>;
  concurrency?: number;
  pacing?: OrchestrationPacing;
  maxAttempts?: number;
  model?: string;
  maxTurns?: number;
  phase?: OrchestrationPhaseLink;
  /** aimd only: start from a window an earlier batch in this session learned. */
  initialWindow?: WindowSeed;
}

/** Without `ssthresh` the batch keeps slow start above `cwnd`. */
export interface WindowSeed {
  cwnd: number;
  ssthresh?: number;
}

export type WorkflowTerminalStatus = "completed" | "paused";

export interface WorkflowTaskDefinition {
  subject: string;
  description: string;
}

export interface WorkflowMonitorWait {
  monitorId: string;
  stateId: string;
  transitionSeq: number;
  attachedAt: number;
}

export type WorkflowMonitorTerminalStatus = "completed" | "stopped" | "error";

export interface WorkflowMonitorTerminalObservation {
  status: WorkflowMonitorTerminalStatus;
  exitCode?: number;
  signal?: string;
  stopReason?: MonitorEntry["stopReason"];
  observedAt?: number;
}

/**
 * Bounded, immutable terminal receipt for a workflow-attached monitor,
 * persisted atomically when its wait settles on SQLite storage. Never stores
 * commands, output, credentials, or arbitrary payloads, and never grants
 * authority or triggers transitions.
 */
export interface WorkflowMonitorReceipt {
  scopeKey: string;
  workflowId: string;
  workflowCreatedAt: number;
  stateId: string;
  transitionSeq: number;
  executionId?: string;
  monitorId: string;
  attachedAt: number;
  status: WorkflowMonitorTerminalStatus;
  exitCode?: number;
  signal?: string;
  stopReason?: MonitorEntry["stopReason"];
  observedAt: number;
}

export interface WorkflowMonitorReceiptQuery {
  workflowId: string;
  workflowCreatedAt: number;
  stateId: string;
  transitionSeq: number;
  monitorId: string;
  attachedAt: number;
  executionId?: string;
}

export interface WorkflowStateLoopDefinition {
  schedule: string;
  maxFires?: number;
  startImmediately?: boolean;
}

/** A check that must exit 0 before an outcome is admitted. */
export interface WorkflowOutcomeVerification {
  command: string;
  /** Outcome the harness takes, with the failure as evidence, when the check fails. */
  onFail?: string;
}

export interface WorkflowStateDefinition {
  prompt: string;
  task?: WorkflowTaskDefinition;
  loop?: WorkflowStateLoopDefinition;
  on?: Record<string, string>;
  terminal?: WorkflowTerminalStatus;
  maxAttempts?: number;
  /** Per-outcome checks run by the harness before the transition is admitted. */
  verify?: Record<string, WorkflowOutcomeVerification>;
}

export interface WorkflowDefinition {
  version: 1;
  initialState: string;
  states: Record<string, WorkflowStateDefinition>;
}

export interface WorkflowRuntimeActor {
  sessionId: string;
  runtimeId: string;
}

export type WorkflowRevisionChange =
  | {
      op: "add_state";
      stateId: string;
      state: WorkflowStateDefinition;
    }
  | {
      op: "revise_state";
      stateId: string;
      prompt?: string;
      task?: WorkflowTaskDefinition;
      loop?: WorkflowStateLoopDefinition;
      maxAttempts?: number;
    }
  | {
      op: "reissue_state";
      stateId: string;
      prompt: string;
      task?: WorkflowTaskDefinition;
      loop?: WorkflowStateLoopDefinition;
      maxAttempts?: number;
    }
  | {
      op: "add_transition";
      from: string;
      outcome: string;
      to: string;
    }
  | {
      op: "redirect_transition";
      from: string;
      outcome: string;
      expectedTo: string;
      to: string;
    };

export interface WorkflowDefinitionRevision {
  revision: number;
  definition: WorkflowDefinition;
  reason: string;
  supersededAt: number;
  supersededBy: WorkflowRuntimeActor;
  changes: WorkflowRevisionChange[];
}

export type WorkflowRevisionFailureCode =
  | "loop_not_found"
  | "not_workflow"
  | "revision_conflict"
  | "run_conflict"
  | "terminal_workflow"
  | "workflow_paused"
  | "monitor_wait_active"
  /** @deprecated Retained for source compatibility; the lifetime cap was removed and this code is never emitted. */
  | "revision_limit_reached"
  | "actor_required"
  | "execution_missing"
  | "execution_unowned"
  | "lease_expired"
  | "lease_owned_elsewhere"
  | "invalid_patch"
  | "current_state_immutable"
  | "state_conflict"
  | "edge_conflict"
  | "dependency_not_preserved"
  | "graph_invalid"
  | "definition_too_large";

export interface WorkflowRevisionFailure {
  code: WorkflowRevisionFailureCode;
  message: string;
  expectedRevision?: number;
  currentRevision?: number;
  expectedState?: string;
  currentState?: string;
  expectedTransitionSeq?: number;
  currentTransitionSeq?: number;
  stateId?: string;
}

export interface WorkflowExecutionLease {
  ownerSessionId: string;
  ownerRuntimeId: string;
  acquiredAt: number;
  heartbeatAt: number;
  expiresAt: number;
  attempt: number;
}

export interface WorkflowExecutionRecord {
  id: string;
  stateId: string;
  transitionSeq: number;
  subject: string;
  description: string;
  status: "active" | "completed" | "cancelled";
  createdAt: number;
  updatedAt: number;
  settledAt?: number;
  evidence?: string;
  lease?: WorkflowExecutionLease;
}

export interface WorkflowAdmissionRecord {
  claimClass: "environmental" | "user_authority";
  provider: string;
  subject: string;
  fact: string;
  expected: string | number | boolean | null;
  observations: string[];
  decidedAt: number;
}

export interface WorkflowTransitionRecord {
  from: string;
  to: string;
  outcome: string;
  evidence?: string;
  admission?: WorkflowAdmissionRecord;
  at: number;
  sequence: number;
}

export interface WorkflowRunState {
  definition: WorkflowDefinition;
  definitionRevision: number;
  revisionHistory: WorkflowDefinitionRevision[];
  currentState: string;
  transitionSeq: number;
  stateEnteredAt: number;
  attemptsByState: Record<string, number>;
  stateFireCounts: Record<string, number>;
  activeExecution?: WorkflowExecutionRecord;
  executionHistory?: WorkflowExecutionRecord[];
  waitingMonitor?: WorkflowMonitorWait;
  lastTransition?: WorkflowTransitionRecord;
  /** Display/tree link to the parent task this workflow expands; never consulted for workflow lease or transition authority. */
  parentTaskId?: string;
}

export interface LoopJournal {
  state?: string;
  metrics?: string;
  updatedAt: number;
}

export interface LoopEntry {
  id: string;
  prompt: string;
  trigger: Trigger;
  status: LoopStatus;
  recurring: boolean;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  autoTask?: boolean;
  taskBacklog?: boolean;
  readOnly?: boolean;
  maxFires?: number;
  fireCount?: number;
  pause?: LoopPauseRecord;
  journal?: LoopJournal;
  dynamic?: DynamicLoopState;
  workflow?: WorkflowRunState;
  orchestration?: OrchestrationState;
  monitor?: MonitorWakeContext;
}

export type WorkflowMonitorSettlement =
  | { kind: "resumed"; entry: LoopEntry }
  | { kind: "expired"; entry: LoopEntry; disposition: LoopExpiryDisposition; reason: LoopExpiryReason }
  | { kind: "stale" };

export interface LoopStoreData {
  nextId: number;
  loops: LoopEntry[];
}

export interface MonitorEntry {
  id: string;
  command: string;
  description?: string;
  timeout: number;
  status: "running" | "completed" | "error" | "stopped";
  startedAt: number;
  completedAt?: number;
  exitCode?: number;
  signal?: string;
  stopReason?: "manual" | "timeout";
  outputLines: number;
  outputBuffer: string[];
  view?: import("./monitor/view.js").MonitorView;
  /** Display-only provenance added to local listings, never workflow evidence. */
  workflowLink?: Readonly<WorkflowMonitorWait & { workflowId: string }>;
  lastActivityAt?: number;
  lastOutputAt?: number;
  outputRatePerMinute?: number;
  progress?: MonitorProgress;
}

export interface MonitorOutcome {
  monitorId: string;
  status: MonitorEntry["status"];
  exitCode?: number;
  signal?: string;
  stopReason?: MonitorEntry["stopReason"];
  outputLines: number;
}

export interface MonitorProgress {
  current?: number;
  total?: number;
  message?: string;
  source: "jsonl" | "agent";
  updatedAt: number;
}

export interface MonitorProcess {
  entry: MonitorEntry;
  workflowLink?: MonitorEntry["workflowLink"];
  pid: number;
  proc: import("node:child_process").ChildProcess;
  abortController: AbortController;
  deadlineTimer?: ReturnType<typeof setTimeout>;
  exitGraceTimer?: ReturnType<typeof setTimeout>;
  waiters: Array<() => void>;
  completionCallbacks: Array<(monitor: MonitorEntry) => void>;
  terminalCallbacks: Array<(monitor: MonitorEntry) => void>;
  terminalReady: boolean;
  lastActivityAt: number;
  lastActivityMonotonic: number;
  lastOutputEventAt: number;
  lastProgressChangeAt: number;
  progressChangeTimer?: ReturnType<typeof setTimeout>;
  pendingOutputLines: number;
  latestOutputLine?: string;
  outputBuckets: Array<{ second: number; count: number }>;
  stdoutDecoder: import("node:string_decoder").StringDecoder;
  stderrDecoder: import("node:string_decoder").StringDecoder;
  stdoutRemainder: string;
  stderrRemainder: string;
}
