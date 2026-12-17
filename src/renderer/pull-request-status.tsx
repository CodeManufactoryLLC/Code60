import { GitMergeIcon, GitPullRequestClosedIcon, GitPullRequestIcon } from "@primer/octicons-react";

/** Where a pull request stands on GitHub, as its icon shows it. */
export type PullRequestState = "open" | "closed" | "merged";

/** GitHub's own icon for each state, and the words a screen reader hears for it. */
const LOOKS = {
  open: { Glyph: GitPullRequestIcon, label: "Open pull request" },
  closed: { Glyph: GitPullRequestClosedIcon, label: "Closed pull request" },
  merged: { Glyph: GitMergeIcon, label: "Merged pull request" },
} as const;

/** The words a screen reader hears for a pull request's state icon. */
export function pullRequestStateLabel(state: PullRequestState): string {
  return LOOKS[state].label;
}

/**
 * A pull request's state as GitHub draws it: the Octicon for open, closed or merged, coloured
 * green, red or purple by the `pull-request-status` rule for the light and dark themes.
 */
export function PullRequestStatusIcon({ state }: { state: PullRequestState }) {
  const { Glyph, label } = LOOKS[state];
  return <Glyph className="pull-request-status" data-state={state} size={16} aria-label={label} />;
}
