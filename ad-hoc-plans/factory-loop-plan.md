# Project Factory loop implementation plan

Get Code60 to a stable beta with a basic, unattended factory loop: a task on the
board becomes an approved spec, the Factory builds it, opens a pull request, has it
reviewed, repairs it, merges it and follows the build.

The decision lives in `KB-ARCH-019`
[ADR: Project Factory Loop](../knowledge/architecture/decisions/factory-loop.md).
This plan sequences the work and holds the draft security rules.

No phase is authorized for implementation by this document. Each phase is its own
pull request or short series, and each must pass `npm run check:pr`.

## Rules for the whole plan

- One Factory per project, off by default.
- One task builds at a time per project.
- The backend acts on Git and GitHub. No agent gets a tool for it.
- Anything unexpected moves the task to Needs attention and raises an alert.
- A `SEC-*` rule lands in `SECURITY.md` in the phase that adds the code it governs,
  with its tests (`CON-4.1.3`).

## Phases

### Phase 1: Factory plugin, board columns and the spec link (done)

- New first-party plugin `factory` (`KB-ARCH-016`): per-project configuration and
  one saved state per task, in the connected database.
- When the Factory is on, the board shows the fixed columns Backlog, Spec, Queued,
  Building, In review, Deploying, Done and Needs attention. The backend moves cards
  out of Backlog; a person can always move a card back to Backlog.
- A task gets an optional spec id. "Write spec" on a card creates the spec and its
  assistant chat and moves the card to Spec.
- Approving the last step of the spec moves the card to Queued. A later change to
  the spec moves it back to Spec.
- Configuration is one switch per project in this phase; later phases add fields.
- Landed `SEC-2.3.1` and `SEC-2.3.2`.
- As built: the Factory plugin is off by default in Settings → Plugins. The six
  Factory columns join the board before Done; Backlog and Done stay ordinary
  columns. A person can move a card out of a Factory column to any ordinary column,
  and Write spec on the card brings it back.

### Phase 2: Scheduled tick and unattended build (done)

- The gateway gives every open project's Factory a step every 30 seconds. A step
  follows the build in progress, or takes the first Queued task, builds the workflow
  from the spec (`specPlanWorkflow`) and starts it on the branch
  `code60/factory-<task id>` from the saved base branch. One task at a time; the
  saved minutes between builds decide when the next one starts.
- Every task carries the project's check command from the settings.
- The step is safe to repeat: it reads the saved state and the workflow record and
  moves at most one step.
- Landed `SEC-2.3.3`, `SEC-2.3.4` and `SEC-2.3.7`. `SEC-2.3.5` and `SEC-2.3.8` wait
  for Phase 3, where there is a pull request to name and a change to record.
- As built: settings are a form on the Factory page (base branch, check command,
  minutes between builds, minutes per build, builds per approved spec, allow all
  permissions). A finished build waits in In review. Write spec on a task in Needs
  attention queues its approved spec again, up to the limit (open decision 4).
- Not done: a build runs only while Code60 is open with the project open, and with
  the default provider. Per-role providers belong to Phase 6.

### Phase 3: Push and open the pull request

- After the workflow completes, the backend pushes the branch and opens a pull
  request whose body is the intent and the requirements of the spec.
- Optional switch: write the approved spec as `specs/<id>-<slug>.md` in the first
  commit of the branch. Not built yet.
- Landed `SEC-2.3.5`, `SEC-2.3.8`, `SEC-4.5.11` and the pull request part of
  `SEC-4.5.4`.
