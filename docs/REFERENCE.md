# pi-loop reference

## Authority boundaries

pi-loop separates controller, standalone-task, worker-execution, and monitor authorities:

| Domain | Authority | Storage |
| --- | --- | --- |
| Loop controllers, workflow state, and orchestration intent, evidence, and local capacity | `LoopStore` | `.pi/loops/*.json` |
| Standalone native tasks | `TaskStore` or external `pi-tasks` | `.pi/tasks/*.json` or provider-owned |
| Orchestration worker execution and global concurrency | protocol-v2 `pi-subagents` | provider-owned |
| Running monitors | `MonitorManager` | process memory |

Workflow state work is embedded in `LoopStore` as `WorkflowExecutionRecord`. It never appears in TaskStore, `/tasks`, task RPC, `TaskClaim`, or `TaskUpdate`. Standalone tasks never control workflow transitions. Finite orchestration intent, dispatch reservations, local capacity, and evidence are embedded in LoopStore. They never discover or project tasks or workflow executions. `pi-subagents` owns worker execution and its global queue.

Notification buffers and monitor process handles are memory-only. Orchestration wake intent survives buffer clearing/restart until valid acknowledgement, unless cancelled or retired by expiry. Delivery remains at-least-once across a crash. Persisted controllers recover when Pi resumes, and they do not execute while Pi is absent.

## Runtime map

- `src/index.ts`: extension registration and top-level wiring
- `src/types.ts`: loop, workflow, orchestration, and monitor contracts
- `src/store.ts`: loop/workflow/orchestration persistence and atomic mutations
- `src/task-store.ts`: standalone native task persistence
- `src/*-reducer.ts`: pure state transitions
- `src/runtime/`: session, notification, backlog, task-provider, orchestration, and monitor-completion wiring
- `src/tools/`: model-facing tool registrations
- `src/rpc/`: vendored cross-extension RPC contract
- `src/ui/`: status widget and tool rendering

File-backed stores use PID locks, unique temporary snapshots, fsync, atomic snapshot rename, and previous-snapshot recovery.

Lock publication never replaces a destination:

- An initialized PID/UUID owner file is hard-linked into directory scaffolding, and a writer enters only when its claim is the sole directory entry.
- Scaffolding alone grants no authority.
- Contenders withdraw only their own claims.
- Recovery reclaims individually dead owner claims, while live or unknown entries remain fences.
- Legacy file/directory owners stay supported.

This protocol requires local-filesystem hard links and coherent directory enumeration. Arbitrary network filesystems are not guaranteed. Corrupt state fails visibly when no valid snapshot exists.

## Scope

`PI_LOOP_SCOPE` selects storage ownership:

- `memory`: process-local and discarded;
- `session` (default): isolated by Pi session ID;
- `project`: shared in the working directory.

Project scope shares durable state but does not yet elect one scheduler owner across concurrent Pi runtimes. Workflow execution leases prevent duplicate phase work. They are separate from the planned project scheduler fence.

Subagent orchestration rejects memory, project, disabled, and custom-path stores. It supports only default file-backed session scope. See [runtime continuity](./RUNTIME_CONTINUITY.md) for the retention/delivery matrix and safe recovery.

## Opt-in SQLite storage

```bash
PI_LOOP_STORAGE=sqlite pi
```

JSON remains the default backend when `PI_LOOP_STORAGE` is unset. Setting `PI_LOOP_STORAGE=sqlite` switches file-backed `LoopStore` and native `TaskStore` persistence to `node:sqlite` (`DatabaseSync`, WAL mode, `PRAGMA synchronous = FULL`, `PRAGMA busy_timeout = 5000`, `0o600` POSIX file mode). Memory scope remains fileless.

