---
id: KB-OPS-018
title: Contributor Dev Telemetry
domain: operations
kind: runbook
status: active
summary: Turn on full-fidelity local telemetry while developing Code60, then let a coding agent read it with `npm run telemetry` to find errors, slow paths and runtime problems.
updated: 2026-12-04
code_refs:
  - src/platform/dev-telemetry.ts
  - src/contracts/dev-telemetry.ts
  - src/management/telemetry.ts
  - src/management/telemetry-analysis.ts
  - src/renderer/dev-telemetry.ts
  - src/core/run-telemetry.ts
related:
  - KB-OPS-003
  - KB-GOV-002
tags:
  - runbook
  - diagnostics
  - telemetry
  - performance
---

# Contributor Dev Telemetry

Dev telemetry is an opt-in record of everything Code60 does while you develop it, written for your own coding agent to read. It is off by default. The rules are `SEC-3.3.*` in [SECURITY.md](../../../SECURITY.md). It is separate from the user-facing diagnostic log ([KB-OPS-003](diagnostics.md), `SEC-3.2`), which stays narrow.

## 1. Turn it on

```bash
npm run dev -- --telemetry
```

Or set `CODE60_DEV_TELEMETRY=1` for any backend (`npm start`, `npm run shell`, a test). The backend prints `Code60 dev telemetry is on: <dir>` to stderr. `npm run dev -- --telemetry` also starts the backend with `--enable-source-maps`, so stack frames name `src/*.ts` lines; elsewhere, add `NODE_OPTIONS=--enable-source-maps` for the same result. Files go to `$XDG_STATE_HOME/code60/dev-telemetry`, which is `test-results/dev/state/code60/dev-telemetry` under `npm run dev`.

## 2. What it records

One JSONL file per process launch (`<start ms>-<launch>-<segment>.jsonl`), plus `current.json`. Records are `span`, `event`, `error` or `metric`, with `ts`, `proc`, `name`, optional `durMs`, `value`, `outcome`, `attrs`, `err` (message, stack with repo-relative frames, `cause` chain) and `ctx` (`runId`, `sessionId`, `traceId`, `spanId`, `parentSpanId`). Spans started inside another span carry its `traceId`, so an operation's git commands and ACP requests link to it.

| Area | Records |
| --- | --- |
| Gateway | `gateway.operation` (value and result, previewed past 16 KiB), `http.request`, `http.request_failed` (the cause behind a public error), `sse.connect`/`disconnect`, `gateway.swallowed` (background failures that are otherwise ignored), `log.*` (copies of diagnostic log records) |
| Runs | `run.event` (every event in `events.jsonl`, in full: prompts, messages, thoughts, tool calls), `run.turn`, `run.tool_call`, `run.permission_wait`, `store.append` |
| Agents | `acp.request` (method, params, result), `acp.request_failed` (the original error behind a fixed UI message), `process.spawn` (argv, cwd, exit) |
| Git | `git.command` (args, cwd, exit code, stderr) |
| Process | `process.event_loop_delay`, `process.memory`, `process.cpu` (every 10 s), `process.gc_pause` (≥ 20 ms), `process.uncaught_exception`, `process.unhandled_rejection`, `process.exit` |
| Browser | `renderer.error`, `renderer.unhandled_rejection`, `renderer.react_error`, `renderer.long_task`, `renderer.slow_interaction`, `renderer.navigation`, `renderer.operation` |
| Desktop shell | the same process records, plus `backend.stderr` |

`npm run telemetry -- names` lists every name and its meaning.

Not recorded: SQLite statement timing and Mission Control samples.

## 3. Read it (for agents)

`npm run telemetry` runs `code60 telemetry` from source. It reads the files directly and needs no running backend. It finds the directory from `--dir`, then `$CODE60_DEV_TELEMETRY_DIR`, then `./test-results/dev/...`, then `$XDG_STATE_HOME`. By default it reads the newest launch and any launch still writing during it (such as the shell).

| Goal | Command |
| --- | --- |
| Triage after reproducing a bug | `npm run telemetry -- summary --since 5m` |
| Every error, with stack and cause | `npm run telemetry -- errors` |
| Latency table | `npm run telemetry -- slow --name gateway.operation` |
| One run, prompt to turn end | `npm run telemetry -- run <runId> [--full]` |
| Raw records | `npm run telemetry -- tail --name git. --where exitCode=128` |
| Watch live | `npm run telemetry -- tail -f` |
| Machine-readable | add `--json` to any command |

`summary` ends with **Look here first**, a ranked list: crashes, then the most frequent errors, failing span groups (20% or more failed), slow p95s, event-loop stalls (p99 over 100 ms or max over 500 ms), GC pauses over 100 ms, heap growth, browser long tasks and dropped records. Each error group names its first repository stack frame, so the agent can open it directly.

A suggested loop for an agent:

1. Reproduce the problem with telemetry on.
2. Run `summary --since <window>` and pick the top item.
3. Open the error's frame, or run `run <runId>` / `spans --name <span>` to see its context.
4. Fix it, reproduce again, and check that the item is gone.

## 4. Limits and cleanup

- Each segment holds up to 64 MiB. All files together are capped at 256 MiB and kept for 3 days; older launches are pruned when a process starts or rolls over to a new segment.
- Strings are cut at 256 KiB and a record at 1 MiB. If more than 16 MiB is waiting to be written, new records are dropped and the count is written as `telemetry.dropped`.
- Delete everything with `npm run telemetry -- clear` (it asks first; `--yes` skips the question).

## 5. Adding instrumentation

Import `devTelemetry` from `src/platform` (any module except `renderer`, `bridge`, `contracts` and `commuter` may). Use `time(name, fn, attrs)` for async work, `span()` for work that ends in a callback, `error()` before you replace an error with a public message, and `swallowed(task)` instead of `.catch(() => {})`. While telemetry is off, every call is a no-op. Add new names to `DEV_TELEMETRY_NAMES` in `src/contracts/dev-telemetry.ts`.
