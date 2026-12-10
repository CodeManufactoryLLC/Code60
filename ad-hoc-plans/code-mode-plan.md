# Code Mode Plan

Status: phase 0 complete, 2026-12-09; see [code-mode-phase-0-findings.md](code-mode-phase-0-findings.md) and the decision record [code-mode.md](../knowledge/architecture/decisions/code-mode.md) (`KB-ARCH-018`). Phase 1 not started.

Decided by the owner on 2026-12-08:

1. **Full Code Mode.** `execute` ships from the first release; there is no search-only stage.
2. **Default on.**
3. **Approval is for `execute` as a whole.** The person approves the script; inner calls are not checked one by one.
4. **A fresh sandbox for every `execute` call.** No state carries over.
5. **Code60's state-changing tools stay direct calls.** Scripts cannot call worker dispatch, `code60_create_command` or Git setup.
6. **Chats and workers both get Code Mode in the first release.**

Code Mode lets a model call tools by writing a short script instead of making one tool call per step. Code60 would offer one Code Mode that behaves the same in every harness it runs (Claude Code, Codex, GitHub Copilot CLI, OpenCode, Factory Droid, Antigravity, Kiro and the built-in Code60 Agent).

## 1. Why

- **Today it differs per harness.** OpenCode wraps MCP tools in its own Code Mode `execute` tool. The built-in agent loads pi's `createCodemodeExtension` ([src/commuter/agent.ts](../src/commuter/agent.ts)). The other harnesses call MCP tools directly. The operating contract carries an OpenCode-only `discovery` clause ([src/contracts/prompts.ts](../src/contracts/prompts.ts)) to paper over this.
- **Context cost.** Every connector's full tool list is loaded into every session. Code Mode replaces that with two small tools and on-demand lookup.
- **Composition.** A script can loop, join and filter results before anything reaches the model, so large tool outputs stay out of context.
- **Truthful attribution.** MCP activity attribution currently depends on what each ACP adapter reports ([MCP.md](../MCP.md), "MCP activity attribution"). When Code60 runs the inner calls itself, it knows the server and tool for certain.

## 2. Outcome

With Code Mode on for a session, the harness receives one Code60 MCP server, `code60_code`, with two tools:

| Tool | Does |
| --- | --- |
| `code60_search_tools` | Takes a query, returns matching tool signatures as TypeScript declarations with their descriptions. |
| `code60_execute` | Takes `{ code }`. Runs it in a sandbox where `tools.<server>__<tool>(args)` returns a promise. Returns the script's return value, captured logs and a list of the calls it made. |

The rest of this plan calls them `search` and `execute` for short. The longer names follow Code60's other tools and avoid OpenCode's reserved tool name `execute`.

The same two tools, the same call syntax and the same prompt text apply in every harness. Nothing in the design is specific to one harness, because it only uses what all of them already support: an MCP server passed over ACP.

## 3. Design decisions

### 3.1 Delivery: reuse the session resource and broker path

Code60 already gives each ACP session its own tools through a `SessionResourceFactory` ([src/core/kernel/session-resources.ts](../src/core/kernel/session-resources.ts)), the capability broker ([src/gateway/mcp-broker.ts](../src/gateway/mcp-broker.ts)) and the fixed stdio adapter ([src/agents/mcp-adapter.ts](../src/agents/mcp-adapter.ts)). Codebase search is exposed this way today (`expose` in [src/application/codebase-service.ts](../src/application/codebase-service.ts)).

Code Mode is one more exposed server on that path. The broker, the adapter and `src/agents` need no change. This keeps the existing guarantees: per-session capability, lease-based revocation, turn-bound calls, 8 MiB caps and no upstream commands or credentials in the provider process.

### 3.2 The sandbox runs in the backend, not in the adapter

The adapter stays a fixed relay. The script runs in a sandbox owned by the application layer, which already holds the session's connector clients.

Engine, confirmed by the phase 0 spike: QuickJS compiled to WebAssembly, one worker thread and one VM per call. Reasons: no native build (matters for the Electron packaging in `KB-ARCH-008` to `KB-ARCH-014`), the same behavior on macOS, Linux and Windows, and hard memory and time limits. The script gets no filesystem, network, process, timers or module loading. Its only capability is `tools.*`, and each call crosses to the host as a message.

The sandbox is not written from scratch. `@earendil-works/pi-codemode` already ships with the built-in agent and provides the worker, the limits and the TypeScript declaration renderer. Code60 uses it behind its own small port and adds a call budget, a memory limit and the turn deadline.

