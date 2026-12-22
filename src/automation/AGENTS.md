# Automation

Backend-owned scheduler runtime. Depend only on core, contracts and platform,
through their public indexes. Never import application or gateway or expose a TCP listener.

- Serialize mutations and persist occurrence claims before any action launch.
- Never replay uncertain prompt work, retry skipped/failed occurrences or accumulate a backlog.
- Enforce per-action concurrency lanes and per-resource mutual exclusion (`repo:<dev>:<ino>`), holding slots until terminal execution state.
- Built-in `prompt` actions use mandatory worktrees, explicit saved deny-by-default policy, one headless
  turn, optional read-only `code60-code` codebase search tools bound to the pinned repository (with
  structured read-only permission approval), no external MCP servers, no implicit memory and no
  automatic worktree cleanup by the prompt executor itself. Gateway-hosted Core Heartbeat runs
  separately in its own bounded state store, inspects scheduler health/drift, may trigger verified
  `resolveBlock` after orphan confirmation, and applies distinct low-disk hysteresis without
  consuming the 5,000-entry user execution cap or bypassing manual `pausedAll`.
- Injected action handlers register through `startSchedulerRuntime` without importing `application` here; unregistered handlers fail closed (`handler_unavailable`). `prompt` is the only action type that runs; a saved job of any other type is removed and named once in the Inbox.
- Pin repository and provider identities. Treat missing/unsafe state as recovery,
  never permission to erase history or displace a live/unverifiable writer.
- Bound storage reads, protocol frames, clients and notices. Keep diagnostics
  fixed and free of paths, prompts, tokens and provider output.
- The scheduler runs only inside the backend. There is no standalone scheduler service and no
  OS service registration. Browser closure and interactive Stop all must not
  terminate scheduler-owned work; backend shutdown must stop it. Tests use fake agents and
  injected clocks.
- Scheduler status is read-only live health: a native state and an optional live status.
