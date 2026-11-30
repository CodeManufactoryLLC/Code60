---
id: KB-OPS-013
title: Releasing Code60
domain: operations
kind: runbook
status: active
summary: Release preparation checklist, tag-and-dispatch validation workflow, Linux image acceptance gates, and Docker Hub publishing.
updated: 2026-11-29
code_refs:
  - .github/workflows/release.yml
  - .github/actions/linux-payload/action.yml
  - .github/actions/docker-image-acceptance/action.yml
  - .github/workflows/publish-docker.yml
  - scripts/verify-artifact-handoff.mjs
related:
  - KB-OPS-007
  - KB-OPS-008
  - KB-OPS-009
  - KB-OPS-010
  - KB-OPS-011
  - KB-OPS-012
tags:
  - release
  - distribution
  - ci
  - docker
---

# Releasing Code60

Code60 ships as a `linux/amd64` Docker image built from the verified `linux-x64` payload. The npm tarball, the `darwin-arm64` payload, the bootstrap and managed host installation are retired: release validation no longer builds, tests, or publishes them, and their code is kept only until it is removed. Publishing remains an explicit release action; see [Docker Hub distribution](distribution/docker.md).

## Prepare a release

1. Create a release-preparation branch from `main`.
2. Run `npm version <major|minor|patch> --no-git-tag-version` (or prerelease bump) and commit `package.json` and `package-lock.json` together.
3. Audit the [FAQ](../reference/faq/INDEX.md) against all user-visible changes since the previous release (supported platforms, built-in providers, CLI commands, limits, disk-space measurements, and beta notes) using the `refreshingly-simple-english` skill, and update `Applies to:` and `Last update:` metadata to match `package.json`.
4. Run `npm run check`, `npm run prepare:models`, and `npm run test:browser`.
5. Build the `linux-x64` payload in the dev container and run `npm run test:docker -- release/payloads/linux-x64.json` on a host with a Linux Docker engine (see [Docker Hub distribution](distribution/docker.md)).
6. Merge the release PR only after CI passes. The protected `main` branch must never be bypassed.

## Tag and dispatch release validation

Tag the merged release commit on `main` with its exact package version (`vX.Y.Z` or `vX.Y.Z-beta.N`) and push the tag only as an explicitly authorized release action. Manually dispatch `.github/workflows/release.yml` from `main` with that tag:

- **`preflight`:** Verifies tag and manifest agreement on `main` (`scripts/release/preflight.mjs`).
- **`validate`:** Runs `npm run check` and the browser tests.
- **`payload`:** Uses `.github/actions/linux-payload` to build `linux-x64` inside the pinned Debian `amd64` dev container (`COMPOSE_BAKE=false`), run strict Linux process-identity tests (`CODE60_REQUIRE_NATIVE_PROCESS_INSPECTION=1`), `test:payload`, and the offline model check (`scripts/test-rag-model.mjs`), retain `test-results/payload/` evidence even on failure, and upload `code60-linux-payload`.
- **`docker`:** Depends on `preflight` and `payload`; uses `.github/actions/docker-image-acceptance` to verify artifact handoff (`npm run verify:artifact`) and run `npm run test:docker` without registry credentials.

Every job runs on a Linux hosted runner. Pull requests run the same two shared actions in `.github/workflows/ci.yml` whenever a change can affect the image.

Review all captured evidence before publishing the image. Never publish an image or mutate GitHub Releases during ordinary development.

## Upgrade and removal

Upgrading is pulling a newer image tag and recreating the container while keeping the `/home/node` volume; removal is deleting the container and, when the data is no longer wanted, its volume. The retired host commands (`code60 update`, `code60 uninstall`, `code60 service`) are not part of release acceptance.

## Workflow bounds

Workflows run inside Code60 Gateway using verified ACP providers and local `node:sqlite`; payloads must not contain any bundled external engine under `dist/engines/`. The `payload` job has a `20m` timeout and the `docker` job a `25m` timeout; the image test consumes only the payload artifact verified against its clean checkout.

## Docker Hub publishing

Pushing a `v*` release tag merged into `main` automatically triggers `.github/workflows/publish-docker.yml` to build, test, and publish the verified `linux/amd64` image to Docker Hub (`mjholliday/code60`) with SBOM and provenance attestations, gated by the `dockerhub_release` environment (which allows both `main` and `v*` tags). Manual dispatch from `main` (`push=false` for dry run, `push=true` to push) remains available as a fallback. See [Docker Hub distribution](distribution/docker.md).
