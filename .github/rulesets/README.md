# Protected branches

Two GitHub repository rulesets live here. The
[branching strategy](../../knowledge/operations/branching.md) explains when
each branch type is used.

- `protected-branches.json` covers the default branch, `main`, and `dev` (if
  created).
- `next-release-branches.json` covers long-lived `next/**` branches for the
  next minor or major release (see [Next release branches](#next-release-branches)).

Short-lived task branches remain unrestricted. The `main` policy:

- Requires a pull request but no approving review, so a sole maintainer can
  merge their own PR. GitHub never lets authors approve their own PRs; raise
  `required_approving_review_count` once a second maintainer exists.
- Dismisses stale approvals after new commits and requires resolved discussions.
- Requires the branch to be up to date and **CI passed** from GitHub Actions
  (integration ID `15368`), not a same-named status from another integration.
- Merges through a merge queue (squash; see below).
- Blocks force pushes and deletion.
- Has no bypass actors, including administrators, apps, or deploy keys.

The aggregate check requires Linux Node 24 unit/static/coverage checks, browser
journeys, installed npm package/offline-model smoke checks and clean installation
acceptance plus pinned Linux platform-payload acceptance to succeed. Clean installation downloads the exact tarball produced
by the package job; the other jobs start independently. Failures, cancellations
and skips block aggregate success.
macOS validation runs separately. Do not require release-only checks.

The merge queue is enabled. Enabling auto-merge on a PR (or choosing **Merge
when ready**) adds it to the queue once **CI passed** succeeds on the PR; the
queue then tests it on top of `main` and every PR ahead of it, so PRs no longer
need to be updated from `main` by hand. The `merge_queue` rule in this JSON
squash-merges, groups all-green entries, builds and merges up to five entries at
once, starts without waiting for more entries, and allows 60 minutes for checks.

`ci.yml` also runs on `merge_group`, so the **CI passed** check is emitted for
merge-queue commits. There `scripts/ci-impact.mjs` routes by what the queue
branch adds to `main` (the entry plus every entry ahead of it), the same way it
routes a PR.

The queue skips the burn-in of changed tests. The PR already burned in the same
test files, and **CI passed** must succeed on the PR before the queue takes it,
so `TEST-1.7.5` is met there. In the queue the burn-in was often the slowest job,
and a flake in it would eject the entry and rebuild every entry behind it. The
queue still runs every test once.

Each queue entry is one commit on top of the entry ahead of it, so in the queue
the new-code coverage gate compares against `HEAD^` and judges only that entry's
own lines (`CODE60_COVERAGE_BASE` in `ci.yml`). Against `main` it would charge
every entry for the entries ahead of it.

The queue has already tested the exact tree that lands on `main`, so a push to
`main` runs `ci.yml` again only when `package.json` or `package-lock.json` changes.
Those files determine the npm cache key. The run saves the cache on `main` so
PR and queue runs can restore it across temporary branches. A nightly run
validates `main` in full, for drift no change introduced.

## Urgent fixes

No one can bypass the queue, so a fix for a broken `main` waits behind every
entry already building (up to five at once, about 11 minutes each). To put it
first, open the PR as usual, wait for **CI passed** on it, then jump the queue:

```sh
pr=123  # the fix's pull request number
gh api graphql -f id="$(gh pr view "$pr" --json id --jq .id)" -f query='
  mutation($id: ID!) {
    enqueuePullRequest(input: {pullRequestId: $id, jump: true}) {
      mergeQueueEntry { position }
    }
  }'
```

The merge queue page offers the same action. Jumping needs repository admin, or
a role that grants **Jump to the front of the queue**. It restarts every entry
already building, so use it only when `main` is broken or a release is blocked,
not to save time on routine work. A hotfix release then follows
[the release runbook](../../knowledge/operations/releasing.md).

## Next release branches

`next-release-branches.json` protects long-lived `next/**` branches (for
example `next/1.1`), which hold work for the next minor or major release, so
`main` stays releasable for hotfixes. The policy:

- Requires a pull request (no approving review) and resolved discussions.
- Requires **CI passed** from GitHub Actions, but not an up-to-date branch, and
  has no merge queue: `main`'s queue validates the combined result when the
  release lands.
- Allows only merge commits and squash merges. Task pull requests squash; pull
  requests that merge `main` into the release branch use a merge commit so the
  next sync does not replay the same conflicts.
- Blocks force pushes but allows deletion, so a branch can be removed once it
  has shipped from `main`.
- Has no bypass actors.

## Apply or update

Committing this JSON does **not** configure GitHub. A repository administrator
must apply it with an authenticated GitHub CLI. Run these commands from the
repository root after reviewing the policy. They create each named ruleset only
when absent, otherwise update it in place. Inspect other rulesets before making
changes; this procedure leaves them untouched.

```sh
repo=CodeManufactoryLLC/code60
gh api "repos/$repo" --jq '.permissions.admin'
gh api "repos/$repo/rulesets"
apply() {
  id=$(gh api "repos/$repo/rulesets" --paginate \
    --jq ".[] | select(.name == \"$1\") | .id") || return 1
  if [ -z "$id" ]; then
    gh api --method POST "repos/$repo/rulesets" --input "$2"
  else
    gh api --method PUT "repos/$repo/rulesets/$id" --input "$2"
  fi
}
apply "Reviewed and validated branches" .github/rulesets/protected-branches.json
apply "Next release branches" .github/rulesets/next-release-branches.json
ruleset_id=$(gh api "repos/$repo/rulesets" --paginate \
  --jq '.[] | select(.name == "Reviewed and validated branches") | .id')
```

Use a separate branch and reviewed PR for policy changes. Apply the approved
policy through the API as well; normal Actions tokens cannot administer rulesets.
No privileged token is needed in CI.

## Verify

```sh
gh api "repos/$repo/rulesets/$ruleset_id"
gh api "repos/$repo/rules/branches/main"
gh api "repos/$repo/branches/main" --jq '.protected'
npm test -- test/workflows.test.mjs
```

If the ruleset was just created, retrieve `ruleset_id` with the lookup above
before running verification. Check that enforcement is `active`, bypass actors
are empty, and the effective rules contain the PR, review, CI, force-push,
deletion, and merge-queue requirements. `main` must report `true` for protection. A missing `dev`
branch is not an error; its rule takes effect if that branch is created.

Tests guard the checked-in policy and its CI check name. API verification is
still required to detect changes made directly in GitHub settings.
