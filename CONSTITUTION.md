# Code60 Constitution

This document is the highest source of authority for agents working in this repository. Whenever another document conflicts with `CONSTITUTION.md`, this document takes precedence.

> The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" in this document and in all other project governance documents are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). Each constitutional stipulation appears on its own line with a unique identifier (`CON-<section>.<subsection>.<number>`).

## 1. Governance and Normative Standards

### 1.1 Normative language

- `CON-1.1.1` All project governance documents MUST adhere to [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).
- `CON-1.1.2` Normative governance documents MUST place each stipulation on its own single line with a unique hierarchical identifier (`<PREFIX>-<section>.<subsection>.<number>`).

## 2. Knowledge Base and Generated References

### 2.1 Canonical knowledge base

- `CON-2.1.1` Canonical project knowledge MUST reside in the progressive-disclosure knowledge base under `knowledge/`, organized into small semantic files within nested directories navigated by auto-generated `INDEX.md` files and `npm run kb:find`.
- `CON-2.1.2` Every knowledge base document MUST obey the structural size and nesting limits enforced by `npm run kb:check` (`maxLines: 150`, `maxBytes: 10240`, `maxIndexLines: 100`, `maxDirectDocsPerDir: 12`, `maxDepth: 4`) and MUST split into a nested semantic subfolder rather than growing into a monolith.
- `CON-2.1.3` Authors MUST keep all nested `INDEX.md` files synchronized with document frontmatter by running `npm run kb:index` whenever knowledge documents change. The machine-readable `knowledge/index.json` is a local build output of the same command and MUST NOT be committed.
- `CON-2.1.4` The generated capability reference MUST reside as bounded semantic files under [knowledge/reference/capabilities/INDEX.md](knowledge/reference/capabilities/INDEX.md) (`KB-REF-001`–`KB-REF-008`), MUST be generated from `src/contracts/knowledge.ts` via `npm run generate:capabilities`, and MUST NOT be edited by hand or consolidated back into a monolithic `capabilities.md` file.
- `CON-2.1.5` Every capability-affecting change (pages, settings sections, MCP tools, prerequisites, confirmations, or limits) MUST update `src/contracts/knowledge.ts` and regenerate the semantic files and indexes via `npm run generate:capabilities` and `npm run kb:check`, or explicitly state in the PR why no capability update is required.

## 3. Architecture and C4 Model

### 3.1 C4 model and Structurizr governance

- `CON-3.1.1` Code60's canonical architecture MUST be modeled using C4 (System Context, Containers, Components, Dynamic Flows, and Deployment) in modular Structurizr DSL under [architecture/structurizr/workspace.dsl](architecture/structurizr/workspace.dsl) and documented in bounded progressive-disclosure pages under [knowledge/architecture/c4/INDEX.md](knowledge/architecture/c4/INDEX.md).
- `CON-3.1.2` Changes that add, remove, or alter `src/` module boundaries, runtime containers or workers, persistent data stores, external integrations, or deployment topologies MUST update `architecture/structurizr/`, `test/boundaries.test.ts` (when module boundaries change), and affected `knowledge/architecture/c4/` documents, and MUST pass `npm run c4:check` and `npm run kb:check`.
- `CON-3.1.3` Local Structurizr viewer containers launched via `npm run c4:view` MUST bind exclusively to loopback (`127.0.0.1`), MUST use a pinned image by default (overridable via `CODE60_STRUCTURIZR_IMAGE`), and MUST clean up only their own labeled container on exit.
- `CON-3.1.4` Diagram exports from `npm run c4:export` MUST write only to gitignored `test-results/` and MUST NOT be committed as binary artifacts into tracked documentation folders.

## 4. Security Policy and Trust Boundaries

### 4.1 Binding security stipulations

