import {
  Breadcrumb,
  BreadcrumbItem,
  Button,
  ButtonSet,
  Link,
  ProgressIndicator,
  ProgressStep,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  type AllProjectTasks,
  type AllProjectTasksRequest,
  type AllSpecs,
  canApproveSpec,
  type Factory,
  type FactoryIdentity,
  loadedProjects,
  type RemoveSpecContext,
  type ResumeFactoryTask,
  recentProjects,
  renderSpecReviseStep,
  type Snapshot,
  SPEC_STEP_LABELS,
  SPEC_STEPS,
  type Spec,
  type SpecStep,
  type SpecTask,
  specPlanRunProblems,
} from "../../../bridge/index.js";
import {
  Button as AppButton,
  ChatMarkdown,
  ErrorNotice,
  errorMessage,
  formatDateTime,
  Icon,
  PageTitle,
  Textarea,
} from "../../kit.js";
import {
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "../projects.js";
import { SpecActivity, SpecPullRequest, SpecTabs, SpecWorkflow } from "./spec-overview.js";
import {
  defaultSpecTab,
  pullRequestUrl,
  type SpecTab,
  shownSpecTab,
  shownSpecTabs,
} from "./spec-overview-model.js";
import { type SpecListRow, specListRows, specState, specStatuses } from "./spec-state.js";
import type { SpecsApi } from "./specs-api.js";
import { type SpecContextControls, SpecContextPanel } from "./specs-context.js";
import {
  coverageWarnings,
  followPlanRun,
  openingSpecStep,
  type PlanRunState,
  type PlanRunView,
  planGrid,
  requirementRows,
  type SpecWriteTarget,
  specStepReach,
  specWriteRequest,
  stepsToGenerate,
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

/**
 * What the Specs page asks of the one assistant, for a project named by its folder. The bar
 * offers the open spec to the Ask drawer; Write opens the drawer and sends the assistant requests.
 */
export interface SpecChat {
  /** Offers the spec to the Ask drawer; nothing renders where it is placed. */
  bar(project: string, specId: string | undefined, view: { title: string | undefined }): ReactNode;
  /** Whether the assistant can take a request now: not connected, busy, or ready. */
  status(project: string, specId: string | undefined): SpecChatStatus;
  /** Shows the assistant in the Ask drawer. */
  start(project: string, specId: string | undefined): Promise<void>;
  send(project: string, specId: string | undefined, text: string): Promise<void>;
}

export type SpecChatStatus = "none" | "busy" | "ready";

/**
 * The full view of a workflow: its tasks, activity, questions, and controls such as pause, resume
 * and stop. The Workflow tab shows the one building the open spec.
 */
export type SpecWorkflowView = (workflowId: string, active: boolean) => ReactNode;

/** What the Specs page reads about a spec's status. */
export interface SpecWork {
  /** Continue: the Factory goes on with a spec in Needs attention from where it stopped. */
  resume?(request: ResumeFactoryTask): Promise<unknown>;
  /** Reads the project's Factory: the open spec's pull request, build and activity. */
  factory?(request: FactoryIdentity): Promise<Factory>;
  /** Every project's tasks, for the state of each spec in the list. */
  statuses?(request: AllProjectTasksRequest): Promise<AllProjectTasks>;
}

/**
 * System → Specs: one spec as a document of four steps with its one state, or the list of every
 * project's specs when none is chosen. The spec's assistant shows in the Ask
 * drawer.
 */
export function SpecsPage({
  api,
  snapshot,
  active,
  focus,
  onOpenProject,
  onOpenProjectsPage,
  workflow,
  work,
  chat,
}: {
  api: SpecsApi;
  /** The app snapshot, with the project this window shows. */
  snapshot: Snapshot & { projectId: string | null };
  /** The page is shown. Leaving it forgets the open spec, so System → Specs opens on the list. */
  active: boolean;
  /** A spec another page asks for, on `tab` when named: each new request opens it. */
  focus?: { project: string; specId: string; tab?: SpecTab | undefined } | undefined;
  onOpenProject(): void;
  /** Opens the Projects page, on the Specs tab of `projectId` when it is named. */
  onOpenProjectsPage?: ((projectId?: string) => void) | undefined;
  /** The full view of the workflow building the spec, shown on its Workflow tab. */
  workflow?: SpecWorkflowView | undefined;
  /** What the page does with the spec's status. */
  work?: SpecWork | undefined;
  chat?: SpecChat | undefined;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  // The person's tab holds for the spec they chose it on; another spec opens where its work is.
  const [tabChoice, setTabChoice] = useState<{ specId: string; tab: SpecTab }>();
  useEffect(() => {
    if (!focus) return;
    setSelectedId(focus.specId);
    const tab = focus.tab;
    if (tab) setTabChoice({ specId: focus.specId, tab });
  }, [focus]);
  // Leaving the page forgets the open spec; a link or an alert that opens one names it again.
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current && !active) setSelectedId(undefined);
    wasActive.current = active;
  }, [active]);
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const databaseEpoch = snapshot.databaseEpoch;
  // A chat's write or an approval in any window bumps the revision, so every Specs page re-reads.
  const revision = snapshot.pluginRevisions?.specs ?? 0;
  const taskRevision = snapshot.pluginRevisions?.tasks ?? 0;
  const factoryRevision = snapshot.pluginRevisions?.factory ?? 0;
  const list = useLoaded<AllSpecs>(
    databaseEpoch === undefined || projects.length === 0
      ? undefined
      : `${databaseEpoch}:${revision}`,
    () =>
      databaseEpoch === undefined
        ? Promise.reject(new Error("Connect a database"))
        : api.listAll({ databaseEpoch }),
    "Could not read specs.",
  );
  const all = list.state === "ready" ? list.value.specs : [];
  const selected = selectedId ? all.find((entry) => entry.id === selectedId) : undefined;
  // The list of every spec shows each one's state, which its task holds once it leaves Draft.
  const statuses = useLoaded<AllProjectTasks>(
    !selected && work?.statuses && databaseEpoch !== undefined && projects.length > 0
      ? `${databaseEpoch}:${taskRevision}:${factoryRevision}`
      : undefined,
    () =>
      databaseEpoch !== undefined && work?.statuses
        ? work.statuses({ databaseEpoch })
        : Promise.reject(new Error("Connect a database")),
    "Could not read the specs' status.",
  );
  const project = selected ? selectedPluginProject(projects, selected.projectId) : undefined;
  const identity = pluginProjectIdentity(project, databaseEpoch);
  const identityKey = identity && `${JSON.stringify(identity)}:${revision}`;
  const detail = useLoaded<Spec>(
    identityKey && selected && `${identityKey}:${selected.id}:${selected.revision}`,
    () =>
      identity && selected
        ? api.get({ ...identity, id: selected.id })
        : Promise.reject(new Error("Choose a spec")),
    "Could not read the spec.",
  );
  // The spec's task, read again after any task write, such as the Factory's. Only a page that can
  // act on the task reads it.
  const task = useLoaded<SpecTask>(
    work && identityKey && selected
      ? `${identityKey}:${selected.id}:${selected.revision}:${taskRevision}:${factoryRevision}`
      : undefined,
    () =>
      identity && selected
        ? api.task({ ...identity, id: selected.id })
        : Promise.reject(new Error("Choose a spec")),
    "Could not read the spec's status.",
  );
  // The project's Factory, for the open spec's pull request, build and activity.
  const factory = useLoaded<Factory>(
    work?.factory && identityKey ? `${identityKey}:${factoryRevision}:${taskRevision}` : undefined,
    () =>
      identity && work?.factory
        ? work.factory(identity)
        : Promise.reject(new Error("Open a project")),
    "Could not read the project's Factory.",
  );
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  // The assistant names the spec's project by its folder; the project need not be loaded.
  const chatProject = chat ? project?.path : undefined;
  // What Generate asked for while the spec's chat was starting; it is sent once the chat is ready.
  const [pendingWrite, setPendingWrite] = useState<{ specId: string; target: SpecWriteTarget }>();
  const pendingStatus =
    pendingWrite && chat && chatProject ? chat.status(chatProject, pendingWrite.specId) : "none";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the request goes once, when the chat is ready.
  useEffect(() => {
    if (!pendingWrite || pendingStatus !== "ready" || !chat || !chatProject) return;
    const { specId, target } = pendingWrite;
    setPendingWrite(undefined);
    const entry = all.find((each) => each.id === specId);
    if (!entry) return;
    void act("Could not send the request to the chat.", () =>
      chat.send(chatProject, specId, specWriteRequest(entry, target)),
    );
  }, [pendingWrite, pendingStatus]);

  // The open spec's work: its status, its Factory item, the tabs it shows and the build it follows.
  const spec = detail.state === "ready" && detail.value.id === selected?.id ? detail.value : null;
  const specTask =
    spec && task.state === "ready" && task.value.specId === spec.id ? task.value : undefined;
  const projectFactory = factory.state === "ready" ? factory.value : undefined;
  const item = spec ? projectFactory?.items.find((entry) => entry.specId === spec.id) : undefined;
  const buildId = item?.workflowId ?? spec?.run?.workflowId;
  const tabs = shownSpecTabs({ workflow: !!buildId, pullRequest: !!pullRequestUrl(item) });
  const tab = shownSpecTab(
    spec && tabChoice?.specId === spec.id ? tabChoice.tab : defaultSpecTab(specTask?.status),
    tabs,
  );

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

  if (projects.length === 0)
    return (
      <main className="specs-page specs-page--scroll" aria-label="Specs">
        <header className="table-controls">
          <PageTitle page="specs" className="table-title" />
        </header>
        <section className="welcome">
          <AppButton variant="primary" onClick={onOpenProject}>
            Open Project
          </AppButton>
        </section>
      </main>
    );

  if (!selected || !project)
    return (
      <main className="specs-page specs-page--scroll" aria-label="Specs">
        <div className="specs-main">
          <header className="table-controls">
            <PageTitle page="specs" className="table-title" />
          </header>
          {list.state === "failed" && <ErrorNotice message={list.error} />}
          {statuses.state === "failed" && <ErrorNotice message={statuses.error} />}
          {list.state === "loading" && <p className="empty">Reading specs…</p>}
          {list.state === "ready" && (
            <SpecList
              rows={specListRows(
                all,
                specStatuses(statuses.state === "ready" ? statuses.value : undefined),
                (id) => {
                  const known = projects.find((entry) => entry.id === id);
                  return known ? projectLabel(known.path) : "";
                },
              )}
              onOpen={setSelectedId}
            />
          )}
        </div>
      </main>
    );

  const chatStatus = chatProject && chat ? chat.status(chatProject, selected.id) : "none";
  /** Approves the whole spec: every step at once. */
  const approve = () =>
    void act("Could not approve the spec.", async () => {
      if (!identity || !spec) return;
      await api.approve({ ...identity, id: spec.id, revision: spec.revision });
    });
  /**
   * Asks the spec's assistant to write one step from the spec so far, or the rest of the spec in
   * one turn. With no chat yet, it starts one and asks once that chat is ready.
   */
  const generate = (target: SpecWriteTarget) => {
    if (!chat || !chatProject || !spec) return;
    if (chatStatus === "ready")
      void act("Could not send the request to the chat.", () =>
        chat.send(chatProject, spec.id, writeRequest(spec, target)),
      );
    else if (chatStatus === "none")
      void act("Could not open the assistant.", async () => {
        await chat.start(chatProject, spec.id);
        setPendingWrite({ specId: spec.id, target });
      });
  };
  /** Asks the spec's assistant to change one written step, as the person describes. */
  const askForChanges = (step: SpecStep, text: string) =>
    void act("Could not send the request to the chat.", async () => {
      if (!chat || !chatProject || !spec) return;
      await chat.send(chatProject, spec.id, reviseStepRequest(spec, step, text));
    });
  // Continue for a spec in Needs attention: the one run action the spec page still offers.
  const resume = work?.resume;
  const continueSpec =
    specTask?.status === "factory-attention" && resume && identity
      ? () =>
          void act("Could not continue the spec.", async () => {
            await resume({ ...identity, taskId: specTask.id, revision: specTask.revision });
          })
      : undefined;
  const name = projectLabel(project.path);
  const follow = (event: MouseEvent, target?: string) => {
    event.preventDefault();
    onOpenProjectsPage?.(target);
  };

  return (
    <main className="specs-page specs-page--scroll" aria-label="Specs">
      {/* The assistant shows in the Ask drawer; nothing of it renders here. */}
      {chat && chatProject && chat.bar(chatProject, selected.id, { title: selected.title })}
      <div className="specs-main">
        <header className="table-controls">
          <PageTitle
            page="specs"
            className="table-title"
            breadcrumb={
              <Breadcrumb noTrailingSlash aria-label="Spec location">
                <BreadcrumbItem>
                  <Link href="#" onClick={(event: MouseEvent) => follow(event)}>
                    Projects
                  </Link>
                </BreadcrumbItem>
                <BreadcrumbItem>
                  <Link href="#" onClick={(event: MouseEvent) => follow(event, project.id)}>
                    {name}
                  </Link>
                </BreadcrumbItem>
              </Breadcrumb>
            }
            state={spec ? specState(spec.steps, specTask?.status) : undefined}
          >
            {selected.title}
          </PageTitle>
        </header>
        {actionError && <ErrorNotice message={actionError} />}
        {continueSpec && (
          <Button kind="primary" size="md" disabled={busy} onClick={continueSpec}>
            Continue
          </Button>
        )}
        <section className="specs-details" aria-label={selected.title}>
          {detail.state === "failed" && <ErrorNotice message={detail.error} />}
          {factory.state === "failed" && <ErrorNotice message={factory.error} />}
          {!spec && detail.state !== "failed" && <p className="empty">Reading the spec…</p>}
          {spec && (
            <SpecTabs
              tab={tab}
              shown={tabs}
              onTab={(choice) => setTabChoice({ specId: spec.id, tab: choice })}
              panels={{
                workflow: (
                  <SpecWorkflow
                    factory={projectFactory}
                    item={item}
                    view={buildId && workflow?.(buildId, active && tab === "workflow")}
                  />
                ),
                "pull-request": (
                  <SpecPullRequest
                    factory={projectFactory}
                    item={item}
                    openLink={api.openWebLink}
                  />
                ),
                activity: <SpecActivity task={specTask} factory={projectFactory} item={item} />,
                spec: (
                  <SpecView
                    key={spec.id}
                    spec={spec}
                    busy={busy}
                    active={active}
                    openLink={api.openWebLink}
                    readRun={api.readWorkflow}
                    onApprove={approve}
                    context={
                      identity
                        ? specContextControls(api, {
                            ...identity,
                            id: spec.id,
                            revision: spec.revision,
                          })
                        : undefined
                    }
                    changes={
                      chat && chatProject
                        ? {
                            status: pendingWrite ? "busy" : chatStatus,
                            send: askForChanges,
                            generate,
                            open: () =>
                              void act("Could not open the assistant.", () =>
                                chat.start(chatProject, spec.id),
                              ),
                          }
                        : undefined
                    }
                  />
                ),
              }}
            />
          )}
        </section>
      </div>
    </main>
  );
}

