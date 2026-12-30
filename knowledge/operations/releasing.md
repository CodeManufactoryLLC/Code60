---
id: KB-OPS-013
title: Releasing Code60
domain: operations
kind: runbook
status: active
summary: Release checklist, version and hotfix conventions, tag-and-dispatch validation, Linux image gates, Docker Hub publishing, and attaching desktop packages to releases.
updated: 2026-12-22
code_refs:
  - .github/workflows/release.yml
  - scripts/release/common.mjs
  - scripts/release/docker-tags.mjs
  - .github/actions/linux-payload/action.yml
  - .github/actions/docker-image-acceptance/action.yml
  - .github/workflows/publish-docker.yml
  - .github/workflows/attach-desktop.yml
  - scripts/release/attach-desktop.mjs
  - scripts/release/desktop-assets.mjs
  - scripts/verify-artifact-handoff.mjs
related:
  - KB-OPS-007
  - KB-OPS-012
  - KB-OPS-016
  - KB-GOV-004
  - KB-GOV-006
tags:
  - release
  - distribution
  - ci
  - docker
---

# Releasing Code60

Code60 ships as a `linux/amd64` Docker image built from the verified `linux-x64` payload. The npm tarball, the `darwin-arm64` payload, the bootstrap and the managed host installation have been removed. Publishing remains an explicit release action; see [Docker Hub distribution](distribution/docker.md).

## Prepare a release

1. Create a release-preparation branch from `main`. For a minor or major release, first land its `next/<major>.<minor>` branch on `main` ([Branching Strategy](branching.md#ship-a-next-release-branch)).
2. Bump the version (see [Versions and hotfixes](#versions-and-hotfixes)) and commit `package.json` and `package-lock.json` together.
3. Audit the [FAQ](../reference/faq/INDEX.md) against all user-visible changes since the previous release (supported platforms, built-in providers, CLI commands, limits, disk-space measurements, and beta notes) using the `refreshingly-simple-english` skill, and update `Applies to:` and `Last update:` metadata to match `package.json`.
4. Run `npm run check`, `npm run prepare:models`, and `npm run test:browser`.
5. Build the `linux-x64` payload in the dev container and run `npm run test:docker -- release/payloads/linux-x64.json` on a host with a Linux Docker engine (see [Docker Hub distribution](distribution/docker.md)).
6. Merge the release PR only after CI passes. The protected `main` branch must never be bypassed.

## Versions and hotfixes

Versions follow semantic versioning. Pre-releases use the `alpha` label while Code60 is in alpha (`v1.0.0-alpha.N`).

- **Next pre-release:** `npm version prerelease --preid alpha --no-git-tag-version`.
- **Stable release:** `npm version <major|minor|patch> --no-git-tag-version`.

A hotfix is an ordinary release with the next version, never a replacement:

- **Number:** the next pre-release while in alpha (`v1.0.0-alpha.5` after `alpha.4`), or a patch bump once stable (`v1.0.1` after `v1.0.0`).
- **Path:** merge the fix to `main`, then follow every step on this page. The release scripts refuse a commit that is not on `main` and never replace a published release (`scripts/release/common.mjs`), so there are no hotfix or maintenance branches.
- **Contents:** a hotfix ships everything merged to `main` since the last release. Work for the next minor or major release stays on its `next/<major>.<minor>` branch until that release ([Branching Strategy](branching.md)), so `main` is releasable at any time; still check that nothing unready has landed before tagging.
- **Docker tags:** a pre-release publishes its exact version and `latest`; a stable release publishes `X.Y.Z`, `X.Y`, `X` and `latest` (`scripts/release/docker-tags.mjs`).

## Tag and dispatch release validation

Tag the merged release commit on `main` with its exact package version (`vX.Y.Z` or `vX.Y.Z-alpha.N`) and push the tag only as an explicitly authorized release action. Manually dispatch `.github/workflows/release.yml` from `main` with that tag:

- **`preflight`:** Verifies tag and manifest agreement on `main` (`scripts/release/preflight.mjs`).
- **`validate`:** Runs `npm run check` and the browser tests.
- **`payload`:** Uses `.github/actions/linux-payload` to build `linux-x64` inside the pinned Debian `amd64` dev container (`COMPOSE_BAKE=false`), run `test:payload`, and the offline model check (`scripts/test-rag-model.mjs`), retain `test-results/payload/` evidence even on failure, and upload `code60-linux-payload`.
- **`docker`:** Depends on `preflight` and `payload`; uses `.github/actions/docker-image-acceptance` to verify artifact handoff (`npm run verify:artifact`) and run `npm run test:docker` without registry credentials.

Every job runs on a Linux hosted runner. Pull requests run the same two shared actions in `.github/workflows/ci.yml` whenever a change can affect the image.

Review all captured evidence before publishing the image. Never publish an image or mutate GitHub Releases during ordinary development.

## Upgrade and removal

Upgrading is pulling a newer image tag and recreating the container while keeping the `/home/node` volume; removal is deleting the container and, when the data is no longer wanted, its volume. Code60 has no update, uninstall or service command.

## Build bounds

Payloads must not contain any bundled external engine under `dist/engines/`. The `payload` job has a `20m` timeout and the `docker` job a `25m` timeout; the image test consumes only the payload artifact verified against its clean checkout.

## Docker Hub publishing

Pushing a `v*` release tag merged into `main` automatically triggers `.github/workflows/publish-docker.yml` to build, test, and publish the verified `linux/amd64` image to Docker Hub (`mjholliday/code60`) with SBOM and provenance attestations, gated by the `dockerhub_release` environment (which allows both `main` and `v*` tags). Manual dispatch from `main` (`push=false` for dry run, `push=true` to push) remains available as a fallback. See [Docker Hub distribution](distribution/docker.md).

## Code60 Server on AWS

Build the portable Linux x64 image separately from the desktop and general Docker image. Follow the [AWS release procedure](distribution/server-aws-release.md) to generate the versioned template, cost page and quick-create link. Gate publication on the sandbox acceptance checks. Exercise the [Cloud handover](distribution/server-cloud.md) with two dedicated contexts and an independent self-hosted engine before using a release for a pilot.

## Desktop packages on GitHub Releases

The release's installers come from the Desktop packages run (`desktop.yml`, layer L2 of the cross-platform CI) that built and smoke-tested the release commit on `main`. Never download and re-upload them by hand.

1. Wait until that run has passed on every target. Desktop packages cancels an unfinished run on `main` when the next merge lands. If that happens to the release commit's run, rerun its failed jobs (`gh run rerun <id> --failed`) only while no other Desktop packages run is in progress on `main`, because the rerun cancels that newer run.
2. Dispatch `.github/workflows/attach-desktop.yml` from `main` with the tag. It finds the accepted run (a push or nightly run, never one started by hand), downloads its five installers, and attaches them with `SHA256SUMS` to a draft release. If no release exists it creates the draft with the install section and checksum table. It refuses a published release, a draft for another commit, and a run older than the 7-day artifact retention.
3. Write the changes since the previous release, a Compatibility section listing every `VERSIONED_SURFACES` entry whose version changed and whether it breaks (`VER-2.1.5` in [Versioning Standards](../governance/versioning-standards.md)), and the Docker Hub section into the draft, then publish it as a pre-release while Code60 is in alpha.
