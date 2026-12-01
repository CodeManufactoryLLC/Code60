# Electron desktop implementation plan

Convert Code60 from a Docker-distributed browser application into Electron desktop
apps for macOS, Windows and Linux, on x64 and arm64.

This plan sequences the work. The decisions themselves live in four draft ADRs:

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

## Phase 0: governance

Make the documents agree with the decisions before code changes.

- Amend `ARCHITECTURE.md`: add `src/shell` as the 13th module and drop the
  statement that there is no Electron runtime.
- Amend `SECURITY.md` with rationale (`CON-4.1.3`): shell window sessions in
  section 1.1, Windows equivalents for `SEC-3.1.1` and `SEC-3.2.7`, a rewritten
  section 4.4 for the Electron updater, and the future of `SEC-1.2.11`.
- Update the Structurizr model and `KB-ARCH-002`, `KB-ARCH-003`, `KB-ARCH-006`
  (`CON-3.1.2`).
- Add planned rows to `COMPATIBILITY.md` at the tier their evidence supports.
- Set the four ADRs to `active`.

**Exit:** `npm run kb:check`, `npm run c4:check` and `npm run check` pass, and no
governance document contradicts an ADR.

## Phase 1: subtraction

Remove code that the desktop app replaces, before defining the platform port.

- Remove the CLI installer, install and removal state, shell integration, payload
  pipeline, bootstrap build, `scripts/distribution/` and their acceptance scripts.
- Remove `user-service.ts` and service registration in `gateway` and `automation`.
- Keep a way to start the backend for development and for the browser journeys.
- Decide where the pairing policy switch lives until the shell exists
  (a minimal CLI is acceptable in the interim).
- Leave Docker in place; it is still the only Tier 1 platform evidence.

**Exit:** `npm run check:unused` is clean, the browser journeys pass, and the
Docker image still builds and passes acceptance.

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
