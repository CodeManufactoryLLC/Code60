import { Tab, TabList, TabPanel, TabPanels, Tabs } from "@carbon/react";
import { type CSSProperties, useEffect, useId, useState } from "react";
import type { FactorySettings, ProjectTask } from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, PageTitle } from "../../kit.js";
import {
  type FactoryCard,
  type FactoryNextPull,
  type FactoryStage,
  factoryNextPull,
  factoryStages,
  nextPullText,
  OPEN_WORKFLOW_UNAVAILABLE,
} from "./factory-model.js";
import {
  FACTORY_SETTINGS_FORM_ID,
  type FactoryRead,
  FactorySettingsForm,
} from "./factory-settings.js";

/** The detail page's tabs, in the order it shows them. */
const FACTORY_DETAIL_TABS = ["specs", "settings"] as const;
export type FactoryDetailTab = (typeof FACTORY_DETAIL_TABS)[number];

export type FactoryTasksRead =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; tasks: readonly ProjectTask[] };

/**
 * When the Factory next pulls from its queue, counting down each second while it waits for its
 * minutes between builds and then for its next check. `now` is for tests; the page reads the
 * clock.
 */
export function FactoryNextPullTimer({ next, now }: { next: FactoryNextPull; now?: number }) {
  const [clock, setClock] = useState(() => Date.now());
  const counting = next.kind === "waiting" && now === undefined;
  useEffect(() => {
    if (!counting) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);
  const text = nextPullText(next, now ?? clock);
  if (!text) return null;
  return (
    // A timer role is not read out on every second; the text is there when someone looks.
    <p className="factory-next-pull" role="timer" aria-live="off">
      {text}
    </p>
  );
}

/**
 * One stage as a card of the flowchart: its name as a heading, how many specs it holds, and a
 * collapsed row for each spec, showing only its title until it is opened. Opened, a row offers to
 * open the spec in the spec editor and to open the workflow building it, or says why it cannot.
 */
export function FactoryStageCard({
  stage,
  onOpenSpec,
  onOpenWorkflow,
  opening,
}: {
  stage: FactoryStage;
  onOpenSpec?: ((specId: string) => void) | undefined;
  /** Opens a workflow run on the Workflows page. */
  onOpenWorkflow?: ((workflowId: string) => void) | undefined;
  /** Whether a workflow is being checked before it opens: every Open Workflow button waits. */
  opening?: boolean | undefined;
}) {
  const reasonPrefix = useId();
  const heading = `factory-stage-${stage.id}`;
  const count = stage.specs.length;
  return (
    <section className="factory-stage" data-stage={stage.id} aria-labelledby={heading}>
      <header className="factory-stage-header">
        <h3 id={heading}>{stage.name}</h3>
        <span className="factory-stage-count">{count === 1 ? "1 spec" : `${count} specs`}</span>
      </header>
      {count > 0 && (
        <ul className="factory-stage-specs" aria-label={`Specs in ${stage.name}`}>
          {stage.specs.map((spec) => {
            const { workflowId } = spec;
            const reasonId = `${reasonPrefix}-${spec.taskId}-workflow`;
            return (
              <li key={spec.taskId}>
                <details className="factory-spec-row">
                  <summary>
                    <span className="factory-spec-row-title">{spec.name}</span>
                  </summary>
                  <div className="factory-spec-row-body">
                    {spec.note && <p className="factory-stage-spec-note">{spec.note}</p>}
                    {spec.pull !== undefined && (
                      <p className="factory-stage-spec-meta">Pull request #{spec.pull}</p>
                    )}
                    <div className="factory-spec-row-actions">
                      {onOpenSpec && (
                        <AppButton onClick={() => onOpenSpec(spec.specId)}>
                          Open in spec editor
                        </AppButton>
                      )}
                      <AppButton
                        variant="secondary"
                        disabled={!workflowId || !onOpenWorkflow || opening === true}
                        aria-describedby={workflowId ? undefined : reasonId}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (workflowId) onOpenWorkflow?.(workflowId);
                        }}
                      >
                        Open Workflow
                      </AppButton>
                      {!workflowId && (
                        <p className="factory-stage-spec-meta" id={reasonId}>
                          {OPEN_WORKFLOW_UNAVAILABLE}
                        </p>
                      )}
                    </div>
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Where a stage's card sits in the flowchart: its grid row and column. */
const FLOW_PLACES: Record<FactoryStage["id"], { row: string; column: number }> = {
  drafting: { row: "1", column: 1 },
  "factory-queued": { row: "3", column: 1 },
  "factory-building": { row: "5", column: 1 },
  "factory-review": { row: "7", column: 1 },
  "factory-deploying": { row: "9", column: 1 },
  done: { row: "11", column: 1 },
  // Building, review and deploying can each stop for a person, so it spans their rows.
  "factory-attention": { row: "5 / 10", column: 3 },
};

/** The stages that can each stop in Needs attention, by the row of their card. */
const ATTENTION_FROM = [5, 7, 9];

/**
 * The stages as a flowchart: down arrows lead from Drafting Spec to Done, and Building, In review
 * and Deploying each have an arrow across to Needs attention. A narrow page stacks them in order.
 */
export function FactoryFlow({
  stages,
  onOpenSpec,
  onOpenWorkflow,
  opening,
}: {
  stages: readonly FactoryStage[];
  onOpenSpec?: ((specId: string) => void) | undefined;
  onOpenWorkflow?: ((workflowId: string) => void) | undefined;
  opening?: boolean | undefined;
}) {
  const main = stages.filter((stage) => FLOW_PLACES[stage.id].column === 1);
  return (
    <div className="factory-flow">
      {stages.map((stage) => {
        const place = FLOW_PLACES[stage.id];
        return (
          <div
            key={stage.id}
            className="factory-flow-cell"
            style={{ "--flow-row": place.row, "--flow-column": place.column } as CSSProperties}
          >
            <FactoryStageCard
              stage={stage}
              onOpenSpec={onOpenSpec}
              onOpenWorkflow={onOpenWorkflow}
              opening={opening}
            />
          </div>
        );
      })}
      {main.slice(1).map((stage) => (
        <span
          key={`to-${stage.id}`}
          className="factory-flow-arrow factory-flow-arrow--down"
          aria-hidden="true"
          style={{ "--flow-row": Number(FLOW_PLACES[stage.id].row) - 1 } as CSSProperties}
        />
      ))}
      {ATTENTION_FROM.map((row) => (
        <span
          key={`attention-${row}`}
          className="factory-flow-arrow factory-flow-arrow--across"
          aria-hidden="true"
          style={{ "--flow-row": row } as CSSProperties}
        />
      ))}
    </div>
  );
}

/**
 * One project's Factory (KB-ARCH-019), titled with its name: the Specs tab shows its stages as a
 * flowchart of cards with the specs in each; the Settings tab holds its switch and settings.
 */
export function FactoryDetail({
  card,
  open,
  factory,
  tasks,
  tab,
  busy,
  error,
  onTab,
  onSave,
  onOpenSpec,
  onOpenWorkflow,
  opening,
  workflowError,
}: {
  card: FactoryCard;
  /** Whether the project is open: the Factory only works on an open project. */
  open: boolean;
  factory: FactoryRead;
  tasks: FactoryTasksRead;
  tab: FactoryDetailTab;
  busy: boolean;
  /** Why the last save failed, if it did. */
  error: string | undefined;
  onTab(tab: FactoryDetailTab): void;
  onSave(settings: FactorySettings, enabled: boolean): void;
  /** Opens a spec on the Specs page; absent while the Specs plugin is off. */
  onOpenSpec?: ((specId: string) => void) | undefined;
  /** Opens a spec's latest workflow run on the Workflows page. */
  onOpenWorkflow?: ((workflowId: string) => void) | undefined;
  /** Whether a workflow is being checked before it opens. */
  opening?: boolean | undefined;
  /** Why the last Open Workflow did not open, shown on the Specs tab. */
  workflowError?: string | undefined;
}) {
  const stages =
    factory.state === "ready" && tasks.state === "ready"
      ? factoryStages(tasks.tasks, factory.factory)
      : undefined;
  return (
    <main className="specs-page factory-page factory-detail" aria-label={`${card.name} Factory`}>
      <div className="specs-main">
        <PageTitle page="factory">{card.name}</PageTitle>
        {factory.state === "ready" && (
          <FactoryNextPullTimer next={factoryNextPull(factory.factory, open)} />
        )}
        <Tabs
          selectedIndex={FACTORY_DETAIL_TABS.indexOf(tab)}
          onChange={({ selectedIndex }) => onTab(FACTORY_DETAIL_TABS[selectedIndex] ?? "specs")}
        >
          <TabList aria-label={`${card.name} Factory`}>
            <Tab>Specs</Tab>
            <Tab>Settings</Tab>
          </TabList>
          <TabPanels>
            <TabPanel>
              {workflowError && <ErrorNotice message={workflowError} />}
              {factory.state === "failed" && <ErrorNotice message={factory.error} />}
              {tasks.state === "failed" && <ErrorNotice message={tasks.error} />}
              {(factory.state === "loading" || tasks.state === "loading") && (
                <p className="empty">Reading the Factory…</p>
              )}
              {stages && (
                <FactoryFlow
                  stages={stages}
                  onOpenSpec={onOpenSpec}
                  onOpenWorkflow={onOpenWorkflow}
                  opening={opening}
                />
              )}
            </TabPanel>
            <TabPanel>
              {error && <ErrorNotice message={error} />}
              {factory.state === "loading" && <p className="empty">Reading the Factory…</p>}
              {factory.state === "failed" && <ErrorNotice message={factory.error} />}
              {factory.state === "ready" && (
                <>
                  <FactorySettingsForm
                    key={factory.factory.revision}
                    factory={factory.factory}
                    onSave={onSave}
                  />
                  <div className="factory-settings-actions">
                    <AppButton
                      variant="primary"
                      type="submit"
                      form={FACTORY_SETTINGS_FORM_ID}
                      disabled={busy}
                    >
                      Save
                    </AppButton>
                  </div>
                </>
              )}
            </TabPanel>
          </TabPanels>
        </Tabs>
      </div>
    </main>
  );
}
