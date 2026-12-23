# Testing pi-loop

## Setup

```bash
git clone https://github.com/trvon/pi-loop.git
cd pi-loop
npm install
npm run hooks:install
```

Contributions use focused branches and signed, thematic commits. Open the first pull request against `master`. Dependent pull requests target their predecessor branch.

Run the local gate at every PR tip and the relevant checks at each intermediate commit. Push normally with hooks, and do not rewrite published stack history. Contributions are MIT licensed.

## Local gate

Run before opening or merging a code change:

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:package
npm audit --audit-level=moderate
git diff --check
```

Lint currently reports two established optional-chain warnings. New warnings are not accepted.

## Test layers

| Layer | Command | Purpose |
| --- | --- | --- |
| Unit/integration | `npm test` | Reducers, stores, runtimes, tools, session wiring |
| Coverage | `npm run test:coverage` | Enforced statement/branch/function/line thresholds |
| Property | `npm run test:property` | Generated state-machine invariants |
| Fuzz campaign | `npm run test:fuzz` | 10,000 generated cases |
| Package smoke | `npm run test:package` | Tarball contents and public imports |
| Live E2E | `npm run test:e2e` | Pi RPC/model conformance |
| Benchmarks | `npm run bench` | Fixed core workloads |
| CPU profile | `npm run profile:core` | V8 profile plus checksummed metadata |
| Startup profile | `npm run profile:startup` | Fresh-process CLI timing and separate CPU samples |
| Tool context | `npm run profile:tools` | Native SDK declarations, instructions, discovery and result sizes |
| Fuzz profile | `npm run profile:fuzz` | Allowlisted property-worker CPU capture and campaign evidence |

Unit tests use Vitest, fake timers for schedules, in-memory stores for pure behavior, temporary files for persistence/restart, and one shared Pi event-bus mock.

Vitest pins `PI_LOOP_CONTEXT=full`. Compact-profile tests opt in explicitly and do not inherit the caller's shell.

## Harness review campaigns

See [bounded review campaigns](./HARNESS_REVIEW_CAMPAIGNS.md) for the test-only
coverage/closure reference policy and traceable boundary inventory. Failed or
skipped mandatory discovery is incomplete, never a clean review. The inventory
checks references. The normal suite executes the underlying regressions.

## Native code mode

```bash
npx vitest run test/native-codemode.test.ts
```

The suite uses the pinned Pi SDK's session and native code-mode extension with a
scripted provider. It makes no remote model calls and reads no user credentials
or project context. Stores use memory. SDK files use isolated temporary directories.

Coverage includes:

- absent/inactive code mode;
- `on` and `only` request declarations;
- first-request native task availability;
- task claim/completion;
- zero-inline-budget guideline discovery;
- inactive-tool exclusion;
- nested validation and permission checks;
- text business rejections.

Fixture prompts fence automatic wake runs before provider requests, retain cancellation
counts, and wait for settlement. Each session emits shutdown and is disposed.

These tests establish SDK conformance, not model routing quality, provider cache
behavior, token savings, or compatibility with untested Pi versions. Tool exposure
remains `direct`. Discovery does not activate tools.

## Workflow coverage

The workflow suites prove:

- creation and embedded initial execution;
- lease claim, renewal, expiry, and foreign-owner rejection;
- atomic settlement and unowned destination activation;
- retry attempts, evidence, terminal behavior, and cadence limits;
- typed add/revise/redirect definition patches;
- immutable revision history and current-execution preservation;
- revision/revision and revision/transition CAS races;
- legacy normalization and malformed-history rejection;
- revision-aware LoopList and wake guidance;
- no workflow-owned TaskStore records.

Primary files:

```text
test/workflow-reducer.test.ts
test/loop-reducer.test.ts
test/store.test.ts
test/loop-tools.test.ts
test/workflow-task-integration.test.ts
test/injection.test.ts
test/property/workflow.property.test.ts
```

## Subagent orchestration coverage

The orchestration suites prove:

- finite-batch bounds;
- capacity reservation before spawn;
- reducer/store CAS immutability;
- lifecycle identity;
- early-start replay;
- bounded settlement before consume;
- retry/uncertainty policy;
- durable wake acknowledgement;
- session teardown;
- cancellation;
- scheduler exclusion;
- tool scope gating;
- compact presentation;
- extension wiring.

Primary files:

```text
test/orchestration-reducer.test.ts
test/orchestration-store.test.ts
test/orchestration-runtime.test.ts
test/orchestration-tools.test.ts
test/property/orchestration.property.test.ts
```

Deterministic integration tests own timeout ambiguity and exact lifecycle ordering because upstream lacks status/list and idempotent dispatch keys. The opt-in live scenario also validates the supported protocol-v2 spawn, settlement, consume, and active-cancellation path against a real provider.

## Task-backlog coverage

A backlog wake must call `TaskList`, inspect `TaskGet`, claim or resume one task, perform work, run observable validation, and settle the task in the same turn. Tests reject status-only progress, missing claims, reasoning-only validation, and deferral to a later wake.

Description-declared prerequisites are followed through `TaskGet`. TaskStore has no dependency-edge field.

## Live E2E

Live tests are opt-in and run in isolated temporary workspaces. Stateful workflow and backlog scenarios use project scope. Orchestration uses default file-backed session scope.

```bash
PI_LOOP_LIVE_MODEL="openai-codex/gpt-5.6-sol:minimal" npm run test:e2e
```

Workflow scenarios:

```bash
PI_LOOP_LIVE_SCENARIO=retry npm run test:e2e:workflow
PI_LOOP_LIVE_SCENARIO=phases npm run test:e2e:workflow
PI_LOOP_LIVE_SCENARIO=evolution npm run test:e2e:workflow
```

- `retry`: one embedded phase repeats once and completes.
- `phases`: at least three embedded phases advance with evidence.
- `evolution`: investigation calls `WorkflowRevise` with `add_state`, `redirect_transition`, and `revise_state`, then follows the revised path.

Every workflow scenario requires explicit phase claims, terminal completion, no standalone task/loop/monitor mutations, and an empty TaskStore.

Backlog scenario:

```bash
PI_LOOP_LIVE_MODEL="openai-codex/gpt-5.6-sol:minimal" npm run test:e2e:backlog
```

The backlog scenario requires this first-run sequence:

```text
TaskList → TaskGet → TaskClaim → write/edit → shell validation → TaskUpdate completed
```

Controller-routing scenarios:

```bash
PI_LOOP_LIVE_ROUTING_MODELS="openai-codex/gpt-5.6-sol:minimal,anthropic/claude-sonnet-4-6" \
npm run test:e2e:routing
```

The RPC harness exposes three creation tools. The native SDK comparison uses the
same six prompts across direct, `only`/3,000 and `only`/zero arms:

```bash
PI_LOOP_NATIVE_ROUTING_MODEL="provider/model" npm run test:e2e:routing:native
```

The native comparison is a separate opt-in. It keeps Pi credentials in memory and
runs 18 sessions. Without its model variable it reports `SKIP`, not a pass.

See [controller routing evaluation](./CONTROLLER_ROUTING_EVAL.md) for inventories,
observation boundaries, judgment rules and artifact paths.

### Interactive Pi trials

Requires the Pi CLI, Node and tmux on `PATH`.

```bash
export PI_LOOP_LIVE_MODEL=deepseek/deepseek-flash
npm run test:e2e:interactive -- --smoke
npm run test:e2e:interactive
```

Use an exact configured `provider/model` ID, without a thinking suffix. `--smoke` starts the fixture directly and checks rendering without asking a model. The live run uses Pi credentials and incurs provider charges. `--offline` disables startup network operations, not inference.

Each case opens a fresh Pi terminal in a private tmux server. The adapter loads the built extension. Built-in tools, MCP, extension discovery and project context are disabled. Only the worker case uses a file-backed session, under the temporary workspace. The adapter rejects unrelated mutations, substitutes fixed fixture arguments for executable inputs and passes task claim IDs to the native store. No generated shell text runs.

The default run covers the two dashboard cases with three tools. `--full` exposes all 21 pi-loop tools. `--compare` runs each case in both inventories, alternating which runs first. The execution boundaries stay the same. Pass case names to select a subset, for example `npm run test:e2e:interactive -- --compare task workflow`. `--compare --smoke` only checks dashboard rendering.

| Case | Restricted tools | Evidence |
| --- | ---: | --- |
| `declining`, `rising` | 3 | Create, inspect and conditionally stop a live producer |
| `task` | 4 | Read a seeded standalone task, claim, renew and complete with the returned ID |
| `workflow` | 2 | Claim an unowned embedded phase and transition to a completed, deleted workflow |
| `wake` | 2 | Release a child after initial settlement, observe a real completion wake, inspect output and return the receipt |
| `workers` | 2 | Dispatch two items, inspect the completed batch on a second input and verify both stored results |

`--contextual` replaces the restricted inventory with a test-only selection from the opening prompt. A single keyword family exposes that family's tools, plus `LoopList` for workflows. Unrecognized or mixed prompts and workflow waits or commands keep all 21 tools. The inventory stays fixed through follow-ups and wakes. This does not change Pi's production tools or test switching families mid-session.

The worker provider answers protocol-v2 RPC with scripted completions. Dispatch, persistence and inspection run in pi-loop. No subagent model runs. The dashboard cases use three real monitor tools.

The first prompt starts the producer. The harness opens `/loop monitor 1`, checks the chart and controls at 128×36 and 52×17, then closes the dashboard. The second prompt asks for one inspection and a conditional stop. The model receives actual tool output, not terminal pixels. The harness checks the tool sequence, dashboard status, producer PID and teardown. Both cases use the same prompts.

- `10 → 30 → 22`: stop monitor #1.
- `10 → 22 → 30`: reply `30` and leave it running until teardown.

For a six-pair comparison, save stdout from the runner after building. Keep one file per model and attempt. A failed case exits nonzero after the suite; retain those rows.

```bash
npm run build
node test/e2e/interactive-monitor.mjs --compare > trials.jsonl
node test/e2e/interactive-comparison.mjs trials.jsonl
```

For two contextual comparisons with the order reversed on the second run (24 sessions):

```bash
node test/e2e/interactive-monitor.mjs --compare --contextual > first.jsonl
node test/e2e/interactive-monitor.mjs --compare --contextual --reverse > reverse.jsonl
node test/e2e/interactive-comparison.mjs first.jsonl reverse.jsonl
```

Rows omit terminal captures, raw model text and claim IDs. The comparison rejects missing or duplicate pairs. Outcomes are ordered `[restricted, full]` or `[contextual, full]`. `direct` counts exact paths. `matched` also includes one initial task or workflow list (`matched-with-preflight`) or an extra read on the monitor-start wake (`matched-with-wake-inspection`). `recovered` records a rejected dashboard launch followed by a successful retry and correct decision. Recovery exits nonzero. Median time includes terminal startup and fixture waits, not teardown. Token totals are provider-reported; missing values are `null`.

### Prompt decisions

```bash
PI_LOOP_MONITOR_EVAL_MODEL=deepseek/deepseek-flash \
  npm run --silent test:e2e:prompts -- --followup --use-pi-provider > trials.jsonl
