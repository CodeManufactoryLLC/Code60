import { Link, Tab, TabList, TabPanel, TabPanels, Tabs } from "@carbon/react";
import type { MouseEvent, ReactNode } from "react";
import type { Factory, FactoryItem, SpecTask } from "../../../bridge/index.js";
import { Button as AppButton, formatDateTime } from "../../kit.js";
import {
  attentionAnswers,
  mergeWords,
  pullRequestStage,
  pullRequestUrl,
  SPEC_TAB_LABELS,
  type SpecTab,
  specActivity,
} from "./spec-overview-model.js";
import type { SpecsApi } from "./specs-api.js";
import type { PlanRunState } from "./specs-model.js";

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

/** The Build tab: the workflow building the spec, and its plan's tasks as that workflow runs. */
export function SpecBuild({
  workflowId,
  view,
  factory,
  item,
  plan,
  onOpen,
}: {
  workflowId: string | undefined;
  view: PlanRunState | undefined;
  factory: Factory | undefined;
  item: FactoryItem | undefined;
  /** The plan, with each task's state in this workflow. */
  plan: ReactNode;
  onOpen?: ((workflowId: string) => void) | undefined;
}) {
  if (!workflowId) return <p className="empty">No build yet.</p>;
  const status =
    view?.state === "ready"
      ? `Workflow: ${view.value.status}.`
      : view?.state === "failed"
        ? `Could not read the workflow. ${view.error}`
        : "Reading the workflow…";
  return (
    <div className="spec-build">
      <div className="specs-panel-head">
        <p role="status">
          {status}
          {item?.startedAt && ` Started ${formatDateTime(item.startedAt)}.`}
          {factory && item?.attempts
            ? ` Build ${item.attempts} of ${factory.settings.maxAttempts}.`
            : ""}
        </p>
        {onOpen && (
          <div className="specs-panel-actions">
            <AppButton variant="secondary" onClick={() => onOpen(workflowId)}>
              Open workflow
            </AppButton>
          </div>
        )}
      </div>
      {plan}
    </div>
  );
}

/** The Pull request tab: what the Factory opened on GitHub, where it stands and the last review. */
export function SpecPullRequest({
  factory,
  item,
  openLink,
}: {
  factory: Factory | undefined;
  item: FactoryItem | undefined;
  openLink: SpecsApi["openWebLink"];
}) {
  const url = pullRequestUrl(item);
  if (!item || !url) return <p className="empty">No pull request yet.</p>;
  const stage = pullRequestStage(item);
  const merge = mergeWords(factory);
  return (
    <div className="spec-pull-request">
      <p>
        {webLink(url, openLink, `Pull request #${item.pull}`)} in {item.repository}
        {item.commit && `, at ${item.commit.slice(0, 7)}`}.
      </p>
      {item.headBranch && <p>Branch {item.headBranch}.</p>}
      {stage && <p>{stage}.</p>}
      {factory && item.reviews ? (
        <p>
          Review {item.reviews} of {factory.settings.maxReviews}.
        </p>
      ) : null}
      {item.approvedCommit && <p>The reviewer approved {item.approvedCommit.slice(0, 7)}.</p>}
      {item.mergeCommit && <p>Merged as {item.mergeCommit.slice(0, 7)}.</p>}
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

/** The Activity tab: why a spec stopped, and what the Factory did for it, newest first. */
export function SpecActivity({
  task,
  factory,
  item,
}: {
  task: SpecTask | undefined;
  factory: Factory | undefined;
  item: FactoryItem | undefined;
}) {
  const answers = attentionAnswers(task?.status, item, factory);
  const entries = specActivity(item);
  return (
    <div className="spec-activity">
      {answers && (
        <dl className="spec-facts spec-attention" aria-label="Needs attention">
          {answers.map((answer) => (
            <div key={answer.label}>
              <dt>{answer.label}</dt>
              <dd>{answer.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {!answers && item?.note && <p>{item.note}</p>}
      {entries.length === 0 ? (
        <p className="empty">No activity yet.</p>
      ) : (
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
 * An open spec's tabs: the ones `shown` names, in order. Each panel is passed in, so the page
 * decides what each one reads.
 */
export function SpecTabs({
  tab,
  shown,
  onTab,
  panels,
}: {
  tab: SpecTab;
  shown: readonly SpecTab[];
  onTab(tab: SpecTab): void;
  panels: Readonly<Record<SpecTab, ReactNode>>;
}) {
  return (
    <Tabs
      selectedIndex={Math.max(0, shown.indexOf(tab))}
      onChange={({ selectedIndex }: { selectedIndex: number }) =>
        onTab(shown[selectedIndex] ?? "spec")
      }
    >
      <TabList aria-label="Spec sections" className="spec-tabs">
        {shown.map((each) => (
          <Tab key={each}>{SPEC_TAB_LABELS[each]}</Tab>
        ))}
      </TabList>
      <TabPanels>
        {shown.map((each) => (
          <TabPanel key={each} className="spec-tab-panel">
            {each === tab ? panels[each] : null}
          </TabPanel>
        ))}
      </TabPanels>
    </Tabs>
  );
}
