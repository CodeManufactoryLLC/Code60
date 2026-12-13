# Electron desktop implementation plan

Convert Code60 from a Docker-distributed browser application into Electron desktop
apps for macOS, Windows and Linux, on x64 and arm64.

This plan sequences the work. The decisions themselves live in four accepted ADRs:

- `KB-ARCH-008` [Electron shell around the Node backend](../knowledge/architecture/decisions/desktop/electron-shell.md)
- `KB-ARCH-009` [Host platform port and OS adapters](../knowledge/architecture/decisions/desktop/host-platform-port.md)
- `KB-ARCH-010` [Layered cross-platform CI](../knowledge/architecture/decisions/desktop/cross-platform-ci.md)
- `KB-ARCH-011` [Desktop distribution targets and retired channels](../knowledge/architecture/decisions/desktop/desktop-distribution.md)

No phase is authorized for implementation by this document. Each phase is its own
pull request or short series, and each must pass `npm run check:pr`.

## Lessons this plan is built around

1. **Build time.** macOS and Windows runners must execute the smallest suite that
   can detect an OS difference, and must not gate ordinary pull requests.
2. **Separation.** OS-native behavior must sit behind one seam with its own tests,
   so a failure on a real machine points at one module.

## Agreed decisions (2026-12-01)

- The Docker image is retired.
- The CLI installer (`setup`, `update`, `uninstall`) is removed.
- Scheduled work continues through a tray keep-alive and an opt-in login item.
  The `launchd` and `systemd` services are removed.
- The first release covers five targets: macOS arm64, Windows x64 and arm64,
  Linux x64 and arm64.
- Intel Mac is not supported. The pinned embedding runtime ships no macOS x64
  binary, and no fallback was pursued.

## Phase 0: governance (complete)

Record the accepted direction without describing unbuilt things as shipped.

Done:

- The four ADRs are `active`.
- `ARCHITECTURE.md` states the accepted direction, links the ADRs, and says the
  rest of the document describes the shipped system.
- `AGENTS.md` points agents at the ADRs and this plan.
- `COMPATIBILITY.md` lists the planned targets, with no support tier.
- `KB-ARCH-002`, `KB-ARCH-003` and `KB-ARCH-006` link to the ADRs; the deployment
  page notes the planned desktop deployment.

Deliberately not changed in phase 0, because governance requires each of these
to land with the code it describes:

- **The C4 model and the module table.** `npm run c4:check` requires the model to
  match the directories under `src/` one to one, so `src/shell` cannot be modeled
  before it exists (`CON-3.1.2`).
- **`SEC-*` stipulations.** A changed security requirement must arrive with its
  rationale and test coverage in the same pull request (`CON-4.1.2`, `CON-4.1.3`).
  The stipulations also still bind code that exists until later phases remove it.
- **Support tiers.** A row cannot claim a tier without CI evidence (`CON-7.1.4`).

**Exit (met):** `npm run kb:check`, `npm run c4:check`, `npm run check:instructions`
and the compatibility and boundary tests pass, and no governance document
contradicts an ADR.

## Governance amendments by phase

Each amendment lands in the pull request that changes the code it governs.

| Phase | Document | Amendment |
| --- | --- | --- |
| 1 (done) | `SECURITY.md` | `SEC-4.4.2` and `SEC-1.2.7` rewritten: no update command, no OS service. |
| 1 (done) | `ARCHITECTURE.md`, C4 | `management` and `platform` roles lose the installer and services; the model loses the OS supervisor and the CLI lifecycle flow. |
| 1 (done) | `COMPATIBILITY.md` | Two native-install rows replaced by one from-source row at Tier 3. |
| 2 (done) | `KB-GOV-002`, `src/platform/AGENTS.md` | `TEST-1.8.1` to `TEST-1.8.3` added; the port is described. |
| 3 (done) | `ARCHITECTURE.md`, C4, `test/boundaries.test.ts` | `src/shell` added as the 13th module, with the shell container and the desktop deployment view. |
| 3 (done) | `SECURITY.md` | Section 1.6 for the shell (`SEC-1.6.1` to `SEC-1.6.10`); `SEC-1.2.7` allows the opt-in login item. No preload and no native folder picker were added. |
| 3 (partly) | `COMPATIBILITY.md` | Pinned Electron and bundled Node.js stated. Desktop rows wait for a green L2 run to cite. |
| 4 | `SECURITY.md` | Windows wording for stipulations that name POSIX mechanisms: `SEC-3.1.1`, `SEC-3.2.7` (modes), `SEC-4.3.5`, `SEC-4.2.15` (process groups), `SEC-4.3.15` (`O_NOFOLLOW`), `SEC-4.2.12` (install path), `SEC-4.2.18`, `SEC-4.3.8`, `SEC-4.5.1` (credential store). |
| 4 | `COMPATIBILITY.md` | Move native Windows out of the unsupported row. |
| 5 | `SECURITY.md` | Rewrite section 4.4 for the Electron updater. Remove `SEC-1.2.11`. Review the environment-supplied key and token clauses in `SEC-4.2.19`, `SEC-4.2.20` and `SEC-4.5.2`. |
| 5 | `COMPATIBILITY.md`, C4 | Remove the Docker row and the Docker deployment view; promote desktop rows to the tier their evidence backs. |

