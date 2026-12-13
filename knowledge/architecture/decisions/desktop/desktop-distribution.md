---
id: KB-ARCH-011
title: "ADR: Desktop Distribution Targets and Retired Channels"
domain: architecture
kind: adr
status: active
summary: Code60 distributes signed Electron packages for five OS and architecture targets and retires the Docker image, CLI installer and login services.
updated: 2026-12-03
code_refs:
  - COMPATIBILITY.md
  - docker
  - .github/workflows/publish-docker.yml
  - src/management
  - src/application/provider-artifacts.ts
  - scripts/distribution
related:
  - KB-ARCH-006
  - KB-ARCH-008
  - KB-ARCH-009
  - KB-ARCH-010
tags:
  - adr
  - distribution
  - release
  - docker
---

# ADR: Desktop Distribution Targets and Retired Channels

Status: active, accepted 2026-12-01. Partly implemented: unsigned packages are built for all five targets and the CLI installer and login services are removed; signing and the Docker retirement are not done. See `KB-ARCH-008`.

## 1. Context and motivation

Code60 currently distributes one artifact: the `mjholliday/code60` Docker image for `linux/amd64`. Native installs on Linux x64 and Apple Silicon exist in code but are no longer built, accepted or released.

User testing showed the Docker path is impracticable for many projects. The project owner decided on 2026-12-01 that:

- desktop apps are the distribution path
- the Docker image is retired
- the CLI installer is removed
- scheduled work continues through a tray keep-alive and login item, not a system service
- the first release covers both architectures on Windows and Linux, and Apple Silicon on macOS
- Intel Mac is not supported (decided 2026-12-01): the pinned embedding runtime ships no macOS x64 binary

## 2. Decision

### 2.1 Targets

| Target | Package | Signing |
| --- | --- | --- |
| macOS arm64 | dmg and zip | Developer ID, notarized |
| Windows x64 | per-user NSIS installer | Authenticode |
| Windows arm64 | per-user NSIS installer | Authenticode |
| Linux x64 | AppImage and deb | checksums and signed release metadata |
| Linux arm64 | AppImage and deb | checksums and signed release metadata |

Each architecture gets its own package. There is no universal macOS binary and no macOS x64 package.

### 2.2 Support tiers

A target is listed as Tier 1 in [COMPATIBILITY.md](../../../../COMPATIBILITY.md) only when both the L1 job for its OS and the L2 job for that exact target exist and pass (`KB-ARCH-010`, `CON-7.1.4`). A target without a native L2 runner is listed one tier lower until it has one.

### 2.3 Updates

The shell updates the app from GitHub Releases using Electron's updater. Packages are verified by platform signature on macOS and Windows and by signed release metadata on Linux. `SEC-4.4` is rewritten for this mechanism, with tests, in the same pull request that introduces it (`CON-4.1.3`). deb installs are updated by reinstalling; only AppImage self-updates on Linux.

Status 2026-12-02: the mechanism, the rewritten `SEC-4.4` and the Linux update journey in L2 exist (`KB-OPS-014`). Signed release metadata is one `update-<os>-<arch>.json` per target with an Ed25519 signature. Until release identities exist, every package is built without one and therefore does not update itself.

### 2.4 Retired: Docker image

- Removed: `docker/`, `publish-docker.yml`, the `docker` CI job, `test:docker` and the gateway's container mode.
- `SEC-1.2.11` (Clone Code60 runs only in a container) and the container-environment handling of the OpenRouter key and GitHub token are removed or rewritten.
- Order matters: Docker is the only Tier 1 platform row today. Its CI job stays until the Linux x64 L2 job replaces it as evidence, and both the job and the row are then removed in one pull request.
- The dev container is a contributor tool, not a distribution channel, and is not affected.

### 2.5 Retired: CLI installer and login services

- Removed from `management`: `setup`, `update`, `uninstall`, install state, removal state and shell integration.
- Removed from `platform`: installation ownership, removal, payload archive, payload acquisition and the update registry.
- Removed elsewhere: `scripts/distribution/`, the bootstrap build, `tsconfig.distribution.json`, and their acceptance scripts.
- Removed: `src/platform/user-service.ts` and the `launchd` and `systemd` registrations in `gateway` and `automation`.
- Local management actions that remain, such as the pairing policy switch (`SEC-1.2.8`), move to the shell (`KB-ARCH-008`).
- This removal precedes the platform port (`KB-ARCH-009`) so the Windows adapter never implements it.

### 2.6 Dependencies per target

| Dependency | State on 2026-12-01 |
| --- | --- |
| Electron and Node 24 | published for all five targets |
| `@napi-rs/keyring` 2.1.2 | prebuilt for all five |
| `onnxruntime-node` 1.30.0 | prebuilt for all five (none for macOS x64, which is why that target is excluded) |
| native helpers | compiled per target; five binaries |
| provider pins | `linux-x64` and `darwin-arm64`; Claude Code, Copilot, Droid and OpenCode also `win32-x64` and `win32-arm64`; Antigravity and Kiro marked unavailable on Windows (2026-12-03) |

One consequence is decided here:

- Each catalog provider is pinned per target in `provider-artifacts.ts` with an integrity hash. A provider with no build for a target is marked unavailable on that target in the catalog and in `COMPATIBILITY.md`; it is never installed from an unpinned source.

## 3. Tradeoffs

### 3.1 Pros

- Every mainstream desktop gets a native install with no Node or Docker prerequisite.
- One distribution mechanism replaces three (image, CLI installer, npm package).
- Removing the installer and service code deletes a large POSIX-only surface before the Windows port.
- Tier claims stay honest: each one names its CI evidence.

### 3.2 Cons

- Headless and server use loses its supported channel when the Docker image goes.
- Five targets mean five packages to sign, smoke-test and support, and three new provider pins per provider.
- Intel Mac users have no supported build.
- Signing identities for Apple and Windows cost money and add release-time dependencies on outside services.
- Until L2 exists for Linux x64, retiring Docker would leave no Tier 1 platform, which is why the removal is ordered last.

## 4. Verification and code boundaries

- `test/compatibility-matrix.test.ts` fails when a platform row claims Tier 1 or 2 without evidence, or states a version that differs from the code (`CON-7.1.5`).
- The L2 job per target installs, launches, updates and uninstalls the real package.
- A release check verifies signatures and notarization on the published artifacts.
- A test over `provider-artifacts.ts` requires every provider to have, for each target, either a pinned archive with a hash or an explicit unavailable marker.
- `npm run check:unused` confirms that no removed installer or service code is still referenced.