- `CON-4.1.1` [SECURITY.md](SECURITY.md) is the canonical normative security policy for Code60; all `SEC-*` stipulations in [SECURITY.md](SECURITY.md) MUST be enforced as binding constitutional requirements across code, configuration, tooling, and documentation.
- `CON-4.1.2` Changes that affect runtime safeguards, authentication, pairing, permissions, process or filesystem boundaries, secrets, MCP connectors, provider setup, or application updates MUST preserve every applicable `SEC-*` stipulation in [SECURITY.md](SECURITY.md) and MUST include automated verification tests for any new or modified security boundary.
- `CON-4.1.3` Agents and contributors MUST NOT weaken, bypass, or silently alter a `SEC-*` trust boundary; any intentional change to a security requirement MUST explicitly update [SECURITY.md](SECURITY.md) in the same pull request, with its rationale in that pull request and test coverage for the changed boundary.
- `CON-4.1.4` [SECURITY.md](SECURITY.md) MUST maintain RFC 2119 single-line stipulations (`SEC-<section>.<subsection>.<number>`) in accordance with `CON-1.1.1` and `CON-1.1.2`.
- `CON-4.1.5` [SECURITY.md](SECURITY.md) MUST hold trust boundaries only, as `SEC-5.4.1` and `SEC-5.4.2` define them: product behaviour (who moves work forward, in what order, how many times, or after how long) MUST NOT be made a `SEC-*` stipulation and belongs in the knowledge base, where it changes by an ordinary pull request.
- `CON-4.1.6` An agent or contributor whose change is blocked by a `SEC-*` stipulation that protects nothing its Protects line names MUST say so and propose removing or narrowing that stipulation, and MUST NOT design around it.

## 5. Testing and Verification Standards

### 5.1 Binding verification stipulations

- `CON-5.1.1` [knowledge/governance/testing-standards.md](knowledge/governance/testing-standards.md) (`KB-GOV-002`) is the canonical normative testing and verification policy for Code60; all `TEST-*` stipulations in that document MUST be enforced as binding constitutional requirements across unit, integration, seam, and end-to-end tests.
- `CON-5.1.2` Automated tests for lifecycle, recovery, self-healing, or cross-subsystem seams MUST verify post-action liveness and state invariants against real collaborator state machines rather than asserting mock call counts alone.
- `CON-5.1.3` Agents and contributors MUST NOT use mocks, conditional assertions, or happy-path-only coverage to satisfy test or coverage gates while bypassing failure, recovery, or multi-cycle invariants; any intentional exception MUST be documented in the test with explicit rationale.

## 6. UI and UX Standards

### 6.1 Binding UI and UX stipulations

- `CON-6.1.1` [knowledge/governance/ui-ux-standards.md](knowledge/governance/ui-ux-standards.md) (`KB-GOV-003`) is the canonical normative UI and UX policy for Code60; all `UX-*` stipulations in that document MUST be enforced as binding constitutional requirements across renderer components, styles, and interaction flows.
- `CON-6.1.2` Changes that affect browser layout, navigation, chat presentation, onboarding dialogs, or visual controls MUST preserve every applicable `UX-*` stipulation and SHOULD include automated regression coverage for modified UI contracts.
- `CON-6.1.3` Agents and contributors MUST NOT weaken, bypass, or silently alter a `UX-*` stipulation; any intentional change to a UI or UX requirement MUST explicitly update [knowledge/governance/ui-ux-standards.md](knowledge/governance/ui-ux-standards.md) with rationale in the same pull request.

## 7. Compatibility Matrix

### 7.1 Binding compatibility stipulations

