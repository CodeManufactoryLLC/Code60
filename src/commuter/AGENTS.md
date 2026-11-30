# Commuter (Code60 Agent)

`src/commuter` is Code60's built-in coding agent, vendored from
[code60-commuter](https://github.com/matthewholliday/code60-commuter) (MIT). It
embeds the pi coding agent in-process and serves it over ACP on stdio. Code60
launches it as the `code60` provider with `node dist/commuter/index.js`.

- Standalone leaf module: import only `@agentclientprotocol/sdk`,
  `@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent`. Never import
  other Code60 modules, and no other module imports this one; Code60 talks to it
  only as a child process over ACP.
- stdout is the protocol. Logs go to stderr and never include prompts or
  credentials.
- Keep pi in-process; never shell out to `pi --mode rpc`.
- Every pi session control must be reachable over ACP: one `Code60Session`
  method in `session.ts`, exposed as a `_code60/*` request in `agent.ts` and a
  slash command or config option. All paths call the same method.
- Prefer standard ACP updates; put Code60-specific data in `_meta.code60` or
  `_code60/*` notifications.
- No pricing logic of our own; `usage.ts` only aggregates pi's numbers.
- Credentials come only from the process environment (for example
  `OPENROUTER_API_KEY`) or pi's own settings. `createCode60Agent` takes
  `OPENROUTER_API_KEY` out of the environment at once and gives it to pi as a
  runtime key, so tools and MCP servers never inherit it (`SEC-4.2.20`).
  Missing or rejected credentials return JSON-RPC `-32000`.
- Tests live in `test/commuter/` and drive a real pi session on pi-ai's faux
  provider through an in-memory ACP client; add one for every new control.