## Phase 1: subtraction (complete)

Removed code that the desktop app replaces, before defining the platform port.

Done:

- Removed the CLI installer (`setup`, `update`, `uninstall`), install and removal
  state, shell integration, the bootstrap build, the npm tarball packaging and
  their acceptance scripts and tests.
- Removed `launchd` and `systemd` registration from `platform`, `gateway` and
  `automation`, the standalone scheduler entry point, and the `service` command.
- Removed the uninstall-preparation path through the gateway, scheduler,
  workflows and application controller.
- Removed runtime process adoption (`runtime-process.ts`, the Linux and macOS
  process identity inspection), which only the uninstaller and service code used.
- The CLI keeps `status`, `open`, `pairing`, `roots`, `usage` and `heartbeat`.
  `open` no longer starts or waits for a backend.
- Scheduler status in the interface is read-only live health; the "Background
  service registration" health check is gone.
- Governance: `SEC-1.2.7` and `SEC-4.4.2` amended, the two native-install rows in
  `COMPATIBILITY.md` replaced by one from-source row at Tier 3, the C4 model and
  pages updated, four installer runbooks deleted, capability references
  regenerated.

Kept on purpose:

- The payload pipeline (`package:payload`, `test:payload`, `verify:artifact`,
  `src/platform/payload-*.mjs`). The Docker image is built from the payload, so
  it goes when Docker goes, in phase 5.
- `src/platform/installation-files.ts`, reduced to the file-identity helpers
  that other modules still use. Rename it when the port is defined in phase 2.

**Exit (met):** `npm run check` passes and `npm run check:unused` is clean. The
browser journeys and the Docker image acceptance still have to be run in CI or
the development container; see the pull request for what was run locally.

## Phase 2: seam hardening (complete, with items carried forward)

Done:

- `HostPlatform` port in `src/platform/host.ts` with `darwin` and `linux`
  adapters over a shared POSIX base, and named file modes in `modes.ts`.
- `npm run check:platform-seam` ratchet, part of `npm run check`. The baseline
  went from 164 occurrences in about 45 files to 4 signal names in the two
  standalone child entry points (`src/commuter/index.ts`,
  `src/agents/mcp-adapter.ts`), which stay free of the platform import closure.
- Adapter contract suite (`test/support/host-contract.ts`) run against the real
  adapter and against the in-memory fake (`createFakeHost`) of each OS.
- Core process tests moved onto the fake; the POSIX process tests moved into
  `src/platform`.
- L1 `platform` CI job on `ubuntu-24.04` and `macos-15` with a ten-minute
  timeout, selected by `ci-impact.mjs` only for changes that can affect the OS
  seam. Backend changes outside `src/platform` do not select it.
- Governance: `TEST-1.8.1` to `TEST-1.8.3`, `KB-ARCH-009` and `KB-ARCH-010`
  updated to what was built.

Carried forward:

- **Platform internals.** Guarded writes, the private-state lock, PTYs and the
  credential store are still POSIX implementations inside `src/platform`. They
  become port members in phase 4, when the Windows adapter needs them.
- **Per-OS flake containment** (a platform field in the quarantine list and the
  flake ledger, and the nightly hunt on every OS) from `KB-ARCH-010` section 2.7.
- **First CI run of the `platform` job.** It has passed locally on macOS arm64
  only; its ten-minute budget is unverified on hosted runners.

