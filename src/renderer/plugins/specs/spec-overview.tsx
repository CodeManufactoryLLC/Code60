import {
  Link,
  ProgressIndicator,
  ProgressStep,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
} from "@carbon/react";
import type { MouseEvent, ReactNode } from "react";
import type { Factory, FactoryItem, SpecTask } from "../../../bridge/index.js";
import { Button as AppButton, formatDateTime } from "../../kit.js";
import {
  attentionAnswers,
  mergeWords,
  pullRequestStage,
  pullRequestUrl,
  SPEC_TAB_LABELS,
  SPEC_TABS,
  type SpecTab,
  specActivity,
  specFacts,
  specLine,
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

/** Where an open spec stands: its line of stages and its labeled facts. */
export function SpecStanding({
  project,
  task,
  factory,
  item,
  openLink,
}: {
  project: string;
  task: SpecTask | undefined;
  factory: Factory | undefined;
  item: FactoryItem | undefined;
  openLink: SpecsApi["openWebLink"];
}) {
  const line = task ? specLine(task.status, item) : undefined;
  const at = line?.findIndex((step) => step.state === "current" || step.state === "invalid") ?? -1;
  const facts = specFacts({ project, status: task?.status, factory, item });
  return (
    <div className="spec-standing">
      {line && (
        <ProgressIndicator
          className="spec-line"
          aria-label="Stage"
          currentIndex={at < 0 ? line.length : at}
          spaceEqually
        >
          {line.map((step) => (
            <ProgressStep key={step.label} label={step.label} invalid={step.state === "invalid"} />
          ))}
        </ProgressIndicator>
      )}
      <dl className="spec-facts">
        {facts.map((fact) => (
          <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.href ? webLink(fact.href, openLink, fact.value) : fact.value}</dd>
          </div>
        ))}
      </dl>
    </div>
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
        <p className="specs-note" role="status">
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
      {stage && <p>{stage}.</p>}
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
      {!answers && item?.note && <p className="specs-note">{item.note}</p>}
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

/** An open spec's four tabs. Each panel is passed in, so the page decides what each one reads. */
export function SpecTabs({
  tab,
  onTab,
  panels,
}: {
  tab: SpecTab;
  onTab(tab: SpecTab): void;
  panels: Readonly<Record<SpecTab, ReactNode>>;
}) {
  return (
    <Tabs
      selectedIndex={SPEC_TABS.indexOf(tab)}
      onChange={({ selectedIndex }: { selectedIndex: number }) =>
        onTab(SPEC_TABS[selectedIndex] ?? "spec")
      }
    >
      <TabList aria-label="Spec sections" className="spec-tabs">
        {SPEC_TABS.map((each) => (
          <Tab key={each}>{SPEC_TAB_LABELS[each]}</Tab>
        ))}
      </TabList>
      <TabPanels>
        {SPEC_TABS.map((each) => (
          <TabPanel key={each} className="spec-tab-panel">
            {each === tab ? panels[each] : null}
          </TabPanel>
        ))}
      </TabPanels>
    </Tabs>
  );
}
