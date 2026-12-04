---
id: KB-OPS-013
title: Releasing Code60
domain: operations
kind: runbook
status: active
summary: Release preparation checklist, version and hotfix conventions, tag-and-dispatch validation workflow, Linux image acceptance gates, and Docker Hub publishing.
updated: 2026-12-03
code_refs:
  - .github/workflows/release.yml
  - scripts/release/common.mjs
  - scripts/release/docker-tags.mjs
  - .github/actions/linux-payload/action.yml
  - .github/actions/docker-image-acceptance/action.yml
  - .github/workflows/publish-docker.yml
  - scripts/verify-artifact-handoff.mjs
related:
  - KB-OPS-007
  - KB-OPS-012
  - KB-OPS-016
  - KB-GOV-004
tags:
  - release
  - distribution
  - ci
  - docker
---

# Releasing Code60

Code60 ships as a `linux/amd64` Docker image built from the verified `linux-x64` payload. The npm tarball, the `darwin-arm64` payload, the bootstrap and the managed host installation have been removed (`KB-ARCH-011`). Publishing remains an explicit release action; see [Docker Hub distribution](distribution/docker.md).

## Prepare a release

1. Create a release-preparation branch from `main`. For a minor or major release, first land its `next/<major>.<minor>` branch on `main` ([Branching Strategy](branching.md#ship-a-next-release-branch)).
2. Bump the version (see [Versions and hotfixes](#versions-and-hotfixes)) and commit `package.json` and `package-lock.json` together.
3. Audit the [FAQ](../reference/faq/INDEX.md) against all user-visible changes since the previous release (supported platforms, built-in providers, CLI commands, limits, disk-space measurements, and beta notes) using the `refreshingly-simple-english` skill, and update `Applies to:` and `Last update:` metadata to match `package.json`.
4. Run `npm run check`, `npm run prepare:models`, and `npm run test:browser`.
5. Build the `linux-x64` payload in the dev container and run `npm run test:docker -- release/payloads/linux-x64.json` on a host with a Linux Docker engine (see [Docker Hub distribution](distribution/docker.md)).
6. Merge the release PR only after CI passes. The protected `main` branch must never be bypassed.

## Versions and hotfixes

Versions follow semantic versioning. Code60 moves through three stages toward 1.0: `alpha` (`v1.0.0-alpha.N`), then `beta` (`v1.0.0-beta.N`), then the stable release (`v1.0.0`). The labels sort in that order, so every release is newer than the one before it. The beta work is integrated on `next/1.0-beta` ([Beta milestone branch](branching.md#beta-milestone-branch)); the first beta is tagged only after that branch lands on `main`.

- **Next alpha:** `npm version prerelease --preid alpha --no-git-tag-version`.
- **First beta:** `npm version 1.0.0-beta.1 --no-git-tag-version`. Do not use `--preid beta` for this: `npm version` restarts the counter at zero and gives `1.0.0-beta.0`.
- **Next beta:** `npm version prerelease --preid beta --no-git-tag-version`.
- **Stable release (GA):** `npm version <major|minor|patch> --no-git-tag-version`. From `1.0.0-beta.N` each of the three gives `1.0.0`, so use `patch`.

A hotfix is an ordinary release with the next version, never a replacement:

- **Number:** the next pre-release of the current label while in alpha or beta (`v1.0.0-alpha.5` after `alpha.4`, `v1.0.0-beta.2` after `beta.1`), or a patch bump once stable (`v1.0.1` after `v1.0.0`).
- **Path:** merge the fix to `main`, then follow every step on this page. The release scripts refuse a commit that is not on `main` and never replace a published release (`scripts/release/common.mjs`), so there are no hotfix or maintenance branches.
- **Contents:** a hotfix ships everything merged to `main` since the last release. Work for the next minor or major release stays on its `next/<major>.<minor>` branch until that release ([Branching Strategy](branching.md)), so `main` is releasable at any time; still check that nothing unready has landed before tagging.
- **Docker tags:** a pre-release (alpha or beta) publishes its exact version and `latest`, so `latest` follows the newest pre-release until the first stable release (`scripts/release/docker-tags.mjs` has no separate beta channel); a stable release publishes `X.Y.Z`, `X.Y`, `X` and `latest` (`scripts/release/docker-tags.mjs`).

## Tag and dispatch release validation

Tag the merged release commit on `main` with its exact package version (`vX.Y.Z`, `vX.Y.Z-alpha.N` or `vX.Y.Z-beta.N`) and push the tag only as an explicitly authorized release action. Manually dispatch `.github/workflows/release.yml` from `main` with that tag:

- **`preflight`:** Verifies tag and manifest agreement on `main` (`scripts/release/preflight.mjs`).
- **`validate`:** Runs `npm run check` and the browser tests.
- **`payload`:** Uses `.github/actions/linux-payload` to build `linux-x64` inside the pinned Debian `amd64` dev container (`COMPOSE_BAKE=false`), run `test:payload`, and the offline model check (`scripts/test-rag-model.mjs`), retain `test-results/payload/` evidence even on failure, and upload `code60-linux-payload`.
- **`docker`:** Depends on `preflight` and `payload`; uses `.github/actions/docker-image-acceptance` to verify artifact handoff (`npm run verify:artifact`) and run `npm run test:docker` without registry credentials.

Every job runs on a Linux hosted runner. Pull requests run the same two shared actions in `.github/workflows/ci.yml` whenever a change can affect the image.

Review all captured evidence before publishing the image. Never publish an image or mutate GitHub Releases during ordinary development.

## Upgrade and removal

Upgrading is pulling a newer image tag and recreating the container while keeping the `/home/node` volume; removal is deleting the container and, when the data is no longer wanted, its volume. Code60 has no update, uninstall or service command.

## Workflow bounds

Workflows run inside Code60 Gateway using verified ACP providers and local `node:sqlite`; payloads must not contain any bundled external engine under `dist/engines/`. The `payload` job has a `20m` timeout and the `docker` job a `25m` timeout; the image test consumes only the payload artifact verified against its clean checkout.

## Docker Hub publishing

Pushing a `v*` release tag merged into `main` automatically triggers `.github/workflows/publish-docker.yml` to build, test, and publish the verified `linux/amd64` image to Docker Hub (`mjholliday/code60`) with SBOM and provenance attestations, gated by the `dockerhub_release` environment (which allows both `main` and `v*` tags). Manual dispatch from `main` (`push=false` for dry run, `push=true` to push) remains available as a fallback. See [Docker Hub distribution](distribution/docker.md).
