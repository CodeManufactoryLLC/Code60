# Code Mode Phase 0 Findings

Status: complete, 2026-12-09. Evidence for [code-mode-plan.md](code-mode-plan.md) phase 0 and for the decision record [code-mode.md](../knowledge/architecture/decisions/code-mode.md) (`KB-ARCH-018`).

Environment for every measurement here: macOS on arm64, Node.js 24.22.0, `quickjs-wasi` 3.6.2 and `@earendil-works/pi-codemode` 1.8.0 as installed by this repository's lockfile. The spike scripts were throwaway and are not committed; phase 1 turns each case into a hermetic test.

## 1. Summary

| Question | Answer |
| --- | --- |
| Does QuickJS in WebAssembly meet the sandbox needs? | Yes. Every limit, isolation and cancellation case passed. |
| Does it add a dependency? | No new package enters the tree. `quickjs-wasi` and `pi-codemode` already arrive through `@earendil-works/pi-coding-agent`. Code60 would declare `pi-codemode` as a direct dependency. |
| Build or reuse the sandbox? | Reuse `pi-codemode` behind a Code60-owned port. A hand-written sandbox on `quickjs-wasi` is a proven fallback of about 100 lines. |
| Cost of a fresh sandbox per call? | About 19 ms with `pi-codemode`, about 14 ms hand-written. |
| Built-in agent double wrapping? | Not a problem. Servers Code60 passes over ACP are already declared `direct` there. |
| OpenCode double wrapping? | Real. OpenCode always wraps servers passed over ACP. Recommended: leave Code60 Code Mode off for OpenCode at first, since its own Code Mode already does the job (section 4). |
| Does approving `execute` as a whole fit `SEC-*`? | Yes, with seven conditions (section 5). One risk the plan named does not exist; one it missed does. |

## 2. Sandbox spike

### 2.1 Hand-written sandbox on `quickjs-wasi`

One worker thread and one VM per call. The guest sees `tools.<server>.<tool>(args)`, built from a single host function that posts a message to the host thread. The host runs the tool and posts the answer back.

| Case | Result |
| --- | --- |
| Compose: one search, then two reads with `Promise.all` | Correct value, call log of three entries, 66 ms including 40 ms of simulated tool time |
| Tool error caught by the script | Script continues; log shows `error` |
| Tool error not caught | `ok: false` with the tool's message; log keeps the earlier successful call |
| Unknown tool | Rejected inside the script |
| Script throws; syntax error | Reported with name and message |
| CPU loop, 300 ms limit | `InternalError: interrupted` at 314 ms |
| Tool that never answers, 300 ms limit | Host deadline ends the worker at 802 ms (limit plus 500 ms grace); log shows `pending` |
| Memory, 32 MiB limit | `InternalError: out of memory` in 116 ms |
| Unbounded recursion | WebAssembly trap (`memory access out of bounds`), caught on the host; the VM is discarded anyway |
| Call budget of 5 | Sixth call rejected inside the script |
| Ambient authority | `process`, `require`, `fetch`, `setTimeout`, `setInterval`, `WebSocket`, `Worker`, `WebAssembly` are all `undefined`; the bridge functions are removed from globals after setup |
| Globals beyond the language | `performance`, `btoa`, `atob`, `queueMicrotask`, `DOMException`, plus our `console` and `tools` |
| Dynamic `import("node:fs")` | Rejected: no module loader |
| `eval` and `new Function` | Work, but only reach the same empty global scope |
| State between two calls | None: a global and a prototype change made in call one are absent in call two |
| Cancel during a CPU loop | Ended in 101 ms after a 100 ms abort |
| Host event loop during a 500 ms CPU loop | 46 of 50 expected 10 ms ticks: the backend stays responsive |
| Fresh sandbox per call, 30 runs | 13 ms minimum, 14 ms median, 14 ms maximum |
| Eight sandboxes at once | 41 ms in total |

Two facts that shape the design:

- **QuickJS runs synchronously.** A script must run in a worker thread, or a spinning script blocks the backend. The interrupt handler alone is not enough: it cannot fire while the script awaits a tool that never answers, so the host also needs its own deadline that terminates the worker.
- **The compiled WebAssembly module is reusable.** Compiling once and instantiating per call is what makes a fresh sandbox cheap.

### 2.2 `pi-codemode` as a library

`@earendil-works/pi-codemode` describes itself as "Sandboxed JavaScript execution where the only capability is calling injected tools". It is MIT licensed, depends only on `quickjs-wasi`, and exports a `CodemodeSandbox` class plus `renderDeclarations`, which turns MCP input schemas into TypeScript declarations.

The same cases, run through `CodemodeSandbox` with a 400 ms limit and a 32 MiB memory limit:

| Case | Result |
| --- | --- |
| Compose | Correct value; output items; call log with name, status and duration |
| Uncaught tool error | `kind: "script"` with the tool's message |
| CPU loop | `kind: "timeout"` at 401 ms |
| Tool that never answers | `kind: "timeout"` at 402 ms; the tool's abort signal fires and the log shows `cancelled` |
| Memory | `InternalError: out of memory` |
| Unbounded recursion | A catchable `RangeError`, better than the raw trap |
| Ambient authority | `process`, `require`, `fetch`, `setTimeout` are `undefined` |
| State between two calls | None. `store()` exists, but it only reports writes to the host; a host that ignores them keeps nothing |
| Cancel | `kind: "aborted"` at 81 ms after an 80 ms abort |
| Fresh sandbox per call, 20 runs | 18 ms minimum, 19 ms median, 20 ms maximum |

`renderDeclarations({ tools })` produced, for a tool with a required string and an optional integer:

```ts
declare const tools: {
  /** Search the docs. */
  docs__search(args: {
  // @integer
  limit?: number;
  q: string;
}): Promise<unknown>;
};
```

Gaps Code60 must fill itself when using it:

- **No call budget.** The library records calls but does not cap them. Code60 counts in its own tool wrapper.
- **No default memory limit.** Code60 must pass `memoryLimitBytes`.
- **Default time limit is 300 s.** Code60 passes the turn's remaining time.
- **Flat tool names.** Tools are `tools.<identifier>`, not `tools.<server>.<tool>`. The natural name is `tools.<server>__<tool>`.
- **Extra globals.** `store`, `load`, `text`, `image`, `exit` and `ALL_TOOLS` are always present. Code60 ignores `storeWrites` and documents only what it supports.
- **Packaging.** The worker file and `quickjs.wasm` must be on disk in the desktop package. They already are, because the built-in agent needs them; `workerUrl` and `wasm` options exist if bundling changes that.

### 2.3 Recommendation

Use `pi-codemode` behind a small Code60 port (`run(code, tools, limits, signal)` returning value, output and call log). Reasons: it is already shipped and pinned with the built-in agent, it handles the worker protocol, abort signals, output capping and the recursion trap, and it includes the declaration renderer the plan would otherwise write. The port keeps the choice reversible: the hand-written version in 2.1 passed the same cases.

## 3. Built-in Code60 Agent

- pi's own Code Mode is a tool named `codemode`. It is registered inactive and switched on by pi's MCP extension only when a server uses the `codemode` exposure.
- Servers Code60 passes over ACP are registered with `exposure: "direct"` ([src/commuter/mcp.ts](../src/commuter/mcp.ts)). The two `code60_code` tools would therefore appear as ordinary top-level tools with no nesting.
- pi's `codemode` can still become active if the person's own pi `mcp.json` lists servers. Then the model would see two script tools. Phase 2's smoke test checks for this; if it happens, the fix is to stop registering `createCodemodeExtension` in [src/commuter/agent.ts](../src/commuter/agent.ts) when Code60 Code Mode is on. The plan's blanket "drop the extension" is no longer assumed.
- In pi, every inner call of its `codemode` tool passes through the same tool hooks as a direct call, so Code60's permission extension sees each one. That is stricter than the owner's decision for Code60 Code Mode and applies only to pi's own tool.

