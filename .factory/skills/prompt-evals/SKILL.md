---
name: prompt-evals
description: Catalogue, evaluate and record any prompt Code60 sends to a model. Use whenever a change adds, edits or removes model-facing text (helper prompts, wrappers, guardrails, templates, built-in $ commands, Work Owner instructions) or changes an eval's cases or graders.
---

# Prompt Evals

Follow [CONSTITUTION.md](../../../CONSTITUTION.md) section 9 and the `EVAL-*` rules in [prompt-eval-standards.md](../../../knowledge/governance/prompt-eval-standards.md). The runbook is [prompt-evals.md](../../../knowledge/operations/prompt-evals.md).

## 1. Find out what the change touches

1. Run `npm run evals:status` before editing, so you know which prompts are `ok`, `waived` or already stale.
2. Search the diff for model-facing text: new strings in `src/` that tell a model what to do, new `oneShot(` calls, and new `.prompt(` calls. All of it belongs in `src/contracts`.

## 2. Catalogue it

1. Put the text in `src/contracts/prompts.ts` (or `commands.ts`) behind a render function the feature calls.
2. Add a `PROMPT_CATALOG` entry whose `builtInText` (or default template) is the text sent. Add a test in `test/prompts.test.ts` that the render function produces the catalog text.
3. Pass the entry's ID as `promptId` to `oneShot`. Do not add a `SEND_SITES` entry unless the prompt cannot go through an existing seam, and say why in the PR.

## 3. Cover it

1. `npm run typecheck` (for a new catalog ID) or `npm run check:prompt-evals` (for a new built-in command) now reports missing coverage. Add `eval` coverage with a one-line claim, naming evals that hold a case for the prompt.
2. Add cases to the eval module the coverage names (pure, unit-tested, no model calls). Build prompts with Code60's own functions from `dist/contracts`, never a copy of the text.
3. Use `render` coverage only for text with no behavioral claim. Use a `waiver` only with the user's agreement, an issue and an expiry of at most 14 days.

## 4. Record the evidence

1. Ask the user before any live run: it is billed. Say which evals, how many calls (`--dry-run` prints it), and which provider and model.
2. Run each named eval with `-- --record --model <pinned model>` and commit `evals/records/*.json` with the change.
3. If a case misses its threshold, report it with the failing checks. Fix the prompt or code. Never loosen a grader, drop a case or lower a threshold to pass (`EVAL-2.1.5`).
4. Run `npm run check:prompt-evals` and `npm run check`.
