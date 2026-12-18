Verdict: the restore does NOT lose history and does NOT fail; no restore fix is needed (T3 should add a history regression test, not a restore fix).

# Claude Code restore and the stderr "Error" notice

Base: `origin/main` 5be18c6e. Adapter checked: `@agentclientprotocol/claude-agent-acp` 0.110.1 (the pinned release in `src/contracts/compatibility.ts`).

## Cause

The red notice is Claude Code's own timing log, not a failure. The adapter redirects `console.log` to stderr (`dist/index.js`) and logs `[session/create] sessionId=... phase=...` on every session start (`dist/session-timing.js`, `dist/v1/acp-agent.js`). It adds a `phase=resume-transcript` line and a `[session/query] ... resume=<sessionId>` line when it resumes a session, and an `[idle-compaction] skip: ...` or `armed` line each time a turn ends. Code60 keeps that output in the process's bounded, redacted stderr tail and writes it as a `stderr` run event only when a chat's session ends: `Run.end()` at `src/core/run.ts:1874-1875`. Quitting Code60, switching projects, Stop and a checkpoint rewind all close a live chat through `disposeChat`/`chat.shutdown()` (`src/application/host-chats.ts:620-626`, `:1180`, `:1464`), and `shutdown()` ends an idle run through `end()` (`src/core/run.ts:915-916`). The renderer then shows that event as a red "Error" notice (`src/renderer/chat-transcript.tsx` ~237). New chats show nothing only because their session has not ended yet. They write the same tail at the next quit, so after the next restart they look like "older" chats too.

## Correction to the Design's hypothesis

- Ends, not pauses. Chats never pause; `pause()` is used only by workflow runs (`src/application/workflows.ts`). For chats, the pause path at `run.ts:1005-1006` and the start-failure path at `run.ts:1198-1199` are not involved in a successful restore; the end path at `run.ts:1874-1875` is the trigger.
- Timing. In the usual case the notice was written by the previous Code60 process when it closed the chat at quit, so it sits just before the "Reconnected to the earlier agent session." note. A restored session writes its own tail, including the `resume-transcript` and `resume=` lines, when it later ends (at the next quit, project switch, Stop or rewind).
- A chat whose owner died without a clean shutdown (crash, kill) goes through `markInterrupted` (`src/core/commands.ts:39-60`), which writes a status event but no stderr, so that chat shows no notice.
- The classification fix in the Design still holds: a session that ends with a `finished` or `cancelled` outcome is routine output (`diagnostic`).

## Restore keeps history

Traced path: a reply in an ended chat calls `chat.restore(record.id)` (`src/application/host-chats.ts:893`), then `Run.restore()` (`src/core/run.ts:485-547`). It reads the saved `record.acpSessionId` and opens it with `openRecovery(spec, sessionId)`, which calls `open(..., restoreId)` (`run.ts:390-396`), then `launcher.restore` (`src/core/kernel/sessions.ts:92`) and `launch(spec, signal, restoreId)` (`src/agents/index.ts:43-81`), and finally `restoreSession`. The adapter advertises `sessionCapabilities.resume`, so Code60 sends `session/resume { sessionId: <saved id>, cwd: <same worktree> }` (`src/agents/acp-client.ts:817-833`). The adapter then calls `createSession(..., { resume: sessionId })` (`acp-agent.js:7467`), reads the stored transcript (`resume-transcript`), logs `[session/query] ... resume=<sessionId>` (`:7675`) and passes `resume` to the Claude Agent SDK (`:7879`). The SDK reloads the earlier conversation itself; Code60 replays nothing and sends only the new message.

- The session id is kept: `installSession` stores `session.sessionId`, which is the restored id (`run.ts:1361`).
- The status is `idle` with the reason "The ACP session was restored; review the worktree before replying." (`run.ts:532-535`), then `running` for the new turn. It is never `failed`.
- If the provider no longer has the session (JSON-RPC -32002), Code60 raises `AcpRestoreUnavailableError` and the chat hands off visibly: a fresh session in the same worktree with a ledger summary and a note that says so (`host-chats.ts:894-915`, `run.ts:556-600`). History is carried in the summary, not lost silently.

Evidence run: `npx vitest run src/agents/acp-client.test.ts test/desktop-recovery.test.ts` passed 72 of 72 tests. These include "restores via session/resume without creating a new session", "suppresses transcript replay from session/load", "maps a -32002 restore refusal to restore unavailable" and "restores a finished run and sends only the new message". No live Claude Code reproduction was run: it needs signed-in credentials, and a live agent run needs a private TMPDIR. The adapter behavior above was read from its installed 0.110.1 source.
