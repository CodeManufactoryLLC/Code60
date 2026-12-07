import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import {
  type Snapshot,
  SPEC_STEP_LABELS,
  type Spec,
  type SpecList,
  type SpecStep,
} from "../../../bridge/index.js";
import {
  Button as AppButton,
  ChatMarkdown,
  DropdownMenu,
  ErrorNotice,
  errorMessage,
  formatDateTime,
  PageTitle,
} from "../../kit.js";
import {
  ProjectPicker,
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "../projects.js";
import type { SpecsApi } from "./specs-api.js";
import {
  atOnce,
  movedStep,
  needsText,
  openingStep,
  planGrid,
  specProgress,
  stepNote,
  trackerSteps,
} from "./specs-model.js";

type Loaded<T> =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: T };

/** Loads `load()` whenever `key` changes, dropping answers that arrive after a newer request. */
function useLoaded<T>(key: string | undefined, load: () => Promise<T>, failure: string) {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: "loading" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names every input of load.
  useEffect(() => {
    if (key === undefined) return;
    let current = true;
    load().then(
      (value) => current && setLoaded({ state: "ready", value }),
      (cause: unknown) =>
        current &&
        setLoaded({ state: "failed", error: `${failure} ${errorMessage(cause, "Try again.")}` }),
    );
    return () => {
      current = false;
    };
  }, [key]);
  return loaded;
}

/** Apps → Specs: specs a project chat writes, one step at a time, for the person to approve. */
export function SpecsPage({
  api,
  snapshot,
  active,
  onOpenProject,
}: {
  api: SpecsApi;
  snapshot: Snapshot;
  active: boolean;
  onOpenProject(): void;
}) {
  const [chosen, setChosen] = useState<string>();
  const [selectedId, setSelectedId] = useState<string>();
  const projects = pluginProjects(snapshot.openProjects ?? [], snapshot.projects ?? []);
  // A project chat writes its specs into the project open in the app, so the page starts there.
  const current = snapshot.projectInstanceId ? `open:${snapshot.projectInstanceId}` : undefined;
  const project = selectedPluginProject(projects, chosen ?? current);
  const identity = pluginProjectIdentity(project, snapshot.databaseEpoch);
  // A chat's write or an approval in any window bumps the revision, so every Specs page re-reads.
  const revision = snapshot.pluginRevisions?.specs ?? 0;
  const identityKey = identity && `${JSON.stringify(identity)}:${revision}`;
  const list = useLoaded<SpecList>(
    identityKey,
    () => (identity ? api.list(identity) : Promise.reject(new Error("Choose a project"))),
    "Could not read specs.",
  );
  const specs = list.state === "ready" ? list.value.specs : [];
  const selected = specs.find((entry) => entry.id === selectedId) ?? specs[0];
  const detail = useLoaded<Spec>(
    identityKey && selected && `${identityKey}:${selected.id}:${selected.revision}`,
    () =>
      identity && selected
        ? api.get({ ...identity, id: selected.id })
        : Promise.reject(new Error("Choose a spec")),
    "Could not read the spec.",
  );
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);

  async function act(failure: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      await action();
    } catch (cause) {
      setActionError(`${failure} ${errorMessage(cause, "Try again.")}`);
    } finally {
      setBusy(false);
    }
  }

  if (!project)
    return (
      <main className="specs-page" aria-label="Specs">
        <header className="table-controls">
          <PageTitle page="specs" className="table-title" />
        </header>
        <section className="welcome">
          <p>Open a project to see its specs.</p>
          <AppButton variant="primary" onClick={onOpenProject}>
            Open Project
          </AppButton>
        </section>
      </main>
    );

  const spec = detail.state === "ready" && detail.value.id === selected?.id ? detail.value : null;
  return (
    <main className="specs-page" aria-label="Specs">
      <header className="table-controls">
        <PageTitle
          page="specs"
          className="table-title"
          actionBarItems={
            <ProjectPicker projects={projects} project={project} onChoose={setChosen} />
          }
        />
        {projects.length === 1 && (
          <p className="specs-path" title={project.path}>
            {projectLabel(project.path)}
          </p>
        )}
      </header>
      {list.state === "failed" && <ErrorNotice message={list.error} />}
      {actionError && <ErrorNotice message={actionError} />}
      {list.state === "loading" && <p className="empty">Reading specs…</p>}
      {list.state === "ready" && specs.length === 0 && (
        <section className="welcome">
          <p>
            No specs yet. To start one, ask the chat in {projectLabel(project.path)} to write a spec
            for what you want to build.
          </p>
        </section>
      )}
      {list.state === "ready" && specs.length > 0 && (
        <div className="specs-body">
          <nav aria-label="Specs" className="specs-list">
            <ul>
              {specs.map((entry) => (
                <li key={entry.id} className="specs-row">
                  <button
                    type="button"
                    className="specs-item"
                    aria-current={entry.id === selected?.id ? "true" : undefined}
                    onClick={() => setSelectedId(entry.id)}
                  >
                    <span className="specs-item-name">{entry.title}</span>
                    <span className="specs-item-detail">{specProgress(entry.steps)}</span>
                  </button>
                  {/* Item actions live on their row (UX-1.3.6). */}
                  <DropdownMenu
                    iconOnly
                    label={`More actions for ${entry.title}`}
                    active={active}
                    disabled={busy}
                    groups={[
                      [
                        {
                          id: "specs-delete",
                          label: "Delete",
                          danger: true,
                          run: () =>
                            void act(`Could not delete ${entry.title}.`, async () => {
                              if (!identity) return;
                              const deleted = await api.delete({ ...identity, id: entry.id });
                              if (deleted && entry.id === selectedId) setSelectedId(undefined);
                            }),
                        },
                      ],
                    ]}
                  />
                </li>
              ))}
            </ul>
          </nav>
          <section className="specs-details" aria-label={selected?.title}>
            {detail.state === "failed" && <ErrorNotice message={detail.error} />}
            {!spec && detail.state !== "failed" && <p className="empty">Reading the spec…</p>}
            {spec && (
              <SpecView
                key={spec.id}
                spec={spec}
                busy={busy}
                openLink={api.openWebLink}
                onApprove={(step) =>
                  void act(
                    `Could not approve ${SPEC_STEP_LABELS[step].toLowerCase()}.`,
                    async () => {
                      if (!identity) return;
                      await api.approve({
                        ...identity,
                        id: spec.id,
                        revision: spec.revision,
                        step,
                      });
                    },
                  )
                }
              />
            )}
          </section>
        </div>
      )}
    </main>
  );
}