## 4. OpenCode

Source: the installed OpenCode 2.4.2 binary (read, not run against a model), the OpenCode documentation and its release notes. Neither off-switch below was tested live.

- **Code Mode is OpenCode's default.** MCP tools are called as `tools.<server>.<tool>(args)` inside its `execute` tool, and a `search()` function inside `execute` finds tools. It first appeared, opt-in, in 1.17.14.
- **Servers passed over ACP always get Code Mode.** OpenCode builds the server entry from command, arguments and environment only, so an ACP client cannot mark a server as direct.
- **Two off-switches exist, both in OpenCode configuration.** A per-server `codemode: false`, and denying the `execute` permission, which makes every tool direct (added in 2.2.0). The second can be injected per process through the `OPENCODE_CONFIG_CONTENT` environment variable on `opencode acp`, without touching the person's files. It would also change how the person's own OpenCode servers and built-in tools are exposed.
- **`execute` is a reserved tool name in OpenCode.** The binary contains the error text 'Tool name "execute" is reserved for CodeMode'. Whether it applies to a namespaced MCP tool could not be confirmed.
- **What Code60 sees over ACP.** Tool call updates for `execute` carry the `code` string as raw input, with kind `other`. Permission requests for nested calls are shown on the `execute` row.

Three options for OpenCode:

| Option | Effect | Cost |
| --- | --- | --- |
| A. Leave Code60 Code Mode off for OpenCode | OpenCode's own Code Mode serves the same connectors with nearly the same syntax | Call log and attribution stay as they are today for OpenCode |
| B. Inject an `execute` deny | Code60's two tools become direct tools, as in every other harness | Untested; overrides part of the person's OpenCode setup for Code60 sessions |
| C. Nest | Works with no configuration | The model writes a script as a string inside another script: `tools.code60_code.code60_execute({ code: "..." })` |

Recommendation: A for the first release, and test B live in phase 2. C is the worst of both. This is an exception to "on by default for every harness" and needs the owner's decision.

Because of the reserved name, and to match Code60's other tools, the two tools should be named `code60_search_tools` and `code60_execute`, not `search` and `execute`.

## 5. Security review of "approve `execute`, no inner-call checks"

Reviewed against [SECURITY.md](../SECURITY.md) sections 1.3, 2, 3 and 4.3.

### 5.1 What the plan got wrong

- **"Always allow" does not widen.** `SEC-2.2.1` already forbids Code60 from granting an always-allow option; it answers once only. The plan's risk about "always allow" covering every tool cannot occur through Code60. A provider's own allow rules, set outside Code60, can still pre-approve `execute`; Code60 never sees those requests (`SEC-2` scope note), and that is true of every tool today.
- **Unread scripts are the default everywhere, not only for workers.** `SEC-2.1.4` turns auto-approval on by default for orchestration chats and their workers. A person reads a script only after turning auto-approve off, or in a manual run (`SEC-2.1.1`).

### 5.2 Findings