Rejected: `node:vm` (not a security boundary) and `isolated-vm` (native addon per platform and Electron ABI).

### 3.3 Which tools appear under `tools.*`

- Phase 2: Code60's own read-only tools (codebase search).
- Phase 3: the session's managed connectors, resolved exactly as "Which sessions receive servers?" in [MCP.md](../MCP.md) describes.
- Not included: the harness's native tools (file edit, shell). They live inside the harness and stay direct calls.
- Each Code60 tool declares whether scripts may call it. Decided: tools that change Code60 state (worker dispatch, `code60_create_command`, Git setup) are direct-only, so one `execute` approval never covers starting workers. A test asserts they are absent from `tools.*` and from `search` results.

The wrapped servers are not also passed to the harness directly. Code Mode replaces them. Otherwise the context cost stays and the model has two ways to do one thing.

### 3.4 Permissions: approve `execute`, no inner-call checks

Decided: the unit of approval is the `execute` call. This matches common practice in other harnesses.

1. `execute` goes through the existing ACP permission handling like any other MCP tool. The request carries the full script so the person can read what it will do.
2. Once `execute` is approved, its inner calls run without further prompts.
3. Capability limits still apply, because they are not permission prompts: a script can only reach servers that are enabled, approved and connected for that session, and a revoked capability stops the script.
4. Tool annotations never grant authority (already the rule in MCP.md).

Consequences to accept and document:

- Auto-approval is on by default for orchestration chats and their workers (`SEC-2.1.4`), so by default no person reads a script. The script's reach is then exactly the session's connector set. A person reads scripts only with auto-approve off or in a manual run.
- Code60 never grants an always-allow option (`SEC-2.2.1`), so one decision covers one script, never all later scripts.
- With auto-approve off, one decision covers every call in that script, where today each connector call is a separate decision.
- The call log (3.5) and nested events (3.7) are the record of what a script did, so they are required, not optional.

The phase 0 review found this compatible with `SEC-*` under seven conditions and drafted `SEC-4.6.1` to `SEC-4.6.7`; see the findings, section 5. Those stipulations and an update to MCP.md's "Credentials and trust" section land with tests in phase 3.

### 3.5 Partial effects and replay

A script can fail after some calls succeeded. The existing rule holds: a failed or uncertain call is never replayed automatically. `execute` returns the ordered call log (server, tool, outcome, duration) even on failure so the model and the person can see what happened. Cancelling the turn or revoking the capability aborts the sandbox and every in-flight inner call.

### 3.6 Limits

Every `execute` call gets a new sandbox that is destroyed when the call returns. Nothing carries over between calls: no variables, no cached results. A script that needs an earlier result receives it again through its own code.

Named budgets in contracts: wall time bound to the turn deadline (`beginTurn` already carries it), memory, number of inner calls, concurrent inner calls, script size, and returned bytes (far below the 8 MiB broker cap, with an explicit truncation notice).

### 3.7 Events and transcript

Each inner call emits a typed run event with the true server and tool, parented to the `execute` call. The transcript shows them nested under `execute`. The Events table's **Server** column fills from Code60's own knowledge, not from adapter metadata.

### 3.8 Harnesses that already have a Code Mode

- **Built-in agent:** no nesting. Servers passed over ACP are already declared `direct` there, so `search` and `execute` are ordinary top-level tools. pi's own `codemode` tool can still switch on if the person's pi `mcp.json` lists servers; if the phase 2 smoke test shows two script tools, stop registering `createCodemodeExtension` while Code60 Code Mode is on.
- **OpenCode:** it always wraps servers passed over ACP in its own Code Mode, so Code60's tools would be nested: a script as a string inside another script. Phase 0 recommends leaving Code60 Code Mode off for OpenCode in the first release, because its own Code Mode already serves the same connectors, and testing an injected `execute` deny (which makes tools direct) in phase 2. Owner decision pending; see the findings, section 4.

### 3.9 Setting

Decided: on by default for every harness. A per-provider `off` override remains as an escape hatch for a harness or model that handles scripts badly. During development (phases 2 and 3) the feature sits behind an experiment switch; phase 4 removes the switch and it is on. Existing sessions keep the configuration they captured at start, as connectors do today.

### 3.10 Model-facing text