/** One spec: its title, the step tracker and the chosen step's panel. */
export function SpecView({
  spec,
  busy,
  openLink,
  onApprove,
}: {
  spec: Spec;
  busy: boolean;
  openLink: SpecsApi["openWebLink"];
  onApprove(step: SpecStep): void;
}) {
  // The person's choice holds until the spec changes. A chat write or an approval moves the view
  // to the step that now waits, so the person sees what the chat just wrote.
  const [picked, setPicked] = useState<{ step: SpecStep; revision: number }>();
  const step = picked?.revision === spec.revision ? picked.step : openingStep(spec.steps);
  const setStep = (next: SpecStep) => setPicked({ step: next, revision: spec.revision });
  const tabs = useRef<Partial<Record<SpecStep, HTMLButtonElement | null>>>({});
  const steps = trackerSteps(spec.steps);
  const note = stepNote(spec.steps, step);
  const choose = (next: SpecStep) => {
    setStep(next);
    tabs.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = movedStep(step, event.key);
    if (!next) return;
    event.preventDefault();
    choose(next);
  };
  return (
    <article className="specs-spec">
      <h2 className="specs-title">{spec.title}</h2>
      <p className="specs-progress">{specProgress(spec.steps)}</p>
      <div className="specs-tracker" role="tablist" aria-label="Spec steps">
        {steps.map((entry) => (
          <button
            key={entry.step}
            ref={(element) => {
              tabs.current[entry.step] = element;
            }}
            type="button"
            role="tab"
            id={`specs-tab-${entry.step}`}
            aria-selected={entry.step === step}
            aria-controls="specs-panel"
            tabIndex={entry.step === step ? 0 : -1}
            className={`specs-tab specs-tab--${entry.state}`}
            onClick={() => setStep(entry.step)}
            onKeyDown={onKeyDown}
          >
            <span className="specs-tab-bar" aria-hidden="true" />
            <span className="specs-tab-label">
              <span className="specs-tab-number" aria-hidden="true">
                {entry.number}
              </span>
              {entry.label}
            </span>
          </button>
        ))}
      </div>
      <section
        id="specs-panel"
        role="tabpanel"
        aria-labelledby={`specs-tab-${step}`}
        className="specs-panel"
      >
        <div className="specs-panel-head">
          <h3>{SPEC_STEP_LABELS[step]}</h3>
          {note.kind === "approve" && (
            <AppButton variant="primary" disabled={busy} onClick={() => onApprove(step)}>
              Approve
            </AppButton>
          )}
          {note.kind === "approved" && (
            <p className="specs-note">Approved {formatDateTime(note.at, { empty: "" })}</p>
          )}
          {note.kind === "text" && <p className="specs-note">{note.text}</p>}
        </div>
        <StepContent spec={spec} step={step} openLink={openLink} />
      </section>
    </article>
  );
}

