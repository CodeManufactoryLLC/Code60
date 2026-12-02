# Platform

Node-only leaf module for native process ownership, executable resolution, path
identity and private storage. Import no application modules or Electron. Export
through `index.ts`. Bridge, renderer and contracts must never import this module.

- `HostPlatform` (`host.ts`) is the host platform port (`KB-ARCH-009`). `host-darwin.ts` and
  `host-linux.ts` hold only what differs between the two; `host-posix.ts` holds what they share
  (signals, process groups, user identity). `open-no-follow.ts` holds the POSIX and Windows ways
  to open a file without following a final link. `host-fake.ts` is the in-memory fake:
  fixed properties come from the real adapter, effects are simulated and recorded.
  Add an operating-system difference as a port member, implement it in every adapter and the
  fake, and add a case to `test/support/host-contract.ts`. Never branch on `process.platform`
  in another module; `npm run check:platform-seam` fails it.
- `host-win32.ts` is the Windows adapter. Windows is not a supported host: `hostPlatform()`
  refuses it, and `hostAdapterFor` exists for the contract suite and the fake only. Where Windows
  has no equivalent yet the adapter fails closed, and a contract case checks that it does; never
  return a permissive answer.
- Open files outside this module through `hostPlatform().openNoFollow`, never with an open flag:
  Windows has no flag that refuses a final link.
- `win32-helper.ts` runs the Windows host helper (`native/windows/code60-host.cpp`), a standalone
  executable for what Node cannot ask Windows, such as an object's owner and access list. Each
  call is one short-lived process with an argument array. Add an operation to the helper only
  in the change that uses it, and keep its answers small and strictly parsed.
  `scripts/build-native.mjs` builds it, or the POSIX PTY helper, into `dist/platform`.
- `modes.ts` names every file mode and mode test. Other modules use these names, never an octal
  literal. A host without POSIX modes will ignore them and protect private data in its adapter.
- Private storage is private by its directory. Make directories through `storage.ts` (which
  calls the port's `makePrivateDirectory`), never with `mkdir` and a mode: on Windows only the
  helper gives a directory the access list its files inherit. Replace files through
  `atomicReplace` (the port's `replaceFile`), which rides out Windows sharing violations.
- `runningAdapter()` (`host.ts`) is the adapter for the machine this process runs on, Windows
  included. Only this module uses it, for its own storage primitives; never export it.
- Judge "safe from other users" through the port, never with mode bits: `ownedByCurrentUser`,
  `ownerOnly` and `othersCanWrite` take the path, so Windows can answer from the access list.
  POSIX-only ideas with no Windows meaning (the sticky bit, set-id bits) may still be tested on
  the mode, because Windows never reports them.
- The private-state lock's liveness endpoint is a socket file in `.live` on POSIX and a named pipe
  (`\\.\pipe\code60-live-<name>`) on Windows; a Windows owner record also carries its process's
  creation stamp. The lock protocol is the same on both, so `WriterLock.tla` still models it.
- On Windows `spawnOwnedProcess` runs the program through the helper's `run`, in a kill-on-close
  Job Object only the helper holds; stopping the helper ends the tree. Never run a `.cmd` or
  `.bat` file: `resolveCommand` runs an npm shim's script on Node and refuses the rest, because
  `cmd.exe` cannot be quoted safely.
- The credential helper reaches Keychain, Secret Service or Windows Credential Manager. Give it
  only `credentialHelperEnvironment` (names matched case-insensitively on Windows), never the
  backend's whole environment.
- PTYs are still a POSIX implementation called directly. They move behind
  port members when the Windows adapter is written; until then keep their operating-system
  branches inside this module.
- Payload archive, descriptor and acquisition implementations are shared source
  ES modules, consumed by the host packaging tools that build the Docker image.
  Keep them Node-only and validate them with the archive attack tests.
  When payload metadata declares directories, verify the complete unique list
  against actual extracted directory entries. Preserve acceptance of older
  descriptors without that field.
- There is no installer, updater, uninstaller, service registration or runtime process
  adoption in this module (`KB-ARCH-011`). `runtimeProcessExists` is a portable existence
  check only; it does not establish ownership.

- Never use blanket `shell: true` or unverified PID kills.
- Reject unsupported hosts before process launch; macOS and Linux are the only supported operating systems.
- Enforce finite startup/cleanup deadlines.
- Preserve POSIX process groups and grace periods.
- Retry failed cleanup verification without resending termination signals to
  a potentially stale process-group identifier.
- Fail closed when native identity, privacy or file containment cannot be verified.
- `lockPrivateState` is modeled in `architecture/tla/WriterLock.tla`. Keep its post-write
  sole-owner check; a change to the lock protocol must update the model and its regression
  tests in `private-state-race.test.ts`, and pass `npm run tla:check`.
- Derive per-user Code60 locations from `code60Paths` (`code60-paths.ts`); never join
  `XDG_*_HOME` or `~/.local` paths elsewhere. Relative or unsafe XDG values fall back to the
  default.
- Guarded configuration files use bounded same-handle byte reads and full-precision
  native identities. Reject linked/foreign/writable-by-others managed paths; retain
  fixed roots across awaits. Stage exclusively, sync, recheck, rename and sync the
  directory. Recovery may sync an already-published file without repeating rename.
  Never discard a replaced temporary or claim compare-and-swap against external
  editors. Checkpoint injection is a test I/O port, not diagnostic capture.
  Check cancellation immediately before rename/unlink; once publication starts,
  finish verification/sync so application can retain a safely recordable outcome.
- Use the diagnostic utility for best-effort credential redaction before clipping errors and bounded stderr. It is not a transcript scrubber or a PII anonymizer.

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

## MCP secure authentication (phase 6)

Phase 6 supersedes earlier deferred credential/OAuth text. Follow the MCP credential
and authorization ownership section in ARCHITECTURE.md. Keep secrets in the backend
native store or explicitly selected temporary RAM, never configuration, diagnostics,
records, browser storage or provider setup. Native keyring loading is platform-only,
in a bounded private-pipe helper; Linux must explicitly use Secret Service. Gateway
owns callback/private listener lifetimes; application owns page/revision/issuer/
resource/grant fences and injected transports. No application-to-agents edge.

OAuth uses reviewed registration, S256 and single-use five-minute callbacks. Keep
SDK authentication/replay disabled; a grant has one refresh, and uncertain exchanges
require explicit authorization. Revoke before cleanup/deletion, preserve tombstones
and unresolved ownership, and never reactivate old credential heads. Temporary
storage requires explicit consent and survives only until backend restart/sign-out.
Credential writes/forget/sign-out are narrow human operations with safe metadata;
there is no browser secret-read endpoint. Preserve existing JSON drafts/recovery.
Dedicated integrations, Code60 registrations/hosted auth and recovery GUI stay out.


Phase 7 preserves structured native startup codes in the backend error cause so
agents can classify failures without parsing paths/messages. Never serialize that
cause to browser status/reports. Application cleanup verification retries only
retained revoked handles; native process-group ownership rules remain unchanged.

Network policy failures carry only allowlisted native error codes for phase 7
network/TLS/deadline guidance; discard raw causes and payloads. Protocol consumers
must not infer authority or retry from these codes. Keep DNS/socket/redirect and
HTTPS policy unchanged.
