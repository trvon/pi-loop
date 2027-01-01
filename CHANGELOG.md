# Changelog

## Unreleased

### Bug Fixes

* **tasks:** register the native task tools at `session_start` instead of six seconds after startup. A prompt sent inside that window used to go out with the pre-registration tool set, and the next request carried four more tools plus their prompt guidelines, so the request prefix changed once per session and every provider-side prompt cache missed (a full ~22k-token re-prefill on llama-server). The timer stays as a backstop and an external `pi-tasks` that answered the startup ping still wins.

## 0.8.10 (2027-01-01)

<!-- Release notes generated using configuration in .github/release.yml at master -->

## What's Changed
### Other changes
* Generate release notes from merged PRs and thank contributors by @trvon in https://github.com/trvon/pi-loop/pull/268
* chore(deps): resolve minimatch, nonrecursive-glob-match, and ws security advisories by @trvon in https://github.com/trvon/pi-loop/pull/278


**Full Changelog**: https://github.com/trvon/pi-loop/compare/pi-loop-v0.8.9...pi-loop-v0.8.10

## [0.8.9](https://github.com/trvon/pi-loop/compare/pi-loop-v0.8.8...pi-loop-v0.8.9) (2026-12-23)

### Features

* Live charts now appear alongside task and workflow progress. Open `/loop monitor` and press `c` to pin a baseline, then `Tab` to compare runs. [#263](https://github.com/trvon/pi-loop/pull/263)
* When pi-loop retires a stale monitor wake, the notice now names the command it was watching. [#262](https://github.com/trvon/pi-loop/pull/262)

### Bug fixes

* When closing a parent task, agents now get a reminder to resolve any attached workflows. [#260](https://github.com/trvon/pi-loop/pull/260)

### Thanks

A special shout-out to [@DuanZGit](https://github.com/DuanZGit) for making monitor notices clearer in their first contribution to pi-loop. Welcome!

Thanks to everyone who used pi-loop, reported a bug, or contributed this year. Wishing you all a wonderful holiday season and a happy New Year!

## [0.8.8](https://github.com/trvon/pi-loop/compare/pi-loop-v0.8.7...pi-loop-v0.8.8) (2026-12-17)


### Features

* tighten task-workflow UX across progress panel, status bar, /tasks, and completion ([f98b185](https://github.com/trvon/pi-loop/commit/f98b185891e28d42198ee51368d7c31b7fa950b1))
* tighten task-workflow UX across progress panel, status bar, /tasks, and completion ([c768365](https://github.com/trvon/pi-loop/commit/c768365699cb17fb2c8a3b6f93d65910d3d6443c))


### Bug Fixes

* clarify WorkflowCreate does not auto-spawn agents ([04dcb21](https://github.com/trvon/pi-loop/commit/04dcb21ed23d4b149d37941409b78068cd15b966))

## [0.8.7](https://github.com/trvon/pi-loop/compare/pi-loop-v0.8.6...pi-loop-v0.8.7) (2026-12-16)


### Features

* link workflows under parent tasks as a tree and recognize pi-recurse job events ([d58b8ab](https://github.com/trvon/pi-loop/commit/d58b8ab7d1a6c8e9cbdfc410574cb9d9bcae6e4a))
* link workflows under parent tasks as a tree and recognize pi-recurse job events ([adfad8f](https://github.com/trvon/pi-loop/commit/adfad8fdb05befff20374b149151ae60791cc216))

## [0.8.6](https://github.com/trvon/pi-loop/compare/pi-loop-v0.8.5...pi-loop-v0.8.6) (2026-12-13)


### Features

* **sqlite:** export read-only receipt lookup API and bound open scale ([352c367](https://github.com/trvon/pi-loop/commit/352c3679b01b0cc10f0a83f4a5f4f8162bf2f250))


### Bug Fixes

* **sqlite:** address Copilot review on scope cleanup, WAL sidecars, and read-only quick_check ([cb398f2](https://github.com/trvon/pi-loop/commit/cb398f2abf93b95e555970fcff93cb82f00e1d30))
* **workflow:** stop cadenced self-loop busy-spins and tighten cadence/monitor guidance ([2405c8b](https://github.com/trvon/pi-loop/commit/2405c8b88978012c3b5a462100b5abd26d23e2cb))

## [0.8.5](https://github.com/trvon/pi-loop/compare/pi-loop-v0.8.4...pi-loop-v0.8.5) (2026-12-13)


### Features

* **store:** add SQLite storage backend behind PI_LOOP_STORAGE=sqlite ([5cc18eb](https://github.com/trvon/pi-loop/commit/5cc18eb9cc7ed84690ba87753ccece1bcd0454a6))
* **workflow:** persist atomic monitor terminal receipts on SQLite ([#243](https://github.com/trvon/pi-loop/issues/243)) ([d301f01](https://github.com/trvon/pi-loop/commit/d301f013edfbb9f1496084f4b3ef5be8a6da96c8))


### Bug Fixes

* **sqlite:** harden transactional reads, legacy import tracking, and peer cache invalidation ([0086832](https://github.com/trvon/pi-loop/commit/008683240a736435b9d6083930dea7c60bcdbbfa))
* **store:** address Copilot review findings across stack ([#244](https://github.com/trvon/pi-loop/issues/244)-[#246](https://github.com/trvon/pi-loop/issues/246)) ([917db57](https://github.com/trvon/pi-loop/commit/917db577ca376bdc31a93abe3eb47148b6d956b8))
* **store:** close backend handle when constructor initial load throws ([d688b01](https://github.com/trvon/pi-loop/commit/d688b01a3f9efa4c8b1f13886c3d48b552c508a9))
* **store:** close backend on failed initial load and cover SQLite hooks ([fba2e86](https://github.com/trvon/pi-loop/commit/fba2e86e1d80b6d0e0022cb40cb4c5fb8c8b780c))
* **store:** harden transaction rollback, lifecycle disposal, and scope path handling ([2c0bae7](https://github.com/trvon/pi-loop/commit/2c0bae7775149b2989bcc0207a602cb28bfb8b98))
* **workflow:** harden monitor receipt cleanup and finite observation validation ([a786841](https://github.com/trvon/pi-loop/commit/a78684196cd61db908ab10becade7dd43b32a73d))


### Performance Improvements

* **sqlite:** cache prepared statements, diff-write rows, and skip redundant DDL ([5de4711](https://github.com/trvon/pi-loop/commit/5de471148e175174fe1c94b49fbea10588720148))
* **sqlite:** cache prepared statements, diff-write rows, and skip redundant DDL (4/4) ([60eed3f](https://github.com/trvon/pi-loop/commit/60eed3fe45ca71405f32b9e38af94fc61374d3ed))

## [0.8.4](https://github.com/trvon/pi-loop/compare/pi-loop-v0.8.3...pi-loop-v0.8.4) (2026-12-07)


### Features

* **loop-update:** allow state/metrics journaling on scheduled cron and hybrid loops ([5b855ca](https://github.com/trvon/pi-loop/commit/5b855ca13fad0372b3423ec1ff4efa9e36da9e52))
* **safety:** add per-session turn and cache-token circuit breaker ([05f4d8b](https://github.com/trvon/pi-loop/commit/05f4d8ba49b290c0b31770192e233c577796fe2e))


### Bug Fixes

* **cron:** preserve local setMinutes DST fall-back behavior and full-horizon no-result oracle ([963ab3c](https://github.com/trvon/pi-loop/commit/963ab3c9141599def9409502a596cd21ee5b1cf1))
* **idle:** enforce minimum idle cooldown and exponential backoff on no-op wakes ([7b28e51](https://github.com/trvon/pi-loop/commit/7b28e51953682ee88626070e7b1f911c80d1ce82))
* **loop-tools:** normalize interval prefixes and reject unknown implicit event triggers ([ac63d67](https://github.com/trvon/pi-loop/commit/ac63d67958c4154250712f9594b2740db23d1dcc))
* **loop:** harden trigger parsing, idle cooldown/backoff, scheduled journaling, and session circuit breaker ([08b9ef0](https://github.com/trvon/pi-loop/commit/08b9ef0bc0ab9f4102015ec870fa33ea2620ed36))


### Performance Improvements

* **cron:** pre-parse cron fields and jump non-matching calendar units ([c376a73](https://github.com/trvon/pi-loop/commit/c376a73c8d2b54ae3c0157dbb1143e65a2ea33b1))
* land cron, orchestration, and reducer optimizations ([#235](https://github.com/trvon/pi-loop/issues/235)-[#237](https://github.com/trvon/pi-loop/issues/237)) on master ([9e44127](https://github.com/trvon/pi-loop/commit/9e441274bb34ca06514476aa1e755e1c63944cca))
* **orchestration:** single-pass counts, lazy cloning, and structural sharing ([f716fc9](https://github.com/trvon/pi-loop/commit/f716fc94ea7a20128b61b9f614f733fcb42df0f8))
* **reducers:** defer cloning on rejected loop/prune paths and skip redundant revision/workflow work ([1015777](https://github.com/trvon/pi-loop/commit/10157775e2abd3d515c4bc823f935b23fda98960))
* **reducers:** defer cloning on rejected loop/prune paths and skip redundant revision/workflow work ([f271e39](https://github.com/trvon/pi-loop/commit/f271e39720f933480879888d1999345760a1cc84))

## [0.8.3](https://github.com/trvon/pi-loop/compare/pi-loop-v0.8.2...pi-loop-v0.8.3) (2026-12-04)


### Bug Fixes

* **monitor,property:** cancel retention prune timers on shutdown and tighten property coverage ([301ed88](https://github.com/trvon/pi-loop/commit/301ed88c691c8bdac2a5359cd1f8a8fe56dd9f72))

## [0.8.2](https://github.com/trvon/pi-loop/compare/pi-loop-v0.8.1...pi-loop-v0.8.2) (2026-11-20)


### Features

* **orchestration:** let a work item carry a display label ([f55bae8](https://github.com/trvon/pi-loop/commit/f55bae81a2ccb5237b2172871fa56c6065981619))
* **orchestration:** offer maxTurns only where it works, and name a serial batch ([3ab7163](https://github.com/trvon/pi-loop/commit/3ab71632d749580c02bf1b1b0fd43c05626988f8))
* **orchestration:** record the workflow phase a swarm was started from ([1f68d4d](https://github.com/trvon/pi-loop/commit/1f68d4d9446f6115b7c607b6bd8d1a68f9ada4f7))
* **orchestration:** tell the model a workflow phase may run its swarm here ([72e4df3](https://github.com/trvon/pi-loop/commit/72e4df3d6c9bab16037b1796f277ca3d7ac5cb0d))
* **ui:** list each work item under its orchestration in the progress panel ([64c21fa](https://github.com/trvon/pi-loop/commit/64c21fae211470ebfdb0f49773e92df5eaede121))
* **ui:** show a workflow's swarms under the phases that started them ([6c9405c](https://github.com/trvon/pi-loop/commit/6c9405cadb5f3b453cd6eb832ad2b4985c8a1cd0))


### Bug Fixes

* **store:** stop finished orchestrations from using up the loop limit ([d275cc9](https://github.com/trvon/pi-loop/commit/d275cc99f429496d47747ecdfa30257822f20400))
* **ui:** drop finished orchestrations from the status line and panel ([8ce2642](https://github.com/trvon/pi-loop/commit/8ce26420aa0c888a5a1a2ed97b4f95ea0fc7da8a))

## [0.8.1](https://github.com/trvon/pi-loop/compare/pi-loop-v0.8.0...pi-loop-v0.8.1) (2026-11-19)


### Features

* **orchestration:** drive the npm pi-subagents package through its RPC v1 ([160feee](https://github.com/trvon/pi-loop/commit/160feee4481b301dd8b131139e959fb767e3b777))
* **orchestration:** register tools only when a compatible provider answers ([1b0d747](https://github.com/trvon/pi-loop/commit/1b0d747cb57dc43afcea09eda94c4a0e4f610fcd))
* **orchestration:** say when a swarm belongs here and when it does not ([384f0e9](https://github.com/trvon/pi-loop/commit/384f0e9eed7f81eb139e13acd98d4ef9df4ce140))
* **orchestration:** show in-flight work against capacity and route swarms here ([5f5b623](https://github.com/trvon/pi-loop/commit/5f5b623a349ae341ff41bd18743a60707fb01c8e))


### Bug Fixes

* **orchestration:** a launch refused for good is the item's failure, not congestion ([c498322](https://github.com/trvon/pi-loop/commit/c498322eaf50a3ad904abb8e44294e488c609679))
* **orchestration:** compare delay samples only with similar work, and cut once per slow run ([abc4f44](https://github.com/trvon/pi-loop/commit/abc4f4428b7a2db4718e23fda8ea43c3ba4cc940))
* **orchestration:** compare delay samples only with similar work, and cut once per slow run ([bec271b](https://github.com/trvon/pi-loop/commit/bec271b89fdd9a49e1306f0d5a5bda4a8bb64ab5))
* **orchestration:** default to the delegate agent under pi-subagents RPC v1 ([8a473bf](https://github.com/trvon/pi-loop/commit/8a473bf6a3e899929f0714a62d25ad582733a82a))
* **orchestration:** hold dispatch until a provider is selected ([5c714d6](https://github.com/trvon/pi-loop/commit/5c714d663c30fda1ffe4432f251e94b5e52e276a))
* **orchestration:** honour the stopped flag and hear only the selected provider ([6c5cb30](https://github.com/trvon/pi-loop/commit/6c5cb30fc7ecc4ec99f974e9f0820c250b1310ae))
* **orchestration:** track slow runs per tool-use class and report each once ([0cee9de](https://github.com/trvon/pi-loop/commit/0cee9def5b37eadff2cba13bbf32639f266ce071))
* **test:** cap the workflow reissue property so the fuzz campaign can finish ([eced036](https://github.com/trvon/pi-loop/commit/eced0362caf69d98512ba663044590a123847f7d))
* **test:** read npm 12 pack reports in the package smoke test ([9b2fbc7](https://github.com/trvon/pi-loop/commit/9b2fbc7597d81c7361c58806a90b871813dcba2c))
* **ui:** label fixed pacing and show ssthresh after a loss ([a945ed4](https://github.com/trvon/pi-loop/commit/a945ed4f4ed5d28822ac49f4c32f2e491326a492))
* **ui:** show pacing limits on LoopList orchestration rows ([6be79b0](https://github.com/trvon/pi-loop/commit/6be79b07d6813e7c616bfc0540652b29b5eff8e4))

## [0.8.0](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.21...pi-loop-v0.8.0) (2026-11-14)


### ⚠ BREAKING CHANGES

* **orchestration:** cap unverified aimd growth at eight workers
* **orchestration:** batches that set neither pacing nor concurrency now use the aimd window (3 to batch size, up to 32 workers) instead of 3 fixed workers. Set PI_LOOP_PACING=fixed or pass concurrency to keep the previous behaviour.

### Features

* **orchestration:** cap unverified aimd growth at eight workers ([cd60623](https://github.com/trvon/pi-loop/commit/cd606235547a8f03919dfc8762ae15f04fad1709))
* **orchestration:** cut the window gently on admission rejections ([961a22e](https://github.com/trvon/pi-loop/commit/961a22e0888be5cb3aa0d574a346f04187550a24))
* **orchestration:** gentle cut on admission rejections and session-learned initial window ([189dd22](https://github.com/trvon/pi-loop/commit/189dd223fc9dc2ab05135a385418288141eec333))
* **orchestration:** pace batches with aimd by default ([293ce43](https://github.com/trvon/pi-loop/commit/293ce43cad441bd88803206f566f2136d4438caf))
* **orchestration:** re-send congestion losses without spending attempts ([a8ede04](https://github.com/trvon/pi-loop/commit/a8ede043c9cb2563a95ab594738ad0342467aaf8))
* **orchestration:** start aimd batches from the session's learned window ([4e34b67](https://github.com/trvon/pi-loop/commit/4e34b678f1ccd8449284f47384c7df54650c57c9))


### Bug Fixes

* **orchestration:** describe the configured default pacing in the schema ([bd48cca](https://github.com/trvon/pi-loop/commit/bd48ccaeb78dc661332a0bbc7ae12d2d7c601f0a))
* **orchestration:** learn only from settled batches; keep the seed out of the size limit ([dfdae48](https://github.com/trvon/pi-loop/commit/dfdae483103cf2388203a09cd59ff55986bae890))
* **orchestration:** mark a spawn reply that cannot be recorded uncertain ([415f073](https://github.com/trvon/pi-loop/commit/415f0735bd0ef7228327147d849e4012951c8143))
* **orchestration:** re-send only congestion spawn failures; ACK a successful re-send ([d8a5867](https://github.com/trvon/pi-loop/commit/d8a586730f4b77001b4d587671ffa660519a461c))
* **orchestration:** report the stored aimd window at creation ([b10dadb](https://github.com/trvon/pi-loop/commit/b10dadb4f61c40f6adcafec662c4ceb0541c4f65))
* **ui:** show charged attempts and congestion re-sends separately ([a12cdde](https://github.com/trvon/pi-loop/commit/a12cdde29a721caa4111121236a26197951cc0e8))

## [0.7.21](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.20...pi-loop-v0.7.21) (2026-11-13)


### Features

* **orchestration:** add opt-in ACK-clocked AIMD pacing ([ba15cd8](https://github.com/trvon/pi-loop/commit/ba15cd8d84b61b0e1f7a1eec576c3d62498d54b3))
* **orchestration:** bound aimd only by feedback and batch size ([dbfe8d7](https://github.com/trvon/pi-loop/commit/dbfe8d7ffb504810cf5d9e3a5549144c586a8ff6))
* **orchestration:** classify losses Reno-style before they reach the window ([a1224d0](https://github.com/trvon/pi-loop/commit/a1224d075365f76bdb1d299eb30be7b7ccf4f471))
* **orchestration:** verify work items before acknowledging them ([887238a](https://github.com/trvon/pi-loop/commit/887238a92b0dda7373e9e3eeb4347075871fa4d0))
* **ui:** show running monitors in the progress panel ([518d42a](https://github.com/trvon/pi-loop/commit/518d42ae62bd8cb06c9e3e46740fec116f1ce622))
* **ui:** show running monitors in the progress panel ([6109732](https://github.com/trvon/pi-loop/commit/6109732c937665999d40e6442afc0e5dd3b95a04))
* **workflow:** admit verified outcomes only after their check passes ([f814c7f](https://github.com/trvon/pi-loop/commit/f814c7f1d5ada02cd0a93bf8dabc247c83499cad))


### Bug Fixes

* **orchestration:** address review findings on verified aimd pacing ([4795c83](https://github.com/trvon/pi-loop/commit/4795c83864d98faa3874bf9f4c0f3973f4807731))
* **orchestration:** ignore concurrency bounds under aimd pacing ([81f0424](https://github.com/trvon/pi-loop/commit/81f0424769720140753dc477dbc1d3d12c19e7e9))
* **ui:** flag silent monitors from start and at five minutes ([dcb50c7](https://github.com/trvon/pi-loop/commit/dcb50c7dc7747523ccf317b2d218c70af84bf045))
* **workflow:** enforce exit 0, abort checks on teardown, and report terminal verdicts ([db55a53](https://github.com/trvon/pi-loop/commit/db55a53fe6dc650e09ddd564d737c365043e59a3))

## [0.7.20](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.19...pi-loop-v0.7.20) (2026-11-12)


### Features

* **ui:** add a vertical progress panel for in-progress work ([4771a09](https://github.com/trvon/pi-loop/commit/4771a09827667f7cdcb5f718b055abfdba6f60dd))
* **ui:** compact two-line tool cards with a state-trail preview ([31c59f1](https://github.com/trvon/pi-loop/commit/31c59f1bbfd7af9dd9de67f8328f8aa287a0eaf6))
* **ui:** compact two-line tool cards with a state-trail preview ([7a022a9](https://github.com/trvon/pi-loop/commit/7a022a9b07e307533e3f50a03fa7557a3d598775))
* **ui:** keep lease and outcomes inside the visible workflow card ([8e4146f](https://github.com/trvon/pi-loop/commit/8e4146f5b9b3056e7c0dbb94320712a6559f0021))


### Bug Fixes

* **tasks:** let the operator recover tasks with an expired claim ([e8bbf61](https://github.com/trvon/pi-loop/commit/e8bbf615ec0b51ce0bf5ed200a405a6e52f07812))
* **tasks:** re-evaluate the claim after the operator chooses an action ([fa000a7](https://github.com/trvon/pi-loop/commit/fa000a7b05f24cad7d6ef1e13d50b4ccdfe9274e))
* **ui:** always show the current state and its attempt in the panel trail ([08fb76e](https://github.com/trvon/pi-loop/commit/08fb76e3081b6b011a5186f4ab5616b546ae2c57))
* **ui:** bracket a dangling current state in the card preview ([d211d49](https://github.com/trvon/pi-loop/commit/d211d49eb7502e22260d41015459bf4767f2fb1c))
* **ui:** carry workflow durations into the next unit ([e0e3fc9](https://github.com/trvon/pi-loop/commit/e0e3fc985a765974bfbf4fbcb2c0d03375d186b3))
* **ui:** reject card previews longer than the one-line contract ([29bf753](https://github.com/trvon/pi-loop/commit/29bf75303d1668b7df498739f661392853565dc4))
* **ui:** reject malformed card previews whole and keep long goals below actionable rows ([de0180e](https://github.com/trvon/pi-loop/commit/de0180ebd1fd93a41798936d5235084b4c802b72))
* **ui:** repaint the panel when native tasks load and when task leases expire ([8a97c32](https://github.com/trvon/pi-loop/commit/8a97c324d700e438c0d8038bd5a8550d04505632))


### Performance Improvements

* **ui:** skip repainting unchanged status text ([e27ea99](https://github.com/trvon/pi-loop/commit/e27ea9929119ac892ec1e70aa74ad7512b4866c9))

## [0.7.19](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.18...pi-loop-v0.7.19) (2026-10-31)


### Features

* add opt-in compact tool context and native profiling ([0aa43a0](https://github.com/trvon/pi-loop/commit/0aa43a0893e35d2a405128cf9313fc801173fa65))
* **context:** add opt-in compact tool metadata ([9d0b256](https://github.com/trvon/pi-loop/commit/9d0b256d37318416eb6a3e6ab9e1f22ea7e1c3d4))


### Bug Fixes

* **deps:** override undici to 8.12.3 to clear audit advisories ([425a393](https://github.com/trvon/pi-loop/commit/425a393e3acd140e5a1836ba1d9ab1612f2eabda))
* **profiling:** normalize Windows workspace spellings ([c0c3734](https://github.com/trvon/pi-loop/commit/c0c37341d6c3382caf084fab1d8986612d977cf0))

## [0.7.18](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.17...pi-loop-v0.7.18) (2026-10-14)


### Bug Fixes

* **monitor:** fence workflow attachment races ([1b7b343](https://github.com/trvon/pi-loop/commit/1b7b3433253b011a11420ff6acd966a09d894f03))
* **profiling:** use portable preload URLs ([fa9179f](https://github.com/trvon/pi-loop/commit/fa9179f642667f63b2788907917b4914900c479e))


### Performance Improvements

* bundle startup and profile fuzz workers ([fc241b4](https://github.com/trvon/pi-loop/commit/fc241b4860ec5797b78057f323ab120a1b6610e3))
* reduce startup module graph and profile fuzz workers ([fdbdf90](https://github.com/trvon/pi-loop/commit/fdbdf903fdc7385de16291e8ad949529ff99e2c6))

## [0.7.17](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.16...pi-loop-v0.7.17) (2026-10-06)


### Features

* add read-only lifecycle inspection ([53da7be](https://github.com/trvon/pi-loop/commit/53da7be5620775d51db40cc65d3997ee12de3df6))
* expose read-only lifecycle inspection ([67c4d4e](https://github.com/trvon/pi-loop/commit/67c4d4e7944dd3d08b74fa00dc5cd265613426b2))


### Bug Fixes

* fence workflow activations and denied fire settlement ([76472e4](https://github.com/trvon/pi-loop/commit/76472e4522eb7f00c0b241a0900152c86b1514ed))
* **loops:** compare activation and expiry identities ([5edd360](https://github.com/trvon/pi-loop/commit/5edd3603d9e75990063899c17655281ad4ba65e0))
* **loops:** preserve triggers after denied fires ([bc45ae3](https://github.com/trvon/pi-loop/commit/bc45ae3fded0438665ebf10d8fb1f34baf27199f))
* **runtime:** settle accepted fires without stale wakes ([2070e6e](https://github.com/trvon/pi-loop/commit/2070e6eff8379c587a53c78f95fd76efdfe46118))
* **scheduler:** retain owned activation deadlines ([aca5081](https://github.com/trvon/pi-loop/commit/aca508192a2990afdb6d31d3140f84854ffd2365))
* **triggers:** fence listener and debounce ownership ([edc4f66](https://github.com/trvon/pi-loop/commit/edc4f6616d39665ec18c98fa08c5cc1f1fb736dc))
* **workflows:** fence transition continuation effects ([41e2c3c](https://github.com/trvon/pi-loop/commit/41e2c3c41057a173619a62f5f69b9517bb1010d9))
* **workflows:** preserve snapshots on rejected commands ([564d71a](https://github.com/trvon/pi-loop/commit/564d71a6a791acf6c5fa9ecee2acd3822e0cd240))
* **workflows:** reject superseded activation snapshots ([545a5f8](https://github.com/trvon/pi-loop/commit/545a5f8eaf1bf04a1374ffc34f127aae6ddc235b))

## [0.7.16](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.15...pi-loop-v0.7.16) (2026-10-05)


### Bug Fixes

* **tasks:** unref the pi-tasks detection timer so pi -p can exit ([0ba7410](https://github.com/trvon/pi-loop/commit/0ba74100bedcb8caa61c51df365d85a1e3c01108))
* **tasks:** unref the pi-tasks detection timer so pi -p can exit ([d60ee6b](https://github.com/trvon/pi-loop/commit/d60ee6bb1c701e97a7453fe269c0deb2c54cc165))

## [0.7.15](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.14...pi-loop-v0.7.15) (2026-09-20)


### Bug Fixes

* **monitor:** guard late callbacks and carry signal into workflow wakes ([22bcb93](https://github.com/trvon/pi-loop/commit/22bcb9335094f3652b381ca5f98ca899f97f214e))
* **monitor:** surface silent monitor deaths ([dbca141](https://github.com/trvon/pi-loop/commit/dbca141644b99e90405540d46c5cf7118b44ba9b))
* **monitor:** surface silent monitor deaths ([8806e4e](https://github.com/trvon/pi-loop/commit/8806e4ea668e801cb0d145bf263c5519a76fa9d3))

## [0.7.14](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.13...pi-loop-v0.7.14) (2026-09-06)


### Bug Fixes

* **tasks:** register native task tools at session_start ([#102](https://github.com/trvon/pi-loop/issues/102)) ([bb40e09](https://github.com/trvon/pi-loop/commit/bb40e092f3b8aa3e05ca2871f546cbdce7b0f04b))
* **workflow:** remove lifetime revision cap ([#103](https://github.com/trvon/pi-loop/issues/103)) ([cb59e60](https://github.com/trvon/pi-loop/commit/cb59e607843fffa1692918d23414dede7566d145))

## [0.7.13](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.12...pi-loop-v0.7.13) (2026-09-05)


### Features

* **harness:** integrate safe feedback and diagnostics ([#101](https://github.com/trvon/pi-loop/issues/101)) ([d22fa57](https://github.com/trvon/pi-loop/commit/d22fa57cb76d54863407c7616bff33e208c9949f))
* **loop:** make expiration configurable ([#87](https://github.com/trvon/pi-loop/issues/87)) ([30c060f](https://github.com/trvon/pi-loop/commit/30c060f68d1080d70a8762da1ff157394c7fecc4))
* **orchestration:** connect status presentation ([#79](https://github.com/trvon/pi-loop/issues/79)) ([9735bf1](https://github.com/trvon/pi-loop/commit/9735bf14e6b988c3f6e88697800b8c76621a2de4))


### Bug Fixes

* **authority:** close controller boundary races ([#93](https://github.com/trvon/pi-loop/issues/93)) ([0a0b0c5](https://github.com/trvon/pi-loop/commit/0a0b0c5447cbe0ce0030f490c9eb8bb48a00f8b5))
* **authority:** fence async execution ownership ([#89](https://github.com/trvon/pi-loop/issues/89)) ([e6ead72](https://github.com/trvon/pi-loop/commit/e6ead72f60a84dafad59a8f59429ddb9d7f26800))
* **authority:** fence controller lifecycle races ([#92](https://github.com/trvon/pi-loop/issues/92)) ([2350f43](https://github.com/trvon/pi-loop/commit/2350f431eb3d0956cd90902830e05941ac1ccc5e))
* **notify:** preserve only relevant pending wakes ([#91](https://github.com/trvon/pi-loop/issues/91)) ([88bc67b](https://github.com/trvon/pi-loop/commit/88bc67b94f01ce8bddbe2eaef162bb399f0080a4))
* **store:** publish lock ownership atomically ([#88](https://github.com/trvon/pi-loop/issues/88)) ([2a399cf](https://github.com/trvon/pi-loop/commit/2a399cf3c472da9509c07b831075634f7999e4f4))
* **workflow:** settle fire limits atomically ([#90](https://github.com/trvon/pi-loop/issues/90)) ([1e90523](https://github.com/trvon/pi-loop/commit/1e90523eae51a40f5479a57203139ac03eeca225))

## [0.7.12](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.11...pi-loop-v0.7.12) (2026-09-02)


### Bug Fixes

* **lifecycle:** fence stale controller effects ([#76](https://github.com/trvon/pi-loop/issues/76)) ([7a3ddb4](https://github.com/trvon/pi-loop/commit/7a3ddb41c65013a48a6c24cc432853ad3a085d76))
* **loop:** remove hidden dynamic fire cap ([#77](https://github.com/trvon/pi-loop/issues/77)) ([34d0f9c](https://github.com/trvon/pi-loop/commit/34d0f9c65e34cb9b0d2c710d84f100c8e8cf3013))

## [0.7.11](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.10...pi-loop-v0.7.11) (2026-09-01)


### Features

* **workflow:** add reissue_state ([#71](https://github.com/trvon/pi-loop/issues/71)) ([50bda9e](https://github.com/trvon/pi-loop/commit/50bda9edf1835f1e043d2e1738084e1455124df0))


### Bug Fixes

* **test:** absorb scheduler jitter in hybrid cap test ([#73](https://github.com/trvon/pi-loop/issues/73)) ([77f06c1](https://github.com/trvon/pi-loop/commit/77f06c190dca74777812f901794a7ff512c074ac))
* **workflow:** stop unbounded self-loop churn ([#74](https://github.com/trvon/pi-loop/issues/74)) ([11a1fcc](https://github.com/trvon/pi-loop/commit/11a1fccc4c72447eb8313116e8ecdab65d06ed51))

## [0.7.10](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.9...pi-loop-v0.7.10) (2026-08-30)


### Features

* **workflow:** ground blocker transitions ([#68](https://github.com/trvon/pi-loop/issues/68)) ([87040a3](https://github.com/trvon/pi-loop/commit/87040a3e7df96bc2556a229d60705d77b591991c))
* **workflow:** show activity and age ([#70](https://github.com/trvon/pi-loop/issues/70)) ([ca2c35d](https://github.com/trvon/pi-loop/commit/ca2c35d7536fc2339327382787b21ea515a89431))


### Bug Fixes

* **loop:** make recurring expiry observable ([#69](https://github.com/trvon/pi-loop/issues/69)) ([65dd735](https://github.com/trvon/pi-loop/commit/65dd735e2890ae91924c6c3c74ce2f87019671b9))
* **routing:** handle child stdin errors ([#65](https://github.com/trvon/pi-loop/issues/65)) ([af6dfd4](https://github.com/trvon/pi-loop/commit/af6dfd4897c74abff82fe610f08d8118f6a7be4d))

## [0.7.9](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.8...pi-loop-v0.7.9) (2026-08-26)


### Features

* **orchestration:** add durable subagent batches ([#53](https://github.com/trvon/pi-loop/issues/53)) ([d1e5b82](https://github.com/trvon/pi-loop/commit/d1e5b823007dbe1ea180699b568158a93d51a92e))


### Bug Fixes

* **prompts:** preserve controller continuity ([#54](https://github.com/trvon/pi-loop/issues/54)) ([0b92914](https://github.com/trvon/pi-loop/commit/0b9291446b5c5c24b1c370ab962ad39296f2a19e))

## [0.7.8](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.7...pi-loop-v0.7.8) (2026-08-24)


### Bug Fixes

* **monitor:** renew timeout on activity ([#51](https://github.com/trvon/pi-loop/issues/51)) ([8e0c6c5](https://github.com/trvon/pi-loop/commit/8e0c6c598953416dd401f63c43c436e82675dc77))

## [0.7.7](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.6...pi-loop-v0.7.7) (2026-08-21)


### Bug Fixes

* **workflow:** continue across ordinary phase gaps ([#49](https://github.com/trvon/pi-loop/issues/49)) ([08203c4](https://github.com/trvon/pi-loop/commit/08203c446b112278146d901c5ae538bab79d6b99))

## [0.7.6](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.5...pi-loop-v0.7.6) (2026-08-18)


### Features

* **ui:** unify Pi tool presentation ([#43](https://github.com/trvon/pi-loop/issues/43)) ([f61bcc8](https://github.com/trvon/pi-loop/commit/f61bcc8e57890c0581a5062f88938a9e792bcd99))

## [0.7.5](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.4...pi-loop-v0.7.5) (2026-08-17)


### Features

* **workflow:** support adaptive revisions ([#42](https://github.com/trvon/pi-loop/issues/42)) ([8464b17](https://github.com/trvon/pi-loop/commit/8464b1771fc33fd814f35e4a778f913c066adb88))


### Bug Fixes

* **monitor:** drop stale completion wakes ([#41](https://github.com/trvon/pi-loop/issues/41)) ([84362cc](https://github.com/trvon/pi-loop/commit/84362cc85902742f561bb33f96cf7993b184681d))
* **workflow:** keep next phase claimable ([#39](https://github.com/trvon/pi-loop/issues/39)) ([d50e54f](https://github.com/trvon/pi-loop/commit/d50e54f1b0819dfe1ab711a4c7b893000902ef34))

## [0.7.4](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.3...pi-loop-v0.7.4) (2026-08-16)


### Bug Fixes

* **runtime:** harden workflow execution ([#36](https://github.com/trvon/pi-loop/issues/36)) ([d88377a](https://github.com/trvon/pi-loop/commit/d88377af5112b27a88a9fe93fbee355468b5cb47))

## [0.7.3](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.2...pi-loop-v0.7.3) (2026-08-14)


### Features

* **workflow:** add per-state cron policies ([#31](https://github.com/trvon/pi-loop/issues/31)) ([ebdc801](https://github.com/trvon/pi-loop/commit/ebdc80193cfcce5634bef231c140ac7ed0d2d69a))


### Bug Fixes

* **monitor:** clean up terminal resources ([#35](https://github.com/trvon/pi-loop/issues/35)) ([73684e5](https://github.com/trvon/pi-loop/commit/73684e5c069482483e3d27fc51e21d334a3ce6a6))
* **monitor:** tear down children before session replacement ([#33](https://github.com/trvon/pi-loop/issues/33)) ([7bcf457](https://github.com/trvon/pi-loop/commit/7bcf4573cf8c8733984894a1c80807ef5b8c59af))

## [0.7.2](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.1...pi-loop-v0.7.2) (2026-08-13)


### Bug Fixes

* **loop:** clarify broad-goal backlog recovery ([0961807](https://github.com/trvon/pi-loop/commit/096180759d8a65e93621b9ddfc8966e38d839f22))
* **monitor:** harden Windows completion wakes ([4d056a8](https://github.com/trvon/pi-loop/commit/4d056a814912c3eb3411f0ec8b44fb8ecd7073c7))
* **security:** harden monitor completion wakes ([452fc55](https://github.com/trvon/pi-loop/commit/452fc55bd5e7dc048c8c2e341b7cc5b765b93340))
* **store:** tolerate Windows directory-fsync EPERM ([#21](https://github.com/trvon/pi-loop/issues/21)) ([f904378](https://github.com/trvon/pi-loop/commit/f9043781317e33bdb065a8d08df684e9f97d485e))

## [0.7.1](https://github.com/trvon/pi-loop/compare/pi-loop-v0.7.0...pi-loop-v0.7.1) (2026-08-04)


### Bug Fixes

* **backlog:** require action before status ([bf8b99b](https://github.com/trvon/pi-loop/commit/bf8b99bf00998273b6d7867e36cf19018f46a9ff))

## [0.7.0](https://github.com/trvon/pi-loop/compare/pi-loop-v0.6.8...pi-loop-v0.7.0) (2026-08-03)


### ⚠ BREAKING CHANGES

* **runtime:** WorkflowTransition no longer accepts activeTaskId. Destination state tasks are created and bound by the workflow runtime.

### Bug Fixes

* **backlog:** adopt unfinished tasks ([52ab8c0](https://github.com/trvon/pi-loop/commit/52ab8c0e78abd457ad316c3a943325d1ca651e11))
* **runtime:** harden mutation contracts ([03a3a53](https://github.com/trvon/pi-loop/commit/03a3a533da6dc96a699873160e6d308647c9d69c))
* **workflow:** own linked task attempts ([8defedd](https://github.com/trvon/pi-loop/commit/8defedda760fc82e64c82a6c5d83cfa7402ae611))

## [0.6.8](https://github.com/trvon/pi-loop/compare/pi-loop-v0.6.7...pi-loop-v0.6.8) (2026-08-01)


### Features

* **tasks:** add durable execution claims ([ef798f3](https://github.com/trvon/pi-loop/commit/ef798f3dea6628a33aa7620b740f4bf5575a7c56))


### Bug Fixes

* **package:** publish dist-only extension ([22c9f33](https://github.com/trvon/pi-loop/commit/22c9f332018170296d867c0ada17f90c1627e026))
* **prompts:** preserve task goal context ([090e295](https://github.com/trvon/pi-loop/commit/090e2959bfafd821e1a66d3a82d052aa231d6b2b))
* **scheduler:** retire cron one-shots ([c5ae360](https://github.com/trvon/pi-loop/commit/c5ae360eed76be5af422b4b2ce86394e4fb189c9))
* **session:** bind task scope on switch ([172118a](https://github.com/trvon/pi-loop/commit/172118a44dbe2ae293c63c0397ee9b006ef0f9f2))
* **store:** recover corrupt snapshots ([bc66935](https://github.com/trvon/pi-loop/commit/bc66935349f19f88bb4d98f43e6bb4456125bd67))
* **tasks:** fence provider and session ownership ([fbdb9cd](https://github.com/trvon/pi-loop/commit/fbdb9cd101465ea27338ea0a6ac3906cab82e3f2))
* **tasks:** resume stranded backlog work ([b1c0ea0](https://github.com/trvon/pi-loop/commit/b1c0ea089ff30d4f86385b42fbfb9b8ad32d9785))


### Performance Improvements

* **prompts:** halve registered tool copy ([ad34921](https://github.com/trvon/pi-loop/commit/ad349216bb7c65c0fa57fb42dcee97a2aaa86b20))

## [0.6.7](https://github.com/trvon/pi-loop/compare/pi-loop-v0.6.6...pi-loop-v0.6.7) (2026-08-01)


### Features

* **backlog:** teach worker to honor next-task sequencing ([f32c8f6](https://github.com/trvon/pi-loop/commit/f32c8f65a9a900a7b4e253c386366563b241df8d))
* **loop:** add idle-driven LoopCreate mode ([8fed8bf](https://github.com/trvon/pi-loop/commit/8fed8bf398fa10a1039b6b397fdf799ca6b3f209))
* **loop:** show elapsed running time in LoopList ([aac3f12](https://github.com/trvon/pi-loop/commit/aac3f12de2959b639d31afe27ab18ffff4f9a126))
* **tasks:** add TaskGet for full task context reads ([86c5185](https://github.com/trvon/pi-loop/commit/86c518517f630bac1fb518253ffcd0805acc98f8))


### Bug Fixes

* **backlog:** enforce prerequisite-first task ordering ([f490785](https://github.com/trvon/pi-loop/commit/f490785a7316c47b54bb709ec6789c70d173746e))
* **backlog:** recognize legacy-prompt worker loops ([96bf2c6](https://github.com/trvon/pi-loop/commit/96bf2c689c0f44dbc37b484edc6d23d234d55fe6))
* **cron:** honor field origins and annual horizon ([4bb9a63](https://github.com/trvon/pi-loop/commit/4bb9a637dded5d6023e59c660676ca7e1473865c))
* **loop,workflow:** harden state-wake and loop UX findings ([a63382c](https://github.com/trvon/pi-loop/commit/a63382c4e748482f353c504c401fe0065c9c322a))
* **loop:** label wall-clock duration as age ([3de7e37](https://github.com/trvon/pi-loop/commit/3de7e37ad49cbb46038824945bb2254ae21aaf21))
* updating pacing note for monitor ux ([da949f3](https://github.com/trvon/pi-loop/commit/da949f346fbaa3d4e616f427c44e4f0eb8f5a38c))
* **workflow:** preserve outcomes after branch exhaustion ([d48ab78](https://github.com/trvon/pi-loop/commit/d48ab7867923d3386a62e3242a4ee8a1d8b88f2b))
* **workflow:** prevent terminal resume dead ends ([a8eff61](https://github.com/trvon/pi-loop/commit/a8eff61f071156e6ea3d27e8b7a017a94874867a))
* **workflow:** replay transition evidence in state wakes ([4bd6e72](https://github.com/trvon/pi-loop/commit/4bd6e7240ed928b306ccf9770a3fb0cbe9f99717))

## [0.6.6](https://github.com/trvon/pi-loop/compare/pi-loop-v0.6.5...pi-loop-v0.6.6) (2026-07-31)


### Features

* **monitor:** add structured progress and activity status ([c80df5c](https://github.com/trvon/pi-loop/commit/c80df5cf4d12193ea6b0f50b62f2cd5b54161d53))


### Bug Fixes

* **monitor:** bound and sample high-volume output ([aa3b4b0](https://github.com/trvon/pi-loop/commit/aa3b4b0f227f87cee89781b06bcfff8790789df5))

## [0.6.5](https://github.com/trvon/pi-loop/compare/pi-loop-v0.6.4...pi-loop-v0.6.5) (2026-07-31)


### Features

* add closed task status without completing ([f398b58](https://github.com/trvon/pi-loop/commit/f398b584d36272a274b29812f3e43c18d0d61f59))
* **monitor:** hide tool cards and wake when idle ([ef9daf7](https://github.com/trvon/pi-loop/commit/ef9daf759826fe9de803e0b2aed6c765d4727f64))


### Bug Fixes

* **deps:** override postcss security vulnerability ([cd97d65](https://github.com/trvon/pi-loop/commit/cd97d65cee135ca4fe923a5e34d5965f90f2b5d6))
* **monitor:** defer stale startup wakes ([7ed6f01](https://github.com/trvon/pi-loop/commit/7ed6f01234e061246464419faf1b9d12b4be4363))

## [0.6.4](https://github.com/trvon/pi-loop/compare/pi-loop-v0.6.3...pi-loop-v0.6.4) (2026-07-22)


### Features

* **ui:** render compact status cards ([02925ae](https://github.com/trvon/pi-loop/commit/02925ae2af1404fd86f8daab4f5ecef3782550e3))
* **workflow:** add state loop foundation ([2fddbe9](https://github.com/trvon/pi-loop/commit/2fddbe904cf3b413618572b8488e8aa9357590cd))
* **workflow:** add task-driven state loops ([f174211](https://github.com/trvon/pi-loop/commit/f1742117a66c9700b08427aa6528234546f5b9cc))


### Bug Fixes

* **deps:** raise Pi security baseline ([5f538cf](https://github.com/trvon/pi-loop/commit/5f538cfb44cbb5e254ec87b5cd35f6ece1535fda))

## [0.6.3](https://github.com/trvon/pi-loop/compare/pi-loop-v0.6.2...pi-loop-v0.6.3) (2026-07-17)


### Bug Fixes

* **loop:** prevent premature self-deletion ([6049e15](https://github.com/trvon/pi-loop/commit/6049e1599d9c6c1ab99a9eada72ec75307f25ca1))
* **ui:** restore loop status after resets ([da580f0](https://github.com/trvon/pi-loop/commit/da580f0d2f5ac414bc3cd884e27b757decd44b5d))

## [0.6.2](https://github.com/trvon/pi-loop/compare/pi-loop-v0.6.1...pi-loop-v0.6.2) (2026-07-17)


### Bug Fixes

* **deps:** require patched pi runtime ([459a44a](https://github.com/trvon/pi-loop/commit/459a44af75dce174e53d70ef0427ca773845a912))
* **loop:** start dynamic goals immediately ([790959c](https://github.com/trvon/pi-loop/commit/790959c02d3c2b301526f780122aacf533429bc5))
* **monitor:** wake after timeouts ([478535b](https://github.com/trvon/pi-loop/commit/478535b3c837e74074dc022ea35ec3ba9b18f533))

## [0.6.1](https://github.com/trvon/pi-loop/compare/pi-loop-v0.6.0...pi-loop-v0.6.1) (2026-07-16)


### Features

* **loop:** add dynamic goal loops ([44e578f](https://github.com/trvon/pi-loop/commit/44e578f5e7cdeaf6aee765835892dd975d2fe913))


### Bug Fixes

* fast failing monitor hit error before onDone registered. Orca/agent never woke. ([56cd43d](https://github.com/trvon/pi-loop/commit/56cd43d2b41a6b0df5c10cccb11c0fa04981d83a))
* **loop:** harden dynamic goal loops ([036fbaf](https://github.com/trvon/pi-loop/commit/036fbaff9a8c7c60acefce4dec757bfc1e6ff8d0))

## [0.6.0](https://github.com/trvon/pi-loop/compare/pi-loop-v0.5.8...pi-loop-v0.6.0) (2026-07-02)


### ⚠ BREAKING CHANGES

* package exports map blocks deep src/ imports — consumers must use @trevonistrevon/pi-loop/api. tasks:updated now reports previousStatus at edit time, not pre-transition.

### Features

* add maxFires for self-limiting loops, event-driven prompt steering ([52b50f0](https://github.com/trvon/pi-loop/commit/52b50f0d2b8c0b1df6aa74b09a8561807b549fe6))
* add native task fallback and compact task tracker ([6b5b6ff](https://github.com/trvon/pi-loop/commit/6b5b6fff53cc7810242e4f9081fe6d21b318c654))
* add task decomposition guidance to TaskCreate prompt ([4c51e72](https://github.com/trvon/pi-loop/commit/4c51e72a7317e1433cdb5bed6cfc9dfa521b5bfb))
* add tasks:rpc:clean RPC for sweeping done tasks ([73812ed](https://github.com/trvon/pi-loop/commit/73812ed4c3efeb08e97908e6de6435f65c768440))
* auto-create task worker loop at backlog threshold ([430663a](https://github.com/trvon/pi-loop/commit/430663a8042560688e08bd08129ea57b190ccecc))
* canonical rpc module + init-time task server ([7335eff](https://github.com/trvon/pi-loop/commit/7335eff6440452178ae9db3cb22a49098ad3953d))
* generalize task backlog loop cleanup ([9132948](https://github.com/trvon/pi-loop/commit/9132948dc9e22cda32adf6e8c5e13a7203f9c864))
* goal prompt and loading refinements ([b31df23](https://github.com/trvon/pi-loop/commit/b31df23c240f0bde7fb69fb8ea702429576276c7))
* prune completed tasks after successful git commit ([cba120b](https://github.com/trvon/pi-loop/commit/cba120be3a7fcdf71b7f7649b414577412d26a94))
* refining monitor interface ([66a6007](https://github.com/trvon/pi-loop/commit/66a60077093f40c258efeeb971f6f8db74e24f83))
* show worker-loop hint when pending tasks reach 5+ ([74dbf2c](https://github.com/trvon/pi-loop/commit/74dbf2cbf7f55a4206762eee3731798527537ab5))
* skip loop fires when autoTask loop has no pending tasks ([f2feb07](https://github.com/trvon/pi-loop/commit/f2feb079d5b520ed4c4dd0dc85d5b385efc45c45))
* **tasks:** add native rpc update and backlog signals ([31d06f6](https://github.com/trvon/pi-loop/commit/31d06f61fce1333c359f0d38def7406474144f8b))
* **tasks:** emit native task events with previousStatus tracking ([61b49ea](https://github.com/trvon/pi-loop/commit/61b49ea5703597b02754998269edfdc5b2018ebb))


### Bug Fixes

* add trigger validation, readOnly flag, and edge-case tests ([91baa07](https://github.com/trvon/pi-loop/commit/91baa07884bc20d760c7a3642c3ec462997fc0d3))
* auto-delete worker loop when task backlog clears ([502fa10](https://github.com/trvon/pi-loop/commit/502fa106b8862c06648e6be373e5980d2af18f6f))
* auto-expire monitor:done loops, buffer output, show completed monitors ([a3ec5de](https://github.com/trvon/pi-loop/commit/a3ec5de5847d67bddee9c572079b559b03e35f3f))
* deduplicate loop follow-up messages to prevent flood ([1613511](https://github.com/trvon/pi-loop/commit/1613511a2453d346edb59919beed2bdb18c05f63))
* delete done loops/monitors immediately instead of marking expired ([43f5220](https://github.com/trvon/pi-loop/commit/43f5220a3e6d807234e4bdb7611e44c0fa7468ec))
* delete event maxFires loops immediately ([12335e7](https://github.com/trvon/pi-loop/commit/12335e75dcf8d17a2c887966cae180d2b2f848da))
* deliver monitor onDone wakes without event dependency ([79d6a8b](https://github.com/trvon/pi-loop/commit/79d6a8b925aa98e8de0ea1b12addd5e0d2db0c47))
* derive jitter ceiling from cron step, delete expired event loops ([6d13935](https://github.com/trvon/pi-loop/commit/6d13935e79d2367072bec027d5ef2cb430eff44a))
* flush buffered worker wakes on agent end ([7a7dedf](https://github.com/trvon/pi-loop/commit/7a7dedf3ec7f16eb63edbfaf93e5dae9ed7a8f25))
* harden TaskUpdate prompt to prevent taskId alias errors ([5dfefd9](https://github.com/trvon/pi-loop/commit/5dfefd96bb08c29d192de472c6224ac434394b6f))
* **injection:** use before_agent_start message, not tool_result ([99a6317](https://github.com/trvon/pi-loop/commit/99a6317aabde8ce9d4f9e0c3065f42b6c6111259))
* loop trigger fix ([619f32c](https://github.com/trvon/pi-loop/commit/619f32c48134d9cc1376a89a62a7c8d729321143))
* **monitor:** make MonitorManager spawn-injectable, fix CI test timeouts ([f277646](https://github.com/trvon/pi-loop/commit/f277646b95369b43508fbbc8cc7eef5e37580781))
* **monitor:** prune stopped/timed-out monitors ([a46f6e8](https://github.com/trvon/pi-loop/commit/a46f6e8f2b99fa39bd11ff22d1a34999e1ac4434))
* only dedup recurring loop fires, always deliver one-shot events ([352e50e](https://github.com/trvon/pi-loop/commit/352e50e1de14ecd8d884b18a8e72572270ca90e9))
* **persist:** expire event loops on session start, clean stale monitors ([7f0876d](https://github.com/trvon/pi-loop/commit/7f0876d821e93e663f43ec2d5351bc9a37223b4b))
* recommend 5m default interval in LoopCreate task-continuation prompt ([1af3bcd](https://github.com/trvon/pi-loop/commit/1af3bcd35a2782f9fc333559d293c665db76c234))
* release please fix ([16e2304](https://github.com/trvon/pi-loop/commit/16e2304ea3112664c12c65b4e098e04d390f93f0))
* **reminders:** make loop reminder directive, not informational ([e21174d](https://github.com/trvon/pi-loop/commit/e21174df3d1d9403684e094f5763db33ed9cb732))
* repair native task fallback compilation ([a8cef04](https://github.com/trvon/pi-loop/commit/a8cef04eabd8a8af404d27ffa756266ee6a188ec))
* **runtime:** unref retention timer, swallow heartbeat pump errors ([602816b](https://github.com/trvon/pi-loop/commit/602816b3abb06859a0268c02119cc753de03decb))
* scope native task files by session, prevent cross-session leakage ([0436710](https://github.com/trvon/pi-loop/commit/04367102414dd56f7668e1522b91c6f089490979))
* **tasks:** gate late native RPC probes ([c97f4ad](https://github.com/trvon/pi-loop/commit/c97f4ad6800c00b9858c1a8e640f13e699e0c26a))
* **tasks:** guard native fallback registration ([7d3b74a](https://github.com/trvon/pi-loop/commit/7d3b74abfa637bbe370ae232b8067e7bc5205ea1))
* **trigger:** auto-expire non-recurring event loops ([178f9fd](https://github.com/trvon/pi-loop/commit/178f9fd6a6548a04307f3ed83935068a235c24d3))
* use pi.hasPendingMessages() instead of bespoke tracking Set ([dab60d4](https://github.com/trvon/pi-loop/commit/dab60d46340fab04ae74b80044ad03b6b0ca9fe8))


### Performance Improvements

* **test:** replace real 6.1s waits with fake-timer advance in onDone tests ([c713ad3](https://github.com/trvon/pi-loop/commit/c713ad36f958d53e75c4c7d7fd723c06ee420543))

## [0.1.2]

- Added `onDone` parameter to `MonitorCreate` — auto-creates a completion loop so the agent is notified when a background process finishes, no polling needed
- Updated tool descriptions and prompt guidelines for the MonitorCreate + LoopCreate pairing



## [0.1.1]

- Migrated peer dependencies from `@mariozechner/pi-*` to `@earendil-works/pi-*`
- Fixed `.npmignore` to include `src/` and `dist/` directories

## [0.1.0] — Initial Release

### Tools

- **LoopCreate** — Create scheduled (cron), event-triggered, or hybrid re-wake loops
- **LoopList** — List all active loops with IDs, triggers, status, and next-fire times
- **LoopDelete** — Delete or pause a loop by ID
- **MonitorCreate** — Start a background command that streams output via `monitor:output` pi events
- **MonitorList** — List monitoring processes and their status
- **MonitorStop** — Stop a running monitor (SIGTERM → 5s → SIGKILL)

### Commands

- **`/loop [interval] [prompt]`** — Interactive TUI loop creation
- **`/loops`** — View, create, cancel, and configure loops

### Features

- Three trigger types: cron (timer), event (eventbus), hybrid (both with debounce)
- File-backed persistence with pid-based file locking and atomic writes
- Cron scheduler with per-loop jitter and 7-day expiry
- Background process monitoring with stdout/stderr streaming
- Persistent TUI widget showing active loops and monitors
- System-reminder injection for loop fires (mirrors pi-tasks pattern)
- Self-paced loop mode for dynamic interval scheduling
- `@tintinweb/pi-tasks` integration with auto-task creation

### Configuration

- `PI_LOOP` env var for store path override / disable
- `PI_LOOP_SCOPE` env var for `memory` | `session` | `project`
- `PI_LOOP_DEBUG` env var for debug logging

### Limits

- Maximum 25 active loops
- Maximum 25 running monitors
