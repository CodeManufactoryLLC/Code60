# Core

`src/core` owns runs: the scheduler, permission policy, run records, and leftover detection. Read [ARCHITECTURE.md](../../ARCHITECTURE.md) before changing it.

- Receive `agents`, `git`, the filesystem, the clock, and process checks as injected interfaces, so tests run without real agents or repositories.
- Own pure automation recurrence only. The automation module owns durable schedules,
  claims and restart reconciliation, the explicitly approved recovery exception.
- Keep core usable without the desktop app.
- Optional interactive-only memory hooks may build bounded evidence context and
  replace an idle ACP session between turns. Never replay a dispatched prompt,
  infer permissions from a checkpoint, or enable memory for headless runs.
  Validate exact cited spans; isolated generators deny permissions and always
  stop their processes. Desktop owns scope, storage, settings and extraction.
  Context budgeting is the approved exception to the budget non-goal below.
  Desktop continuity remains available with long-term Memory Off; summarizing
  current context never implicitly authorizes durable learning or saved recall.
- Embedding and codebase search live in `src/search`, usage accounting in `src/usage`
  and the Debugger's pure logic in `src/debugger`. Core
  never imports them; callers inject what core needs, such as the workflow
  engine's `allowPermission`. Read-only snapshots must not reconcile run state;
  strict listings must surface corrupt history instead of skipping it.
- Optional desktop diagnostic sinks must be inert when absent or throwing.
  Correlate turns with generated operation IDs and emit fixed metadata once per
  meaningful boundary, never prompts, event payloads, paths, commands or errors.
  Keep diagnostic retention independent of authoritative run/transcript stores.
- Send model prompts only through `oneShot` with a catalog `promptId`, or a send site listed in
  `scripts/check-prompt-seam.mjs`. Build prompt text in `src/contracts`, never inline (`EVAL-1.1`).
- In headless mode, never wait for input. Treat `ask` as deny unless a flag allows the kind.
- Never pick an ACP "always" permission option.
- Headless runs are exactly one turn. Only the desktop app (`interactive` mode) sends follow-up prompts, and only after the previous turn ended.
- Never decide from an agent's message text whether it asked a question or is done.
- Never commit to project branches, merge Git branches, push, or remove a worktree
  without an explicit user command, except under the approved Core Heartbeat
  7-guard clean-worktree pruning rule (terminal `code60/*` worktrees with zero
  unpreserved changes or `discardedAt`, verified dead agent, unpinned, past
  minimum age, keeping `run.json` and `events.jsonl`). Desktop task snapshots may use internal refs.
  Authorized desktop requests automatically integrate isolated working-file edits
  through guarded journals; message Undo requires human confirmation. A project
  chat integrates straight into the project folder through those journals;
  concurrent chats' merges take turns per checkout and are three-way, so a
  conflict writes nothing and goes back to the worker. A staged workflow
  (approved exception) may commit to, merge between and remove
  only its own `code60/workflow-*` integration and lane branches and their
  worktrees under its state folder: it commits a lane when a verifier accepts
  the task, merges that lane into the workflow's integration branch, and
  removes a lane worktree only once all of its work is merged. It never
  touches a project branch, never pushes, and keeps a lane that holds
  unmerged work. Serialize
  complete preparation/write transactions per checkout. Direct-folder preimages
  reuse guarded filesystem reads and inverse journals without requiring Git;
  desktop owns their bounded private storage and manual-edit warning.
