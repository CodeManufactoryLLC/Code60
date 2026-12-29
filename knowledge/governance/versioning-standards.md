---
id: KB-GOV-006
title: Versioning Standards
domain: governance
kind: normative
status: active
summary: Rules for versioning the release, wire protocols, stored data, caches, content ids and footprint so breaking changes, mismatches and upgrades are identified consistently.
updated: 2026-12-28
rule_prefix: VER
code_refs:
  - src/contracts/versions.ts
  - test/versioned-surfaces.test.ts
  - src/contracts/compatibility.ts
  - src/core/version.ts
  - src/application/projects.ts
  - src/application/plugins/store.ts
related:
  - KB-OPS-013
  - KB-GOV-004
  - KB-GOV-005
tags:
  - versioning
  - compatibility
  - upgrades
  - governance
---

# Versioning Standards

This policy governs how the deployed product is versioned: the release itself and every surface that another program, another Code60 process, another Code60 version or the user's own files depend on. Release mechanics are in [Releasing Code60](../operations/releasing.md) (`KB-OPS-013`); pinned third-party versions follow `CON-7.1.1` to `CON-7.1.5` and [COMPATIBILITY.md](../../COMPATIBILITY.md).

> The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119), as mandated by [CONSTITUTION.md](../../CONSTITUTION.md). Each normative stipulation appears on its own line with a unique identifier (`VER-<section>.<subsection>.<number>`).

## 1. Registry

### 1.1 Every versioned surface is registered

- `VER-1.1.1` Every surface of the deployed product that another program, another Code60 process, another Code60 version or the user's files depend on MUST have an entry in `VERSIONED_SURFACES` (`src/contracts/versions.ts`) that names its kind, its scheme, where its version is defined, and what happens on a mismatch.
- `VER-1.1.2` Every exported constant in `src/` whose name ends in `_VERSION`, `_VERSIONS` or `_FORMAT` MUST be named by a registry entry, and `test/versioned-surfaces.test.ts` MUST fail when one is not.
- `VER-1.1.3` An entry whose surface does not yet meet this policy MUST describe the shortfall in its `gap` field, and an entry with scheme `none` MUST have one.
- `VER-1.1.4` The number of entries with a `gap` SHOULD only fall; a change that adds one MUST say why in its pull request.
- `VER-1.1.5` A version value MUST be defined once, in the file its entry names, and other production code MUST import it rather than repeat it.

### 1.2 Kinds and schemes

| Kind | Scheme | Breaking change | On mismatch |
| --- | --- | --- | --- |
| `release` | `semver` | a public surface breaks, or a store's oldest readable format rises | the updater and tags order releases |
| `wire` | `equal` or `range` | the other side can no longer parse it | refuse, naming both versions |
| `store` | `format` | an older Code60 can no longer read it | refuse newer, migrate older |
| `cache` | `key` | any change to the key | rebuild, never migrate |
| `external` | `range` or `pinned` | the third party's version changes | negotiate or check at connect |
| `content` | `fingerprint` or `stable-id` | text or an id that saved data refers to changes | records go stale, or ids are aliased |
| `footprint` | `none` until versioned | a path, name or variable changes | old forms still recognized |

- `VER-1.2.1` Each entry MUST use one of the kinds and schemes above, and an entry is `public` when programs or people outside the running build depend on it.

## 2. Product version

### 2.1 Semantic versioning

- `VER-2.1.1` The product version MUST be set only in `package.json`, MUST follow Semantic Versioning 2.0.0, and release tags, Docker tags, desktop installers and update metadata MUST carry that same version.
- `VER-2.1.2` A stable release MUST take a major bump when it changes a `public` surface incompatibly or raises the oldest format a store can be read from.
- `VER-2.1.3` A stable release MUST take at least a minor bump when it raises a store format, adds to a `public` surface, or changes a pinned external version in a way users can see.
- `VER-2.1.4` While Code60 is a prerelease (`1.0.0-alpha.N`), a breaking change MAY ship in the next prerelease, but its release notes MUST list it as breaking.
- `VER-2.1.5` Every release's notes MUST include a Compatibility section that lists each registry entry whose version changed since the previous release and whether the change is breaking.

## 3. Wire protocols

### 3.1 Protocols within one build

The ends of such a protocol differ only when a page or process outlives an upgrade, so comparing product versions catches every change and leaves nobody to judge whether it broke.

- `VER-3.1.1` A protocol whose two ends always ship in the same build MUST check when a connection opens that both ends carry the same product version, and MUST refuse a mismatch with a message that names both versions and tells the user to reload or restart.
- `VER-3.1.2` Such a protocol SHOULD NOT carry a number raised by hand, because no check can tell when a change to its requests, responses or events needed a raise.
- `VER-3.1.3` Protocols that change for different reasons SHOULD carry separate versions, even when they share a transport.