- **Separate databases:** `LoopStore` writes to `<dir>/loops.sqlite` and native `TaskStore` writes to `<dir>/tasks.sqlite`, keyed by `scope_key` (`session:<id>`, `project`, or `default`). They never share a database or transaction.
- **One-way JSON import:** On first open of a scope with an existing `.json` (or `.json.prev`) file, SQLite imports it once inside `BEGIN IMMEDIATE` and records the import in `legacy_imports`. The original `.json` file is left untouched. Unsetting `PI_LOOP_STORAGE` returns to JSON, but changes written while on SQLite do not sync back to `.json`.
- **Untrusted-directory hardening:** Opens with `defensive: true`, `PRAGMA trusted_schema = OFF`, `PRAGMA quick_check(1)`, symlink/URI rejection, and a strict `sqlite_master` table/index allowlist (triggers, views, and virtual tables fail closed with `StoreCorruptionError`).
- **Workflow monitor terminal receipts:** On SQLite, settling a workflow-attached monitor wait writes one bounded, immutable receipt (`workflow_monitor_receipts`, capped at 256/scope) in the same transaction that clears `waitingMonitor`. Receipts record only workflow/state/execution/monitor identity and terminal outcome (`status`, `exitCode`, `signal`, `stopReason`, `observedAt`) — never commands, output, or credentials. Supported read-only lookups are exported from `@trevonistrevon/pi-loop/api` (`readWorkflowMonitorReceipt(storePath, query)` for exact-identity lookup and `listWorkflowMonitorReceipts(storePath, filter?)` for scope-scoped listing, using `resolveLoopStorePath(...)`); they open SQLite strictly read-only without creating or mutating files. Receipts are removed on workflow deletion, terminal completion, stale-event expiry, `deleteFileIfEmpty()`, or explicit `clearWorkflowMonitorReceipts()`.
- **Node runtime note:** `node:sqlite` emits an `ExperimentalWarning` on Node 22/24; pi-loop does not patch `process.emitWarning`.

## Compact context

```bash
PI_LOOP_CONTEXT=compact pi
```

The extension reads `PI_LOOP_CONTEXT` at load time. Only `compact` opts in.
Unset or other values keep full metadata. Restart or reload after changing it.
Storage scope, validation constraints, execution, permissions and existing tool
activation/exposure stay unchanged. External `pi-tasks` metadata is not rewritten.

Compact mode removes parameter-schema descriptions and replaces verbose tool
copy with short summaries. One stable prompt section retains controller choice,
ownership, progress and pause rules. `LoopHelp({})` lists available original
contracts. `LoopHelp({tool:"WorkflowCreate"})` returns the original description,
parameter schema and guidelines. Lookup filters inactive and non-owned tools.
It never executes, registers or activates the requested tool. Keep `LoopHelp`
active for contract lookup.

Native Pi code mode is optional. On Pi 1.4.0, add these settings to a configuration
you choose (pi-loop does not write settings or enable code mode):

```json
{
  "defaultTools": ["+codemode"],
  "codemode": { "mode": "only", "inlineBudget": 0 }
}
```

Merge the settings with your existing tool selection. Native `only` affects the
whole tool loadout, not just pi-loop. It retains callability while omitting direct
declarations. The compact controller guide survives a zero inline budget. Scripts
retrieve contracts through `tools.LoopHelp({tool:"WorkflowCreate"})`.

