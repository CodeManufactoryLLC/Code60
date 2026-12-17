import { Link } from "@carbon/react";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import type { Factory, FactoryItem, FactoryLineGate, SpecTask } from "../../../bridge/index.js";
import { formatDateTime, Icon, PullRequestStatusIcon } from "../../kit.js";
import {
  type StageStanding,
  stageStanding,
  standingWords,
  TRAJECTORY_ABOUT,
  type TrajectoryPlace,
  type TrajectoryStage,
  trajectoryName,
  trajectoryNumber,
} from "../spec-trajectory.js";
import {
  attentionAnswers,
  mergeWords,
  nextSpecTab,
  pullRequestStage,
  type SpecPull,
  type SpecTab,
  specActivity,
  specPull,
  specTabLabel,
} from "./spec-overview-model.js";
import type { SpecsApi } from "./specs-api.js";

/** Opens `url` in the person's browser, as every link on the Specs page does. */
function webLink(url: string, openLink: SpecsApi["openWebLink"], text: ReactNode) {
  return (
    <Link
      inline
      href={url}
      onClick={(event: MouseEvent) => {
        event.preventDefault();
        void openLink({ url });
      }}
    >
      {text}
    </Link>
  );
}

/**
 * Building's tab: the Factory's facts about the build, over the full view of the workflow
 * building the spec, where it is followed and controlled.
 */
export function SpecWorkflow({
  factory,
  item,
  view,
}: {
  factory: Factory | undefined;
  item: FactoryItem | undefined;
  /** The workflow's full view; absent while no workflow builds the spec. */
  view: ReactNode;
}) {
  if (!view) return null;
  const facts = [
    item?.startedAt && `Started ${formatDateTime(item.startedAt)}`,
    factory && item?.attempts ? `Build ${item.attempts} of ${factory.settings.maxAttempts}` : "",
  ].filter(Boolean);
  return (
    <div className="spec-workflow">
      {facts.length > 0 && <p className="spec-workflow-facts">{facts.join(" · ")}</p>}
      {view}
    </div>
  );
}

/** A spec's pull request as its tabs name it: GitHub's state icon, then its number as a link. */
function pullLink(pull: SpecPull, openLink: SpecsApi["openWebLink"]) {
  return (
    <>
      <PullRequestStatusIcon state={pull.state} /> {webLink(pull.url, openLink, `#${pull.number}`)}
    </>
  );
}

/** In review's tab: what the Factory opened on GitHub, where it stands and the last review. */
export function SpecPullRequest({
  factory,
  deploying,
  item,
  openLink,
}: {
  factory: Factory | undefined;
  /** Deploying's gate on the line, once read: whether a merge waits for a person. */
  deploying?: FactoryLineGate | undefined;
  item: FactoryItem | undefined;
  openLink: SpecsApi["openWebLink"];
}) {
  const pull = specPull(item);
  if (!item || !pull) return null;
  const stage = pullRequestStage(item);
  const merge = mergeWords(deploying, item);
  return (
    <div className="spec-pull-request">
      <p>
        {pullLink(pull, openLink)} in {item.repository}
        {item.commit && `, at ${item.commit.slice(0, 7)}`}
      </p>
      {item.headBranch && <p>Branch {item.headBranch}</p>}
      {stage && <p>{stage}</p>}
      {factory && item.reviews ? (
        <p>
          Review {item.reviews} of {factory.settings.maxReviews}
        </p>
      ) : null}
      {item.approvedCommit && <p>Approved {item.approvedCommit.slice(0, 7)}</p>}
      {item.mergeCommit && <p>Merged {item.mergeCommit.slice(0, 7)}</p>}
      {!item.mergeCommit && merge && <p>{merge}</p>}
      {item.findings && (
        <section aria-labelledby="spec-findings-heading">
          <h3 id="spec-findings-heading">Last review</h3>
          <p className="spec-findings">{item.findings}</p>
        </section>
      )}
    </div>
  );
}

/**
 * Deploying's and Done's tabs: the spec's pull request, the commit a reviewer approved, the merge
 * and how the pull request merges while it has not.
 */
export function SpecDeploy({
  factory,
  deploying,
  item,
  openLink,
}: {
  factory: Factory | undefined;
  /** Deploying's gate on the line, once read: whether a merge waits for a person. */
  deploying?: FactoryLineGate | undefined;
  item: FactoryItem | undefined;
  openLink: SpecsApi["openWebLink"];
}) {
  const pull = specPull(item);
  if (!item || !pull) return null;
  const stage = pullRequestStage(item);
  const merge = mergeWords(deploying, item);
  return (
    <div className="spec-pull-request">
      <p>
        {pullLink(pull, openLink)} in {item.repository}
      </p>
      {item.approvedCommit && <p>Approved {item.approvedCommit.slice(0, 7)}</p>}
      {item.mergeCommit && <p>Merged {item.mergeCommit.slice(0, 7)}</p>}
      {!item.mergeCommit && stage && <p>{stage}</p>}
      {!item.mergeCommit && merge && <p>{merge}</p>}
    </div>
  );
}

/**
 * Why a spec that needs attention stopped, on the tab of the stage where it stopped: the
 * Debugger's questions answered from the Factory. Nothing for any other spec.
 */
