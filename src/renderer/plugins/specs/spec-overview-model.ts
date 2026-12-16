import type { Factory, FactoryItem, ProjectTask } from "../../../bridge/index.js";

type Status = ProjectTask["status"];

/** The tabs of an open spec, in order. */
export const SPEC_TABS = ["spec", "workflow", "pull-request", "activity"] as const;
export type SpecTab = (typeof SPEC_TABS)[number];
export const SPEC_TAB_LABELS: Readonly<Record<SpecTab, string>> = {
  spec: "Spec",
  workflow: "Workflow",
  "pull-request": "Pull request",
  activity: "Activity",
};

/** The tab an open spec starts on: where its work is now. */
export function defaultSpecTab(status: Status | undefined): SpecTab {
  switch (status) {
    case "factory-building":
    case "running":
      return "workflow";
    case "factory-review":
    case "factory-deploying":
    case "done":
      return "pull-request";
    case "factory-attention":
      return "activity";
    default:
      return "spec";
  }
}

/**
 * The tabs an open spec shows: Spec and Activity always, Workflow once a workflow builds it, and
 * Pull request once the Factory opened one.
 */
export function shownSpecTabs(has: { workflow: boolean; pullRequest: boolean }): SpecTab[] {
  return SPEC_TABS.filter(
    (tab) => (tab !== "workflow" || has.workflow) && (tab !== "pull-request" || has.pullRequest),
  );
}

/** The tab to show: the chosen one while it is shown, else Spec. */
export const shownSpecTab = (tab: SpecTab, shown: readonly SpecTab[]): SpecTab =>
  shown.includes(tab) ? tab : "spec";

/** The pull request's page on GitHub, when the Factory opened one. */
export function pullRequestUrl(item: FactoryItem | undefined): string | undefined {
  if (!item?.pull || !item.repository) return undefined;
  return `https://github.com/${item.repository}/pull/${item.pull}`;
}

const short = (commit: string | undefined) => commit?.slice(0, 7);

const STAGE_WORDS: Readonly<Record<NonNullable<FactoryItem["stage"]>, string>> = {
  review: "In review",
  repair: "Repairing",
  merge: "Waiting to merge",
  deploy: "Checking the merge",
};

/** Where a spec's pull request stands with the Factory, in a word or two. */
export function pullRequestStage(item: FactoryItem): string | undefined {
  if (item.merging) return "Merging";
  if (item.repairing) return STAGE_WORDS.repair;
  return item.stage ? STAGE_WORDS[item.stage] : undefined;
}

/** How the spec's approved pull request merges, from the project's Factory settings. */
export function mergeWords(factory: Factory | undefined): string | undefined {
  if (!factory) return undefined;
  return factory.settings.autoMerge ? "Merges automatically" : "Merge on GitHub";
}

export interface ActivityEntry {
  at: string;
  text: string;
  failed: boolean;
}

/** What the Factory did for a spec, newest first: its builds and what it sent to GitHub. */
export function specActivity(item: FactoryItem | undefined): ActivityEntry[] {
  if (!item) return [];
  const entries: ActivityEntry[] = [];
  if (item.startedAt)
    entries.push({
      at: item.startedAt,
      text: item.attempts ? `Started build ${item.attempts}.` : "Started a build.",
      failed: false,
    });
  for (const sent of item.sent ?? []) {
    const commit = short(sent.commit);
    const words = {
      push: commit ? `Pushed ${commit}` : "Pushed the branch",
      "pull-request": sent.number ? `Opened pull request #${sent.number}` : "Opened a pull request",
      comment: "Posted the review on the pull request",
      merge: "Asked GitHub to merge the pull request",
      label: sent.label
        ? `Set the stage label ${sent.label}${sent.number ? ` on #${sent.number}` : ""}`
        : `Removed the stage labels${sent.number ? ` from #${sent.number}` : ""}`,
    }[sent.kind];
    entries.push({
      at: sent.at,
      text:
        sent.outcome === "done"
          ? `${words}.`
          : sent.outcome === "failed"
            ? `${words}: failed.`
            : `${words}: no answer came back.`,
      failed: sent.outcome !== "done",
    });
  }
  return entries.sort((a, b) => b.at.localeCompare(a.at));
}

export interface AttentionAnswer {
  label: string;
  value: string;
}

/**
 * For a spec in Needs attention, the Debugger's questions answered from the Factory: what went
 * wrong, who has it, whether it was handled, what happens next and the retries used.
 */
export function attentionAnswers(
  status: Status | undefined,
  item: FactoryItem | undefined,
  factory: Factory | undefined,
): AttentionAnswer[] | undefined {
  if (status !== "factory-attention") return undefined;
  const retries = [
    item?.attempts && factory ? `${item.attempts} of ${factory.settings.maxAttempts} builds` : "",
    item?.reviews && factory ? `${item.reviews} of ${factory.settings.maxReviews} reviews` : "",
  ].filter(Boolean);
  return [
    { label: "Detected", value: item?.note ?? "The Factory stopped work on this spec." },
    // Git's or GitHub's own words behind the note, redacted by the backend.
    ...(item?.detail ? [{ label: "Error", value: item.detail }] : []),
    { label: "Escalated to", value: "You" },
    { label: "Handled", value: "Not yet" },
    { label: "Next", value: "Back to Ready, then Add to Factory queue" },
    { label: "Retries used", value: retries.length ? retries.join(", ") : "None" },
  ];
}