```

Use `openai-codex/gpt-5.6-sol` or `google/gemini-helium` for the same fixtures. Provider charges apply. `--use-pi-provider` opts into Pi credentials and its cached catalog. Otherwise the runner uses memory credentials and provider environment variables. No model variable means `SKIP`.

Choose one suite. Add `--compact` to evaluate compact tool context.

| Flag | Sessions | Decision measured |
| --- | ---: | --- |
| none | 9 | Monitor selection, trend binding, exit-only control |
| `--transfer` | 12 | Profiling, ingestion, deployment, workflow wait |
| `--surface` | 21 | One tool and argument contract per registered full-profile tool |
| `--wakes` | 7 | First choice after replaying runtime-generated notifications as prompts |
| `--followup` | 8 | Up to three assistant responses, with synthetic inspection results |
| `--journey` | 10 | Ordered proposals across 21 tools, including two chart-dependent decisions |

`--journey` supplies synthetic results for each accepted step. One initial list operation is allowed before scheduling, backlog creation, workflow creation or revision. Each trial stops at the first mismatch, batch or missing action. `matchedSteps` excludes that optional preflight. At most five assistant responses are needed.

The `trend` and `rising` trials use the same prompt. A literal view must render the requested series alone in the compact and expanded renderers. The model sees the compact chart only after `MonitorList`. A drop requires `MonitorStop` with the returned ID. A rising series requires a bare latest value and no tool call. This tests text rendering, not terminal layout or real process execution.

All execution is blocked. Follow-up trials continue only for fully recognized batches of up to three inspections. Unknown commands and mixed batches stop the trial. A match means a proposed call, not a completed operation. A chart candidate requires a recognized literal declaration that binds to two fixture samples. Inspect-first results are not failures by themselves.

Compare JSONL rows by scenario, attempt and prompt hash. Check observed model, contract hash and context before comparing latency or token counts. The summary on stderr uses nearest-rank median and p90. `npm run profile:monitor` measures parsing and chart layout without a provider.

Subagent orchestration scenario:

```bash
PI_LOOP_LIVE_MODEL="openai-codex/gpt-5.6-sol:minimal" \
PI_LOOP_LIVE_SUBAGENTS_EXTENSION="$HOME/.pi/agent/npm/node_modules/@tintinweb/pi-subagents/src/index.ts" \
npm run test:e2e:orchestration
```

The scenario runs in a temporary workspace with default file-backed session scope. It does two things:

1. It proves that two isolated workers settle with durable consumed evidence.
2. It creates and cancels an active worker.

The extension path defaults to the standard user package location when `PI_LOOP_LIVE_SUBAGENTS_EXTENSION` is omitted.

Protocol v2 provider (`@tintinweb/pi-subagents`) wire check, no model spend:

```bash
PI_LOOP_LIVE_V2=1 npm run test:e2e:orchestration:v2
```

Why it spends nothing: that provider runs workers inside the parent process with the parent's model, and this check's parent model is a scripted fixture. So workers answer from the same script and nothing is sent to a model provider.

The check does the following:

1. It checks provider detection and tool registration.
2. It follows a two-item batch with `maxTurns` through these stages:
   - spawn;
   - `subagents:started`;
   - `subagents:completed`;
   - usage evidence (including the tool-use count the delay signal needs);
   - provider-owned settlement.
3. It cancels a worker that is busy in a tool call. This step requires an accepted stop, a `stopped` failure event and a retained controller.

`PI_LOOP_LIVE_SUBAGENTS_EXTENSION` selects the entrypoint.

The model-driven `test:e2e:orchestration` scenario above remains the check of a real parent model using these tools.

RPC v1 provider (npm `pi-subagents`) check:

```bash
# Wire check, no model spend: the worker gets an empty agent directory and fails.
PI_LOOP_LIVE_V1=1 npm run test:e2e:orchestration:v1