### 3.2 Protocols across installs

- `VER-3.2.1` A protocol that a separately installed program can speak (the automation socket, Code60's MCP server, the backend management protocol between a desktop shell and a backend from another install) MUST declare the oldest and newest version it accepts and MUST refuse anything outside that range with a `version` error that names the range.
- `VER-3.2.2` The tool set of Code60's MCP server MUST be treated as a public protocol: removing or renaming a tool or adding a parameter callers have to send is breaking, and adding a tool or a parameter callers can omit is not.
- `VER-3.2.3` A cross-install protocol MUST keep accepting a version for at least one minor release after a newer one ships, and release notes MUST announce when support for a version ends.

### 3.3 External protocols

- `VER-3.3.1` A protocol version a third party publishes MUST be negotiated where the protocol allows it and checked at connection time where it does not, with a message that says which side to update.

## 4. Stored data

**Breaking downgrade.** Older Code60 builds cannot load reviews saved in format 2.

### 4.1 Format stamps

- `VER-4.1.1` Every file or database Code60 persists MUST carry an integer format inside it: a `code60_meta` key for a SQLite database and a top-level `format` or `version` field for a JSON file.
- `VER-4.1.2` New SQLite stores MUST use `code60_meta` keys and MUST NOT use `PRAGMA user_version`.
- `VER-4.1.3` A store's format MUST be raised only when an older Code60 could no longer read new data correctly, and additive fields that older readers ignore MUST NOT raise it.
- `VER-4.1.4` A writer SHOULD write the lowest format that can hold the data, as `run.json` does with `RUN_RECORD_FORMAT`.
- `VER-4.1.5` A stored schema that older readers parse strictly MUST raise its format when it gains a field, since an older Code60 would otherwise reject the file.

### 4.2 Reading and migrating

- `VER-4.2.1` A reader MUST refuse a store whose format is newer than it knows, with a message that a newer version of Code60 wrote it, and MUST NOT modify that store.
- `VER-4.2.2` A reader MUST either read an older format as it is or migrate it forward in one transaction, and MUST NOT lose data the older format held.
- `VER-4.2.3` Before a migration that an older Code60 could not read back, Code60 SHOULD keep a copy of the store as it was, so a user who goes back to the older release can recover.
- `VER-4.2.4` Readers of append-only records MUST skip record types they do not know, so a newer writer can add types without a format change.
- `VER-4.2.5` Every migration MUST have a test that opens a store written in each supported older format and checks the result.

## 5. Derived caches

### 5.1 Rebuild on key change

- `VER-5.1.1` Data derived from other data (conversation and codebase indexes, embeddings) MUST record the key that produced it: the algorithm id and version, the model id and revision, and its dimensions.
- `VER-5.1.2` An algorithm version MUST be raised whenever its output changes for the same input, and a cache whose key differs from the running build's MUST be rebuilt rather than migrated or reused.

## 6. Content and identifiers

### 6.1 Behavior and saved ids

- `VER-6.1.1` Prompt text MUST be identified by the content fingerprint that `EVAL-3.1.2` uses, and run records SHOULD keep the fingerprints of the prompts that produced them.
- `VER-6.1.2` Ids that saved data refers to (commands in keymaps, pages, plugins, workflow stages, roles and templates, saved filter fields) MUST stay stable, and a rename MUST keep the old id as an alias or migrate the saved data.
- `VER-6.1.3` A value computed by a versioned algorithm MUST be stored with that algorithm's version, as usage estimates are with `USAGE_ESTIMATOR_VERSION`.

## 7. Footprint

### 7.1 Paths, names and environment

- `VER-7.1.1` The data directory layout (`src/platform/code60-paths.ts`), the repository footprint (`.code60/`, `.code60_workspace`, `code60/*` branches, `refs/code60/*`) and user-facing `CODE60_*` environment variables are `public` surfaces, and an incompatible change to one MUST migrate the old form or keep recognizing it for at least one minor release.
- `VER-7.1.2` Code60 MUST keep recognizing branches and worktrees it created under an older naming convention, so maintenance never leaves them behind.

## 8. Mismatches and enforcement

### 8.1 Reporting and checks

- `VER-8.1.1` Every mismatch message MUST name the surface, both versions where known, and the action that resolves it (update Code60, reload the page, restart the backend, rebuild an index).
- `VER-8.1.2` The versions shown in Settings and the health check SHOULD come from the registry and cover every registered surface.
- `VER-8.1.3` Agents and contributors MUST NOT weaken or bypass `test/versioned-surfaces.test.ts`; an intentional change to a rule MUST update this document with rationale in the same pull request.