**Exit:** met for the seam (no OS construct outside `src/platform` except the two
standalone entry points) and for routing. The contract suite passing on both
hosted runners inside the budget is still to be confirmed by CI.

## Phase 3: shell on macOS and Linux (built; CI evidence pending)

Done:

- `src/shell`, the 13th module: backend supervisor, window confined to the backend
  origin, tray and application menu, single-instance lock, opt-in login item,
  pairing switch and pairing code dialog. Only `shell` may import `electron`,
  and it depends on `platform` only.
- The management client moved into `platform`, so the shell never loads the gateway.
- `SEC-1.6.1` to `SEC-1.6.10`, with unit tests for every decision and a source pin
  for the Electron entry point.
- `npm run shell` and `npm run test:shell`: the shell from a source checkout, and
  a real-Electron smoke test of it.
- `npm run package:desktop` and `npm run test:desktop`: an unsigned package with
  the payload as its backend and Node.js 24.22.0 bundled, and a smoke test of the
  packaged app. Both pass on macOS arm64.
- `linux-arm64` added as a payload target.
- `.github/workflows/desktop.yml`: the L2 job for macOS arm64, Linux x64 and
  Linux arm64, on pushes to `main` and nightly.

Not done, or not verified:

- **Linux packages have never been built or run.** Only macOS arm64 was built
  and smoke-tested, locally. The L2 workflow has not run.
- **No native folder picker.** It needs a preload bridge; the in-page chooser stays.
- **Package size.** About 1.7 GB unpacked, because the payload carries every
  production dependency. Splitting interface-only dependencies out of the
  payload is a separate change.
- **Linux C library floor.** The PTY helper is compiled on the CI runner, so it
  needs that distribution's C library or newer.
- **Tray on stock GNOME.** The actions are also in the application menu; the
  no-tray experience is untested.

**Exit:** L2 green on all three targets for seven consecutive nights is still to
come. Closing the window keeps the backend running and Quit stops it: verified
from source and in the macOS package.

## Phase 4: Windows (done)

In this order, each step gated on the one before:

1. Write the `win32` adapter and host helper (Job Objects, ConPTY, owner-only
   ACLs, Credential Manager, command shims). Add Windows to L1.
2. Run the backend headless on Windows with an ordinary browser. Run the browser
   journeys against it once, by hand or in a diagnosis job.
3. Accept `win32` in `assertSupportedPlatform`.
4. Package for Windows x64 and arm64 and add both to L2.

Done so far (step 1, first slice):

- `host-win32.ts`: the port implemented with tools that ship with Windows.
- The contract suite judges paths by the adapter's operating system.
- Windows added to the L1 `platform` job, which now runs `npm run test:platform`
  there as on macOS and Linux.
- The Windows host helper (`native/windows/code60-host.cpp`), built by
  `scripts/build-native.mjs`, answers owner and access-list queries. The port's
  ownership checks take the object's path, and the `ownership` gap is closed.
- The port's open flags are replaced by `openNoFollow`, an operation each
  adapter implements. Windows checks the entry before the open and the handle
  against it afterwards. The `no-follow` gap is closed, and the harness no
  longer declares any gap.
- Private storage: the port makes private directories (`makePrivateDirectory`)
  and replaces files (`replaceFile`). On Windows the helper creates each
  directory with the user as owner and a protected access list that files
  created inside inherit, and a replace retries sharing violations within a
  deadline. `verifyPrivateSync` and the private-directory health probe ask the
  port. Windows data folders default to `%APPDATA%\code60` for configuration
  and `%LOCALAPPDATA%\code60` for state and data; `XDG_*` still overrides.
  `SEC-3.1.1` and `SEC-3.2.7` carry Windows wording.
- Guarded writes and installation files go through the port: ownership,
  owner-only and a new `othersCanWrite` check (POSIX group and other write
  bits; on Windows the helper's access-list answer, where only adding entries
  to a directory, as on a drive root, does not count, and app-package
  identities count as the user), `openNoFollow`, `replaceFile` and a new
  `syncDirectory` (a no-op on Windows, which cannot open a directory from
  Node). `SEC-4.3.15` carries Windows wording.
