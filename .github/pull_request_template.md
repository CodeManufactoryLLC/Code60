<!--
Complete each section. Use "Not applicable" with a reason where needed.
Remove credentials, private prompts, repository content, and personal information
from logs and screenshots before attaching them.
-->

## Description

<!-- Explain what changed, why it is needed, and the expected behavior.
For a bug fix, describe the original problem and how this change resolves it. -->

## Testing done

<!-- Record exact commands and results, not just "tested".
Run `npm run check` before each commit. For behavior changes, also run
`npm run test:browser` (headless Chromium against the built Node backend). Include
regression coverage for behavior changes and manual reproduction steps where
relevant. -->

- Automated checks and results:
- Manual verification and environment (OS, architecture, Node.js version):
- Checks not run and why:

## Relevant context

<!-- Link issues, design decisions, and supporting evidence.
Use `Closes #<issue-number>` only when this PR meets the issue's acceptance criteria.
For visual changes, include redacted before/after screenshots or a recording.
Call out changes to CLI flags, output, exit codes, config files, or run records,
including migration or rollback steps when needed. -->

- Related issues or design:
- Affected interfaces, modules, and platforms:
- Compatibility changes, risks, and follow-up work:

## Review checklist

<!-- Check completed items. Explain any item that does not apply in the
Testing done or Relevant context section rather than implying it was tested. -->

- [ ] `npm run check:pr` passes (it runs `npm run check`, including the new-code coverage gate, once, then scans this branch's commits for secrets).
- [ ] Tests cover changed behavior, including a regression test for bug fixes.
- [ ] Behavior changes have been verified with `npm run test:browser`.
- [ ] CLI help and relevant documentation reflect user-visible changes.
- [ ] `knowledge/reference/faq/` reflects user-visible changes (using `refreshingly-simple-english` and updated metadata), or the description explains why no update is needed.
- [ ] Capability-affecting changes update `src/contracts/knowledge.ts` and the semantic files under `knowledge/reference/capabilities/` (`npm run generate:capabilities`), or the description explains why no knowledge change is needed.
- [ ] Changes to protocol versions, provider or adapter pins, bundled MCP servers, the Node.js range, the Docker base image, or supported platforms update `COMPATIBILITY.md` (`CON-7.1.3`), or the description explains why no matrix change is needed.
- [ ] Added or changed prompts sent to a model are catalogued, covered in `src/contracts/prompt-evals.ts`, and rerun with `--record` so `evals/records/` is current and passing (`CON-9.1.2`, `npm run evals:status`), or the description explains why no prompt changed.
- [ ] Changes follow `ARCHITECTURE.md`, `architecture/structurizr/` (`npm run c4:check`), and the applicable `AGENTS.md` instructions.
- [ ] The PR targets `main` for fixes, or the `next/<major>.<minor>` branch for work that waits for the next minor or major release (`BRANCH-1.2.1`).
- [ ] Auto-merge is enabled once the PR is ready, so it merges when `CI passed` is green: `gh pr merge --auto --squash`, except a PR that merges `main` into a `next/` branch, which uses `gh pr merge --auto --merge` (`BRANCH-2.2.2`).