- Mark a run `interrupted` only when its owning process is gone. Never guess a different outcome.
- Write `run.json` atomically and append to `events.jsonl`. Create both with mode `0600`.
- The kernel (`src/core/kernel/`) measures active time and enforces per-turn deadlines. Whole-run budgets, retries, repair, durable queues and automatic recovery belong to layers above it, except the approved Core Heartbeat bounded reconciliation and hygiene rules.
- A workflow is a parent run record and each worker or verifier session is a child run linked to it (`RUN_RECORD_FORMAT` 2). `WorkflowEngine` runs on kernel sessions, turns, the permission gate, active time, the workspace, pause and resume, and the ledger; plans, verifiers, retries and repair stay in the engine. Only parent and child records are written as format 2; every other record stays format 1. `workflows.sqlite` is imported once at startup and renamed only after every workflow in it was imported; on any failure it stays in place and the failure is reported.
- Workflow and task state changes only in `transition()` (`workflow-machine.ts`: pure, tested without agents or Git). `workflow-state.ts` holds the saved shape and its queries, and `workflow-engine.ts` carries out what the machine decides. The lifecycle fields are `readonly` outside the machine: add an event, never assign them. On the path that drives a task, await `save` (`note` is for synchronous callers and callbacks), and stop work through the run's permit (`permit`, `step`) instead of another status check. A catch that reports nothing states why in a comment.
- The workflow engine was feature-frozen from 2026-12-15 until its owner lifted the freeze on 2026-12-16 for parallel Factory builds. Keep to the fixes that came with it: state changes only through `transition()` in `workflow-machine.ts`, awaited saves, no silent catches.
- Kernel files import only `agents`, `git`, `contracts`, `platform` and other kernel files; the rest of core imports the kernel only through `kernel/index.js`. `test/boundaries.test.ts` enforces this.
- Desktop may read saved orchestration history without starting agents, then
  explicitly restore or hand off an ended chat with trusted operating/task
  context. Retain typed transcript text separately from delivered instructions.
  Reuse process safeguards; historical evidence never establishes completion.

- Preserve prompt dispatch timestamps and record actual turn completion before persistence/cleanup. Optional turnEnd outcome/completedAt and terminal status turn/completedAt metadata distinguish timeout, cancellation and transport failure without changing execution outcomes. Keep older events readable; never infer successful completion after a crash.

- One-turn helpers (chat title, search summary, workflow draft, episodic memory, agent memory) run through the kernel's `oneShot`, which denies permission requests, bounds the reply and always stops the agent. Each helper keeps its own prompt, timeout, parsing and error wording, and none creates run records or worktrees.

- Run preparation/recovery may accept an already resolved configuration from desktop so it can enforce enabled-provider policy. Without that explicit argument, retain the existing scheduler config loading and defaults; core must not depend on desktop preferences or setup state.
- Default agents are every catalog agent in `STANDARD_AGENT_COMMANDS` (`contracts/provider-login.ts`), which the Providers catalog also reads; `config.json` agents override or add to them. Never keep a second agent list, so the CLI, scheduled jobs and the application agree.

- Diff preparation owns run validation and interrupted-run reconciliation; diff execution accepts a prepared worktree/base and optional abort signal without mutating run records.

- The internal requireIsolation preparation option rejects direct-folder fallback before records or agents are created. Scheduler defaults stay unchanged. Optional desktop history composition retains both stores without migration or schema changes.
- Explicit internal workspaceMode selects direct or required worktree preparation
  for Relay. Direct always uses the supplied directory, including inside Git;
  worktree never falls back. Reject direct together with requireIsolation or base.
  Omitting workspaceMode retains all internal preparation defaults.
- Interactive runs pass their startup cancellation signal into worktree creation.
  Shutdown before the agent starts is cancellation, not a failed task. Preserve
  scheduler Git calls and wait for started subprocess cleanup before settling.
- TaskLoop may bind an already captured baseline for a Relay task/target. Validate
  the commit identity, refuse rebinding, and never snapshot again for that binding.

## MCP production connections (phase 5)

Phase 5 supersedes the earlier deferred-runtime guidance. Dedicated mcp.json files
are authoritative; config.json.mcpServers has no reader or migration. Application
reuses its existing store and owns resolution, private exact-revision approvals and
session/turn authority. Core's optional resource hook creates fresh per-session
resources on new/load/resume/handoff/continuity replacement; helpers and scheduler
remain excluded. Gateway owns the private capability broker and injects the agents
transport port. The pinned MCP SDK belongs only to agents. Platform owns process
groups. Providers receive fixed stdio adapter descriptors and ephemeral capabilities,
never upstream definitions or credentials. No application-to-agents dependency.

Tools only; keep ACP permissions independent of turn authority. Revoke before
cleanup; never replay uncertain calls or resume HTTP transport automatically. Tests
only initialize/discover, with page ownership and stdio launch confirmation. Enable
and approval changes affect future connections; Disconnect/Reconnect are explicit.
Reconnect requires idle and provider load/resume support, previews every affected
connector, and sends no prompt. Keep JSON drafts and existing recovery evidence.
Credential references/OAuth require authentication until phase 6. Publish safe status
and payload-free notices only. Dedicated integrations and recovery GUI stay excluded.
