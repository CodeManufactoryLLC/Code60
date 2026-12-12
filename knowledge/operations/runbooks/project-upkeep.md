---
id: KB-OPS-022
title: Project Upkeep
domain: operations
kind: runbook
status: active
summary: Recurring checklist that keeps Code60 current with protocols, vendor harness pins, runtimes, external services, CI and security hygiene.
updated: 2026-12-12
code_refs:
  - src/contracts/compatibility.ts
  - src/application/provider-artifacts.ts
  - src/contracts/github.ts
  - mcp.default.json
  - scripts/prepare-models.mjs
  - docker/Dockerfile
  - scripts/package-desktop.mjs
  - src/platform/payload-descriptor.mjs
  - .github/dependabot.yml
  - scripts/upkeep-report.mjs
  - scripts/bump-pin.mjs
  - .github/workflows/upkeep-report.yml
related:
  - KB-OPS-013
  - KB-OPS-017
  - KB-OPS-016
tags:
  - runbook
  - maintenance
  - upkeep
---

# Project Upkeep

## 1. Scope

Work nobody is prompted to do by a failing test: drift between Code60's pins and the outside world. Each pass, copy one section's checklist into a GitHub issue titled `Upkeep: <cadence> <date>` with the `maintenance` label, tick items, and link the PRs it produces. Pin bumps follow [COMPATIBILITY.md](../../../COMPATIBILITY.md#updating-this-page) (`CON-7.1.1` to `CON-7.1.5`); releases follow [releasing.md](../releasing.md). `npm run upkeep:bump -- <target>[@version]` rewrites every copy of a pin (versions, URLs, npm integrity, Node.js archive hashes, the Docker digest), writes nothing if any copy has moved, and lists lines naming the old pin for you to read; `-- --list` names the targets and `--dry-run` only reports.

Already automated (read the results; do not redo the work): Dependabot npm and Actions PRs (Mondays), Security review (secret scan, CodeQL and lockfile audit, Mondays), nightly CI, Desktop packages, Windows tests and Flake hunt, the weekly Flake report, and the weekly **Upkeep report** (`upkeep-report.yml`, Mondays). The Upkeep report rewrites one open issue titled `Upkeep report` with newer provider, adapter, MCP server and tool releases, new MCP, ACP and GitHub API revisions, Node.js security releases, advisories for run-time packages, pinned downloads that stopped answering, GitHub App permission drift, the OpenRouter default model, quarantine expiry and `next/*` branches behind `main`. Run it locally with `npm run upkeep:report`; with a `GH_TOKEN` that can see the private GitHub App it checks the app too.

## 2. Weekly

- [ ] Read the `Upkeep report` issue. Fix or open an issue for each **Needs attention** row; plan the **Update available** rows into the monthly pass.
- [ ] Triage `maintenance` Dependabot PRs. Review each major on its own; never group majors.
- [ ] Read Monday's Security review run and the open code scanning and Dependabot alerts on GitHub. Fix, or open an issue with a date.
- [ ] Check the nightly runs of `ci.yml`, `desktop.yml` and `windows-tests.yml`, and the Flake report.
- [ ] `npm run check:quarantine`: fix or renew entries in `test/quarantine.json` that expire within 7 days.
- [ ] Merge `main` into each open `next/*` branch ([branching.md](../branching.md#sync-a-next-release-branch-with-main)).

## 3. Monthly

The Upkeep report finds new versions; these items are the reading and judgment it cannot do.

### 3.1 Protocols

- [ ] ACP: new protocol versions or breaking schema changes at agentclientprotocol.com. Compare with `ACP_PROTOCOL_VERSIONS`.
- [ ] MCP: new spec revision at modelcontextprotocol.io, and new `@modelcontextprotocol/sdk` releases. Compare with `MCP_PROTOCOL_VERSIONS`; add a new revision as preferred and keep accepting old ones.
- [ ] GitHub: new `X-GitHub-Api-Version` dates or deprecations that affect `GITHUB_REST_API_VERSION`, the fixed GraphQL query, or the device flow.

### 3.2 Vendor harnesses

For each provider, compare the pin with the latest release and read its changelog for ACP entry point, flag, sign-in, install URL or permission changes. Sign-in pages Code60 links to (`auth.openai.com`, `platform.claude.com`, `claude.ai`, `app.factory.ai`) can move too.

- [ ] Claude Code and `@agentclientprotocol/claude-agent-acp`.
- [ ] Codex (`@openai/codex`) and `@agentclientprotocol/codex-acp` (adapter must match the Codex minor).
- [ ] GitHub Copilot CLI, Factory Droid, OpenCode, Antigravity, Kiro.
- [ ] Bump with `npm run upkeep:bump -- <id>` (`claude`, `copilot`, `droid`, `opencode`, `codex`, `claude-acp`, `codex-acp`). Antigravity and Kiro are by hand in `provider-artifacts.ts` (version and integrity hash together, every OS target). Run the setup e2e tests and sign in by hand once.
- [ ] Code Mode: `npm run test:code-mode:live -- --provider <id>` (billed) for a provider worth moving to **On**.

### 3.3 Bundled tools and models

- [ ] `@playwright/mcp` and `@upstash/context7-mcp` (`BUNDLED_MCP_PACKAGES`, repeated in `mcp.default.json`): `npm run upkeep:bump -- playwright` or `context7`.
- [ ] Contributor tools Dependabot cannot see: gitleaks `VERSION` in `scripts/scan-secrets.mjs`, TLA+ tools in `scripts/tla.mjs`, the Structurizr image in `scripts/c4.mjs`. Change version and hash or digest together.
- [ ] OpenSpec: `OPENSPEC_TESTED_VERSION` (`npm run upkeep:bump -- openspec`); check a new major against the JSON the plugin reads.
- [ ] Hugging Face revisions in `scripts/prepare-models.mjs` still download (`npm run prepare:models`).
- [ ] OpenRouter still serves the default Code60 Agent model in `src/commuter/agent.ts`. A model change stales prompt evals ([prompt-evals.md](../prompt-evals.md)).

### 3.4 Runtimes

- [ ] Node 24 security releases: `npm run upkeep:bump -- node` moves both Dockerfiles (tag and digest; Dependabot has no Docker entry), `BACKEND_NODE` with per-target hashes, `scripts/package-docker.mjs`, `node-version` in `desktop.yml` and `release-desktop.yml`, and the docs. It leaves `nodeRange` in `src/platform/payload-descriptor.mjs` and the `>=` minimums in the docs: raise those by hand when older releases are unsafe.
- [ ] Electron security releases and support window (latest three majors); keep `electron`, `electron-builder` and `electron-updater` current, and the Electron version in COMPATIBILITY.md equal to `package.json`.
- [ ] GitHub Actions runner images (`ubuntu-24.04`, `ubuntu-24.04-arm`, `macos-15`, `windows-2025`, `windows-11-arm`): deprecation notices and brownout dates.

### 3.5 External services

- [ ] GitHub App (Client ID in `src/contracts/github.ts`): app exists, device flow on, expiring user tokens on, permissions no wider than `SEC-4.5.4` needs. Sign in from a dev build and read one PR.
- [ ] Docker Hub: `mjholliday/code60` reachable, `DOCKERHUB_TOKEN` not near expiry, last `publish-docker.yml` run green.
- [ ] Vendor download hosts for pinned artifacts still serve them (npm registry, `storage.googleapis.com`, `prod.download.cli.kiro.dev`).
- [ ] Context7 still answers the bundled server; OpenRouter credit covers the billed live evals.
- [ ] GitHub Actions minutes, artifact storage and cache use are within quota.
- [ ] `support@code60.dev` receives mail (`SEC-5.2.1`).

### 3.6 Security outside the lockfile

- [ ] `npm audit` and Dependabot never see what Code60 installs at run time: ACP adapters, provider CLIs, `@playwright/mcp`, Context7, OpenSpec. Check the GitHub Advisory Database and vendor security pages for the pinned releases.

## 4. Quarterly

### 4.1 Security

- [ ] Rotate `DOCKERHUB_TOKEN` (in the `dockerhub_release` environment) and any personal tokens used for the repo.
- [ ] `.github/rulesets` still applied on GitHub; `CODEOWNERS` owners still current; review collaborators and installed GitHub Apps.
- [ ] npm `overrides` in `package.json`: drop each one upstream has fixed.
- [ ] Decide again whether to turn on GitHub's own secret scanning and push protection (SECURITY.md 5.3 says they are off).
- [ ] Licenses of production dependencies added since last quarter fit Apache-2.0, and `NOTICE` lists what it must.
- [ ] Read SECURITY.md stipulations against changes since last quarter; open issues for gaps.

### 4.2 Health of the repo

- [ ] `npm run check:unused`, and `npm outdated` for majors whose Dependabot PRs were closed unmerged.
- [ ] `npm run evals:status`: re-record stale or failing prompt evals.
- [ ] `npm run kb:check`; review knowledge docs whose `updated` date is over 6 months old.
- [ ] Re-verify every Tier 2 row in COMPATIBILITY.md by hand and set "Last verified".
- [ ] Renewal dates: `code60.dev` domain and DNS, and once releases are signed, the Azure Trusted Signing account (`scripts/sign-windows.mjs`) and Apple Developer membership.
- [ ] Each January: the copyright year in `NOTICE`.

## 5. Recording a pass

Close the upkeep issue only when every item is ticked, has a linked PR, or names a follow-up issue. A pin bump is a normal PR: one provider or tool per PR, with COMPATIBILITY.md and its "Last verified" date in the same change.