- The private-state lock and private JSON work on Windows with the same lock
  protocol. Privacy checks, opens and directory flushes go through the port.
  The liveness endpoint is a named pipe (`\\.\pipe\code60-live-<name>`) that
  exists only while its owner listens, and lock records carry the owner's
  creation stamp (`processCreated`, from the helper's `identity`), so a reused
  process ID is told apart. "Owned by the current user" on Windows accepts the
  token's default owner too, which is the user unless the token is elevated.
  The lock is exercised across processes on every runner.
- Owned processes on Windows: `spawnOwnedProcess` starts the program through
  the helper's `run`, inside a kill-on-close Job Object that only the helper
  holds, so the whole tree ends when the program exits, the helper is stopped
  or Code60 exits. A polite stop closes the program's input; the helper is
  stopped after the grace period. `resolveCommand` accepts Windows, looks bare
  names up on PATH with PATHEXT, runs an npm command shim's script on Node and
  refuses any other batch file. `mergeSearchPath` follows the running
  system's rules. `SEC-4.3.5` and `SEC-4.2.15` carry Windows wording.
- The credential store works on Windows: the helper uses Credential Manager
  through `@napi-rs/keyring`, and its environment allowlist names what a
  Windows Node process needs (system root, profile folders), matched
  case-insensitively. A real Credential Manager round trip runs on the
  Windows runner. `SEC-4.2.18`, `SEC-4.3.8` and `SEC-4.5.1` name the
  operating-system credential store instead of Keychain and Secret Service.
- Terminals work on Windows: the helper's `pty` mode runs the shell on a
  pseudo-console (ConPTY) in a kill-on-close Job Object and speaks the POSIX
  helper's protocol (stdin in, rendered output on stdout, control lines on
  file descriptor 3), so `pty.ts` only chooses the helper. A stop closes the
  pseudo-console, which sends the shell a close event, and ends the job after
  a grace period. Building the helper needs Windows SDK 10.0.17763 or later.
- `src/platform` tests run on Windows. Private fixtures come from the port's
  `makePrivateDirectory` instead of `mkdtemp`, whose folder inherits the
  temporary folder's access list; shared or writable-by-others fixtures set an
  exact security descriptor (`test/support/private-fixtures.ts`). Cases with no
  Windows meaning (signals and process groups, `/bin/sh` job control, socket
  files, `/proc`) are skipped there with their reasons, and PowerShell twins
  cover the terminal cases that have one. This found a helper bug: a shell
  that exited by itself was never reported, because the exit line waited
  behind the control thread's pending read on the same synchronous pipe; the
  helper now cancels that read first.
- Tree stops without `taskkill`: the helper's `stop-tree` ends a process and
  its descendants, found by parent ID and creation time so a reused ID is
  never taken for a child. An owned process is stopped by closing the
  helper's control channel (file descriptor 3); the helper, in `run` and
  `pty` alike, reports the exit only once its job is empty, so a stopped
  program no longer holds its working folder.

Step 2 (done): the backend runs headless on Windows behind a development
switch, `CODE60_WINDOWS_PREVIEW=1`, which lets `hostPlatform()` and
`assertSupportedPlatform` accept Windows until step 3 makes it the default.
Run once by hand against a browser on Windows 11 with the scriptable fake
agent: provider setup, Relay and project chats, a worker dispatched into its
own Git worktree and integrated back, the folder chooser, a terminal, the
management CLI and a clean stop. What it took:

- Paths: browser contracts accept either host's absolute form
  (`isAbsoluteLocalPath`); the backend checks roots, folders and codebase
  search directories with its own system's `isAbsolute`; `PATH` splits on the
  system's delimiter; built web assets are keyed by URL path whatever the
  separator; the folder chooser joins a Windows root with backslashes.
- Database, memory and MCP journal checks ask the port (`othersCanWrite`,
  `ownerOnly`) instead of POSIX mode bits. A new port property,
  `permissionModes`, says whether a recorded mode means anything (false on
  Windows, where Node reports `0o666`). `specialOrSharedWrite` became
  `hasSpecialBits`.
- The helper reaches paths past `MAX_PATH` through their extended-length form,
  so project chats and worktrees nested under the data folder work.
- A program that cannot start (Windows refuses a working directory longer than
  `MAX_PATH`) is reported as a failed start instead of crashing the backend
  through an unhandled pipe error.

