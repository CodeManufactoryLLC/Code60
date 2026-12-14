import { Select, SelectItem, SelectItemGroup, Tag } from "@carbon/react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  type AllSpecs,
  canRunManually,
  type Factory,
  type FactoryIdentity,
  isFactoryStatus,
  loadedProjects,
  type MoveProjectTask,
  outdatedSpecSteps,
  type PluginProjectRequest,
  type ProjectSpecSummary,
  projectTaskStatusName,
  QUEUE_STATUS,
  type QueueFactoryTask,
  recentProjects,
  renderSpecNew,
  renderSpecResync,
  renderSpecReviseStep,
  renderSpecWriteStep,
  type Snapshot,
  SPEC_STEP_LABELS,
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
  DropdownMenu,
  ErrorNotice,
  errorMessage,
  Icon,
  PageTitle,
  Textarea,
} from "../../kit.js";
import {
  ALL_PROJECTS,
  loadedProjectId,
  type PluginProject,
  ProjectFilter,
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
  storedProjectId,
} from "../projects.js";
import {
  SpecActivity,
  SpecBuild,
  SpecPullRequest,
  SpecStanding,
  SpecTabs,
} from "./spec-overview.js";
import { defaultSpecTab, type SpecTab } from "./spec-overview-model.js";
import type { SpecsApi } from "./specs-api.js";
import {
  coverageWarnings,
  followPlanRun,
  movedStep,
  openingStep,
  type PlanRunState,
  type PlanRunView,
  planGrid,
  requirementRows,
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

/**
 * What the Specs page asks of the application's chats, for an open project. The chat bar shows a
 * spec's chat, and the step controls send their requests to it. `specId` undefined means a chat
 * for a new spec, before it creates its spec.
 */
export interface SpecChat {
  /** The current chat's spec: its id, "new" before it creates one, or null for another chat. */
  current(projectId: string): string | null;
  bar(projectId: string, specId: string | undefined): ReactNode;
  /** Whether the spec's chat can take a request now: it has none, it is busy, or it is ready. */
  status(projectId: string, specId: string | undefined): SpecChatStatus;
  start(projectId: string, specId: string | undefined): Promise<void>;
  send(projectId: string, specId: string | undefined, text: string): Promise<void>;
}

/** The open spec is a spec's id, or this while a new spec chat writes its Intent. */
const NEW = "new";

/**
 * Apps → Specs: a spec assistant chat on the left, and on the right the specs it writes, one step
 * at a time, for the person to approve.
 */
export function SpecsPage({
  api,
  snapshot,
  active,
  focus,
  onOpenProject,
  workflows,
  work,
  chat,
}: {
  api: SpecsApi;
  /** The app snapshot, with the project this window shows. */
  snapshot: Snapshot & { projectId: string | null };
  /** The page is shown; a hidden page closes its menus. */
  active: boolean;
  /** A spec another page asks for: each new request selects its project and the spec. */
  focus?: { project: string; specId: string } | undefined;
  onOpenProject(): void;
  /** The Workflows page: where a plan is reviewed and started, and where its run is shown. */
  workflows?: SpecWorkflows | undefined;
  /** What the Plan tab does with the spec's status. */
  work?: SpecWork | undefined;
  chat?: SpecChat | undefined;
}) {
  // The project filter: one project's stored ID, or every project.
  const [filter, setFilter] = useState<string>(ALL_PROJECTS);
  const [selectedId, setSelectedId] = useState<string>();
  // The project a new spec is written in, while its chat writes the Intent.
  const [newIn, setNewIn] = useState<string>();
  useEffect(() => {
    if (!focus) return;
    setFilter(focus.project);
    setSelectedId(focus.specId);
  }, [focus]);
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const shown = projects.some((entry) => entry.id === filter) ? filter : ALL_PROJECTS;
  // A project chat writes its specs into the project shown in the app, so the page leans there.
  const current = storedProjectId(loadedProjects(snapshot), snapshot.projectId);
  const databaseEpoch = snapshot.databaseEpoch;
  // A chat's write or an approval in any window bumps the revision, so every Specs page re-reads.
  const revision = snapshot.pluginRevisions?.specs ?? 0;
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
  const specs = shown ? all.filter((entry) => entry.projectId === shown) : all;
  const composing = selectedId === NEW;
  const selected = composing
    ? undefined
    : (specs.find((entry) => entry.id === selectedId) ??
      specs.find((entry) => entry.projectId === current) ??
      specs[0]);
  // The project the page works in: the open spec's, the new spec's, else the filtered or shown one.
  const project = selectedPluginProject(
    projects,
    composing ? newIn : (selected?.projectId ?? (shown || current)),
  );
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
  // The spec's task, read again after any task write, such as the Factory's. Only
  // a page that can act on the task reads it.
  const taskRevision = snapshot.pluginRevisions?.tasks ?? 0;
  const factoryRevision = snapshot.pluginRevisions?.factory ?? 0;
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
  const runtimeOf = (storedId: string | undefined) =>
    loadedProjectId(loadedProjects(snapshot), storedId);
  const chatProject = chat ? runtimeOf(project?.id) : undefined;
  // Where New can start a spec: the filtered project, or each loaded project when showing all.
  const newTargets = chat
    ? projects.filter((entry) => (!shown || entry.id === shown) && runtimeOf(entry.id))
    : [];
  const target = selected?.id;

  // A new spec's chat belongs to the spec it creates: open that spec once it is listed. The page
  // waits to see the chat without a spec first, so an older spec chat is never mistaken for it.
  const sawNew = useRef(false);
  const created = chatProject ? chat?.current(chatProject) : undefined;
  useEffect(() => {
    if (!composing) sawNew.current = false;
    else if (created === NEW) sawNew.current = true;
    else if (sawNew.current && created && specs.some((entry) => entry.id === created)) {
      sawNew.current = false;
      setSelectedId(created);
    }
  }, [composing, created, specs]);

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

  const startNew = (target: PluginProject) =>
    void act("Could not start a spec chat.", async () => {
      const runtime = runtimeOf(target.id);
      if (!chat || !runtime) return;
      await chat.start(runtime, undefined);
      setNewIn(target.id);
      setSelectedId(NEW);
    });
  const specItem = (entry: ProjectSpecSummary) => (
    <SelectItem key={entry.id} value={entry.id} text={entry.title} />
  );

  const request = (specId: string | undefined) =>
    chatProject && chat
      ? {
          status: chat.status(chatProject, specId),
          send: (text: string) =>
            void act("Could not send the request to the chat.", () =>
              chat.send(chatProject, specId, text),
            ),
        }
      : undefined;

  // The open spec's work: its status, its Factory item, the tab it shows and the build it follows.
  const spec = detail.state === "ready" && detail.value.id === selected?.id ? detail.value : null;
  const specTask =
    spec && task.state === "ready" && task.value.specId === spec.id ? task.value : undefined;
  const projectFactory = factory.state === "ready" ? factory.value : undefined;
  const item = spec ? projectFactory?.items.find((entry) => entry.specId === spec.id) : undefined;
  const tab =
    spec && tabChoice?.specId === spec.id ? tabChoice.tab : defaultSpecTab(specTask?.status);
  const buildId = item?.workflowId ?? spec?.run?.workflowId;
  const build = usePlanRun(buildId, api.readWorkflow, active && tab === "build");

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

  const newSpec = composing || (list.state === "ready" && specs.length === 0 && !!chatProject);
  const open = !newSpec ? spec : null;
  const outdated = open ? outdatedSpecSteps(open.steps) : [];
  const resync = open && outdated.length ? request(open.id) : undefined;
  return (
    <main className={chat ? "specs-page specs-page--chat" : "specs-page"} aria-label="Specs">
      {chat && (
        <aside className="specs-chat chat-conversations" aria-labelledby="specs-chat-heading">
          {/* Named for screen readers only, so the chat has the panel's full height. */}
          <h2 id="specs-chat-heading" className="sr-only">
            Spec assistant
          </h2>
          {chatProject ? (
            chat.bar(chatProject, newSpec ? undefined : target)
          ) : (
            <p className="specs-chat-note">
              Open {projectLabel(project.path)} to chat about its specs.
            </p>
          )}
        </aside>
      )}
      <div className="specs-main">
        <header className="table-controls">
          <PageTitle
            page="specs"
            className="table-title"
            actionBarItems={
              <>
                {/* The project and spec in view, labels above their menus. Beside the chat they
                    start at the spec's left edge, in line with New and Delete. */}
                <div className={chat ? "specs-selectors specs-selectors--chat" : "specs-selectors"}>
                  <ProjectFilter
                    projects={projects}
                    value={shown}
                    inline={false}
                    onChoose={setFilter}
                  />
                  {projects.length === 1 && (
                    <p className="specs-path" title={project.path}>
                      {projectLabel(project.path)}
                    </p>
                  )}
                  {specs.length > 0 && (
                    <Select
                      id="specs-picker"
                      labelText="Spec"
                      size="sm"
                      value={composing ? NEW : (target ?? "")}
                      onChange={(event) => setSelectedId(event.target.value)}
                    >
                      {composing && <SelectItem value={NEW} text="New spec" />}
                      {/* Showing every project, the specs are grouped under their project. */}
                      {shown || projects.length < 2
                        ? specs.map(specItem)
                        : projects.map((entry) => {
                            const own = specs.filter((spec) => spec.projectId === entry.id);
                            return (
                              own.length > 0 && (
                                <SelectItemGroup key={entry.id} label={projectLabel(entry.path)}>
                                  {own.map(specItem)}
                                </SelectItemGroup>
                              )
                            );
                          })}
                    </Select>
                  )}
                </div>
                {open && resync && (
                  <AppButton
                    variant="secondary"
                    disabled={busy || resync.status !== "ready"}
                    title={RESYNC}
                    onClick={() =>
                      resync.send(
                        renderSpecResync(
                          { specId: open.id, title: open.title },
                          outdated.map((step) => SPEC_STEP_LABELS[step].toLowerCase()),
                        ),
                      )
                    }
                  >
                    Resync
                  </AppButton>
                )}
                {newTargets.length === 1 && newTargets[0] && (
                  <AppButton
                    variant="primary"
                    disabled={busy || composing}
                    onClick={() => newTargets[0] && startNew(newTargets[0])}
                  >
                    New
                  </AppButton>
                )}
                {/* Showing several projects, New asks which one the spec belongs to. */}
                {newTargets.length > 1 && (
                  <DropdownMenu
                    label="New"
                    active={active}
                    disabled={busy || composing}
                    items={newTargets.map((target) => ({
                      id: `specs-new-${target.id}`,
                      label: `In ${projectLabel(target.path)}`,
                      run: () => startNew(target),
                    }))}
                  />
                )}
                {open && (
                  <AppButton
                    className="destructive ghost"
                    disabled={busy}
                    aria-label={`Delete ${open.title}`}
                    onClick={() =>
                      void act(`Could not delete ${open.title}.`, async () => {
                        if (!identity) return;
                        const deleted = await api.delete({ ...identity, id: open.id });
                        if (deleted && open.id === selectedId) setSelectedId(undefined);
                      })
                    }
                  >
                    Delete
                  </AppButton>
                )}
              </>
            }
          />
        </header>
        {list.state === "failed" && <ErrorNotice message={list.error} />}
        {actionError && <ErrorNotice message={actionError} />}
        {list.state === "loading" && <p className="empty">Reading specs…</p>}
        {newSpec && <NewSpec busy={busy} request={request(undefined)} />}
        {!newSpec && list.state === "ready" && specs.length === 0 && (
          <section className="welcome">
            <p>
              No specs yet. To start one, ask the chat in {projectLabel(project.path)} to write a
              spec for what you want to build.
            </p>
          </section>
        )}
        {!newSpec && selected && (
          <section className="specs-details" aria-label={selected.title}>
            {detail.state === "failed" && <ErrorNotice message={detail.error} />}
            {!spec && detail.state !== "failed" && <p className="empty">Reading the spec…</p>}
            {spec && (
              <SpecStanding
                project={projectLabel(project.path)}
                task={specTask}
                factory={projectFactory}
                item={item}
                openLink={api.openWebLink}
              />
            )}
            {factory.state === "failed" && <ErrorNotice message={factory.error} />}
            {spec && (
              <SpecTabs
                tab={tab}
                onTab={(next) => setTabChoice({ specId: spec.id, tab: next })}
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
                      request={request(spec.id)}
                      run={
                        identity && workflows
                          ? {
                              open: workflows.open,
                              read: api.readWorkflow,
                              start: () =>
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
                                ),
                            }
                          : undefined
                      }
                      work={{
                        task:
                          task.state === "ready" && task.value.specId === spec.id
                            ? task.value
                            : undefined,
                        ...(work?.queue && identity
                          ? {
                              queue: (entry: SpecTask) =>
                                void act(
                                  "Could not add the spec to the Factory queue.",
                                  async () => {
                                    await work.queue?.({
                                      ...identity,
                                      taskId: entry.id,
                                      revision: entry.revision,
                                    });
                                  },
                                ),
                            }
                          : {}),
                        ...(work?.move && identity
                          ? {
                              back: (entry: SpecTask) =>
                                void act("Could not move the spec back to Ready.", async () => {
                                  await work.move?.({
                                    ...identity,
                                    id: entry.id,
                                    revision: entry.revision,
                                    to: "ready",
                                  });
                                }),
                            }
                          : {}),
                        ...(work?.openFactory ? { openFactory: work.openFactory } : {}),
                      }}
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
                  ),
                }}
              />
            )}
          </section>
        )}
      </div>
    </main>
  );
}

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

