import type { Factory, FactoryItem, FactoryLineGate, ProjectTask } from "../../../bridge/index.js";
import type { PullRequestState } from "../../kit.js";
import {
  TRAJECTORY,
  type TrajectoryPlace,
  type TrajectoryStage,
  trajectoryLabel,
} from "../spec-trajectory.js";

type Status = ProjectTask["status"];

/** The tabs under the numbered stages: they belong to the whole spec, not to one stage. */
const SPEC_EXTRA_TABS = ["requirements", "design", "plan", "files", "activity", "context"] as const;
export type SpecExtraTab = (typeof SPEC_EXTRA_TABS)[number];
/**
 * The tabs of an open spec: one per stage of its trajectory, numbered as on the Factory line, then
 * Activity and Context.
 */
export type SpecTab = TrajectoryStage | SpecExtraTab;
const SPEC_EXTRA_TAB_LABELS: Readonly<Record<SpecExtraTab, string>> = {
  requirements: "Requirements",
  design: "Design",
  plan: "Plan",
  files: "Files",
  activity: "Activity",
  context: "Context",
};
const isExtraTab = (tab: string): tab is SpecExtraTab =>
  (SPEC_EXTRA_TABS as readonly string[]).includes(tab);

/** A tab's name; a stage's carries its number. */
export const specTabLabel = (tab: SpecTab): string =>
  isExtraTab(tab) ? SPEC_EXTRA_TAB_LABELS[tab] : trajectoryLabel(tab);

/** Every tab an open spec shows, in order; Context only where the spec's context can be changed. */
export const shownSpecTabs = (has: { context: boolean }): SpecTab[] => [
  ...TRAJECTORY.map((stage) => stage.id),
  ...SPEC_EXTRA_TABS.filter((tab) => tab !== "context" || has.context),
];

/** The tab a link asks for; a link to the spec's workflow means Building, where it is shown. */
export const requestedSpecTab = (tab: SpecTab | "workflow"): SpecTab =>
  tab === "workflow" ? "factory-building" : tab;

/** The tab to show: the chosen one while it is shown, else the stage the spec is in. */
export const shownSpecTab = (
  choice: SpecTab | undefined,
  shown: readonly SpecTab[],
  place: TrajectoryPlace,
): SpecTab => (choice && shown.includes(choice) ? choice : place.stage);

/**
 * The tab an arrow key moves to from `tab`: the one below or above, or the first or last on Home
 * and End. Undefined for any other key and at either end.
 */
export function nextSpecTab(
  shown: readonly SpecTab[],
  tab: SpecTab,
  key: string,
): SpecTab | undefined {
  const index = shown.indexOf(tab);
  // The tabs stand in a column, or wrap in rows where the page is narrow: both arrow pairs move.
  const next = index + 1;
  const previous = index - 1;
  const to = {
    ArrowDown: next,
    ArrowRight: next,
    ArrowUp: previous,
    ArrowLeft: previous,
    Home: 0,
    End: shown.length - 1,
  }[key];
  return to === undefined || to === index ? undefined : shown[to];
}

/** The pull request's page on GitHub, when the Factory opened one. */
export function pullRequestUrl(item: FactoryItem | undefined): string | undefined {
  if (!item?.pull || !item.repository) return undefined;
  return `https://github.com/${item.repository}/pull/${item.pull}`;
}

/** A spec's pull request: its number, its page on GitHub and where it stands there. */
export interface SpecPull {
  number: number;
  url: string;
  state: PullRequestState;
}

/**
 * The pull request the Factory opened for a spec, or undefined while it has none. A merge commit
 * means merged; an item the Factory has not read from GitHub yet counts as open.
 */
export function specPull(item: FactoryItem | undefined): SpecPull | undefined {
  const url = pullRequestUrl(item);
  if (!item?.pull || !url) return undefined;
  const state = item.mergeCommit ? "merged" : (item.pullState ?? "open");
  return { number: item.pull, url, state };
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

/**
 * How the spec's approved pull request merges, from Deploying's gate on the Factory line: the
 * system merges it, or it waits for a person to press Merge.
 */
export function mergeWords(
  deploying: FactoryLineGate | undefined,
  item?: FactoryItem | undefined,
): string | undefined {
  if (item?.heldFor === "factory-deploying") return "Waiting for you to press Merge";
  if (!deploying) return undefined;
  return deploying.control === "system" ? "Merges automatically" : "Merges when you press Merge";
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
    {
      label: "Next",
      value: "Play continues from where it stopped. Back to Ready, in Actions, builds it again.",
    },
    { label: "Retries used", value: retries.length ? retries.join(", ") : "None" },
  ];
}