# Success path: one worker makes real model requests with that directory's credentials.
PI_LOOP_LIVE_V1=1 PI_LOOP_LIVE_V1_AGENT_DIR="$HOME/.pi/agent" PI_LOOP_LIVE_MODEL="provider/model" \
npm run test:e2e:orchestration:v1
```

The parent session is scripted (no parent inference). It loads the real provider from `PI_LOOP_LIVE_SUBAGENTS_V1_EXTENSION` (default: the standard user package location).

The check verifies:

- provider detection and tool registration;
- `maxTurns` rejection;
- an unknown agent as a proved launch failure;
- one launch, followed through these stages:
  - run id;
  - `subagent:async-started`;
  - `subagent:async-complete`;
  - settlement.

With real credentials it also cancels an active worker and checks that:

- the provider accepted the stop request;
- the provider reported the run `stopped`;
- the controller was retained and not deleted.

The provider keeps a headless parent turn open while its workers run. For that reason the check cancels through pi-loop's own tool executor instead of a second parent turn.

The report is written to `.artifacts/live-orchestration-v1/report.json`.

Without `PI_LOOP_LIVE_MODEL` (or `PI_LOOP_LIVE_V1=1` for the RPC v1 check), live scripts exit with `SKIP`. Reports are bounded JSON under `.artifacts/` and do not record credentials. Claim IDs are redacted where applicable.

## Property and fuzz replay

The fixed-seed property suite covers cron boundaries, reducer determinism, workflow transition/revision immutability, orchestration CAS/bounds/uncertainty, attempt limits, and file-backed task replay.

Override campaign size:

```bash
FC_NUM_RUNS=50000 npm run test:property
```

Replay a minimized failure with both values printed by fast-check:

```bash
FC_SEED=24301 FC_PATH='0:0' npm run test:property
```

Keep the generalized property and add the minimized example to the nearest ordinary test before fixing production code.

## Benchmarks and profiles

```bash
npm run bench
npm run bench:baseline
npm run bench:compare
npm run profile:core
```

Core workloads live in `benchmarks/workloads.ts`. The `progressPanel` workload measures one side-panel frame (store reads, layout, framing) over four twelve-state workflows and 200 tasks.

`bench:baseline` writes `.artifacts/benchmarks/baseline.json`, and `bench:compare` reports throughput changes. Load `.cpuprofile` files in a V8-compatible viewer.

Compare only the same machine, Node version, architecture, timezone, and power state.

### Tool context

```bash
npm run profile:tools
npm run profile:tools -- --out .artifacts/profiles/tool-context --context full
npm run profile:tools -- --out .artifacts/profiles/tool-context-compact --context compact
npx vitest run test/native-codemode.test.ts test/tool-context-profile.test.ts test/compact-context.test.ts test/tool-context-registration.test.ts
```

What the matrix runs:

- The fixed matrix runs code mode absent, registered but inactive, and `on`/`only`
  with Pi's estimated-token inline budgets of 3,000 and zero.
- Each isolated SDK session sends an initial request, a repeated request, and
  read-only list calls.
- Active code-mode cases also request three controller declarations, a three-hit
  search, and callable tool names.

The provider is scripted. Native model helpers and external extensions are disabled.
No remote model or operator configuration is used.

`--context full|compact` selects pi-loop metadata explicitly and does not inherit the
operator environment. Compact discovery retrieves three original controller contracts
through `LoopHelp`. Full mode uses native declaration discovery. These outputs are not
byte-identical.

Each unique run directory contains `report.json` and six request capture files.
The report records:

- source hashes;
- SDK versions;
- registered/active/callable/declared tools;
- per-tool schema/description sizes;
- effective instructions;
- transcript sizes;
- discovery/result traffic.

How to read the counts:

- Counts use UTF-16 code units and UTF-8 bytes before synthetic workspace paths are
  replaced in saved captures.
- JSON metrics include serialization overhead.
- Instructions, declarations and transcript metrics overlap. Do not sum them.
- Capture-file checksums cover the saved, normalized files.

Limits: 12 requests per case, 2 MiB per original request, 16 MiB per artifact.
Exceeding a limit fails without truncation. Case failures retain an incomplete
report and completed-case artifacts. Temporary SDK workspaces are removed.

What the profile does and does not measure:

- This is the native SDK provider boundary, not a provider's HTTP payload.
- Token counts and cache reuse remain `null`. Fixture usage zeros are not measurements.
- Disabled cases have no discovery stage, so total traffic is not an equivalent-work
  savings comparison.
- Read-only profiling does not change exposure or activate tools.

Compact acceptance includes the extra help declaration and retained prompt section
in its direct-request budget. Default metadata, all 21 existing schemas, late native
tasks, inactive/external contract exclusions and native ownership checks have
separate controls. These are scripted conformance checks, not routing decisions.

One SDK 1.4.0 scripted run measured these initial transcript UTF-8 bytes:

| Code mode | Full metadata | Compact metadata |
| --- | ---: | ---: |
| Absent or inactive | 26,269 | 16,721 |
| `on`, either budget | 29,789 | 20,299 |
| `only`, 3,000 | 15,487 | 17,328 |
| `only`, zero | 4,010 | 5,076 |

Compact direct mode is 36.3% smaller. Compact with `only`/zero is 80.7% smaller
than full/direct, but adds 1,066 bytes over full/`only`/zero for retained guidance.
At 3,000 the compact inline catalog grows; native selection changes with metadata.
These are fixture measurements, not operator prompt sizes or provider tokens.

### Context budgets

```bash
npx vitest run test/tool-copy-budget.test.ts test/tool-context-profile.test.ts
```

`test/fixtures/tool-context-budget.json` fixes per-tool and aggregate UTF-8 ceilings
for descriptions, input-schema JSON, schema-description text and declaration JSON.
Per-tool ceilings add 10%, rounded up to 32 bytes. Aggregate ceilings round up to
100 bytes.

Review fixture changes explicitly. Tests never rebaseline themselves. The older
combined description/guideline character budget remains independent.

Schema-description text walks schema-bearing keywords, not enum/example/default
instance data or referenced documents. Fields overlap. Do not sum them or call them
tokens. Mutation controls check schema-only inflation and Unicode parameter copy.

### Startup

Keep the prior compiled `dist` tree for comparison. Both builds must resolve the same host dependencies.

```bash
npm run profile:startup -- --baseline /path/to/prior/dist/index.js --candidate dist/index.js --profiles
```

The default is 15 measured rounds after 3 warmups, serial fresh processes, alternating case order. Options:

- `--rounds` accepts 3 to 100.
- `--warmups` accepts 0 to 10.
- `--cli` selects a compiled Pi CLI.
- `--out` selects the artifact root (default `.artifacts/profiles/startup`).

Each run owns a unique directory.

`report.json` retains raw wall time, physical child status, CPU/RSS, versions, static graph hashes, paired medians and a seeded bootstrap interval. Owned wrappers require affirmative factory-return receipts.

CPU-profile children run separately, and their timings do not enter comparisons. Profiles are capped at 64 MiB before write.

Limits on what the results mean:

- Static graphs are not observed runtime-loading traces.
- CLI `--list-models` is not TUI first render or first-request latency.

Do not run timing comparisons alongside fuzz campaigns or gates.

### Fuzz workers

```bash
npm run profile:fuzz -- --suite monitor-runtime --runs 100 --seed 130363
npm run profile:fuzz -- --suite monitor-runtime --runs 100 --seed 130363 \
  --test fault-injected --path '0'
