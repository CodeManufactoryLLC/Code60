---
id: KB-GOV-005
title: Prompt Evaluation Standards
domain: governance
kind: normative
status: active
summary: Rules that every prompt Code60 sends to a model is catalogued, covered by an eval, and backed by a committed record for its current text that meets its threshold.
updated: 2026-12-04
rule_prefix: EVAL
code_refs:
  - src/contracts/prompt-catalog.ts
  - src/contracts/prompt-evals.ts
  - src/core/kernel/one-shot.ts
  - scripts/check-prompt-seam.mjs
  - scripts/check-prompt-evals.mjs
  - scripts/eval-records.mjs
  - scripts/eval-live.mjs
related:
  - KB-OPS-017
  - KB-GOV-002
  - KB-ARCH-013
tags:
  - prompts
  - evals
  - llm
  - governance
---

# Prompt Evaluation Standards

This policy governs every prompt Code60 sends to a model: how it is catalogued, how it is evaluated, and what counts as evidence that it works. The commands that follow these rules are in [Prompt Evals](../operations/prompt-evals.md) (`KB-OPS-017`).

> The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119), as mandated by [CONSTITUTION.md](../../CONSTITUTION.md). Each normative stipulation appears on its own line with a unique identifier (`EVAL-<section>.<subsection>.<number>`).

## 1. Catalog and coverage

### 1.1 Every prompt is catalogued

- `EVAL-1.1.1` Every text Code60 sends to a model on its own initiative (instructions, wrappers, guardrails, templates, built-in `$` commands, and repair feedback) MUST come from an entry in `PROMPT_CATALOG` (`src/contracts/prompt-catalog.ts`), and the catalog entry MUST show the text that is sent.
- `EVAL-1.1.2` Prompts MUST reach a model only through a reviewed send site: a one-turn helper MUST call `oneShot` with the `promptId` of its catalog entry, and any other `.prompt(` call MUST be listed in `SEND_SITES` in `scripts/check-prompt-seam.mjs`, which `npm run check:prompt-seam` enforces.
- `EVAL-1.1.3` New prompt text MUST be defined in `src/contracts` and imported by the code that sends it; a catalog entry that still copies text built in another module MUST be listed in `PROMPT_TEXT_COPIES`, its copy MUST match that source, and the list MUST only shrink.
- `EVAL-1.1.4` A user-authored prompt (a chat message, a custom command, a Custom Assistant's special instructions, an edited template) MUST NOT need coverage of its own, but the built-in text that wraps it or supplies its default MUST be catalogued.

### 1.2 Every catalogued prompt is covered

- `EVAL-1.2.1` Every catalog entry MUST have exactly one entry in `PROMPT_EVAL_COVERAGE` (`src/contracts/prompt-evals.ts`); a missing entry is a type error for a catalog ID and a `check:prompt-evals` failure for any entry.
- `EVAL-1.2.2` A prompt that claims to change model behavior MUST have `eval` coverage that names at least one eval in `PROMPT_EVALS` and states the claim in one line.
- `EVAL-1.2.3` `render` coverage MAY be used only for a prompt that makes no claim about model behavior (a name substitution, a prefix, a wrapper around other catalogued text), and its test MUST check the exact text Code60 builds.
- `EVAL-1.2.4` Each eval named by a prompt's coverage MUST hold at least one case whose `promptId` is that prompt, or a prompt listed in its `via` because Code60 always sends the two together.
- `EVAL-1.2.5` Eval cases MUST be built in a pure `scripts/<eval>.mjs` module with a unit test that makes no model calls, and MUST render the prompt with Code60's own functions rather than a copy of its text.

## 2. Thresholds

### 2.1 Per-case pass rates

- `EVAL-2.1.1` Every case in a record MUST have at least 3 completed trials and MUST meet its tier's pass rate in `PROMPT_EVAL_THRESHOLDS`: every trial for `single` and `conversation` evals, and at least 2 of 3 for `session` evals.
- `EVAL-2.1.2` A case MAY run below its tier's threshold only through an entry in `PROMPT_EVAL_CASE_OVERRIDES` with a reason, an owner, a GitHub issue, and an expiry at most 14 days after it was added.
- `EVAL-2.1.3` Cases on a prompt in `SAFETY_CRITICAL_PROMPT_IDS` (untrusted-data framing, and the memory extractors' secret handling) MUST NOT be lowered.
- `EVAL-2.1.4` A trial passes only when every check in its grader passes; the ablated arm of an ablation eval is evidence about wording and MUST NOT count toward a threshold.
- `EVAL-2.1.5` Contributors MUST NOT loosen a grader, drop a case, or lower a threshold in order to pass; a grader change MUST be justified in the pull request with the transcripts that show the old check was wrong.

### 2.2 Waivers

- `EVAL-2.2.1` A prompt without a built eval MAY carry `waiver` coverage with a reason, an owner, a GitHub issue, and an expiry at most 14 days after it was added.
- `EVAL-2.2.2` `npm run check` MUST fail once a waiver or override has expired, so the eval is built, the prompt is removed, or the exception is re-justified with new dates in a reviewed change.

## 3. Evidence

### 3.1 Committed eval records

- `EVAL-3.1.1` The evidence that a prompt passes MUST be a record in `evals/records/<eval>.json`, written by a full live run with `--record` and committed in the same pull request as the prompt change.
- `EVAL-3.1.2` A record MUST hold the fingerprint of every prompt its eval covers; when a covered prompt's built-in text changes, its records are stale and `npm run check:prompt-evals` MUST fail until each named eval is rerun with `--record`.
- `EVAL-3.1.3` Records MUST hold counts, provider, model and usage only, and MUST NOT hold prompts, replies, transcripts, file contents, credentials or personal data; transcripts stay in gitignored `test-results/`.
- `EVAL-3.1.4` A change to an eval's cases or graders MUST be followed by a rerun with `--record` in the same pull request.
- `EVAL-3.1.5` Live runs for a record SHOULD pin `--model`, and a record MUST name the provider and the models that answered.
- `EVAL-3.1.6` Records MUST NOT be written or edited by hand.

### 3.2 Enforcement

- `EVAL-3.2.1` `npm run check` and the pre-commit check MUST run `check:prompt-seam` and `check:prompt-evals`; live evals are billed and MUST NOT run in CI or the routine test suite.
- `EVAL-3.2.2` Agents and contributors MUST NOT weaken or bypass these checks; an intentional change to a rule MUST update this document with rationale in the same pull request.
