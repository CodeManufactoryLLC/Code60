import {
  Button,
  ContentSwitcher,
  MenuButton,
  Switch,
  Tab,
  TabListVertical,
  TabPanel,
  TabPanels,
  Tabs,
} from "@carbon/react";
import { type ReactNode, useId } from "react";
import type { Factory, FactoryItem, FactoryLineGate, SpecTask } from "../../../bridge/index.js";
import type { PrimaryPageAction } from "../../kit.js";
import {
  Checkmark,
  formatDateTime,
  InProgress,
  PullRequestStatusIcon,
  renderCarbonMenuItems,
  useDialogMenuTarget,
  WarningAltFilled,
  webLink,
} from "../../kit.js";
import {
  isTrajectoryStage,
  stageStanding,
  standingWords,
  type TrajectoryPlace,
  type TrajectoryStage,
  trajectoryName,
} from "../spec-trajectory.js";
import {
  attentionAnswers,
  mergeWords,
  pullRequestStage,
  type SpecPull,
  type SpecTab,
  specActivity,
  specPull,
  specTabLabel,
} from "./spec-overview-model.js";
import type { SpecsApi } from "./specs-api.js";

/** The selected Active tab already labels the workflow. Keep its heading for an empty stage. */
export function SpecWorkflow({ view, children }: { view: ReactNode; children?: ReactNode }) {
  if (!view) return <SpecStage stage="factory-building">{children}</SpecStage>;
  return (
    <div className="spec-section spec-workflow">
      {children}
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
          Review {item.reviews}
          {factory.settings.maxReviews ? ` of ${factory.settings.maxReviews}` : ""}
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
      {!!task?.deliveries?.length && (
        <section>
          <h3>Recent merges</h3>
          <ol className="spec-timeline">
            {task.deliveries.map((d) => (
              <li key={d.commit}>
                <time dateTime={d.mergedAt}>{formatDateTime(d.mergedAt)}</time> Pull request #
                {d.pull} · <code>{d.commit.slice(0, 7)}</code> ·{" "}
                {d.checks === "passed"
                  ? "Checks passed"
                  : d.checks === "accepted"
                    ? "Failed checks accepted"
                    : "No checks ran"}
              </li>
            ))}
          </ol>
        </section>
      )}
      {!task?.deliveries?.length && !noted && entries.length === 0 && (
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

/** Label each document section and keep its controls on the same row. */
export function SpecStage({
  stage,
  actions,
  children,
}: {
  stage: TrajectoryStage | "requirements" | "design" | "plan" | "delivery";
  /** The stage's own controls, at the end of its heading's row. */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="spec-section spec-stage" aria-labelledby={`spec-stage-${stage}`}>
      <div className="spec-section-head">
        <h2 id={`spec-stage-${stage}`}>
          {stage === "intent"
            ? "Intent"
            : stage === "delivery"
              ? "Draft"
              : isTrajectoryStage(stage)
                ? trajectoryName(stage)
                : specTabLabel(stage)}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

const stageIcons = {
  done: Checkmark,
  current: InProgress,
  stalled: WarningAltFilled,
  ahead: undefined,
};

/** Keep the working document together. Only Delivery needs the seven Factory stages. */
export function SpecTabs({
  advance,
  tab,
  shown,
  place,
  onTab,
  children,
}: {
  tab: SpecTab;
  advance?: PrimaryPageAction | undefined;
  shown: readonly SpecTab[];
  place: TrajectoryPlace;
  onTab(tab: SpecTab): void;
  children: ReactNode;
}) {
  const sectionId = useId();
  const { ref, menuProps } = useDialogMenuTarget();
  const stages = shown.filter(isTrajectoryStage);
  const sections = shown.filter(
    (id) => id !== "requirements" && (id === "intent" || !isTrajectoryStage(id)),
  );
  const selected =
    tab === "requirements"
      ? "intent"
      : isTrajectoryStage(tab) && tab !== "intent"
        ? "delivery"
        : tab;
  const stage = tab === "delivery" ? "intent" : tab;
  return (
    <>
      <div className="spec-navigation">
        <div className="spec-section-switcher">
          <ContentSwitcher
            aria-label="Spec sections"
            size="md"
            selectedIndex={sections.indexOf(selected)}
            onChange={({ name }) => {
              const next = sections.find((id) => id === name);
              if (next) onTab(next === "delivery" && place.stage !== "intent" ? place.stage : next);
            }}
          >
            {sections.map((id) => (
              <Switch
                key={id}
                name={id}
                id={`${sectionId}-switch-${id}`}
                aria-controls={`${sectionId}-panel-${id}`}
                data-spec-tab={id}
              >
                {id === "intent" ? "Spec" : specTabLabel(id)}
              </Switch>
            ))}
          </ContentSwitcher>
        </div>
        {advance && (
          <div ref={ref} className="spec-advance">
            <Button
              size="md"
              type="button"
              disabled={Boolean(advance.disabled)}
              onClick={advance.run}
            >
              {advance.label}
            </Button>
            {advance.alternatives && (
              <MenuButton
                {...menuProps}
                label={advance.alternatives.label}
                title={advance.alternatives.label}
                kind="primary"
                size="md"
                menuAlignment="bottom-end"
                disabled={Boolean(advance.disabled)}
              >
                {renderCarbonMenuItems(advance.alternatives.items)}
              </MenuButton>
            )}
          </div>
        )}
      </div>
      {sections.map((id) => (
        <div
          key={id}
          className="spec-tab-panel"
          role="tabpanel"
          id={`${sectionId}-panel-${id}`}
          aria-labelledby={`${sectionId}-switch-${id}`}
          hidden={selected !== id}
        >
          {selected !== id ? null : id !== "delivery" ? (
            children
          ) : (
            // Give Carbon an explicit height so it skips measuring all seven panels side by side.
            <div className="spec-delivery" style={{ height: "auto" }}>
              <Tabs
                selectedIndex={stages.findIndex((id) => id === stage)}
                onChange={({ selectedIndex }) => {
                  const next = stages[selectedIndex];
                  if (next) onTab(next === "intent" ? "delivery" : next);
                }}
              >
                <TabListVertical aria-label="Delivery stages" aria-orientation="vertical" size="lg">
                  {stages.map((id) => {
                    const standing = stageStanding(id, place);
                    const renderIcon = stageIcons[standing];
                    return (
                      <Tab
                        key={id}
                        data-stage={id}
                        data-standing={standing}
                        {...(renderIcon ? { renderIcon } : {})}
                        aria-current={place.stage === id ? "step" : undefined}
                      >
                        {specTabLabel(id)}
                        <span className="sr-only">, {standingWords(id, place)}</span>
                      </Tab>
                    );
                  })}
                </TabListVertical>
                <TabPanels>
                  {stages.map((id) => (
                    <TabPanel key={id} className="spec-delivery-panel">
                      {stage === id && children}
                    </TabPanel>
                  ))}
                </TabPanels>
              </Tabs>
            </div>
          )}
        </div>
      ))}
    </>
  );
}
