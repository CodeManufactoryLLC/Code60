import { type CSSProperties, useEffect, useState } from "react";
import type { FactorySettings, ProjectTask } from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, holderWaitingText } from "../../kit.js";
import type { LineGates } from "./factory-line-gates.js";
import {
  type FactoryNextPull,
  type FactoryStage,
  factoryNextPull,
  factoryStages,
  nextPullText,
} from "./factory-model.js";
import {
  FACTORY_SETTINGS_FORM_ID,
  type FactoryRead,
  FactorySettingsForm,
} from "./factory-settings.js";

export type FactoryTasksRead =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; tasks: readonly ProjectTask[] };

/**
 * When the Factory next pulls from its queue, counting down each second while it waits for
 * Building's gate on the line and then for its next check. `now` is for tests; the page reads the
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
 * One stage as a card of the flowchart: its name as a heading, and a
 * collapsed row for each spec, showing only its title until it is opened. Opened, a row offers to
 * open the spec in the spec editor and to open the workflow building it.
 */
export function FactoryStageCard({
  stage,
  onOpenSpec,
  onOpenWorkflow,
  opening,
}: {
  stage: FactoryStage;
  onOpenSpec?: ((specId: string) => void) | undefined;
  /** Opens the spec a workflow run builds, at its Building stage. */
  onOpenWorkflow?: ((workflowId: string) => void) | undefined;
  /** Whether a workflow is being checked before it opens: every Open Workflow button waits. */
  opening?: boolean | undefined;
}) {
  const heading = `factory-stage-${stage.id}`;
  const count = stage.specs.length;
  return (
    <section className="factory-stage" data-stage={stage.id} aria-labelledby={heading}>
      <header className="factory-stage-header">
        <h3 id={heading}>{stage.name}</h3>
      </header>
      {count > 0 && (
        <ul className="factory-stage-specs" aria-label={`Specs in ${stage.name}`}>
          {stage.specs.map((spec) => {
            const { workflowId } = spec;
            return (
              <li key={spec.taskId}>
                <details className="factory-spec-row">
                  <summary>
                    <span className="factory-spec-row-title">{spec.name}</span>
                  </summary>
                  <div className="factory-spec-row-body">
                    {spec.note && <p className="factory-stage-spec-note">{spec.note}</p>}
                    {spec.detail && <pre className="factory-stage-spec-detail">{spec.detail}</pre>}
                    {spec.holder && (
                      <p className="factory-stage-spec-meta">{holderWaitingText(spec.holder)}</p>
                    )}
                    {spec.buildsWith && (
                      <p className="factory-stage-spec-meta">{spec.buildsWith}</p>
                    )}
                    {spec.pull !== undefined && (
                      <p className="factory-stage-spec-meta">Pull request #{spec.pull}</p>
                    )}
                    <div className="factory-spec-row-actions">
                      {onOpenSpec && (
                        <AppButton onClick={() => onOpenSpec(spec.specId)}>Open spec</AppButton>
                      )}
                      <AppButton
                        variant="secondary"
                        disabled={!workflowId || !onOpenWorkflow || opening === true}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (workflowId) onOpenWorkflow?.(workflowId);
                        }}
                      >
                        Open workflow
                      </AppButton>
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
 * The stages as a flowchart: down arrows lead from Draft to Done, and Building, In review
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
 * One project's Factory, as its project's Settings tab shows it: when it next pulls, its switch
 * and settings with Save, then its stages as a flowchart of cards with the specs in each.
 */
export function FactoryDetail({
  open,
  factory,
  tasks,
  busy,
  error,
  onSave,
  onOpenSpec,
  onOpenWorkflow,
  opening,
  workflowError,
  gates,
  building = 0,
}: {
  /** The line's gates: Building's decides when the next pull comes. */
  gates?: LineGates | undefined;
  /** How many specs Building holds on the line, for its backpressure limit. */
  building?: number;
  /** Whether the project is open: the Factory only works on an open project. */
  open: boolean;
  factory: FactoryRead;
  tasks: FactoryTasksRead;
  busy: boolean;
  /** Why the last save failed, if it did. */
  error: string | undefined;
  onSave(settings: FactorySettings, enabled: boolean): void;
  /** Opens a spec on the Specs page; absent where the page offers none. */
  onOpenSpec?: ((specId: string) => void) | undefined;
  /** Opens the spec of its latest workflow run, at its Building stage. */
  onOpenWorkflow?: ((workflowId: string) => void) | undefined;
  /** Whether a workflow is being checked before it opens. */
  opening?: boolean | undefined;
  /** Why the last Open Workflow did not open, shown above the stages. */
  workflowError?: string | undefined;
}) {
  const stages =
    factory.state === "ready" && tasks.state === "ready"
      ? factoryStages(tasks.tasks, factory.factory)
      : undefined;
  return (
    <div className="factory-detail">
      {factory.state === "loading" && <p className="empty">Reading the Factory…</p>}
      {factory.state === "failed" && <ErrorNotice message={factory.error} />}
      {factory.state === "ready" && (
        <>
          <FactoryNextPullTimer next={factoryNextPull(factory.factory, open, gates, building)} />
          {error && <ErrorNotice message={error} />}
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
      <section className="factory-detail-stages" aria-label="Stages">
        {workflowError && <ErrorNotice message={workflowError} />}
        {tasks.state === "failed" && <ErrorNotice message={tasks.error} />}
        {tasks.state === "loading" && <p className="empty">Reading the specs…</p>}
        {stages && (
          <FactoryFlow
            stages={stages}
            onOpenSpec={onOpenSpec}
            onOpenWorkflow={onOpenWorkflow}
            opening={opening}
          />
        )}
      </section>
    </div>
  );
}
