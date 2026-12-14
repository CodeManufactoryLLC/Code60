import type { Factory, FactoryItem, ProjectTask } from "../../../bridge/index.js";
import { projectTaskStatusName } from "../../../bridge/index.js";

type Status = ProjectTask["status"];

/** The tabs of an open spec, in order. */
export const SPEC_TABS = ["spec", "build", "pull-request", "activity"] as const;
export type SpecTab = (typeof SPEC_TABS)[number];
export const SPEC_TAB_LABELS: Readonly<Record<SpecTab, string>> = {
  spec: "Spec",
  build: "Build",
  "pull-request": "Pull request",
  activity: "Activity",
};

/** The stages every spec moves through, in order; Needs attention leaves the line at one of them. */
const SPEC_LINE = [
  "Draft",
  "Ready",
  "Queued",
  "Building",
  "In review",
  "Deploying",
  "Done",
] as const;

type LineState = "complete" | "current" | "incomplete" | "invalid";
export interface LineStep {
  label: string;
  state: LineState;
}

const LINE_INDEX: Partial<Record<Status, number>> = {
  spec: 0,
  ready: 1,
  "factory-queued": 2,
  "factory-building": 3,
  running: 3,
  "factory-review": 4,
  "factory-deploying": 5,
  done: 6,
};

/** Where a spec in Needs attention stopped: the stage of the work that failed. */
function stoppedAt(item: FactoryItem | undefined): number {
  if (item?.stage === "deploy" || item?.mergeCommit) return 5;
  if (item?.stage || item?.pull) return 4;
  return 3;
}

/**
 * The line of stages for a spec in `status`: the stages before it complete, its own current (or
 * invalid in Needs attention), and the rest to come. Done completes every stage. A spec someone
 * runs by hand shows Running in place of Building.
 */
export function specLine(status: Status, item?: FactoryItem): LineStep[] {
  const attention = status === "factory-attention";
  const at = attention ? stoppedAt(item) : (LINE_INDEX[status] ?? 0);
  return SPEC_LINE.map((label, index) => ({
    label: index === 3 && status === "running" ? "Running" : label,
    state:
      status === "done" || index < at
        ? "complete"
        : index === at
          ? attention
            ? "invalid"
            : "current"
          : "incomplete",
  }));
}

/** The tab an open spec starts on: where its work is now. */
export function defaultSpecTab(status: Status | undefined): SpecTab {
  switch (status) {
    case "factory-building":
    case "running":
      return "build";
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

/** The pull request's page on GitHub, when the Factory opened one. */
export function pullRequestUrl(item: FactoryItem | undefined): string | undefined {
  if (!item?.pull || !item.repository) return undefined;
  return `https://github.com/${item.repository}/pull/${item.pull}`;
}

const short = (commit: string | undefined) => commit?.slice(0, 7);

export interface SpecFact {
  label: string;
  value: string;
  /** A web page the value opens. */
  href?: string;
}

/**
 * The labeled facts above an open spec's tabs (UX-4.1.4): its project and status, whether its
 * project's Factory is on, and once the Factory has built it, its pull request, branch and how many
 * builds and reviews of their limits it used.
 */
export function specFacts({
  project,
  status,
  factory,
  item,
}: {
  project: string;
  status: Status | undefined;
  factory: Factory | undefined;
  item: FactoryItem | undefined;
}): SpecFact[] {
  const facts: SpecFact[] = [{ label: "Project", value: project }];
  if (status) facts.push({ label: "Status", value: projectTaskStatusName(status) });
  if (factory) facts.push({ label: "Factory", value: factory.enabled ? "On" : "Off" });
  const href = pullRequestUrl(item);
  if (item?.pull && href) facts.push({ label: "Pull request", value: `#${item.pull}`, href });
  if (item?.headBranch) facts.push({ label: "Branch", value: item.headBranch });
  if (factory && item?.attempts)
    facts.push({
      label: "Builds",
      value: `${item.attempts} of ${factory.settings.maxAttempts}`,
    });
  if (factory && item?.reviews)
    facts.push({
      label: "Reviews",
      value: `${item.reviews} of ${factory.settings.maxReviews}`,
    });
  return facts;
}

const STAGE_WORDS: Readonly<Record<NonNullable<FactoryItem["stage"]>, string>> = {
  review: "Waiting for the reviewer",
  repair: "Repairing what the reviewer found",
  merge: "Waiting to merge",
  deploy: "Waiting for the checks on the merge commit",
};

/** What the Factory does next with a spec's pull request, in words. */
export function pullRequestStage(item: FactoryItem): string | undefined {
  if (item.merging) return "Merging";
  if (item.repairing) return STAGE_WORDS.repair;
  return item.stage ? STAGE_WORDS[item.stage] : undefined;
}

/** Who merges the spec's approved pull request, from the project's Factory settings. */
export function mergeWords(factory: Factory | undefined): string | undefined {
  if (!factory) return undefined;
  return factory.settings.autoMerge
    ? "The Factory merges it once the reviewer approves and its checks pass."
    : "A person merges it on GitHub.";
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
    { label: "Escalated to", value: "You" },
    { label: "Handled", value: "Not yet" },
    { label: "Next", value: "Back to Ready, then Add To Factory Queue, builds it again" },
    { label: "Retries used", value: retries.length ? retries.join(", ") : "None" },
  ];
}