```

Suites: `monitor-runtime`, `monitor-inactivity`, `monitor-native`, `workflow-restart`.

Inputs and runs:

- Runs and seeds are positive safe integers.
- The runner caps cases at 1,000. Native cases retain their existing cap of 64.
- Replay requires an explicit seed and a pattern selecting exactly one property, with no control tests.
- Each invocation runs one serial Vitest child without a shell or retries.

Artifacts and caps:

- Artifacts default to `.artifacts/profiles/fuzz/<suite>-<unique>/`. `--out` changes the root.
- `--timeout-ms` defaults to and cannot exceed 600,000.
- Retained output is capped at 1 MiB per stream. Hashes also cover observed discarded bytes.
- Worker profiles are capped at 64 MiB before write.

What `summary.json` reports:

- It links raw campaign/reporter files and checksums.
- It distinguishes requested, capped, and observed counts.
- Unreported counters remain `null`.

Failed, interrupted, skipped, missing-profile and missing-source-identity runs do not pass. Primary assertion logs survive reporting failures.

What profiling covers:

- Profiling is opt-in through `PI_LOOP_FUZZ_PROFILE_DIR`, set by the runner. Normal tests do not start an inspector.
- Capture covers suite hooks in the actual property worker, not startup, the coordinator, or native descendants.
- Worker RSS is a process-lifetime high-water mark.

Native POSIX skips are not Windows passes. Timing and profiles do not certify correctness.

## Change evidence

Follow `AGENTS.md` for the testing contract:

- Bug: behavioral regression fails on unchanged code, nearby control passes, same regression passes after repair.
- Feature: acceptance expectations precede implementation. Test the affected surface and applicable boundaries.
- Invariant: independently test authority, ownership, rejection, lifecycle, bounds, and persistence properties that must remain unchanged.
- Model-facing guidance: validate examples and misuse deterministically. Report bounded live model/fixture/attempt evidence separately. A text match is not a model-behavior result.

Name the expectations and invariants in the PR body. Record exact red/green commands and limitations. Compilation, fixture, or provider failures do not establish a product defect. Skipped live checks do not pass.

## Change-specific minimums

- Reducer/store mutation: focused reducer + persistence/restart + property tests.
- Tool schema/copy: tool tests + `test/tool-copy-budget.test.ts`.
- Session/wake lifecycle: session, notification, scheduler, and index integration tests.
- Monitor behavior: manager, tool, onDone runtime, and package smoke tests.
- RPC contract: copy vendored files to pi-orca, bump `VENDOR_REV`, and run both repositories' RPC suites.
- Published surface: build, package smoke, and isolated tarball import.