/** Running the open spec's plan and following that run. */
export interface SpecRunControls {
  open(workflowId: string): void;
  read: SpecsApi["readWorkflow"];
  start(): void;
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

/** What the Specs page can do with a spec's status. */
export interface SpecWork {
  /** Add To Factory Queue. */
  queue?(request: QueueFactoryTask): Promise<unknown>;
  /** Reads the project's Factory: the open spec's pull request, build and activity. */
  factory?(request: FactoryIdentity): Promise<Factory>;
  /** Back to Ready. */
  move?(request: MoveProjectTask): Promise<unknown>;
  /** Shows the Factory page. */
  openFactory?(): void;
}

/** The Plan tab's controls for the open spec's task. */
export interface SpecTaskControls {
  /** The spec's task; absent until it is read. */
  task: SpecTask | undefined;
  queue?(task: SpecTask): void;
  back?(task: SpecTask): void;
  openFactory?(): void;
}

/** Where a spec whose steps are all approved stands, in words for the Plan tab. */
export function planStatusNote(task: SpecTask | undefined, queueing: boolean): string {
  if (!task || task.status === "ready")
    return [
      "Every step is approved.",
      queueing ? "Add To Factory Queue lets this project's Factory build it unattended." : "",
      "Run Manually opens a workflow with the plan's tasks that you review and start.",
      queueing && task && !task.factoryOn
        ? "This project's Factory is off, so a queued spec waits until you turn it on."
        : "",
    ]
      .filter(Boolean)
      .join(" ");
  const status = projectTaskStatusName(task.status);
  if (task.status === QUEUE_STATUS)
    return task.factoryOn
      ? "Queued. The Factory builds the first spec in its queue on its schedule."
      : "Queued. This project's Factory is off, so the spec waits until you turn it on.";
  if (isFactoryStatus(task.status) && task.status !== "factory-attention")
    return `The Factory is working on it: ${status}.`;
  if (task.status === "factory-attention")
    return "Needs attention. Open the Factory or the workflow to see why.";
  if (task.status === "done") return "Done.";
  return `${status}.`;
}

/**
 * The Plan tab's line once every step is approved: Add To Factory Queue and Run Manually while
 * the task is Ready, then where its work stands, with Back to Ready and the workflow.
 */
export function PlanRun({
  spec,
  busy,
  run,
  view,
  work,
}: {
  spec: Spec;
  busy: boolean;
  run?: SpecRunControls | undefined;
  view: PlanRunState | undefined;
  work?: SpecTaskControls | undefined;
}) {
  const problem = specPlanRunProblems(spec)[0];
  const task = work?.task;
  const status = task?.status;
  const saved = spec.run;
  const ready = !status || status === "ready";
  const queue = work?.queue;
  const back = work?.back;
  const runnable = !!run && (!status || canRunManually(status));
  // A started workflow shows once the task has left Ready, or when its task is unknown.
  const showRun = !!saved && (!ready || !task);
  const workflowLine =
    saved && showRun
      ? view?.state === "ready"
        ? ` Workflow: ${view.value.status}.`
        : view?.state === "failed"
          ? ` Could not read the workflow. ${view.error}`
          : ""
      : "";
  const changed =
    saved && showRun && spec.revision !== saved.revision
      ? " The spec changed after this workflow started, so the workflow may not match it."
      : "";
  return (
    <div className="specs-panel-head">
      <p className="specs-note" role="status">
        {problem && ready ? problem : `${planStatusNote(task, !!queue)}${workflowLine}${changed}`}
      </p>
      <div className="specs-panel-actions">
        {ready && (
          <AppButton
            variant="primary"
            disabled={busy || !!problem || !queue || !task}
            onClick={() => task && queue?.(task)}
          >
            Add To Factory Queue
          </AppButton>
        )}
        {runnable && (
          <AppButton
            variant={ready ? "secondary" : "primary"}
            disabled={busy || !!problem}
            onClick={run.start}
          >
            Run Manually
          </AppButton>
        )}
        {task && back && status && status !== "ready" && status !== "spec" && (
          <AppButton variant="secondary" disabled={busy} onClick={() => back(task)}>
            Back to Ready
          </AppButton>
        )}
        {/* Before queueing, while this project's Factory is off; once queued, to follow it. */}
        {task &&
          work?.openFactory &&
          ((ready && queue && !task.factoryOn) || isFactoryStatus(task.status)) && (
            <AppButton variant="quiet" onClick={work.openFactory}>
              Open Factory
            </AppButton>
          )}
        {saved && showRun && (
          <AppButton variant="secondary" onClick={() => run?.open(saved.workflowId)}>
            Open workflow
          </AppButton>
        )}
      </div>
    </div>
  );
}

export type SpecChatStatus = "none" | "busy" | "ready";

/** A step control's way to the spec's chat. */
interface ChatRequest {
  status: SpecChatStatus;
  send(text: string): void;
}

/** What Resync does, on its tooltip. */
const RESYNC =
  "Ask the chat to write every step marked out of date again, so each matches the steps before it.";

/** Shown on a step's tab when an earlier step was saved after it. */
const OUTDATED = "An earlier step changed after this one was written. Review it again.";

/** Why the step controls wait when the spec has no chat. While the chat works they just wait. */
const NO_CHAT = "Start the spec chat to use these controls.";

/** New spec: the idea the chat turns into an Intent. The person may also type it in the chat. */
export function NewSpec({ busy, request }: { busy: boolean; request: ChatRequest | undefined }) {
  const [idea, setIdea] = useState("");
  return (
    <section className="specs-new" aria-label="New spec">
      <h2 className="specs-title">New spec</h2>
      <p>
        Say what you want to build. The chat writes the Intent, and you review it here. You can also
        type the idea in the chat.
      </p>
      <Textarea
        labelText="What do you want to build?"
        hideLabel={false}
        rows={4}
        value={idea}
        onChange={(event) => setIdea(event.target.value)}
      />
      {request?.status === "none" && <p className="specs-note">{NO_CHAT}</p>}
      <AppButton
        variant="primary"
        disabled={busy || request?.status !== "ready" || !idea.trim()}
        onClick={() => {
          request?.send(renderSpecNew(idea));
          setIdea("");
        }}
      >
        Write intent
      </AppButton>
    </section>
  );
}

/** One spec: its title, the step tracker and the chosen step's panel with its controls. */
export function SpecView({
  spec,
  busy,
  active = true,
  openLink,
  onApprove,
  request,
  run,
  work,
}: {
  spec: Spec;
  busy: boolean;
  /** Absent where the plan cannot be run, such as a page with no Workflows page behind it. */
  run?: SpecRunControls | undefined;
  /** The spec's task and what the page can do with it. */
  work?: SpecTaskControls | undefined;
  /** The page is shown; a hidden page closes the step's menu. */
  active?: boolean;
  openLink: SpecsApi["openWebLink"];
  onApprove(step: SpecStep): void;
  request?: ChatRequest | undefined;
}) {
  // The person's choice holds until the spec changes. A chat write or an approval moves the view
  // to the step that now waits, so the person sees what the chat just wrote.
  const [picked, setPicked] = useState<{ step: SpecStep; revision: number }>();
  const step = picked?.revision === spec.revision ? picked.step : openingStep(spec.steps);
  const warnings = coverageWarnings(spec, step);
  const setStep = (next: SpecStep) => setPicked({ step: next, revision: spec.revision });
  const [changes, setChanges] = useState<{ step: SpecStep; text: string } | null>(null);
  const tabs = useRef<Partial<Record<SpecStep, HTMLButtonElement | null>>>({});
  const steps = trackerSteps(spec.steps);
  const note = stepNote(spec.steps, step);
  const label = SPEC_STEP_LABELS[step];
  const ask = { specId: spec.id, title: spec.title, step: label.toLowerCase() };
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
  const waiting = busy || request?.status !== "ready";
  const planRun = usePlanRun(spec.run?.workflowId, run?.read, active);
  /** A written step's own actions, in its tab: Ask for changes opens that step with the form. */
  const tabMenu = (each: SpecStep) => {
    const kind = stepNote(spec.steps, each).kind;
    if (!request || kind === "write" || kind === "text") return null;
    return (
      <DropdownMenu
        iconOnly
        label={`More actions for ${SPEC_STEP_LABELS[each].toLowerCase()}`}
        active={active}
        disabled={waiting || changes?.step === each}
        items={[
          {
            id: "specs-ask-for-changes",
            label: "Ask for changes",
            run: () => {
              setStep(each);
              setChanges({ step: each, text: "" });
            },
          },
        ]}
      />
    );
  };
  return (
    <article className="specs-spec">
      <div className="specs-tracker" role="tablist" aria-label="Spec steps">
        {steps.map((entry) => {
          const menu = tabMenu(entry.step);
          const cell = ["specs-tab-cell", menu && "specs-tab-cell--menu"];
          if (entry.outdated) cell.push("specs-tab-cell--warning");
          return (
            // The tab and its menu are siblings: a button cannot hold another button.
            <div key={entry.step} role="presentation" className={cell.filter(Boolean).join(" ")}>
              <button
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
                data-tooltip={entry.outdated ? OUTDATED : undefined}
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
                {entry.outdated && (
                  <>
                    <Icon name="warning--alt--filled" className="carbon-icon specs-tab-warning" />
                    <span className="sr-only">. {OUTDATED}</span>
                  </>
                )}
              </button>
              {menu && <div className="specs-tab-menu">{menu}</div>}
            </div>
          );
        })}
      </div>
      <section
        id="specs-panel"
        role="tabpanel"
        aria-labelledby={`specs-tab-${step}`}
        // The plan's table needs the width, so the Plan step has no panel frame or padding; the
        // requirements table runs to the panel's edges.
        className={
          step === "plan"
            ? "specs-panel specs-panel--bare"
            : step === "requirements"
              ? "specs-panel specs-panel--flush"
              : "specs-panel"
        }
      >
        {/* An approved step has no note or action, so its content starts at the top. */}
        {note.kind !== "approved" && (
          <div className="specs-panel-head">
            {note.kind === "text" && <p className="specs-note">{note.text}</p>}
            {note.kind === "write" && !request && (
              <p className="specs-note">Ask the chat to write this step.</p>
            )}
            <div className="specs-panel-actions">
              {note.kind === "write" && request && (
                <AppButton
                  variant="primary"
                  disabled={waiting}
                  onClick={() => request.send(renderSpecWriteStep(ask))}
                >
                  Write {label.toLowerCase()}
                </AppButton>
              )}
              {note.kind === "approve" && (
                <AppButton variant="primary" disabled={busy} onClick={() => onApprove(step)}>
                  Approve
                </AppButton>
              )}
            </div>
          </div>
        )}
        {request?.status === "none" && note.kind !== "text" && (
          <p className="specs-note">{NO_CHAT}</p>
        )}
        {changes?.step === step && request && (
          <div className="specs-changes">
            <Textarea
              labelText={`Changes to ${label.toLowerCase()}`}
              hideLabel={false}
              rows={3}
              value={changes.text}
              onChange={(event) => setChanges({ step, text: event.target.value })}
            />
            <div className="specs-panel-actions">
              <AppButton variant="secondary" onClick={() => setChanges(null)}>
                Cancel
              </AppButton>
              <AppButton
                variant="primary"
                disabled={waiting || !changes.text.trim()}
                onClick={() => {
                  request.send(renderSpecReviseStep(ask, changes.text));
                  setChanges(null);
                }}
              >
                Send to chat
              </AppButton>
            </div>
          </div>
        )}
        {step === "plan" && (run || work) && note.kind === "approved" && (
          <PlanRun spec={spec} busy={busy} run={run} view={planRun} work={work} />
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
      return <blockquote className="specs-intent">{spec.intent}</blockquote>;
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
                    {requirement.title}
                    {stateLabel && (
                      <Tag size="sm" type={state === "draft" ? "blue" : "gray"}>
                        {stateLabel}
                      </Tag>
                    )}
                  </span>
                  <span className="specs-requirement-text">{requirement.text}</span>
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
