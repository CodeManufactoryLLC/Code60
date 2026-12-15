import {
  Breadcrumb,
  BreadcrumbItem,
  Button,
  ButtonSet,
  Link,
  OverflowMenu,
  OverflowMenuItem,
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
  canApproveSpecStep,
  currentSpecStep,
  type Factory,
  type FactoryIdentity,
  loadedProjects,
  type MoveProjectTask,
  outdatedSpecSteps,
  type PluginProjectRequest,
  type QueueFactoryTask,
  type RemoveSpecContext,
  recentProjects,
  renderSpecResync,
  renderSpecReviseStep,
  renderSpecWriteStep,
  type Snapshot,
  SPEC_STEP_LABELS,
  SPEC_STEPS,
  type Spec,
  type SpecStep,
  type SpecTask,
  specPlanRunProblems,
  specPlanWorkflow,
  type WorkflowDraft,
  type WorkflowRecord,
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
  loadedProjectId,
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "../projects.js";
import { SpecActivity, SpecBuild, SpecPullRequest, SpecTabs } from "./spec-overview.js";
import {
  defaultSpecTab,
  pullRequestUrl,
  type SpecTab,
  shownSpecTab,
  shownSpecTabs,
} from "./spec-overview-model.js";
import {
  type SpecAction,
  type SpecListRow,
  specActions,
  specListRows,
  specState,
  specStatuses,
} from "./spec-state.js";
import type { SpecsApi } from "./specs-api.js";
import { type SpecContextControls, SpecContextPanel } from "./specs-context.js";
import {
  coverageWarnings,
  followPlanRun,
  type PlanRunState,
  type PlanRunView,
  planGrid,
  requirementRows,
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
 * What the Specs page asks of the application's chats, for an open project. The chat bar is the
 * spec's assistant, which shows in the Ask drawer; Write with assistant opens it and sends it
 * requests.
 */
export interface SpecChat {
  /** The spec assistant, which shows in the Ask drawer rather than where it is rendered. */
  bar(projectId: string, specId: string | undefined): ReactNode;
  /** Whether the spec's chat can take a request now: it has none, it is busy, or it is ready. */
  status(projectId: string, specId: string | undefined): SpecChatStatus;
  /** Starts the spec's chat when it has none, and shows it in the Ask drawer. */
  start(projectId: string, specId: string | undefined): Promise<void>;
  send(projectId: string, specId: string | undefined, text: string): Promise<void>;
}

export type SpecChatStatus = "none" | "busy" | "ready";

/** The Workflows page, as the Specs page uses it. */
export interface SpecWorkflows {
  open(workflowId: string): void;
  /**
   * Opens the workflow wizard with these tasks, its repository fixed to the spec's `project`;
   * `created` hears which workflow was started.
   */
  start(
    draft: Pick<WorkflowDraft, "name" | "tasks">,
    created: (record: WorkflowRecord) => Promise<unknown>,
    project: PluginProjectRequest,
  ): void;
}

/** What the Specs page can do with a spec's status. */
export interface SpecWork {
  /** Add to Factory queue. */
  queue?(request: QueueFactoryTask): Promise<unknown>;
  /** Continue: the Factory goes on with a spec in Needs attention from where it stopped. */
  resume?(request: QueueFactoryTask): Promise<unknown>;
  /** Reads the project's Factory: the open spec's pull request, build and activity. */
  factory?(request: FactoryIdentity): Promise<Factory>;
  /** Back to Ready. */
  move?(request: MoveProjectTask): Promise<unknown>;
  /** Every project's tasks, for the state of each spec in the list. */
  statuses?(request: AllProjectTasksRequest): Promise<AllProjectTasks>;
}

const ACTION_LABELS: Readonly<Record<Exclude<SpecAction, "approve">, string>> = {
  write: "Write with assistant",
  queue: "Add to Factory queue",
  run: "Run manually",
  "open-workflow": "Open workflow",
  continue: "Continue from where it stopped",
  resync: "Resync",
  back: "Back to Ready",
};

const actionLabel = (action: SpecAction, next: SpecStep | undefined) =>
  action === "approve"
    ? `Approve ${next ? SPEC_STEP_LABELS[next] : ""}`.trim()
    : ACTION_LABELS[action];

/**
 * System → Specs: one spec as a document of four steps, with its one state and one primary action,
 * or the list of every project's specs when none is chosen. The spec's assistant shows in the Ask
 * drawer.
 */
export function SpecsPage({
  api,
  snapshot,
  active,
  focus,
  onOpenProject,
  onOpenProjectsPage,
  workflows,
  work,
  chat,
}: {
  api: SpecsApi;
  /** The app snapshot, with the project this window shows. */
  snapshot: Snapshot & { projectId: string | null };
  /** The page is shown. Leaving it forgets the open spec, so System → Specs opens on the list. */
  active: boolean;
  /** A spec another page asks for: each new request opens it. */
  focus?: { project: string; specId: string } | undefined;
  onOpenProject(): void;
  /** Opens the Projects page, on the Specs tab of `projectId` when it is named. */
  onOpenProjectsPage?: ((projectId?: string) => void) | undefined;
  /** The Workflows page: where a plan is reviewed and started, and where its run is shown. */
  workflows?: SpecWorkflows | undefined;
  /** What the page does with the spec's status. */
  work?: SpecWork | undefined;
  chat?: SpecChat | undefined;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  useEffect(() => {
    if (focus) setSelectedId(focus.specId);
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
  // The person's tab holds for the spec they chose it on; another spec opens where its work is.
  const [tabChoice, setTabChoice] = useState<{ specId: string; tab: SpecTab }>();
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  // Spec chats run in a loaded project, named by its runtime; an unloaded one has none yet.
  const chatProject = chat ? loadedProjectId(loadedProjects(snapshot), project?.id) : undefined;
  // A step Generate asked for while the spec's chat was starting; it is sent once the chat is ready.
  const [pendingWrite, setPendingWrite] = useState<{ specId: string; step: SpecStep }>();
  const pendingStatus =
    pendingWrite && chat && chatProject ? chat.status(chatProject, pendingWrite.specId) : "none";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the request goes once, when the chat is ready.
  useEffect(() => {
    if (!pendingWrite || pendingStatus !== "ready" || !chat || !chatProject) return;
    const { specId, step } = pendingWrite;
    setPendingWrite(undefined);
    const entry = all.find((each) => each.id === specId);
    void act("Could not send the request to the chat.", () =>
      chat.send(
        chatProject,
        specId,
        renderSpecWriteStep({
          specId,
          title: entry?.title ?? "",
          step: SPEC_STEP_LABELS[step].toLowerCase(),
          contextItems: entry?.contextItems,
        }),
      ),
    );
  }, [pendingWrite, pendingStatus]);

  // The open spec's work: its status, its Factory item, the tabs it shows and the build it follows.
  const spec = detail.state === "ready" && detail.value.id === selected?.id ? detail.value : null;
  const specTask =
    spec && task.state === "ready" && task.value.specId === spec.id ? task.value : undefined;
  const projectFactory = factory.state === "ready" ? factory.value : undefined;
  const item = spec ? projectFactory?.items.find((entry) => entry.specId === spec.id) : undefined;
  const buildId = item?.workflowId ?? spec?.run?.workflowId;
  const tabs = shownSpecTabs({ build: !!buildId, pullRequest: !!pullRequestUrl(item) });
  const tab = shownSpecTab(
    spec && tabChoice?.specId === spec.id ? tabChoice.tab : defaultSpecTab(specTask?.status),
    tabs,
  );
  const build = usePlanRun(buildId, api.readWorkflow, active && tab === "build");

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
          <p>Open a project to see its specs.</p>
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

  const next = (spec && currentSpecStep(spec.steps)) ?? undefined;
  const outdated = spec ? outdatedSpecSteps(spec.steps) : [];
  const chatStatus = chatProject && chat ? chat.status(chatProject, selected.id) : "none";
  const problem = spec && !next ? specPlanRunProblems(spec)[0] : undefined;
  const actions =
    spec &&
    specActions({
      steps: spec.steps,
      status: specTask?.status,
      factoryOn: specTask?.factoryOn ?? false,
      assistant: !!chatProject,
      queue: !!(work?.queue && identity),
      run: !!(workflows && identity),
      back: !!(work?.move && identity),
      resume: !!(work?.resume && identity),
      resync: outdated.length > 0 && !!chatProject,
      workflowId: buildId,
    });

  const approve = (step: SpecStep) =>
    void act(`Could not approve ${SPEC_STEP_LABELS[step].toLowerCase()}.`, async () => {
      if (!identity || !spec) return;
      await api.approve({ ...identity, id: spec.id, revision: spec.revision, step });
    });
  /** Opens the spec's assistant, and asks it to write the next step when that is not written. */
  const writeWithAssistant = () => {
    if (!chat || !chatProject || !spec) return;
    if (next && spec.steps[next].status === "empty" && chatStatus === "ready") {
      void act("Could not send the request to the chat.", () =>
        chat.send(chatProject, spec.id, writeStepRequest(spec, next)),
      );
    } else void act("Could not open the assistant.", () => chat.start(chatProject, spec.id));
  };
  /**
   * Asks the spec's assistant to write one step from the spec so far. With no chat yet, it starts
   * one and asks once that chat is ready.
   */
  const generate = (step: SpecStep) => {
    if (!chat || !chatProject || !spec) return;
    if (chatStatus === "ready")
      void act("Could not send the request to the chat.", () =>
        chat.send(chatProject, spec.id, writeStepRequest(spec, step)),
      );
    else if (chatStatus === "none")
      void act("Could not open the assistant.", async () => {
        await chat.start(chatProject, spec.id);
        setPendingWrite({ specId: spec.id, step });
      });
  };
  /** Asks the spec's assistant to change one written step, as the person describes. */
  const askForChanges = (step: SpecStep, text: string) =>
    void act("Could not send the request to the chat.", async () => {
      if (!chat || !chatProject || !spec) return;
      await chat.send(chatProject, spec.id, reviseStepRequest(spec, step, text));
    });
  /** What each header action does, and whether it can now. */
  const perform: Record<
    SpecAction,
    { disabled: boolean; reason?: string | undefined; run(): void }
  > = {
    write: { disabled: busy, run: writeWithAssistant },
    approve: { disabled: busy, run: () => next && approve(next) },
    queue: {
      disabled: busy || !specTask || !!problem,
      reason: problem,
      run: () =>
        void act("Could not add the spec to the Factory queue.", async () => {
          if (!identity || !specTask) return;
          await work?.queue?.({
            ...identity,
            taskId: specTask.id,
            revision: specTask.revision,
          });
        }),
    },
    continue: {
      disabled: busy || !specTask,
      run: () =>
        void act("Could not continue the spec.", async () => {
          if (!identity || !specTask) return;
          await work?.resume?.({
            ...identity,
            taskId: specTask.id,
            revision: specTask.revision,
          });
        }),
    },
    run: {
      disabled: busy || !!problem,
      reason: problem,
      run: () => {
        if (!spec || !identity || !workflows) return;
        workflows.start(
          specPlanWorkflow(spec),
          (record) =>
            api.linkRun({
              ...identity,
              id: spec.id,
              revision: spec.revision,
              workflowId: record.id,
            }),
          // The plan runs in the spec's own project, whatever else is shown.
          identity,
        );
      },
    },
    "open-workflow": { disabled: false, run: () => buildId && workflows?.open(buildId) },
    resync: {
      disabled: busy || chatStatus !== "ready",
      run: () =>
        void act("Could not send the request to the chat.", async () => {
          if (!chat || !chatProject || !spec) return;
          await chat.send(chatProject, spec.id, resyncRequest(spec));
        }),
    },
    back: {
      disabled: busy || !specTask,
      run: () =>
        void act("Could not move the spec back to Ready.", async () => {
          if (!identity || !specTask) return;
          await work?.move?.({
            ...identity,
            id: specTask.id,
            revision: specTask.revision,
            to: "ready",
          });
        }),
    },
  };
  const remove = () =>
    void act(`Could not delete ${selected.title}.`, async () => {
      if (!identity) return;
      const deleted = await api.delete({ ...identity, id: selected.id });
      if (deleted) setSelectedId(undefined);
    });
  const primary = actions?.primary;
  const name = projectLabel(project.path);
  const follow = (event: MouseEvent, target?: string) => {
    event.preventDefault();
    onOpenProjectsPage?.(target);
  };

  return (
    <main className="specs-page specs-page--scroll" aria-label="Specs">
      {/* The spec assistant shows in the Ask drawer; nothing of it renders here. */}
      {chat && chatProject && chat.bar(chatProject, selected.id)}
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
            primaryAction={
              primary && {
                id: `specs-${primary}`,
                label: actionLabel(primary, next),
                disabled: perform[primary].disabled,
                reason: perform[primary].reason,
                run: perform[primary].run,
              }
            }
            actionBarItems={
              <OverflowMenu
                key={String(active)}
                aria-label="Actions"
                iconDescription="Actions"
                flipped
                size="md"
              >
                {(actions?.menu ?? []).map((action) => (
                  <OverflowMenuItem
                    key={action}
                    itemText={actionLabel(action, next)}
                    disabled={perform[action].disabled}
                    onClick={perform[action].run}
                  />
                ))}
                <OverflowMenuItem
                  itemText="Delete"
                  isDelete
                  hasDivider={(actions?.menu.length ?? 0) > 0}
                  disabled={busy}
                  onClick={remove}
                />
              </OverflowMenu>
            }
          >
            {selected.title}
          </PageTitle>
        </header>
        {actionError && <ErrorNotice message={actionError} />}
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
                build: (
                  <SpecBuild
                    workflowId={buildId}
                    view={build}
                    factory={projectFactory}
                    item={item}
                    onOpen={workflows?.open}
                    plan={
                      spec.plan && (
                        <PlanGrid
                          plan={spec.plan}
                          tasks={build?.state === "ready" ? build.value.tasks : undefined}
                        />
                      )
                    }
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
                    readRun={workflows ? api.readWorkflow : undefined}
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

/** System → Specs with no spec chosen: every project's specs, newest first. */
/** Asks the spec's assistant to write `step`, saying when the spec has context. */
export const writeStepRequest = (spec: Spec, step: SpecStep): string =>
  renderSpecWriteStep({
    specId: spec.id,
    title: spec.title,
    step: SPEC_STEP_LABELS[step].toLowerCase(),
    contextItems: spec.context.length,
  });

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

/** Resync's request: write every out-of-date step again, saying when the spec has context. */
export const resyncRequest = (spec: Spec): string =>
  renderSpecResync(
    { specId: spec.id, title: spec.title, contextItems: spec.context.length },
    outdatedSpecSteps(spec.steps).map((step) => SPEC_STEP_LABELS[step].toLowerCase()),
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
 * and Back and Next under it. A person goes back to any step and forward up to the next step to
 * approve. The step's heading row says how it stands, or offers Approve when it is the next step
 * and written.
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
  onApprove(step: SpecStep): void;
  /** Reads the workflow that runs the plan, for each task's state; absent, the plan shows none. */
  readRun?: SpecsApi["readWorkflow"] | undefined;
  /** The person's changes to the spec's context; absent where the spec cannot be changed. */
  context?: SpecContextControls | undefined;
  /**
   * The spec's assistant, which writes a step on Generate and takes a person's changes to a
   * written step on Edit. With no chat yet, Edit opens one in the Ask drawer, where the person says
   * what to change; Generate starts one and asks it.
   */
  changes?:
    | {
        status: "none" | "ready" | "busy";
        send(step: SpecStep, text: string): void;
        open(): void;
        generate(step: SpecStep): void;
      }
    | undefined;
}) {
  const [changes, setChanges] = useState<{ step: SpecStep; text: string } | null>(null);
  const [showContext, setShowContext] = useState(false);
  // The step a person chose or approved stays shown; until they choose, the form shows the step
  // to finish.
  const [choice, setChoice] = useState<SpecStep>();
  const planRun = usePlanRun(spec.run?.workflowId, readRun, active);
  const approved = SPEC_STEPS.every((step) => spec.steps[step].status === "approved");
  const problem = approved ? specPlanRunProblems(spec)[0] : undefined;
  const reach = specStepReach(spec.steps);
  const shownIndex = Math.min(SPEC_STEPS.indexOf(choice ?? SPEC_STEPS[reach] ?? "plan"), reach);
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
              complete={state.status === "approved" && !state.outdated && index !== shownIndex}
              invalid={!!state.outdated}
              // The icon's title: how the step stands.
              description={
                state.outdated
                  ? "Outdated"
                  : state.status === "approved"
                    ? "Approved"
                    : state.status === "empty"
                      ? "Not written"
                      : "Not approved"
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
              {stepState.outdated && <p className="spec-section-state">Outdated</p>}
              {!written && (
                <Button
                  kind="primary"
                  size="md"
                  disabled={busy || assistantBusy}
                  // Disabled, the hover text says why.
                  title={!assistant ? "Open the project to generate" : undefined}
                  onClick={() => assistant?.generate(step)}
                >
                  Generate
                </Button>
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
                  {canApproveSpecStep(spec.steps, step) ? (
                    <Button
                      kind="primary"
                      size="md"
                      disabled={busy}
                      onClick={() => {
                        // The form stays on the step, whose Approve turns into Next.
                        setChoice(step);
                        onApprove(step);
                      }}
                    >
                      Approve
                    </Button>
                  ) : (
                    stepState.status === "approved" &&
                    index < SPEC_STEPS.length - 1 && (
                      <Button kind="primary" size="md" onClick={() => show(index + 1)}>
                        Next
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
                    Send to assistant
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

/**
 * The last step a person can open in the spec's form: the first step not yet approved, or the
 * plan once every step is. Later steps wait, as in any multistep form.
 */
function specStepReach(steps: Spec["steps"]): number {
  const next = SPEC_STEPS.findIndex((step) => steps[step].status !== "approved");
  return next === -1 ? SPEC_STEPS.length - 1 : next;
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
              {section.requirementIds.length > 0 && (
                <p className="specs-covers">Covers {section.requirementIds.join(", ")}</p>
              )}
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
