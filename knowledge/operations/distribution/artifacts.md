---
id: KB-OPS-007
title: Distribution Artifacts and Payload Packaging
domain: operations
kind: reference
status: active
summary: Build, verify, and accept the unpublished Linux x64 payload that the Docker image is made from.
updated: 2026-12-01
code_refs:
  - scripts/package-payload.mjs
  - scripts/test-payload.mjs
  - src/platform/payload-acquire.mjs
  - src/platform/payload-archive.mjs
  - .github/actions/linux-payload/action.yml
  - .github/actions/docker-image-acceptance/action.yml
related:
  - KB-OPS-012
  - KB-ARCH-011
tags:
  - distribution
  - packaging
  - payload
  - artifacts
---

# Distribution Artifacts and Payload Packaging

The payload is a self-contained application tree. Its only consumer is the [Docker image](docker.md). The CLI installer, the npm bootstrap, the npm tarball, and the update and uninstall flows that also consumed payloads were removed (`KB-ARCH-011`). Never publish or tag as part of contributor acceptance.

Workflows run natively inside Code60 Gateway using verified ACP providers and local `node:sqlite`; payloads ship no external workflow engine bundle or provider binary.

## Build a candidate

Use Node `>=24.22.0 <25`, npm, and Git. Build the Linux `x64` payload in the pinned Debian `amd64` development container:

```sh
npm run devcontainer -- up
npm run devcontainer -- exec npm ci
npm run devcontainer -- exec npm run prepare:models
npm run devcontainer -- exec npm run package:payload
npm run devcontainer -- exec npm run test:payload
npm run devcontainer -- down
```

The payload smoke test uses isolated state and a foreground backend. Required CPU and image libraries are verified with an image decode and an offline 768-dimensional embedding. Linux requires `glibc` and `libgomp1`; Alpine/musl and Linux `arm64` are unsupported.

The builder installs a fresh tree with scripts disabled, holding only the locked packages the backend loads, each as the lockfile pins it; no dependency code is copied from the host. The interface's libraries are compiled into `dist/renderer` and are not installed again: only their licence notices are read from the checkout's install, and only from a package whose version is the one the lockfile pins. The shipped dependency list is read from the lockfile. Build-time npm access is permitted; extraction and runtime acceptance perform no npm resolution, lifecycle scripts, or compilation. Payloads include compiled assets, models, production notices, provenance, and a full directory inventory.

The build produces `release/payloads/linux-x64.json` and a versioned `.tar.gz`.

## Integrity and extraction

The descriptor pins the archive's byte count and SHA-256 digest. `npm run verify:artifact` checks an archive against its descriptor before the image is built from it.

Extraction supports USTAR and per-entry PAX archives, validates the full inventory before writing, and enforces limits of 8 GiB expanded data, 200,000 entries, and 4,096-byte paths. It rejects unsafe paths, escaping or cyclic links, entries under links, hard links, special files, privileged modes, duplicates, and malformed or truncated archives.

## Acceptance, ownership, and cleanup

Follow shared-host isolation rules: one worktree per task, and never inspect or touch another task's containers, processes, or state. Retain per-run evidence under `test-results/payload`. Remove only owned staging, containers, exported images, and temporary volumes, including after failure; never prune globally or delete locks or history.

PR CI and release validation build and accept the Linux `x64` payload and the Docker image made from it. `scripts/ci-impact.mjs` selects the `payload` and `docker` jobs together whenever a change can affect the image. Both workflows share `.github/actions/linux-payload` (dev-container build, `test:payload`, the offline model check, and an always-retained `test-results/payload/` evidence upload) and `.github/actions/docker-image-acceptance` (artifact download, `npm run verify:artifact`, `npm run test:docker`).