| # | Finding | Rule | Condition for phase 3 |
| --- | --- | --- | --- |
| 1 | A script must not reach a tool the session would not get directly. Workers must not get orchestration tools; memory, incident and GitHub tools have their own audiences and confirmations. | `SEC-1.3.4`, `SEC-1.3.8`, `SEC-1.3.10`, `SEC-4.5.7` | The `tools` catalog is built from the session's own direct tool set and then narrowed. Every Code60 tool is direct-only unless it opts in. Tests assert the catalog per role. |
| 2 | Inner calls must stop when the owning turn ends. | `SEC-4.3.3` | Ending, cancelling or timing out the turn aborts the sandbox and every in-flight inner call. Revoking the capability does the same. |
| 3 | Code60 must not replay. A script can still loop over a failing call. | `SEC-4.3.6` | Code60 never re-runs a script. A call budget bounds loops. The tool description tells the model not to retry a failed call that may have had an effect. |
| 4 | A manual run auto-allows the kinds `read`, `search`, `think` and `edit`. The provider chooses the kind it reports for an MCP call. | `SEC-2.1.1` | Where Code60 can identify the call as `code60_code` `execute`, it treats it as needing a prompt in manual runs whatever kind is reported. Phase 2 records the reported kind per harness. |
| 5 | A scheduled job's allowlist would cover every connector if it could list `execute`. | `SEC-2.1.2`, `SEC-2.1.3` | Scheduler and helper sessions receive no Code Mode, as they receive no connectors today. |
| 6 | Model-written code now runs inside the backend process, which holds connector credentials in memory. | `SEC-4.3.2`, `SEC-4.3.8` | The sandbox imports nothing but the tool bridge, runs in its own worker with memory, time and call limits, and is destroyed after each call. No credential, path or endpoint is ever passed into it. |
| 7 | Scripts and tool results are payloads. | `SEC-3.1.2`, `SEC-3.2.5` | They are stored only in the run's transcript, never in diagnostic logs. Diagnostics carry fixed codes, counts and durations. |

### 5.3 Residual risks to accept

- **One decision covers a chain.** With auto-approve off, a person used to see each connector call. Now they see one script, which may read from one connector and write to another. The approval card must show the whole script, and the call log must show what ran.
- **A worker thread is not a process boundary.** WebAssembly memory safety and the absence of imports are the isolation. Moving the sandbox to a child process is possible behind the same port and costs start-up time. Recommended: worker thread for the first release.
- **How each harness shows `execute`.** A harness that truncates the `code` argument in its permission request weakens the review. Phase 2 records this per harness.

### 5.4 Proposed stipulations

New subsection `4.6 Code Mode` in SECURITY.md, added with tests in the pull request that first exposes connectors to scripts (`CON-4.1.3`):

- `SEC-4.6.1` Code Mode MUST run each script in a new sandbox that has no filesystem, network, process, module or timer access, and whose only capability is calling the tools offered to it.
- `SEC-4.6.2` Code Mode MUST offer a script only tools that the same session would receive directly, and MUST NOT offer a Code60 tool that changes Code60 state or that requires its own confirmation.
- `SEC-4.6.3` Code Mode MUST enforce limits on a script's run time, memory, number of tool calls and returned size, and MUST end the script and its in-flight tool calls when its owning turn ends or its capability is revoked.
- `SEC-4.6.4` Code Mode MUST NOT run a script a second time on its own, and MUST return the ordered list of tool calls a script made, including after a failure.
- `SEC-4.6.5` A permission request for a script MUST show the whole script, and one decision MAY cover every tool call that script makes.
- `SEC-4.6.6` Scheduler and helper sessions MUST NOT receive Code Mode.
- `SEC-4.6.7` Scripts, their results and tool arguments MUST NOT enter diagnostic logs.

## 6. Changes this makes to the plan

1. Section 3.2: the engine is confirmed, and the sandbox comes from `pi-codemode` behind a port, not a new implementation.
2. Section 2 and 3.3: tool calls are written `tools.<server>__<tool>(args)`.
3. Section 3.4: the "always allow" consequence is removed; unread scripts are the default for chats too.
4. Section 3.8: the built-in agent needs no change unless the smoke test shows two script tools.
5. Section 4: the declaration generator is `renderDeclarations`, so `src/contracts` holds only schemas, limits and text.
6. Phase 1 shrinks to the port, the limits and the tests.
7. Section 2: the tools are named `code60_search_tools` and `code60_execute`.
8. Section 3.8 and 3.9: OpenCode starts with Code60 Code Mode off, pending the owner's decision and a live test of the `execute` deny route.

## 7. Noticed in passing

[COMPATIBILITY.md](../COMPATIBILITY.md) lists OpenCode `1.19.6`, [MCP.md](../MCP.md) describes OpenCode `2.2.6`, and this machine has `2.4.2`. Not changed here.