The `search` and `execute` descriptions, the generated TypeScript declarations and a harness-neutral replacement for the `discovery` clause are all prompts. Each is catalogued with an eval and a committed passing record (`EVAL-*`, [prompt-eval-standards.md](../knowledge/governance/prompt-eval-standards.md)).

## 4. Where the code goes

| Module | Holds |
| --- | --- |
| `src/contracts` | Mode setting, limits, `execute` and `search` schemas, call-log schema, prompt text |
| `src/application` | Code Mode service: session resource factory, tool catalog per session, the sandbox port over `pi-codemode`, inner-call dispatch and event emission |
| `src/core` | Event types for nested calls; permission path if the kernel needs a new request kind |
| `src/commuter` | No change expected; conditional removal of pi's codemode extension only if the smoke test requires it |
| `src/bridge`, `src/renderer` | Setting, nested transcript rendering, Events table |
| `src/gateway`, `src/agents` | No change expected |

Also: C4 model and KB pages (`npm run c4:check`), capability catalog (`src/contracts/knowledge.ts`, `npm run generate:capabilities`), [COMPATIBILITY.md](../COMPATIBILITY.md) gains a Code Mode column per harness, and [MCP.md](../MCP.md) gains a section.

## 5. Phases

Each phase is one or more small pull requests.

| Phase | Delivers | Done when |
| --- | --- | --- |
| 0. Decisions (done) | Sandbox spike, OpenCode and built-in agent findings, decision record `KB-ARCH-018` | Decision record accepted by the owner: `KB-ARCH-018` status flipped from `draft` to `active` and `npm run kb:index` rerun, before the phase 1 pull request merges |
| 1. Core, no sessions | Contracts, the sandbox port over `pi-codemode` with limits, call budget and cancellation | Hermetic tests with fake tools cover success, throw, timeout, memory limit, cancel, call log, truncation, and no state shared between two calls |
| 2. Wiring, read-only | `code60_code` exposed to sessions behind the experiment switch, with codebase search only; nested events | A scripted ACP fake calls `search` then `execute`; one manual smoke per harness |
| 3. Connectors | Managed connectors under `tools.*`, `execute` approval carrying the script, replay rules, direct servers withheld | Approve, deny and revoke tests for `execute`; partial-failure test; connector reconnect still works |
| 4. Prompts, matrix, default on | Harness-neutral contract text, evals and records, per-harness smoke matrix, built-in agent unification, experiment switch removed | A live OpenCode test of the injected `execute` deny (the 2.4.2 binary was only read, never run); `npm run evals:status` clean; matrix recorded in COMPATIBILITY.md; on for every harness that passes |
| 5. Product surface | Per-provider `off` override, approval text, transcript nesting, docs, capability catalog | UX standards check (`UX-*`); `npm run kb:check` |
| 6. Measure | Compare tokens per turn and task success against the pre-Code Mode baseline, per harness | A harness that is measurably worse gets its provider override set to `off` by default |

Phase 4 as built: the experiment switch is gone and `CODE_MODE_SUPPORT` in `src/contracts/compatibility.ts` decides per provider. A provider is `on` only after a passing run of the Code Mode eval against it (`npm run test:code-mode:live -- --provider <id>`, E17 in [prompt-eval-claims.md](prompt-eval-claims.md)), which is also the smoke run the matrix records. A provider with no passing run, or outside the catalog, keeps direct servers. Phase 5 replaced the backend-wide `CODE60_CODE_MODE=0` with a per-provider switch in Integrations → Providers (saved as `codeModeOff` in desktop preferences, read when a session starts); the switch can turn Code Mode off where the matrix has it on, never on where the matrix has it off. Approval as built: the ACP client copies a script from the `code60_execute` call onto its permission request (the only tool argument a request carries, never saved or logged), and the chat and Inbox prompts show it under "Approval needed / script and every tool call it makes". The built-in agent used to run every connector tool without asking; it now asks before `code60_execute`, and its "always allow" choice says it covers every tool call a script makes. Code60 itself only ever picks a once-only answer (`SEC-2.2.1`). pi writes the script server's name with underscores in its tool names (`mcp__code60_script__code60_execute`), so the built-in agent matches both spellings. Nesting as built: the script server reports each inner call to the run through the session's resource controls (server, tool, state and duration only), and the run saves it as a `scriptCall` event. The script server does not know the provider's tool call ID, so the ACP client marks a `code60_execute` update with a key derived from the script, the script server sends the same key, and `ScriptCalls` in `src/core` ties the two; the mark is removed before the update is saved. The transcript lists the calls under the script's step and the Events table's Server column shows the server Code60 called. The built-in agent leaves out pi's own script tool whenever Code60's script server is passed to it.