/** Asks the spec's assistant to write a step, or the rest of the spec. */
export const writeRequest = (spec: Spec, target: SpecWriteTarget): string =>
  specWriteRequest({ ...spec, contextItems: spec.context.length }, target);

/** Asks the spec's assistant to change a written `step` as the person describes. */
export const reviseStepRequest = (spec: Spec, step: SpecStep, changes: string): string =>
  renderSpecReviseStep(
    {
      specId: spec.id,
      title: spec.title,
      step: SPEC_STEP_LABELS[step].toLowerCase(),
      contextItems: spec.context.length,
    },
    changes,
  );

/** Context changes for one saved revision of a spec; a stale revision is refused by the host. */
export function specContextControls(
  api: Pick<SpecsApi, "addContext" | "updateContext" | "refreshContext" | "removeContext">,
  spec: Omit<RemoveSpecContext, "itemId">,
): SpecContextControls {
  return {
    add: (item) => api.addContext({ ...spec, item }),
    update: (itemId, changes) => api.updateContext({ ...spec, itemId, changes }),
    refresh: (itemId) => api.refreshContext({ ...spec, itemId }),
    remove: (itemId) => api.removeContext({ ...spec, itemId }),
  };
}

/** System → Specs with no spec chosen: every project's specs, newest first. */
export function SpecList({
  rows,
  onOpen,
}: {
  rows: readonly SpecListRow[];
  onOpen(specId: string): void;
}) {
  if (rows.length === 0)
    return (
      <p className="empty" role="status">
        No specs.
      </p>
    );
  return (
    <TableContainer className="specs-list">
      <Table size="md" aria-label="Specs">
        <TableHead>
          <TableRow>
            <TableHeader>Title</TableHeader>
            <TableHeader>Project</TableHeader>
            <TableHeader>State</TableHeader>
            <TableHeader>Updated</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell>
                <button type="button" className="specs-list-open" onClick={() => onOpen(row.id)}>
                  {row.title}
                </button>
              </TableCell>
              <TableCell>{row.project}</TableCell>
              <TableCell>{row.state}</TableCell>
              <TableCell>{formatDateTime(row.updatedAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

/** The workflow that runs the plan, read again while it works and the page is shown. */
function usePlanRun(
  workflowId: string | undefined,
  read: SpecsApi["readWorkflow"] | undefined,
  active: boolean,
): PlanRunState | undefined {
  const [state, setState] = useState<{ id: string; run: PlanRunState }>();
  useEffect(() => {
    if (!workflowId || !read || !active) return;
    return followPlanRun(
      () => read(workflowId),
      (run) => setState({ id: workflowId, run }),
    );
  }, [workflowId, read, active]);
  if (!workflowId || !read) return undefined;
  return state?.id === workflowId ? state.run : { state: "loading" };
}

/**
 * The Spec tab as a multistep form: a progress indicator over the four steps, the one step shown,
 * and Back under it. It opens on the step written last; a person goes back to any step and forward
 * up to the next step to write. A step that is not written offers Generate; a written one offers
 * Edit and Next. While steps are left to write, Generate full spec has the assistant write them all
 * in one turn. The plan, the last step, offers Approve spec, which approves all four steps at once.
 */
export function SpecView({
  spec,
  busy,
  active = true,
  openLink,
  onApprove,
  readRun,
  changes: assistant,
  context,
}: {
  spec: Spec;
  busy: boolean;
  /** The page is shown; a hidden page stops following the plan's run. */
  active?: boolean;
  openLink: SpecsApi["openWebLink"];
  /** Approves the whole spec. */
  onApprove(): void;
  /** Reads the workflow that runs the plan, for each task's state; absent, the plan shows none. */
  readRun?: SpecsApi["readWorkflow"] | undefined;
  /** The person's changes to the spec's context; absent where the spec cannot be changed. */
  context?: SpecContextControls | undefined;
  /**
   * The spec's assistant, which writes a step on Generate, the rest of the spec on Generate full
   * spec, and takes a person's changes to a written step on Edit. With no chat yet, Edit opens one in the Ask drawer, where the person says
   * what to change; Generate starts one and asks it.
   */
  changes?:
    | {
        status: "none" | "ready" | "busy";
        send(step: SpecStep, text: string): void;
        open(): void;
        generate(target: SpecWriteTarget): void;
      }
    | undefined;
}) {
  const [changes, setChanges] = useState<{ step: SpecStep; text: string } | null>(null);
  const [showContext, setShowContext] = useState(false);
  // The step a person chose stays shown; until they choose, the form shows the step to finish.
  const [choice, setChoice] = useState<SpecStep>();
  const planRun = usePlanRun(spec.run?.workflowId, readRun, active);
  const approved = SPEC_STEPS.every((step) => spec.steps[step].status === "approved");
  const problem = approved ? specPlanRunProblems(spec)[0] : undefined;
  const reach = specStepReach(spec.steps);
  const shownIndex = Math.min(SPEC_STEPS.indexOf(choice ?? openingSpecStep(spec.steps)), reach);
  const rest = stepsToGenerate(spec.steps);
  const show = (index: number) => {
    const step = SPEC_STEPS[index];
    if (!step || index > reach) return;
    setChanges(null);
    setChoice(step);
  };
  return (
    <article className="spec-document">
      {context && (
        // A plain wrapper carries the layout: Carbon's own styles win on the button itself.
        <div className="specs-context-toggle">
          <AppButton
            variant="quiet"
            className="small"
            aria-expanded={showContext}
            aria-controls={showContext ? "specs-context" : undefined}
            onClick={() => setShowContext(!showContext)}
          >
            <Icon name="attachment" className="carbon-icon" />
            Context ({spec.context.length})
          </AppButton>
        </div>
      )}
      {context && showContext && (
        <SpecContextPanel
          context={spec.context}
          controls={context}
          openLink={openLink}
          active={active}
        />
      )}
      <ProgressIndicator
        className="spec-steps"
        currentIndex={shownIndex}
        onChange={show}
        spaceEqually
        aria-label="Spec steps"
      >
        {SPEC_STEPS.map((step, index) => {
          const state = spec.steps[step];
          return (
            <ProgressStep
              key={step}
              label={SPEC_STEP_LABELS[step]}
              // The shown step is marked current, so only the others show as done.
              complete={state.status !== "empty" && !state.outdated && index !== shownIndex}
              invalid={!!state.outdated}
              // The icon's title: how the step stands.
              description={
                state.outdated
                  ? "Outdated"
                  : state.status === "approved"
                    ? "Approved"
                    : state.status === "empty"
                      ? "Not written"
                      : "Written"
              }
              disabled={index > reach}
            />
          );
        })}
      </ProgressIndicator>
      {SPEC_STEPS.filter((_, index) => index === shownIndex).map((step) => {
        const label = SPEC_STEP_LABELS[step];
        const stepState = spec.steps[step];
        const written = stepState.status !== "empty";
        const index = SPEC_STEPS.indexOf(step);
        const warnings = written
          ? [...coverageWarnings(spec, step), ...(step === "plan" && problem ? [problem] : [])]
          : [];
        const assistantBusy = !assistant || assistant.status === "busy";
        return (
          <section key={step} className="spec-section" aria-labelledby={`spec-section-${step}`}>
            <div className="spec-section-head">
              <h2 id={`spec-section-${step}`}>{label}</h2>
              {!written && (
                <ButtonSet className="spec-section-actions">
                  {/* More than this step is left to write: one turn can write them all. */}
                  {rest.length > 1 && (
                    <Button
                      kind="tertiary"
                      size="md"
                      disabled={busy || assistantBusy}
                      title={!assistant ? "Project closed" : undefined}
                      onClick={() => assistant?.generate("rest")}
                    >
                      Generate full spec
                    </Button>
                  )}
                  <Button
                    kind="primary"
                    size="md"
                    disabled={busy || assistantBusy}
                    // Disabled, the hover text says why.
                    title={!assistant ? "Project closed" : undefined}
                    onClick={() => assistant?.generate(step)}
                  >
                    Generate
                  </Button>
                </ButtonSet>
              )}
              {written && changes?.step !== step && (
                <ButtonSet className="spec-section-actions">
                  {assistant && (
                    <Button
                      kind="secondary"
                      size="md"
                      disabled={busy || assistant.status === "busy"}
                      onClick={() =>
                        assistant.status === "none"
                          ? assistant.open()
                          : setChanges({ step, text: "" })
                      }
                    >
                      Edit
                    </Button>
                  )}
                  {rest.length > 0 && (
                    <Button
                      kind="tertiary"
                      size="md"
                      disabled={busy || assistantBusy}
                      title={!assistant ? "Project closed" : undefined}
                      onClick={() => assistant?.generate("rest")}
                    >
                      Generate full spec
                    </Button>
                  )}
                  {index < SPEC_STEPS.length - 1 ? (
                    <Button kind="primary" size="md" onClick={() => show(index + 1)}>
                      Next
                    </Button>
                  ) : (
                    canApproveSpec(spec.steps) && (
                      <Button
                        kind="primary"
                        size="md"
                        disabled={busy}
                        onClick={() => {
                          // The form stays on the plan once the spec is approved.
                          setChoice(step);
                          onApprove();
                        }}
                      >
                        Approve spec
                      </Button>
                    )
                  )}
                </ButtonSet>
              )}
            </div>
            {changes?.step === step && assistant && (
              <div className="spec-section-changes">
                <Textarea
                  labelText={`Changes to ${label.toLowerCase()}`}
                  rows={3}
                  value={changes.text}
                  onChange={(event) => setChanges({ step, text: event.target.value })}
                />
                <div className="spec-section-changes-actions">
                  <Button kind="secondary" size="md" onClick={() => setChanges(null)}>
                    Cancel
                  </Button>
                  <Button
                    kind="primary"
                    size="md"
                    disabled={busy || assistant.status !== "ready" || !changes.text.trim()}
                    onClick={() => {
                      assistant.send(step, changes.text);
                      setChanges(null);
                    }}
                  >
                    Submit
                  </Button>
                </div>
              </div>
            )}
            {warnings.length > 0 && (
              <div className="specs-coverage" role="status">
                {warnings.map((warning) => (
                  <p key={warning}>
                    <Icon name="warning--alt--filled" className="carbon-icon" />
                    {warning}
                  </p>
                ))}
              </div>
            )}
            <StepContent
              spec={spec}
              step={step}
              openLink={openLink}
              tasks={planRun?.state === "ready" ? planRun.value.tasks : undefined}
            />
          </section>
        );
      })}
      <div className="spec-steps-nav">
        <Button
          kind="ghost"
          size="md"
          disabled={shownIndex === 0}
          onClick={() => show(shownIndex - 1)}
        >
          Back
        </Button>
      </div>
    </article>
  );
}

function StepContent({
  spec,
  step,
  openLink,
  tasks,
}: {
  spec: Spec;
  step: SpecStep;
  openLink: SpecsApi["openWebLink"];
  tasks?: PlanRunView["tasks"] | undefined;
}) {
  const markdown = (text: string) => <ChatMarkdown text={text} openLink={openLink} />;
  if (spec.steps[step].status === "empty") return null;
  switch (step) {
    case "intent":
      // The assistant writes the intent, and each requirement, in Markdown.
      return <div className="specs-intent">{markdown(spec.intent)}</div>;
    case "requirements":
      return (
        <table className="specs-table">
          {/* No visible header row: the ids and titles speak for themselves. Screen readers still
              get the column names. */}
          <thead className="sr-only">
            <tr>
              <th scope="col">ID</th>
              <th scope="col">Requirement</th>
              <th scope="col">Section</th>
            </tr>
          </thead>
          <tbody>
            {requirementRows(spec).map(({ requirement, state, stateLabel, gaps, dependsOn }) => (
              <tr
                key={requirement.id}
                className={state === "retired" ? "specs-requirement--retired" : undefined}
              >
                <td className="specs-id">{requirement.id}</td>
                <td>
                  <span className="specs-requirement-title">
                    {stateLabel ? `${requirement.title} (${stateLabel})` : requirement.title}
                  </span>
                  <div className="specs-requirement-text">{markdown(requirement.text)}</div>
                  {dependsOn.length > 0 && (
                    <span className="specs-requirement-text">
                      Depends on {dependsOn.join(", ")}
                    </span>
                  )}
                  {gaps.length > 0 && (
                    <span className="specs-requirement-gap">
                      <Icon name="warning--alt--filled" className="carbon-icon" />
                      {`${gaps.join(". ")}.`}
                    </span>
                  )}
                </td>
                <td className="specs-section">{requirement.section}</td>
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
              <h3>{section.title}</h3>
              {section.body && markdown(section.body)}
            </section>
          ))}
        </div>
      ) : null;
    case "plan":
      return spec.plan ? <PlanGrid plan={spec.plan} tasks={tasks} /> : null;
  }
}

/** Stages down the side, lanes across the top: tasks in one row run at the same time. */
export function PlanGrid({
  plan,
  tasks,
}: {
  plan: NonNullable<Spec["plan"]>;
  /** Task states of the workflow that runs the plan, by task id. */
  tasks?: PlanRunView["tasks"] | undefined;
}) {
  const grid = planGrid(plan);
  return (
    <div className="specs-plan">
      <table className="specs-plan-grid" aria-label="Plan by stage and lane">
        {/* No visible header row: the cards' columns speak for themselves. Screen readers still get
            the lane names. */}
        <thead className="sr-only">
          <tr>
            <th scope="col" className="specs-plan-stage">
              Stage
            </th>
            {grid.lanes.map((lane) => (
              <th scope="col" key={lane} className="specs-plan-lane">
                {lane}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.stages.map((stage, stageIndex) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: stage names may repeat, and stages keep their order.
            <tr key={stageIndex}>
              <th scope="row" className="specs-plan-stage">
                <span className="specs-plan-stage-name">
                  {stageIndex + 1}. {stage}
                </span>
              </th>
              {grid.lanes.map((lane, laneIndex) => (
                <td key={lane} className="specs-plan-cell">
                  {grid.cells[laneIndex]?.[stageIndex]?.map((task) => {
                    const run = tasks?.get(task.id);
                    return (
                      <div
                        key={task.id}
                        className={run ? "specs-plan-task specs-plan-task--run" : "specs-plan-task"}
                        data-state={run?.state}
                      >
                        {/* Cards share one height, so a long title is cut at three lines (two
                            above a state) and shown whole on hover. */}
                        <span className="specs-plan-task-title" title={`${task.id} ${task.title}`}>
                          <span className="specs-id">{task.id}</span> {task.title}
                        </span>
                        {run && <span className="specs-plan-task-state">{run.label}</span>}
                      </div>
                    );
                  })}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
