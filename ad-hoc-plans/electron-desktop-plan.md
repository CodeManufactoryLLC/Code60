# Electron desktop implementation plan

Convert Code60 from a Docker-distributed browser application into Electron desktop
apps for macOS, Windows and Linux, on x64 and arm64.

This plan sequences the work. The decisions themselves live in four accepted ADRs:

- `KB-ARCH-008` [Electron shell around the Node backend](../knowledge/architecture/decisions/electron-shell.md)
- `KB-ARCH-009` [Host platform port and OS adapters](../knowledge/architecture/decisions/host-platform-port.md)
- `KB-ARCH-010` [Layered cross-platform CI](../knowledge/architecture/decisions/cross-platform-ci.md)
- `KB-ARCH-011` [Desktop distribution targets and retired channels](../knowledge/architecture/decisions/desktop-distribution.md)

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
- The first release covers six targets: macOS arm64 and x64, Windows x64 and
  arm64, Linux x64 and arm64.

## Phase 0: governance (complete)

Record the accepted direction without describing unbuilt things as shipped.

Done:

- The four ADRs are `active`.
- `ARCHITECTURE.md` states the accepted direction, links the ADRs, and says the
  rest of the document describes the shipped system.
- `AGENTS.md` points agents at the ADRs and this plan.
- `COMPATIBILITY.md` lists the six planned targets, with no support tier.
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
| 2 | `KB-GOV-002`, `src/platform/AGENTS.md` | Add the adapter contract suite and the ratchet as testing rules; describe the port. |
| 3 | `ARCHITECTURE.md`, C4, `test/boundaries.test.ts` | Add `src/shell` as the 13th module, the shell container and the desktop deployment view. |
| 3 | `SECURITY.md` | New section for the shell: window session through the management token, navigation lock, preload limits, fuses, login-item consent (`SEC-1.2.7`), pairing switch (`SEC-1.2.8`), folder picker (`SEC-1.2.4`). |
| 3 | `COMPATIBILITY.md` | Add macOS and Linux desktop rows and the pinned Electron release. |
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

## Phase 2: seam hardening (macOS and Linux, no Electron)

- Define the `HostPlatform` port and move existing behavior into `darwin` and
  `linux` adapters.
- Add the ratchet check with a recorded baseline, then drive the baseline to zero.
- Write the adapter contract suite and the in-memory fake; move tests in higher
  modules onto the fake.
- Add the L1 job for macOS and Linux with its 10-minute budget, routed by
  `ci-impact.mjs`.
- Decide the embedding runtime for macOS x64 (WASM fallback, older pinned runtime,
  or no local embeddings on that target).

**Exit:** no OS construct outside `src/platform`; the contract suite passes on
macOS and Linux inside the budget; pull requests that do not touch platform paths
run no macOS job.

## Phase 3: shell on macOS and Linux

- Add `src/shell`: backend supervision, window, menu, tray, single-instance lock,
  folder picker, login item, pairing switch.
- Bundle the pinned Node runtime and the native helper per target.
- Apply the hardening in `KB-ARCH-008` section 2.6, with tests.
- Produce unsigned packages for the four macOS and Linux targets.
- Add the L2 job for those targets, on `main` and nightly.

**Exit:** L2 is green on all four targets for seven consecutive nights; closing
the window keeps scheduled work running and Quit stops it.

## Phase 4: Windows

In this order, each step gated on the one before:

1. Write the `win32` adapter and host helper (Job Objects, ConPTY, owner-only
   ACLs, Credential Manager, command shims). Add Windows to L1.
2. Run the backend headless on Windows with an ordinary browser. Run the browser
   journeys against it once, by hand or in a diagnosis job.
3. Accept `win32` in `assertSupportedPlatform`.
4. Package for Windows x64 and arm64 and add both to L2.

**Exit:** the contract suite passes on Windows inside the budget; L2 is green on
both Windows targets for seven consecutive nights.

## Phase 5: release

- Obtain signing identities; add signing and notarization to L3.
- Add the updater and its `SEC-4.4` tests; L2 gains an update-from-previous step.
- Pin every catalog provider for all six targets, or mark it unavailable there.
- Promote platform rows in `COMPATIBILITY.md` to the tier their evidence supports.
- Retire Docker: remove the image, its workflow, its CI job and its matrix row in
  one pull request, once Linux x64 L2 is the Tier 1 evidence.
- Rewrite `README.md` and the installation, update and uninstall runbooks under
  `knowledge/operations/distribution/`.

**Exit:** a tagged release publishes six signed packages that L2 accepted, and
each updates from the previous build.

## Open items

These are not yet verified and can change the plan:

- **Hosted runners.** Whether native runners for Intel Mac, Windows arm64 and
  Linux arm64 are available on the project's GitHub plan. Without one, that
  target cannot reach Tier 1.
- **Provider coverage.** Which of the six pinned catalog providers publish builds
  for Windows, Intel Mac and Linux arm64. Only `linux-x64` and `darwin-arm64` are
  pinned today.
- **Intel Mac embeddings.** `onnxruntime-node` 1.30.0 ships no macOS x64 binary.
- **Linux tray.** Stock GNOME has no tray; the background fallback needs a design.
- **Signing cost and lead time.** Apple Developer ID and a Windows signing
  identity must be in hand before phase 5.
- **Git on Windows.** Git stays a prerequisite; long-path and line-ending
  settings for worktrees need a decision in phase 4.