Phase 6 as built: `npm run measure:code-mode:live -- --provider <id>` runs the E16 requests in two arms that differ only in how the connectors reach the model (the script server, or the connectors themselves, which is what every session received before Code Mode), with the same prompt and the same filler tools in both. `compareArms` in `scripts/code-mode-measure.mjs` holds the rule for "measurably worse": more than 10 points lower task success, or more than 10% higher reported cost per turn at no gain in success, over at least 12 completed trials per arm. Spend is judged on reported cost, not on a token total, because most tokens in a turn are the cached prompt read again on each model request; a provider that reports no cost is judged on success alone. First measured (2026-12-09) on the built-in agent with `claude-haiku-5.5` and the four E16 requests only: both arms finished every task, and Code Mode looked 55% cheaper per turn at 40 filler tools and 78% cheaper at 200. Nearly all of that was an artifact: the built-in agent offered connector tools in a different order in each session, so direct sessions shared no cached prompt and each paid to write its own. The tool order fix (PR 593) removes that, and those first records are replaced by the ones below. Scenarios as built: the first measurements used only the eval's four requests, which need one or two calls and get back a few words, the shape where a script helps least. `scripts/code-mode-scenarios.mjs` adds a single lookup, a five-call chain, a 200-row result, twenty independent calls and a six-turn session, offered beside the first four (`--set`). Cost is now compared within each task with an interval, a session of several turns reports its cost turn by turn, and cost is split by kind of token when the sessions pin the prices down. The filler tools carry schemas of a realistic size, so results are not comparable with the records made before this change. Measured with both sets (2026-12-09, records in `evals/measurements/`; built-in agent, `claude-haiku-5.5`, 5 trials per task, on a build that includes the tool order fix of PR 593): both arms finished 45 of 45 sessions at 40 and at 200 filler tools. Per session Code Mode cost 19% less at 40 tools (between 33% and 6% less) and 82% less at 200 (between 83% and 81% less). The shape of the task decides it. At 40 tools direct connectors were cheaper for a single lookup and for the 200-row result, and Code Mode was cheaper for the five-call chain, the twenty calls and the six-turn session. At 200 tools Code Mode was cheaper on eight of nine tasks, and its cost hardly changed from 40 tools while the direct arm's rose on every task. The six-turn session carries most of the 200-tool figure: direct cost 11 times more there, its cost per turn rising to 0.040 USD by the fifth turn against about 0.0014 for Code Mode; without that task Code Mode cost about 35% less. Limits: one model, one harness, five trials, so a single task's row is an indication only. The split by kind of token did not appear in either run (the fitted prices did not reproduce every session's cost), so it is unproven on real sessions. Not built yet: no other provider has been measured, and there is no "off by default" state. Today the matrix can only take Code Mode away from a provider (`unverified`), which a person cannot switch back on; an off-by-default state that a person can turn on is to be added if a measurement calls for it.

Later, not in this plan: scripts saved as reusable commands, workflow tasks that run a script without a model.

## 6. Risks

- **Weaker models write worse scripts than tool calls.** Default on means everyone gets this at once. Phase 6 measures per harness and model; the per-provider override is the remedy.
- **One approval covers many calls.** A person who approves a script without reading it, or a session that auto-approves, lets the script use every connector the session has. Mitigations: the approval shows the script, the call log records every call, and connectors can still be disabled or disconnected.
- **OpenCode is an exception.** If the owner accepts the phase 0 recommendation, OpenCode keeps its own Code Mode at first, so its call log and attribution stay as they are today.
- **Sandbox escape.** The sandbox holds no secrets and no ambient authority; its only power is the session's already-granted tools.
- **Harness permission prompts differ** in how well they show a long `code` argument. Phase 2 smoke records this per harness. A harness that hides the script weakens decision 3 for its users.

## 7. Scope of sessions

Decided: chats (Relay, Custom Assistants, project chats) and workers both get Code Mode in the first release. Sessions that receive no managed connectors today (scheduler, provider verification, memory and search helpers) receive no Code Mode either.

Workers auto-approve, so their scripts run unread. For workers:

- The call log and nested events are the review surface. They must appear in the worker's activity and in saved history.
- Tests and the smoke matrix cover a worker session as well as a chat session for each harness.
- The security review of 3.4 covers the unattended case explicitly.

No open questions remain. Phase 0 can start.
