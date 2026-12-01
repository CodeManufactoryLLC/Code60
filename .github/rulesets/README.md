# Protected branches

`protected-branches.json` is the GitHub repository ruleset for the default
branch, `main`, and `dev` (if created). Feature branches remain unrestricted.
The active policy:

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
merge-queue commits. Merge-queue events carry no pull request payload, so
`scripts/ci-impact.mjs` falls back to the full validation matrix there (safe, but
slower than a PR run).

## Apply or update

Committing this JSON does **not** configure GitHub. A repository administrator
must apply it with an authenticated GitHub CLI. Run these commands from the
repository root after reviewing the policy. They create the named ruleset only
when absent, otherwise update it in place. Inspect other rulesets before making
changes; this procedure leaves them untouched.

```sh
repo=CodeManufactoryLLC/code60
gh api "repos/$repo" --jq '.permissions.admin'
gh api "repos/$repo/rulesets"
ruleset_id=$(gh api "repos/$repo/rulesets" --paginate \
  --jq '.[] | select(.name == "Reviewed and validated branches") | .id') || exit 1
if [ -z "$ruleset_id" ]; then
  gh api --method POST "repos/$repo/rulesets" \
    --input .github/rulesets/protected-branches.json
else
  gh api --method PUT "repos/$repo/rulesets/$ruleset_id" \
    --input .github/rulesets/protected-branches.json
fi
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