function StepContent({
  spec,
  step,
  openLink,
}: {
  spec: Spec;
  step: SpecStep;
  openLink: SpecsApi["openWebLink"];
}) {
  const markdown = (text: string) => <ChatMarkdown text={text} openLink={openLink} />;
  if (spec.steps[step].status === "empty") return null;
  switch (step) {
    case "intent":
      return <blockquote className="specs-intent">{spec.intent}</blockquote>;
    case "requirements":
      return (
        <table className="specs-table">
          <thead>
            <tr>
              <th scope="col">ID</th>
              <th scope="col">Requirement</th>
              <th scope="col">Section</th>
            </tr>
          </thead>
          <tbody>
            {spec.requirements.map((requirement) => (
              <tr key={requirement.id}>
                <td className="specs-id">{requirement.id}</td>
                <td>
                  <span className="specs-requirement-title">{requirement.title}</span>
                  <span className="specs-requirement-text">{requirement.text}</span>
                </td>
                <td>{requirement.section}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "design":
      return spec.design ? (
        <div className="specs-design">
          {markdown(spec.design.summary)}
          {spec.design.sections.map((section) => (
            <section key={section.title} className="specs-design-section">
              <h4>{section.title}</h4>
              {section.requirementIds.length > 0 && (
                <p className="specs-covers">Covers {section.requirementIds.join(", ")}</p>
              )}
              {section.body && markdown(section.body)}
            </section>
          ))}
        </div>
      ) : null;
    case "plan":
      return spec.plan ? <PlanGrid plan={spec.plan} /> : null;
  }
}

/** Lanes down the side, stages across the top: tasks in one column run at the same time. */
function PlanGrid({ plan }: { plan: NonNullable<Spec["plan"]> }) {
  const grid = planGrid(plan);
  return (
    <div className="specs-plan">
      <table className="specs-plan-grid" aria-label="Plan by lane and stage">
        <thead>
          <tr className="specs-plan-head">
            <th scope="col" className="specs-plan-lane">
              Lane
            </th>
            {grid.stages.map((stage, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: stage names may repeat, and stages keep their order.
              <th scope="col" key={index} className="specs-plan-stage">
                <span className="specs-plan-stage-name">
                  Stage {index + 1}: {stage.name}
                </span>
                <span className="specs-plan-stage-count">
                  <span className="specs-plan-dots" aria-hidden="true">
                    {Array.from({ length: stage.count }, (_, dot) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: dots are identical markers.
                      <span key={dot} />
                    ))}
                  </span>
                  {atOnce(stage.count)}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.lanes.map((lane, laneIndex) => (
            <tr key={lane}>
              <th scope="row" className="specs-plan-lane">
                {lane}
              </th>
              {grid.cells[laneIndex]?.map((tasks, stageIndex) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a cell is identified by its stage.
                <td key={stageIndex} className="specs-plan-cell">
                  {tasks.map((task) => (
                    <div key={task.id} className="specs-plan-task">
                      <span className="specs-plan-task-title">
                        <span className="specs-id">{task.id}</span> {task.title}
                      </span>
                      <span className="specs-plan-task-needs">{needsText(task)}</span>
                    </div>
                  ))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