- As built: one change leaves Code60 per step. The step after the workflow completes
  pushes the tip of `code60/factory-<task id>` to `origin` (`pushFactoryBranch`,
  fixed arguments, the person's Git credentials). The next step saves that it is
  about to ask, then asks GitHub once for the pull request into the saved base
  branch; the title is the spec's title and the body its intent and requirements.
  The task then waits in In review. A failed push, a refused pull request, and a
  request with no saved answer each move the task to Needs attention; the last one
  is reported as unknown and never sent again. Each change is recorded on the task.
- Not done: nothing checks that GitHub is connected before the push, so a build can
  be pushed and then wait in Needs attention for the connection. Building the same
  task again after a push needs the old branch removed by a person, because the
  Factory never force pushes.

### Phase 4: Reviewer and repair loop

- A reviewer role (provider and instructions) reads the diff of the branch against
  its base and returns a verdict and a bounded list of findings.
- The backend posts one comment with the findings. Findings become one repair task
  on the same branch; the backend pushes the result and the reviewer runs again.
- A cap on rounds ends the loop in Needs attention.
- Landed `SEC-2.3.6`. The reviewer prompt has an eval and a record (`EVAL-*`).
- As built: the step after the pull request opens runs the reviewer as one isolated
  turn of the default provider (no tools, an empty private folder) on the diff
  against the commit the build started from. Approval is saved for that exact
  commit and the task stays in In review until Phase 5 merges. Findings are posted
  as one comment and become one repair workflow on a branch from the last commit;
  its result is committed, pushed to the task's branch and reviewed again. The
  saved limit on reviews ends the loop in Needs attention.
- Fixed here: a plain workflow leaves its changes uncommitted, so the Factory now
  commits the worktree (`commitScheduled`) before every push.
- Not done: the reviewer uses the default provider; a diff over 150,000 characters
  is not reviewed and goes to Needs attention.

### Phase 5: Merge and follow the build

- The backend merges when the reviewer approved the head commit, every required
  check passed on it and no protected path changed.
- The task moves to Deploying. The Factory reads the checks named in the
  configuration on the merge commit, then moves the task to Done or Needs attention.
- Lands `SEC-4.5.12`, `SEC-4.5.13`, `SEC-4.5.14` and the rest of `SEC-4.5.4`.

As built:

- Merging is a setting that is off by default. With it off, an approved pull request
  waits for a person, and the Factory follows the merge that person makes.
- With it on, the Factory reads the pull request from GitHub and merges only when it
  is open, still at the approved commit, no protected path changed and every check
  on that commit ended without a failure. "Every check" is all check runs and commit
  statuses GitHub reports, not only the required ones, so no list of names is saved.
- Where the base branch has a merge queue, the Factory adds the pull request to the
  queue with the one fixed GraphQL mutation. It asks once, for the merge or for the
  queue.
- Protected paths are computed with Git between the build's start and the approved
  commit, with both names of a renamed file. Patterns work as in `.gitignore`.
- After the merge the task waits in Deploying while the Factory reads the checks of
  the merge commit, then moves to Done or Needs attention. Nothing is reverted.
- A task that waits for its merge or its build does not hold up the next build.
- Not done: a pull request that falls behind its base branch is not updated; GitHub
  refuses the merge where the branch must be up to date, and the task goes to Needs
  attention. A repository that requires a person's review also ends there.

### Phase 6: Factory page with an assistant chat

- A Factory page per project: an assistant chat on the left, configuration steps on
  the right, as in Specs. The chat drafts the configuration through
  `code60_*factory*` tools; only a person approves it.
- The assistant prompt and the button prompts get an eval and a record (`EVAL-*`).

### Phase 7: Dogfood and freeze

First real run, 2026-12-09: one task ("Add a farewell function") in a private scratch
repository went from the board to Done with no manual step after the last spec
approval. The spec assistant wrote three steps, a real agent built the task, the
Factory pushed the branch, opened the pull request, had it reviewed (approved at the
first review), squash merged it and followed the merge commit. The repository had no
checks and no branch protection, so the wait for checks, a repair after findings and
the merge queue have not run for real yet.

Second real run, 2026-12-09: the same repository with a CI workflow, "at least one
check ran" on, and a reviewer note the spec did not cover. The reviewer asked for
changes at review 1, the Factory posted the findings on the pull request, repaired,
pushed, was approved at review 2, waited for the check, squash merged and saw the merge
commit's check pass. Still not run for real: a merge queue, branch protection and a
failing check. The run found and fixed two page faults: the Factory page showed one
project's settings for another at the same revision, and Write spec opened the Specs
page on whichever spec it last showed.

Failing checks, 2026-12-09, same repository with two CI rules that fail on purpose.
A check that failed on the pull request: the reviewer approved, the Factory did not
merge, the task went to Needs attention and the pull request stayed open. A check
that failed on the base branch after the merge: the Factory merged, waited in
Deploying, moved the task to Needs attention and reverted nothing. When a task
reaches Done the Factory now removes the worktrees and local branches of its builds;
that step is tested against real Git and has not yet run in a real task. Still not
run for real: a merge queue and branch protection.

- Run 5 to 10 real Code60 tasks through the loop on a pinned host.
- Fix only what stops a task from reaching Done or Needs attention cleanly.

## Draft `SEC-2.3` stipulations: Project Factory

These land in `SECURITY.md` as a new subsection 2.3 with their tests, in the phase
named above. Wording can change in review. The test for each rule is in brackets.
Rules 1 and 2 are in `SECURITY.md` since Phase 1, worded for what exists; the part
of rule 1 about approving a configuration lands with Phase 6.

1. The Factory MUST be off by default for every project. Only a person in the
   controlling page MAY turn it on or approve its configuration, and no agent tool
   MAY turn it on, approve its configuration or apply a change to its schedule,
   reviewer, check command, protected paths, limits or merge setting. [Gateway
   test: every Factory tool call that tries one of these is refused; a draft the
   chat writes changes nothing until approved.]
2. The Factory MUST start a run only for a spec whose four steps a person approved,
   and only at that revision. A spec that changes after approval MUST leave the
   queue before the next tick, and no agent MAY queue a task. [Host test: a chat
   edit between approval and tick starts nothing.]
3. A Factory session MUST NOT wait for an interactive answer. It MUST use the
   approval policy saved in the approved configuration and MUST deny every request
   that policy does not allow. [Engine test with a fake agent that asks for a
   permission outside the policy.]
4. The backend MUST enforce limits on review rounds, attempts and elapsed time per
   task, outside the control of any model, and MUST stop the task in Needs
   attention when one is reached. [State machine test for each limit.]
5. Factory workers, verifiers and reviewers MUST NOT receive orchestration, GitHub,
   spec, board or Factory tools (`SEC-1.3.4`). The backend MUST take every branch
   name, commit and pull request number it acts on from its own saved state and
   MUST NOT accept one from an agent. [Session resource test; a reviewer answer
   that names another pull request is ignored.]
6. Text from GitHub and from agents MUST be passed on as bounded, untrusted data.
   Only the verdict of the reviewer session that Code60 ran for the current head
   commit MAY count as a review approval. [State machine test: an approving GitHub
   comment or a stale verdict does not allow a merge.]
7. A person's Stop, turning the Factory off, or closing the project MUST prevent
   every later push, pull request, comment and merge of that Factory. A change that
   was already sent MUST still be reported. [Test that stops between each pair of
   steps.]
8. Every push, pull request, comment and merge the Factory sends MUST be recorded
   on the run with the task, the commit and the outcome. [Run record test.]

## Draft `SEC-4.5` changes: GitHub and Git

- `SEC-4.5.4` (amended). The list of fixed changes gains: open a pull request from
  a Factory branch into the default branch of the project's own repository. The
  rule against GraphQL mutations gains one exception: a fixed mutation that adds a
  pull request the Factory opened to the merge queue. The sentence on when a change
  is made gains: or when the Factory of that project makes it under `SEC-4.5.11` to
  `SEC-4.5.13`. The integration itself still MUST NOT push. [Fake GitHub test: any
  other request that changes GitHub fails the test.]
- `SEC-4.5.11` (new). The backend MAY run `git push` to `origin` only for a branch
  the Factory created under the fixed prefix `code60/factory-`, and only for the
  commit of a completed, verified Factory run. It MUST NOT force push, delete a
  remote branch, push a tag or push to the default branch. It MUST use the Git
  credentials of the person and MUST NOT give the GitHub token to Git
  (`SEC-4.5.3`). [Test against a local bare `origin`: fixed arguments, refusal of
  each forbidden target, token absent from the environment of the Git process.]
- `SEC-4.5.12` (new). The Factory MAY merge without a confirmation in the page only
  a pull request it opened, only while its head is the commit the reviewer approved
  (`SEC-2.3.6`), and only when every required check on that commit completed with
  success. It MUST NOT bypass branch protection, MUST send the merge at most once,
  and MUST move the task to Needs attention when the outcome is unknown. [Fake
  GitHub tests: head moved, a failed or pending check, a foreign pull request, no
  answer.]
- `SEC-4.5.13` (new). A pull request that changes a protected path MUST NOT be
  merged by the Factory and MUST wait for a person. The protected paths MUST always
  include `.github/**`, every `CODEOWNERS` file, `SECURITY.md` and
  `CONSTITUTION.md`; a person MAY add paths and MUST NOT be able to remove these.
  [Diff test for each fixed path and for a renamed file.]
- `SEC-4.5.14` (new). After a merge the Factory MUST only read the checks of the
  merge commit. It MUST NOT revert, deploy or push again for that task. [State
  machine test: a failed build sends no change.]

`SEC-4.5.7` does not change: a GitHub change an agent asks for still needs a person,
and is denied when nobody can answer.

## Open decisions

1. Decided in Phase 3: push with the person's own Git credentials. The GitHub token
   needs write access to pull requests only, not to contents.
2. Decided in Phase 5: the single merge queue mutation is allowed (`SEC-4.5.4`).
3. Decided in Phase 5: "the build" is every check GitHub reports on the merge
   commit; no check names are saved.
4. Decided in Phase 2: Write spec on a card in Needs attention queues the approved
   spec again without a new approval, counted against the limit on builds.

## Verification

- Unit tests for the state machine with a fake clock, fake GitHub and a local bare
  `origin`; one test per draft rule above.
- A browser test for the board columns, the card actions and the Factory page.
- `npm run check:pr` on every pull request.
