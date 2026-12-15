import { preview__IconIndicator as IconIndicator } from "@carbon/react";
import type { ComponentProps } from "react";
import type { GithubChecks, GithubOverview, GithubRepository } from "../bridge/index.js";

/**
 * The pieces the GitHub page and a project's Pull requests and Issues tabs share: the one line
 * each state without a repository shows, a pull request's checks, and links to GitHub.
 */
export const githubOverviewText: Partial<Record<GithubOverview["state"], string>> = {
  "not-connected": "GitHub is not connected",
  "no-project": "No project is open",
  "no-remote": "This project has no origin remote",
  "not-github": "The origin remote is not a github.com repository",
};

type IndicatorKind = ComponentProps<typeof IconIndicator>["kind"];
const checkIndicator: Record<
  Exclude<GithubChecks["state"], "none">,
  { kind: IndicatorKind; label: string }
> = {
  success: { kind: "succeeded", label: "Passed" },
  failure: { kind: "failed", label: "Failed" },
  pending: { kind: "in-progress", label: "Running" },
};

/** Links are built from the validated owner, name and number, never from GitHub response URLs. */
export const githubLink = (repository: GithubRepository, path = "") =>
  `https://github.com/${repository.owner}/${repository.name}${path}`;
/** A link that opens GitHub in a new tab. */
export const githubExternal = {
  target: "_blank",
  rel: "noopener noreferrer",
  className: "github-link",
} as const;

/** A pull request's checks: how many passed, failed or are running, with an icon. */
export function GithubChecksCell({ checks }: { checks: GithubChecks | null }) {
  if (!checks) return <>Not read</>;
  if (checks.state === "none") return <>No checks</>;
  const { kind, label } = checkIndicator[checks.state];
  const count =
    checks.state === "success"
      ? checks.total
      : checks.state === "failure"
        ? checks.failed
        : checks.pending;
  const running = checks.state === "failure" && checks.pending ? `, ${checks.pending} running` : "";
  return (
    <span className="github-checks">
      <IconIndicator kind={kind} label={label} size={16} />
      <span className="github-checks-detail">
        {count} of {checks.total}
        {running}
      </span>
    </span>
  );
}