Step 3 (done): Windows is a supported host. `hostPlatform()`,
`assertSupportedPlatform` and `resolveCommand` accept `win32`, the
development switch is gone, the package manifest lists `win32` (so the Windows
runner installs without `--force`), and `COMPATIBILITY.md` lists Windows x64
from source at Tier 3.

Step 4 (done): Windows x64 and arm64 are desktop targets. `package:desktop`
builds a per-user NSIS installer (unsigned, no administrator rights) with the
pinned Node.js zip (`node/bin/node.exe`), and the L2 `desktop.yml` job builds
and smoke-tests both targets on native runners (`windows-2025`,
`windows-11-arm`). The payload accepts `win32-x64` and `win32-arm64`, and
`resolveCommand` runs the `npm.cmd` that ships with Node.js as well as
package shims.

Windows results come from the CI runner and from a contributor's Windows 11
machine; there is no Windows machine in the project's own infrastructure. The
application's own unit tests still assume POSIX on Windows; only
`src/platform` runs there in CI.

**Exit:** the contract suite passes on Windows with no declared gaps inside the
budget, and the rest of `src/platform` runs on the Windows runner; L2 builds
and smoke-tests both Windows targets. The phase is done when that work is
merged and green, with no waiting period.

## Phase 5: release

Windows' share, after the phase 4 handoff of 2026-12-02. Items marked "open
pull request" are written and await review:

- Shell: the backend is recognised behind the Windows host helper; a second
  launch with `--quit` stops the app and its backend cleanly; Windows icon; the
  header stands in for the title bar (open pull requests).
- L2 takes the Windows installer through install, launch, quit and uninstall and
  checks that data is kept (open pull request).
- Git: Code60 turns on `core.longpaths` for its own calls and for repositories it
  creates worktrees in; line endings stay with each repository's
  `.gitattributes` (open pull request).
- Providers: Claude Code, GitHub Copilot CLI, Factory Droid and OpenCode are
  pinned for Windows x64 and arm64; Antigravity and Kiro say they are not
  installed on Windows; the Codex install understands npm's Windows layout
  (open pull requests). Linux arm64 pins are still to do.
- The nightly flake hunt repeats the L1 suite on all three operating systems
  (open pull request).
- Application tests on Windows: in progress. The suite needs a private temporary
  folder and a longer per-test budget there, then a nightly job; remaining
  failures are symbolic links, shell fixtures and signals.
- Not started: payload size and build time; the updater with its `SEC-4.4`
  rewrite; Authenticode signing built and tested with a throwaway certificate
  (signing step, certificate per CI run, publisher check in the updater, L3 dry
  run that signs what L2 accepted and stops before publishing).
- Waits for the signing identity: obtain it, switch L3 and the updater's
  publisher name to it, publish the first signed release, then promote the
  Windows rows in `COMPATIBILITY.md`.

Still to do for every target:

- Obtain signing identities; add signing and notarization to L3.
- Add the updater and its `SEC-4.4` tests; L2 gains an update-from-previous step.
- Pin every catalog provider for all five targets, or mark it unavailable there.
- Promote platform rows in `COMPATIBILITY.md` to the tier their evidence supports.
- Retire Docker: remove the image, its workflow, its CI job and its matrix row in
  one pull request, once Linux x64 L2 is the Tier 1 evidence.
- Rewrite `README.md` and the installation, update and uninstall runbooks under
  `knowledge/operations/distribution/`.

**Exit:** a tagged release publishes five signed packages that L2 accepted, and
each updates from the previous build.

## Open items

These are not yet verified and can change the plan:

- **Hosted runners.** Closed: `windows-11-arm` and `ubuntu-24.04-arm` run the
  L2 jobs for Windows arm64 and Linux arm64.
- **Provider coverage.** Windows is answered (see phase 5). Which providers
  publish Linux arm64 builds is still open.
- **Linux tray.** Stock GNOME has no tray; the background fallback needs a design.
- **Signing cost and lead time.** Apple Developer ID and a Windows signing
  identity must be in hand before phase 5.
- **Git on Windows.** Decided: Code60 sets `core.longpaths` and leaves line
  endings alone; recorded in `src/git/AGENTS.md`.
- **Speed of private storage on Windows.** Each privacy check runs the host
  helper, so storage operations cost 100 to 400 ms. Tests take seconds instead
  of milliseconds and quitting the app takes about 20 seconds. Needs a design
  (for example one long-lived helper).