The tradeoff is deferred documentation: lookup adds tool results and possibly model
round trips. The retained guide also adds bytes compared with unmodified native
`only`/zero. Scripted byte and validation tests do not establish routing quality,
provider-token savings, latency or cache reuse. See [testing](./TESTING.md#tool-context)
and [routing evaluation](./CONTROLLER_ROUTING_EVAL.md#native-discovery-comparison).

## Loop model

`LoopEntry.status` is `active` or `paused`. New pauses persist optional provenance as `pause:{kind,at,reason?}`. Kinds distinguish `administrative`, `controller_limit`, `semantic_terminal`, and `orchestration_settlement`. Older paused snapshots may remain unattributed. Resume clears the record.

Triggers are:

- cron: `{type:"cron", schedule}`
- event: `{type:"event", source, filter?}`
- hybrid: `{type:"hybrid", cron, event, debounceMs}`
- dynamic: `{type:"dynamic"}`

`LoopCreate` creates ordinary controllers. Which controller to use:

- Use dynamic loops for one evolving goal without named phase/outcome routing.
- Use workflows for ordered phases, conditional outcomes, rework, or durable handoff.
- Use standalone tasks for independently completable backlog items.

Fire limits bound repeated execution. Free-text `/loop <goal>` controllers have no implicit fire-count cap. Finite budgets require an explicit `LoopCreate maxFires`.

`LoopUpdate` is only for dynamic controllers that are neither workflow nor orchestration owned and must persist `continue` after empty or unchanged iterations while work remains. `LoopDelete` pauses or removes ordinary/workflow controllers. It cancellation-fences orchestration before stopping its workers.

New loops expire after seven days by default. `PI_LOOP_EXPIRES_IN` changes that default, and each creation tool accepts an `expiresIn` override. Durations are positive integer `s`, `m`, `h`, or `d` values and may exceed seven days. `LoopList` exposes the immutable ISO `expiresAt` boundary. Expiry and stale event/hybrid retirement during session recovery emit `loops:expired` plus a hidden notification with `deleted` or `paused` disposition.

Workflow presentation derives one of these activities from authoritative workflow fields:

- `claimed` (live lease, not observed execution)
- `waiting` (monitor attached)
- `paused`
- `idle`
- `stopped` (ephemeral)

It also reports activity duration, wall-clock age, and state age. None of this is persisted as duplicate UI state.

Wake delivery is idle-driven. A due timer or event mutates loop state, emits `loop:fire`, buffers a generation-tagged notification, and sends a hidden Pi message when delivery is safe. Stale extension contexts are probed before fire mutation.

Immediately before a buffered workflow wake is sent, the runtime re-reads `LoopStore`. It requires the controller status, state, transition sequence, and execution ID to match the queued snapshot. Compatible definition revisions refresh the message from current state. Deleted, transitioned, paused, or reissued work is dropped, even within the same session generation.

Retirement follows the same generation-fenced notification path after the store mutation. It emits a typed `loops:expired` payload whose reason distinguishes `expires_at` from `resume_event_stale`. Pending fire and retirement notifications are memory-only. They are not a durable event ledger across process death. One-shot monitor wake loops (`monitor:done` / `monitor:timeout`) persist a bounded `monitor` context (monitor id, command, optional description) so a stale retirement notice names the monitored command after the process-local monitor is gone.

## Subagent orchestration model

`OrchestrationCreate` persists an explicit finite batch of independent work directly in one dynamic `LoopEntry`. Before writing state, it requires the default file-backed session scope and a compatible subagent provider: `@tintinweb/pi-subagents` (protocol v2) or the npm `pi-subagents` package (RPC v1).

`OrchestrationCreate` and `OrchestrationGet` are registered only once one of the providers answers the probe (at activation, at `session_start`, or when it broadcasts `subagents:ready`). Without a provider the model is not offered these tools, and persisted batches remain visible through `LoopList` and cancellable through `LoopDelete`.

Worker access goes through the `SubagentProvider` interface in `src/runtime/subagent-provider.ts`, which has two adapters. Both are probed together, and protocol v2 is preferred when both answer. The first selection is kept for the runtime's lifetime because persisted dispatches carry that provider's worker ids. Only the selected provider's lifecycle events are heard.

| | `@tintinweb/pi-subagents` (protocol v2) | npm `pi-subagents` (RPC v1) |
|---|---|---|
| Default agent type | `general-purpose` | `delegate` (its generic agent; pass `agentType: "worker"` for its single-writer implementer) |
| `maxTurns` | forwarded | not offered in the tool schema and rejected at creation: the provider has no turn limit, only its own run timeout |
| Worker id | agent id | run id of one detached async run per work item |
| Launch reply timeout | 5 s | 60 s (the reply waits for the detached runner's startup) |
| Tool-use count on completion | yes | no: no delay signal, no free congestion re-sends, no gentle admission cut |
| Provider queue | queues beyond its own pool | none: a launch starts or fails; `Active async run capacity exhausted` is classified as congestion |
| `stopped` / interrupted (`paused`) run | uncertain | uncertain |
| Consume | supported | unsupported; results stay provider-owned |

Under RPC v1 the window is limited only by errors, timeouts and its ceiling. A launch that provider refuses for good (`invalid_params`, or an `Unknown agent` error) is counted as the item's failure: it spends the attempt, never shrinks the window, and never seeds a later batch. Any other proved launch failure remains an admission rejection. Its completion event is delivered at least once and may repeat for a run that pauses and later stops. A repeat for an already settled dispatch is ignored. It does not discover TaskStore records, execute workflow phases, or use the generic scheduler.

The parent `agent_end`, existing 30-second heartbeat, session recovery, and direct `subagents:started|completed|failed` events drive reconciliation. Before each spawn, LoopStore records a generated dispatch ID and consumes local capacity. Spawn forces background execution, disables inherited extension tools, and leaves global queue/concurrency authority with `pi-subagents`. `spawning`, `queued`, and `running` all count against the local limit.

### ACK-clocked pacing

`pacing: "aimd"` is the default for new batches. It replaces fixed local capacity with a persisted window modelled on TCP Reno. `concurrency` and the eight-worker fixed-pacing limit do not apply.

The window starts at `min(3, batch size)` dispatches in flight (the fixed-pacing default, so a small batch starts no slower than fixed; cf. RFC 6928), unless this session already ran one. `OrchestrationCreate` seeds a new aimd batch from the most recent settled aimd batch in the session's LoopStore (not `active`, no running work) with the same `model`, updated within 30 minutes and with at least one signal. The seeded start depends on whether that batch saw a loss:

- After a loss, the new batch starts at `max(ssthresh, floor(cwnd))` with `ssthresh` there (additive growth).
- Without a loss, it starts at `max(3, floor(cwnd))` with slow start kept.

The seed is clamped to the new batch's ceiling, and the create result names the batch it learned from.

Nothing is shared across sessions and is bounded by feedback and a ceiling: the batch size (at most 32 items) when every item declares `verify`, otherwise `min(8, batch size)`, because an unverified non-empty answer counts as an ACK.

Beyond pi-subagents' own background pool, workers queue in the provider. That queue time may not appear in worker duration, so the delay signal can be blind to it. Without per-dispatch output-token usage and a tool-use count there is no delay signal at all, and only errors and timeouts limit growth.

Default resolution happens once, in `OrchestrationCreate`:

1. An explicit `pacing` wins.
2. Otherwise an explicit `concurrency` means `fixed`.
3. Otherwise `PI_LOOP_PACING` decides (default `aimd`, invalid values fail activation).

The resolved pacing is stored with the batch. A persisted batch without a window is `fixed`, so batches created before the default changed keep fixed pacing after upgrade. `fixed` pacing persists no window.

Work items may declare `verify`, a command run through `sh` in the session cwd after the worker reports completion (same authority as `MonitorCreate`; five-minute timeout; bounded output tail). Workers are told the check in their prompt.

On completion the dispatch becomes `verifying`. The worker's result and usage are persisted, and the dispatch keeps holding window capacity until the verifier exits. Exit 0 is the ACK. The verdict follows the shell's exit status even if a background child keeps output open.

A declared verifier that fails, is killed, or cannot start makes the item fail and retry within `maxAttempts`. The retry prompt includes the failing exit status and output tail. A final verification failure always wakes the parent, because the provider has already reported the worker as successful.

Cancellation, expiry, and shutdown abort in-flight verifiers. After shutdown or owner adoption, a `verifying` dispatch is re-verified rather than marked uncertain. Cancelling it records the completed worker without a verdict.

Each settlement is classified before it reaches the window:

| Signal | Evidence | Window |
|---|---|---|
| ACK | verifier passed; without a verifier, a non-empty completion | slow start below `ssthresh`, then about `1/cwnd` per ACK |
| retry ACK | success on attempt > 1 | counted, never grows (Karn) |
| task loss | verifier failed, empty result, other worker errors | counted, unchanged |
| congestion | overload errors (429, 503, rate limit, connection reset), spawn failure, or two consecutive first-attempt completions above twice the observed per-output-token floor for work with a similar tool-use count | once per window (work dispatched before the last cut cannot cut again): keep 0.7 of the window for an admission rejection (a spawn failure, or an overload from a worker that ran no tools and streamed no output: nothing was lost), halve otherwise |
| timeout | timeout errors | collapse to one; `ssthresh` halves once per window (RFC 5681) |

Two kinds of failure are re-sent without spending one of the item's `maxAttempts`, under both pacing modes:

- A failed worker whose error is classified as congestion (overload errors above; delay congestion only ever arises on completions) and that reported zero tool uses.
- A proved spawn failure whose error text names congestion (a reset or refused connection, not pi-subagents' own validation errors).

A spawn reply that cannot be recorded makes the dispatch `uncertain`, never a spawn failure, because the worker may be running.

The item records the re-send in `congestionRetries`, and `attemptCount - congestionRetries` is charged. Each item may be re-sent this way at most 3 times, and the batch at most once per work item in total. Beyond that, congestion losses are charged like any failure.

A worker that ran tools, or whose tool count is unknown, may have changed the workspace, so its congestion loss is charged. Timeouts are always charged: a worker past its own deadline may be the task's fault.

Re-sends are dispatched like any pending item, inside the window. Pi's own provider retry and backoff have already run before a worker reports overload. A re-send that succeeds is a first-attempt ACK: only charged retries are ambiguous under Karn's rule.

Downgrade note: a batch that used a free re-send has `attemptCount > maxAttempts`. Releases of pi-loop before this change reject such a batch when loading the session LoopStore, so delete such batches before downgrading.

Uncertain dispatches do not change the window: they already block all dispatch. Signals come only from lifecycle and verifier evidence, never from the parent model, so identical event sequences produce identical capacity. Error classification is pattern-based on provider error text and can misclassify.

Worker duration includes the task's own tool time, so a sample is compared only with the floor of its own tool-use class (none, 1-4, 5-16, more). The second consecutive slow sample of a class cuts the window. Slow runs are tracked per class: work of another class neither extends nor clears one. A run that continues after its cut does not cut again and does not grow the window. A later cut needs a fast sample of that class first, then two more slow ones. The signal remains a heuristic: tool calls of very different cost within one class still look alike.

`npm run sim:ack-window` compares both modes in a synthetic model, including scenarios where aimd is slower than a well-chosen fixed value. `benchmarks/live-pacing.mjs` runs the comparison against a real model server.

Lifecycle callbacks CAS loop revision, owner runtime/generation, work ID, dispatch ID, attempt, and agent ID. Normal terminal evidence is bounded and persisted with `provider_owned` completion status. pi-loop does not call `subagents:rpc:consume`, so the provider retains its native completion surface.

Protocol-v2 stop replies and `stopped`/`aborted` lifecycle statuses acknowledge cancellation, not quiescence. They become non-retryable, non-consumable `uncertain` dispatches before stop RPCs run. A late spawn reply may attach its exact cleanup identity without restoring execution.

Proved failures retry only within `maxAttempts`. A spawn timeout is ambiguous without upstream status/list or idempotent dispatch keys, so it becomes `uncertain` and is never retried automatically.

Completion bursts refill capacity without a pi-loop parent wake. When every terminal dispatch is provider-owned, pi-loop pauses the controller and acknowledges its aggregate wake internally so only the provider's native completion path runs. Uncertain dispatches and failures without a provider-owned terminal result retain the durable hidden wake until `pi.sendMessage` succeeds, unless cancelled or retired by expiry. A crash before acknowledgement may duplicate that delivery. Completed/attention controllers pause for `OrchestrationGet` inspection and explicit deletion.

Presentation labels controller status as `active`, `needs attention`, `complete`, or `cancelled` while preserving reducer vocabulary in persisted state. Progress separates local `reserved` capacity from pending work and last-reported dispatch observations (`starting`, `queued`, `reported running`). None proves current worker liveness. An active controller shows the reservation count against its current capacity as `N/W in flight` (the aimd window, or the fixed concurrency). A controller that is no longer dispatching shows `N reserved`.

"Swarm" is the user-facing keyword for this surface. The tool description and its prompt guidelines:

- route a swarm, fan-out, or parallel subagents over a finite list of independent items here
- send one delegation, a chain whose steps need earlier results, or foreground work to the provider's own tool
- forbid sending the same items through both
- say that `WorkflowCreate` owns ordered phases and rework while a phase's state may run its swarm here, and name `TaskCreate` for an unrequested backlog
- explain `verify`

A batch created while its session holds a live claim on exactly one active workflow records that workflow, execution and state as its `phase`, and the create result names it. With no claim, an expired claim, a paused workflow, or more than one claim, the batch is unlinked. The link groups the batch under that phase in progress views and has no effect on dispatch, workflow admission, or transitions.

A listing row for a work item ends with the evidence held for it: `verify ok` or `verify failed (exit N)`, the reported duration, and the reported token total. A field is omitted when nothing was reported. The progress panel lists up to five work items under each orchestration.

When an aimd batch is larger than its unverified ceiling, the create result says the window is capped and that declaring `verify` on every item lifts it. When a fixed batch of several items is held to one worker, the create result says it is serial and that omitting `concurrency` lifts that.

The status line and progress panel count an orchestration only while it is `active` or `needs attention`. A `complete` or `cancelled` batch leaves both at once and stays stored for `OrchestrationGet`, `LoopList` and `/loop` until deleted or expired. Provider-native `SubagentWorkflow` UI and execution remain a separate provider-owned surface.

Session shutdown/switch invalidates lifecycle callbacks, persists unresolved work as uncertain, and best-effort requests cancellation before store rebinding.

Any unresolved dispatch history prevents controller deletion under the Store lock. Cancelled batches stay paused and inspectable. Late completion events do not clear this safety latch. Protocol v2 provides no safe automatic clearance or deletion route.

Legacy `stopped`/`interrupted` records normalize to non-consumable uncertainty. Previously launched retries or consumed evidence cannot be undone, and missing historical stop provenance cannot be reconstructed.

A new runtime cannot adopt an unexpired foreign owner lease. After expiry it marks active dispatches uncertain rather than risking duplicates.

Project scope, dynamic work addition, dependency graphs, cross-session election, and exact-once dispatch are not implemented.

## Workflow model

`WorkflowDefinition.version` is 1. Every state in a newly created definition must be reachable from `initialState`. Reachable cycles are valid, and terminal reachability remains a separate policy. A state contains:

- `prompt`
- optional embedded `task:{subject,description}`
- optional `on:{outcome:targetState}`
- optional `maxAttempts` (required when an outcome targets the same state)
- optional state-local cron `loop`
- optional terminal status `completed` or `paused`

A run persists current state, transition sequence, attempts, state fire counts, active execution, execution history, monitor wait, last transition, definition revision, and immutable definition history.

### Ownership

The initial task execution is leased to the creating runtime. Every destination execution, including self-loop retries, starts unowned. `WorkflowClaim` claims unowned work, renews the same owner, or takes over an expired lease. Live foreign ownership fails closed.

`WorkflowTransition` validates the current lease, declared available outcome, attempt limit, active execution, pause authority, and definition revision. Ordinary active transitions proceed directly. Pauses and limits change that:

- Administrative and unattributed pauses require explicit resume.
- A controller-wide limit permits only a terminal transition.
- A state-local cadence limit permits an evidenced transition out of the exhausted state and resumes that destination atomically.
- Self-transitions never bypass a pause.

A transition into a `paused` terminal state also requires `claim:{class,provider,subject,fact,expected}`. A trusted provider observes the fact outside the LoopStore lock. Admission rejects missing, unavailable, stale, expired, conflicting, contradicted, or cross-context observations without writing. The built-in `monitor` provider exposes only `status`, `exitCode`, and `stopReason`. Monitor output is never evidence.

Admission confirms the exact fact, not whether workflow policy should treat that fact as a blocker. The declared edge remains the workflow author's policy. No user-authority provider is built in, and machine providers cannot grant `user_authority`, so those claims fail closed. After confirmation, the existing state/revision/execution CAS protects the locked transition.

No pending claim or general evidence ledger is persisted. A confirmed transition stores only a bounded admission receipt on `lastTransition` (claim class/provider/subject/fact/expected value, provider versions, and decision time). After restart, callers inspect current state and explicitly resubmit, and stale context is rejected.

One locked transition write settles source work, records evidence and the receipt, advances state, and creates the destination execution. A missing or exhausted route is handled through `WorkflowRevise`, not a fabricated transition. Completed terminals delete the controller. Paused terminals preserve it with `semantic_terminal` pause provenance and represent a declared blocker, not a progress notification.

### Adaptive revision

`WorkflowRevise` accepts exact `expectedRevision`, `expectedState`, and `expectedTransitionSeq` plus a reason and 1 to 64 typed changes:

- `add_state`
- `revise_state` for non-current state content
- `reissue_state` for explicit replacement of current instructions
- `add_transition`
- `redirect_transition` with `expectedTo`

Graph revision is additive: no remove, rename, or full-definition replacement. Added states must be reachable and rejoin prior or terminal work. Redirected routes must retain a path to their prior target. `revise_state` still rejects the current state. Callers must choose `reissue_state` explicitly rather than mutating instructions beneath an execution.

Acceptance appends the prior definition, reason, actor, timestamp, and patch to immutable history, then increments `definitionRevision`. Ordinary revisions preserve the current execution, lease, counters, and scheduler state.

`reissue_state` is the bounded exception: it targets only the current nonterminal state. Its effect depends on the controller's status:

- On an active controller it cancels any old execution into `executionHistory`, creates a fresh execution ID under the still-valid owner lease, resets state-entry/fire timing, and keeps transition sequence and attempt count unchanged. It then re-arms the active trigger and queues a fresh idle wake after persistence.
- Through an administrative pause it performs the same replacement atomically but leaves the controller paused with no trigger or wake, so `/loop` resume delivers only the fresh instruction.
- `controller_limit` and other non-administrative pauses reject reissue.
- Semantic terminals reject revision entirely.

Reissuing taskless work may create an unowned task execution that must be claimed. Reissued `maxAttempts` may equal but never undercut the current attempt. State-local fire limits apply to the reset fire count. The revision and fresh execution ID fence stale transition attempts.

Revision never creates standalone workflow tasks. Maximum definition size is 65,536 UTF-8 bytes. There is no lifetime revision-count cap.

Every accepted revision retains its full prior definition and patch, and history is never silently pruned. This is application-managed local history, not tamper-evident storage or a complete transition ledger. Completion and explicit deletion remove the controller and its authoritative history. Expiry pauses workflows and retains it. Snapshot size and mutation/reload costs grow with retained history. Removing the count cap does not remove definition-size, change-list, CAS, lease, expiry, or execution-budget checks.

The public `revision_limit_reached` failure-code literal is retained for TypeScript source compatibility but is deprecated and no longer emitted.

Revision and transition race through the same LoopStore lock. Revision-first makes a stale transition fail its definition CAS. Transition-first makes a stale revision fail state/sequence CAS.


### Verified outcomes

A state may declare `verify: { <outcome>: { command, onFail? } }`. `WorkflowTransition` for a verified outcome runs `command` through `sh` in the session cwd (same authority as `MonitorCreate`) before the LoopStore mutation. It then applies the transition with the same state/sequence/revision/execution CAS as blocker admission.

Results:

- Exit 0 records an `environmental` admission (`provider: "verify"`, `fact: "exit_code"`, `expected: 0`).
- On failure without `onFail`, the transition is rejected and state is preserved.
- On failure with `onFail`, the harness takes that outcome, subject to its target's `maxAttempts`, with the exit status and output tail as evidence.

The tool result shows the verdict and output tail either way. A verifier that cannot start counts as a failure. A context change during the check leaves the transition unresolved.

Constraints:

- Verified outcomes must be declared in `on`.
- Verified outcomes cannot target a paused terminal (use blocker admission).
- `onFail` must be a different declared outcome that is not itself verified.

`revise_state` does not change `verify`. `add_state` may declare it.

## Standalone tasks

Native task statuses are `pending`, `in_progress`, `completed`, and `closed`. `TaskClaim` starts or resumes unfinished work and returns a renewable bearer claim ID. `TaskHeartbeat` renews it. Subject/description edits, terminal updates, and deletion of live claimed work require that ID. Missing, wrong, or expired bearers reject before mutation. Expired claims may be taken over.

In `/tasks`, the operator may release a claim only after its lease has expired (confirmation required). The task can then be completed, closed, deleted, or returned to `pending`. A live claim is never overridden and still requires its token.

Standalone tasks are independently completable backlog items. Related work that advances one evolving goal through ordered phases, conditional outcomes, rework, or durable handoff belongs in a workflow instead. Task prerequisites are description conventions, not first-class graph fields. Backlog workers use `TaskGet` to follow them, and unfinished handoffs persist material progress and next action through `TaskUpdate`.

pi-loop probes external `pi-tasks` through protocol-v2 RPC. When unavailable, the native provider and tools are registered. `autoTask` creates one standalone task per ordinary loop fire. `taskBacklog` adopts existing unfinished tasks and must use a recurring `tasks:created` trigger.

## Graph convergence warnings

Workflow summaries and `/loop` inspection show up to three warning witnesses, with an explicit omitted count. `diagnoseWorkflowGraph(run)` from `@trevonistrevon/pi-loop/api` returns full structured witnesses for closed nonterminal components, nonterminal dead ends, and a current-state terminal route cut off by already-exhausted destinations. It reuses outcome availability rules and does not mutate or reject workflows.

These are warning-only structural and point-in-time checks, not a liveness proof or a prerequisite engine. A reachable exit is not mandatory, and an intentional ongoing cycle may still be valid. Diagnostics do not simulate future attempt increments, leases, evidence admission, fire/expiry limits, or future revisions. Revise only when finite completion is intended, preserving the existing revision/transition authority checks.

## Monitors

`MonitorCreate` spawns a detached process group, buffers bounded output, emits rate-limited progress, and records terminal status in memory. Its `timeout` is a renewable inactivity threshold. Stdout/stderr bytes, JSONL progress, and `MonitorUpdate` renew the deadline. Total runtime alone never stops an active monitor. `MonitorStop` sends TERM then KILL fallback.

`onDone` creates a one-shot completion wake. Without `onDone` or `workflowId`, a one-shot failure alert wakes the agent if the monitor exits nonzero, is killed by a signal, fails to spawn, or times out (a clean exit or manual stop retires it quietly). `workflowId` pauses a workflow state's cadence until terminal monitor outcome.

A terminating signal is recorded as `signal`. If the shell exits but a background grandchild keeps its stdio open, the monitor settles after a 2s grace instead of waiting for `close`.

Monitor events:

- `monitor:started`
- `monitor:output`
- `monitor:finished`
- `monitor:done`
- `monitor:error`

Monitor recovery across Pi process death is not implemented.

## Mutation guarantees

- Store mutations hold one file lock and persist one reducer snapshot.
- Rejected dynamic, workflow, and orchestration CAS operations are state-preserving.
- Rejected workflow transitions, execution claims, and revisions do not persist load-time normalization or rotate recovery snapshots.
- Workflow writes never span LoopStore and TaskStore.
- Server-held workflow leases expose no bearer token.
- Standalone task claims intentionally use bearer IDs because task RPC crosses extension boundaries.
- Session generation, owner leases, and stale-context checks prevent delayed callbacks from mutating replacement state.

## Cross-extension RPC

`src/rpc/` is canonical here and vendored verbatim into pi-orca. Any edit requires copying both files and bumping `VENDOR_REV` in both repositories.

RPC uses request/reply events with `requestId` and `<channel>:reply:<requestId>` envelopes. `PROTOCOL_VERSION` gates capability. The native task RPC server registers at extension initialization and disables itself when an external provider is active.

External consumers import only `@trevonistrevon/pi-loop/api`. Deep `src/` imports are unsupported.

## Limits and recovery gaps

- 25 loops, not counting completed or cancelled orchestrations retained for inspection
- 100 retained completed or cancelled orchestrations
- 25 running monitors
- 32 orchestration work items, 8 local workers, and 3 attempts per item
- 8,192 result characters and 2,048 error characters per orchestration dispatch
- seven-day default loop lifetime (explicit configuration may be longer)
- five-minute default interval for self-paced mode
- no lifetime workflow revision-count cap (retained history has growing storage and processing costs)
- 65,536 bytes per workflow definition

Daemon execution, an ordinary durable wake outbox, project scheduler fencing, and recoverable monitor execution are not implemented. Scope any future project from concrete unmet workloads and explicit approval, not persistence alone. Current recovery is resume-time reconciliation, not unattended continuity or exactly-once delivery.

## Security boundary

Report vulnerabilities through GitHub private vulnerability reporting, never a public issue containing exploit details or secrets. CI and releases audit all dependencies. Do not use `npm audit fix --force`. Update Pi and Pi TUI pins together and validate the resulting API contract.