- `CON-7.1.1` [COMPATIBILITY.md](COMPATIBILITY.md) is the canonical compatibility matrix for Code60 and is exempt from `CON-2.1.1`; it MUST state every supported protocol version, pinned provider and ACP adapter release, bundled MCP server, Node.js range, platform, and browser together with its support tier.
- `CON-7.1.2` Protocol versions and ACP adapter pins MUST be defined once in `src/contracts/compatibility.ts`, and provider release pins once in `src/application/provider-artifacts.ts`; other production code MUST import these values rather than repeat them.
- `CON-7.1.3` Changes that add, remove, or alter a protocol version, provider or adapter pin, bundled MCP server, Node.js range, Docker base image, or supported platform MUST update [COMPATIBILITY.md](COMPATIBILITY.md) and its "Last verified" date in the same pull request.
- `CON-7.1.4` A matrix row MUST NOT claim Tier 1 or Tier 2 unless its evidence names a test, CI job, or release check that backs the claim; a row whose evidence is removed MUST move down a tier in the same pull request.
- `CON-7.1.5` `test/compatibility-matrix.test.ts` MUST fail when a version stated in [COMPATIBILITY.md](COMPATIBILITY.md) differs from the code, and agents and contributors MUST NOT weaken or bypass that check to pass a gate.

## 8. Branching and Release Lines

### 8.1 Binding branching stipulations

- `CON-8.1.1` [knowledge/governance/branching-standards.md](knowledge/governance/branching-standards.md) (`KB-GOV-004`) is the canonical normative branching and release-line policy for Code60; all `BRANCH-*` stipulations in that document MUST be enforced as binding constitutional requirements for every branch, pull request, and release.
- `CON-8.1.2` `main` MUST remain releasable at all times, so that a hotfix never waits for work planned for a later minor or major release.
- `CON-8.1.3` Agents and contributors MUST NOT weaken, bypass, or silently alter a `BRANCH-*` stipulation or the rulesets in `.github/rulesets/`; any intentional change to a branching rule MUST explicitly update [knowledge/governance/branching-standards.md](knowledge/governance/branching-standards.md) with rationale in the same pull request.

## 9. Prompt Evaluation

### 9.1 Binding prompt evaluation stipulations

- `CON-9.1.1` [knowledge/governance/prompt-eval-standards.md](knowledge/governance/prompt-eval-standards.md) (`KB-GOV-005`) is the canonical normative policy for prompts Code60 sends to models; all `EVAL-*` stipulations in that document MUST be enforced as binding constitutional requirements across prompt text, send sites, eval cases, graders, thresholds and eval records.
- `CON-9.1.2` A change that adds or changes a prompt Code60 sends to a model MUST, in the same pull request, catalogue it, give it eval coverage, and commit an eval record for its current text that meets its threshold, or carry an expiring, issue-linked waiver; `npm run check` MUST fail otherwise.
- `CON-9.1.3` Agents and contributors MUST NOT weaken, bypass, or silently alter an `EVAL-*` stipulation, a grader, a threshold or a committed eval record to pass a gate; any intentional change to a prompt evaluation rule MUST explicitly update [knowledge/governance/prompt-eval-standards.md](knowledge/governance/prompt-eval-standards.md) with rationale in the same pull request.

## 10. Versioning

### 10.1 Binding versioning stipulations

- `CON-10.1.1` [knowledge/governance/versioning-standards.md](knowledge/governance/versioning-standards.md) (`KB-GOV-006`) is the canonical normative versioning policy for Code60; all `VER-*` stipulations in that document MUST be enforced as binding constitutional requirements for the release, wire protocols, stored data, derived caches, content identifiers and the product's footprint.
- `CON-10.1.2` A change that alters the shape, format or key of a surface in `VERSIONED_SURFACES` (`src/contracts/versions.ts`), or adds such a surface, MUST update its version and its registry entry in the same pull request, and `npm run check` MUST fail when a version constant is not registered.
- `CON-10.1.3` Agents and contributors MUST NOT weaken, bypass, or silently alter a `VER-*` stipulation, a registry entry's `gap`, or `test/versioned-surfaces.test.ts` to pass a gate; any intentional change to a versioning rule MUST explicitly update [knowledge/governance/versioning-standards.md](knowledge/governance/versioning-standards.md) with rationale in the same pull request.
