<p align="center">
<h1 align="center">@trevonistrevon/pi-loop</h1>
<h6 align="center">Durable agent loops, workflows, tasks, subagent orchestration, and background monitoring for Pi.</h6>
</p>

pi-loop adds loops to Pi: prompts that wake the agent again on a schedule, on an event, or at its own pace toward a goal. It also provides workflows (one goal with ordered phases), tasks, subagent orchestration (a finite batch of independent subagent work, also called a "swarm"), and monitors (background commands that wake the agent when they succeed, fail, or become inactive).

## Install

```bash
pi install npm:@trevonistrevon/pi-loop
```

To test the opt-in SQLite storage backend (including atomic workflow monitor terminal receipts), launch Pi with:

```bash
PI_LOOP_STORAGE=sqlite pi
```

JSON remains the default when `PI_LOOP_STORAGE` is unset. Existing `.json` stores import one-way on first open without deleting the originals. See [docs/REFERENCE.md](./docs/REFERENCE.md#opt-in-sqlite-storage) for details.

pi-loop runs only while Pi is active. Persisted controller intent is not an always-on worker. Ordinary pending wakes and monitor handles/output are memory-only. See the [runtime continuity matrix](./docs/RUNTIME_CONTINUITY.md) before relying on restart or unattended operation.

## Quick start

Create scheduled, event-driven, or self-paced loops:

```text
/loop 5m check the deploy
/loop event tasks:created process the backlog
/loop finish the release
```

Or use the tools directly:

```text
LoopCreate trigger="5m" prompt="Check if the build passed" maxFires=12
LoopCreate trigger="tool_execution_start" prompt="Log the tool" triggerType="event" recurring=true
LoopCreate trigger="tasks:created" prompt="Process unfinished tasks" triggerType="event" recurring=true taskBacklog=true maxFires=25
LoopList
LoopDelete id="1"
```

`/loop event tasks:created ...` is treated as an explicit task-backlog worker: it adopts existing unfinished tasks, coalesces task-creation bursts, and re-wakes after each agent turn until the backlog drains. Tool callers opt into the same behavior with `taskBacklog=true`.

Worker wakes are action-first: `TaskList`, claim/resume, concrete same-turn work, validation, then evidence. A worker wake is not a state report or a promise to start on a later wake.

Run work in the background and wake the agent when it succeeds, fails, or becomes inactive:

```text
MonitorCreate command="python train.py" onDone="Analyze results and report best loss"
MonitorList
MonitorStop monitorId="1"
```

Open `/loop monitor [id]` to inspect a running or recently finished command. Press `c` to pin a snapshot, `Tab` to compare another run, `j`/`k` to scroll, and `q` to close. The comparison shows retained means for charts and latest values for `value` components with the same key, type and unit.

Flush one JSON object per line. Numeric `metrics` produce charts automatically. Send a `view` first to select series, labels and units:

```jsonl
{"view":{"title":"Training","components":[{"type":"line","bind":"loss"},{"type":"bar","bind":"speed","unit":"tok/s"}]}}
{"metrics":{"loss":0.92,"speed":810}}
{"metrics":{"loss":0.81,"speed":842}}
```

A new view resets history. `{"view":{"components":[]}}` disables charts until the next view. Use `line`, `bar`, `value` or `progress` (positive `total`). The panel shows two components; the dashboard shows up to eight. Charts retain 512 samples in arrival order and show column peaks when compressed. History is process-local. See `examples/monitor-trial.mjs` in the repository for opt-in recording and replay.

Run a finite batch of independent subagent work after the parent becomes idle:

```text
OrchestrationCreate goal="Review release readiness" work='[{"prompt":"Inspect API compatibility","agentType":"Explore"},{"prompt":"Review rollout risks","agentType":"Plan"}]'
OrchestrationGet id="1"
```

## What it provides

- Cron, event, hybrid, dynamic goal, and opt-in workflow loops
- Idle-safe agent re-wakes with dynamic-loop restart/session-switch recovery
- Observable loop expiry with a seven-day default, configurable through `PI_LOOP_EXPIRES_IN` or per-creation `expiresIn`
- Background command monitoring with buffered output, `onDone` wakes, and renewable inactivity alerts
- Optional `pi-tasks` integration and a native task fallback
- Session-scoped, bounded async subagent orchestration ("swarms") through either `@tintinweb/pi-subagents` (protocol v2) or the unscoped npm `pi-subagents` package (RPC v1). The orchestration tools are registered only when one of them answers
- Session-isolated persistence and a compact TUI status line

> **Research note:** These features are designed to benefit my research. The loop may drive this tool toward unexpected design choices, so treat those choices as experimental and review them before relying on them.

## Commands and tools

| Surface | Purpose |
|---|---|
| `/loop` | Create or manage scheduled, event, and dynamic goal loops |
| `/tasks` | Manage native fallback tasks when `pi-tasks` is absent |
| `LoopCreate`, `LoopList`, `LoopUpdate`, `LoopDelete` | Create and control ordinary loops |
| `WorkflowCreate`, `WorkflowClaim`, `WorkflowRevise`, `WorkflowTransition` | Create, claim, revise, and advance workflows; paused terminals require trusted blocker admission |
| `OrchestrationCreate`, `OrchestrationGet` | Run and inspect a durable finite batch of independent async subagent work; distinct from provider-native `SubagentWorkflow`; cancel with `LoopDelete` |
| `MonitorCreate`, `MonitorList`, `MonitorStop` | Run and inspect background commands |
| `TaskCreate`, `TaskList`, `TaskClaim`, `TaskHeartbeat`, `TaskUpdate`, `TaskDelete` | Native fallback task management |

Choose one owner:

- workflows for one goal with ordered phases/outcomes/rework/handoff
- standalone tasks for independently completable backlog items
- dynamic loops for a self-paced goal without phase routing

Persist unfinished task/loop progress or workflow plan changes in that owner, then continue while work remains actionable.

See the [usage guide](./docs/USAGE_GUIDE.md) for operator workflows and the [reference](./docs/REFERENCE.md) for authority, persistence, mutation, RPC, and recovery boundaries.

## Low-context mode

```bash
PI_LOOP_CONTEXT=compact pi
```

Compact mode shortens tool metadata and keeps the controller/ownership guidance.
`LoopHelp` retrieves the original contracts without executing or activating tools.
Default behavior is unchanged. See [compact context](./docs/REFERENCE.md#compact-context)
for native code-mode settings and measurement limits.

## Development

```bash
npm run typecheck
npm run lint
npm test
npm run build
# Opt-in real Pi/LLM workflow conformance
PI_LOOP_LIVE_MODEL="<provider/model[:thinking]>" npm run test:e2e:workflow
```

See [testing](./docs/TESTING.md) for local, property, package, benchmark, and live E2E gates. Contributors and agents must also follow [AGENTS.md](./AGENTS.md).

## License

MIT. See [LICENSE](./LICENSE).