export function SpecAttention({
  task,
  factory,
  item,
}: {
  task: SpecTask | undefined;
  factory: Factory | undefined;
  item: FactoryItem | undefined;
}) {
  const answers = attentionAnswers(task?.status, item, factory);
  if (!answers) return null;
  return (
    <dl className="spec-facts spec-attention" aria-label="Needs attention">
      {answers.map((answer) => (
        <div key={answer.label}>
          <dt>{answer.label}</dt>
          <dd>{answer.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The Activity tab: what the Factory did for the spec, newest first, under its latest note. */
export function SpecActivity({
  task,
  item,
}: {
  task: SpecTask | undefined;
  item: FactoryItem | undefined;
}) {
  // A spec that needs attention shows its note on the tab of the stage where it stopped.
  const noted = task?.status !== "factory-attention" && item?.note;
  const entries = specActivity(item);
  return (
    <div className="spec-activity">
      {noted && <p>{item.note}</p>}
      {noted && item.detail && <pre className="spec-note-detail">{item.detail}</pre>}
      {!noted && entries.length === 0 && (
        <p className="spec-stage-about">
          Nothing yet. What the Factory does for this spec shows here.
        </p>
      )}
      {entries.length > 0 && (
        <ol className="spec-timeline">
          {entries.map((entry, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: entries can share a time and text; their order is fixed.
            <li key={index} data-failed={entry.failed || undefined}>
              <time dateTime={entry.at}>{formatDateTime(entry.at)}</time> {entry.text}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * One stage of an open spec, as its tab shows it: the stage's name with its actions beside it, how
 * the stage stands for this spec (finished, here, stopped here, or not reached yet and where the
 * spec is instead), what happens in the stage, then what the stage has to show.
 */
export function SpecStage({
  stage,
  place,
  actions,
  children,
}: {
  stage: TrajectoryStage;
  place: TrajectoryPlace;
  /** The stage's own controls, at the end of its heading's row. */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="spec-section spec-stage" aria-labelledby={`spec-stage-${stage}`}>
      <div className="spec-section-head">
        <h2 id={`spec-stage-${stage}`}>{trajectoryName(stage)}</h2>
        {actions}
      </div>
      <p className="spec-stage-standing" data-standing={stageStanding(stage, place)}>
        {standingWords(stage, place)}.
      </p>
      <p className="spec-stage-about">{TRAJECTORY_ABOUT[stage]}</p>
      {children}
    </section>
  );
}

const STANDING_ICONS = {
  done: "checkmark",
  current: "play--filled",
  stalled: "warning--alt--filled",
} as const satisfies Partial<Record<StageStanding, string>>;

const tabId = (tab: SpecTab) => `spec-tab-${tab}`;

/**
 * An open spec's tabs, down the left: the stages of its trajectory, numbered from the top as on
 * the Factory line, each marked finished, current or stopped, then the `extras` under a rule. Every
 * tab opens, whether the spec has reached its stage or not. The arrow keys move between tabs. The
 * shown tab's panel is passed in, so the page decides what each one reads.
 */
export function SpecTabs({
  tab,
  shown,
  place,
  onTab,
  children,
}: {
  tab: SpecTab;
  shown: readonly SpecTab[];
  /** Where the spec is, which marks each stage's tab. */
  place: TrajectoryPlace;
  onTab(tab: SpecTab): void;
  /** The shown tab's panel. */
  children: ReactNode;
}) {
  const stages = shown.filter((each): each is TrajectoryStage => each in TRAJECTORY_ABOUT);
  const extras = shown.filter((each) => !(each in TRAJECTORY_ABOUT));
  const move = (event: KeyboardEvent) => {
    const to = nextSpecTab(shown, tab, event.key);
    if (!to) return;
    event.preventDefault();
    onTab(to);
    document.getElementById(tabId(to))?.focus();
  };
  const button = (each: SpecTab, content: ReactNode, standing?: StageStanding) => (
    <button
      key={each}
      type="button"
      role="tab"
      id={tabId(each)}
      className="spec-trajectory-tab"
      aria-selected={each === tab}
      aria-controls="spec-tab-panel"
      tabIndex={each === tab ? 0 : -1}
      data-standing={standing}
      onClick={() => onTab(each)}
    >
      {content}
    </button>
  );
  return (
    <div className="spec-trajectory">
      <div
        role="tablist"
        aria-label="Spec stages"
        aria-orientation="vertical"
        className="spec-trajectory-tabs"
        onKeyDown={move}
      >
        {stages.map((stage) => {
          const standing = stageStanding(stage, place);
          const icon = standing === "ahead" ? undefined : STANDING_ICONS[standing];
          return button(
            stage,
            <>
              <span className="spec-trajectory-number">{trajectoryNumber(stage)}</span>{" "}
              <span className="spec-trajectory-name">{trajectoryName(stage)}</span>
              {icon && <Icon name={icon} />}
              <span className="sr-only">, {standingWords(stage, place)}</span>
            </>,
            standing,
          );
        })}
        {extras.length > 0 && <div className="spec-trajectory-rule" role="presentation" />}
        {extras.map((extra) =>
          button(extra, <span className="spec-trajectory-name">{specTabLabel(extra)}</span>),
        )}
      </div>
      <div
        role="tabpanel"
        id="spec-tab-panel"
        aria-labelledby={tabId(tab)}
        className="spec-tab-panel"
      >
        {children}
      </div>
    </div>
  );
}
