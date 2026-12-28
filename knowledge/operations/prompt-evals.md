---
id: KB-OPS-017
title: Prompt Evals
domain: operations
kind: runbook
status: active
summary: How to add or change a prompt Code60 sends to a model, write eval cases for it, run the billed live evals with --record, read the evals status report, and ask for a waiver.
updated: 2026-12-27
code_refs:
  - src/contracts/prompt-evals.ts
  - src/contracts/prompt-catalog.ts
  - scripts/check-prompt-evals.mjs
  - scripts/eval-live.mjs
  - scripts/eval-records.mjs
  - scripts/check-prompt-seam.mjs
related:
  - KB-GOV-005
  - KB-GOV-002
tags:
  - prompts
  - evals
  - llm
---

# Prompt Evals

The rules are in [Prompt Evaluation Standards](../governance/prompt-eval-standards.md) (`KB-GOV-005`).

## What the checks need

| Piece | Where | Checked by |
|---|---|---|
| Catalog entry showing the text sent | `src/contracts/prompt-catalog.ts` | `test/prompts.test.ts` |
| Send through `oneShot` with `promptId`, or a listed send site | `src/core/kernel/one-shot.ts`, `scripts/check-prompt-seam.mjs` | `npm run typecheck`, `npm run check:prompt-seam` |
| Coverage: eval, render test or waiver | `PROMPT_EVAL_COVERAGE` in `src/contracts/prompt-evals.ts` | `npm run typecheck`, `npm run check:prompt-evals` |
| A current, passing record | `evals/records/<eval>.json` | `npm run check:prompt-evals` |

`npm run evals:status` prints one line per prompt (`ok`, `waived`, `stale`, `no record`, `no case`, `below threshold`) and the commands that would fix it.

## Adding a prompt

1. Put the text in `src/contracts/prompts.ts` (or the command list) and export a render function. Send it from the feature through that function.
2. Add a catalog entry. A one-turn helper passes the entry's ID as `promptId` to `oneShot`. Any other new `.prompt(` call needs a reviewed `SEND_SITES` entry.
3. Add coverage. Pick the eval that already exercises the same surface (see `PROMPT_EVALS`), or add one:
   - cases and graders in a pure `scripts/<eval>.mjs` with a unit test in `test/<eval>.test.mjs` that makes no model calls (see `scripts/schedule-run.mjs` and `test/schedule-run.test.mjs`); each case has an `id` and a `promptId`;
   - a thin `scripts/evaluate-<eval>.mjs` that calls `runCheckedEval("<eval>", cases)`;
   - a `test:<eval>:live` script in `package.json` and a `PROMPT_EVALS` entry with its tier.
4. Run it live and record (below), then commit the prompt, the coverage and the record together.

## Changing a prompt

Changing a covered prompt's built-in text makes its records stale. Rerun every eval its coverage names with `--record` and commit the new records. If a case falls below its threshold, fix the prompt or the code around it; do not loosen the grader (`EVAL-2.1.5`).

## Running and recording

Live evals are billed and use the provider in your Code60 config (`config.defaultAgent` unless `--provider` is given).

```bash
npm run test:utility:live -- --dry-run
npm run test:utility:live -- --list-models
npm run test:utility:live -- --record --model <model>
```

The built-in Code60 Agent needs an OpenRouter key. The runner uses `OPENROUTER_API_KEY` when the shell has it. Otherwise it reads the key saved on the Providers page from the system keychain and gives it to that agent's process only, so a run started from an agent's shell, which never inherits the key, works the same. The first line of a run says which key is used. Where there is no keychain (a container), set `OPENROUTER_API_KEY` for the run.

- `--dry-run` prints the prompts and the number of calls; nothing is billed.
- `--record` needs a full run: no `--only`. It writes `evals/records/<eval>.json` with counts, provider, models, usage and prompt fingerprints. Transcripts stay in `test-results/`.
- The run exits 1 when a case misses its threshold, and prints which.
- After the first "not signed in" failure the remaining calls are skipped. When no trial completed, `--record` writes nothing and the existing record stays.
- `test:sessions:live` defaults to one trial; pass `--trials 3` with `--record`.
- `--pending` (`test:checkpoint:live` and `test:campaign:live` only) runs the cases held out of the suite instead of the suite, such as `memory.checkpoint-extract/memories-stand-alone`. The held-out cases are in `scripts/checkpoint-extraction.mjs` and `scripts/campaign-owner.mjs`; each is held out by a decision written in the comment above it. `--pending` refuses `--record`.

## Waivers and overrides

When an eval cannot be built in the same change, add `waiver` coverage with a reason, owner, GitHub issue, `added` and `expires` (at most 14 days). To accept a known failing case while it is fixed, add a `PROMPT_EVAL_CASE_OVERRIDES` entry with the same fields and a lower `minPassRate`; safety-critical prompts cannot be lowered. `npm run check` fails once either expires.
