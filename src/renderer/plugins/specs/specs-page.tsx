import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Tile,
} from "@carbon/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type AllProjectTasks,
  type AllProjectTasksRequest,
  type AllSpecs,
  type Factory,
  type FactoryIdentity,
  type FactoryItem,
  type FactoryLine,
  type FactoryLineGate,
  loadedProjects,
  type QueueFactoryTask,
  type RemoveSpecContext,
  type ResumeFactoryTask,
  recentProjects,
  renderSpecReviseStep,
  type Snapshot,
  SPEC_STEP_LABELS,
  type Spec,
  type SpecIdentity,
  type SpecStep,
  type SpecTask,
} from "../../../bridge/index.js";
import type { PrimaryPageAction } from "../../kit.js";
import {
  Button as AppButton,
  ChatMarkdown,
  Edit,
  ErrorNotice,
  errorMessage,
  formatDateTime,
  Icon,
  PageTitle,
  Textarea,
} from "../../kit.js";
import type { LineGates } from "../factory/factory-line-gates.js";
import { buildsWith, specProvider } from "../factory/factory-model.js";
import {
  type PluginProject,
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "../projects.js";
import {
  type AdvanceOffer,
  isTrajectoryStage,
  nextPullOf,
  pullBlock,
  specAdvance,
  type TrajectoryPlace,
  type TrajectoryStage,
  trajectoryPlace,
} from "../spec-trajectory.js";
import {
  FactoryQueueDialog,
  type QueueBuild,
  type QueueProvider,
  queueAsks,
  type ReadModels,
} from "../tasks/queue-dialog.js";
import { CapabilityFiles } from "./capability-files.js";
import {
  SpecActivity,
  SpecAttention,
  SpecDeploy,
  SpecPullRequest,
  SpecStage,
  SpecTabs,
  SpecWorkflow,
} from "./spec-overview.js";
import {
  requestedSpecTab,
  type SpecTab,
  shownSpecTab,
  shownSpecTabs,
} from "./spec-overview-model.js";
import { type SpecListRow, specApprover, specListRows, specStatuses } from "./spec-state.js";
import type { SpecsApi } from "./specs-api.js";
import { type SpecContextControls, SpecContextPanel } from "./specs-context.js";
import {
  coverageWarnings,
  followPlanRun,
  type PlanRunState,
  type PlanRunView,
  planGrid,
  requirementRows,
  type SpecWriteTarget,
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
 * What the Specs page asks of the spec's Work Owner (Relay for a spec not created yet), for a
 * project named by its folder. The bar embeds the Work Owner alongside the selected step.
 */
export interface SpecChat {
  /** Shows the Work Owner and offers the spec as context to Relay. */
  bar(project: string, specId: string | undefined, view: { title: string | undefined }): ReactNode;
  /** Whether the Work Owner can take a request now: not started, busy, or ready. */
  status(project: string, specId: string | undefined): SpecChatStatus;
  /** Starts the Work Owner when the spec has none. */
  start(project: string, specId: string | undefined): Promise<void>;
  notifyFile?(project: string, specId: string, text: string): Promise<void>;
  send(project: string, specId: string | undefined, text: string): Promise<void>;
}

export type SpecChatStatus = "none" | "busy" | "ready";

/** Both the workspace and the Factory dialog follow the saved spec's conversation. */
function specOwnerPanel(
  chat: SpecChat,
  project: string,
  spec: Pick<Spec, "id" | "title">,
  decision: ReactNode,
) {
  return (
    <aside className="specs-chat" aria-label="Work Owner" tabIndex={-1}>
      {chat.bar(project, spec.id, { title: spec.title })}
      {decision}
    </aside>
  );
}

/**
 * The full view of a workflow: its tasks, activity, what it waits on, and controls such as pause,
 * resume and stop. The Building tab shows the one building the open spec.
 */
export type SpecWorkflowView = (
  workflowId: string,
  active: boolean,
  presentation?: "spec",
) => ReactNode;

/** What the Specs page reads about a spec's status. */
export interface SpecWork {
  /** Continue: the Factory goes on with a spec in Needs attention from where it stopped. */
  resume?(request: ResumeFactoryTask): Promise<unknown>;
  /** Adds a Ready spec to the end of its project's Factory queue. */
  queue?(request: QueueFactoryTask): Promise<unknown>;
  /** Lets the project's Factory pull its first queued spec now. */
  pullNow?(request: FactoryIdentity): Promise<unknown>;
  /** Lets a spec a gate of the line holds go on: the push, the merge or Done. */
  advance?(request: ResumeFactoryTask): Promise<unknown>;
  modelOptions?: ReadModels;
  providers?: readonly QueueProvider[];
  /** Reads the project's Factory: the open spec's pull request, build and activity. */
  factory?(request: FactoryIdentity): Promise<Factory>;
  /** Reads the Factory line's gates: when the next build starts and whether merges wait. */
  line?(request: { databaseEpoch: number }): Promise<FactoryLine>;
  /** Every project's tasks, for the state of each spec in the list. */
  statuses?(request: AllProjectTasksRequest): Promise<AllProjectTasks>;
}

/**
 * What play can do on this page for a spec whose next step is `offer`: writing needs the spec's
 * Work Owner, which needs its project open and not already at work, and each Factory step needs the
 * page to have been given it. Off, the label says why.
 */
export function pagePlay(
  offer: AdvanceOffer,
  can: {
    /** The Work Owner: absent while the spec's project is closed. */
    assistant: "none" | "ready" | "busy" | undefined;
    queue: boolean;
    pull: boolean;
    resume: boolean;
    advance?: boolean;
  },
): AdvanceOffer {
  const kind = offer.action?.kind;
  if (kind === "write") {
    if (!can.assistant) return { label: "Project closed: open it to write this step" };
    if (can.assistant === "busy") return { label: "The Work Owner is writing" };
  }
  if (
    (kind === "queue" && !can.queue) ||
    (kind === "pull" && !can.pull) ||
    (kind === "continue" && !can.resume) ||
    (kind === "release" && !can.advance)
  )
    return { label: `${offer.label} from the Factory page` };
  return offer;
}

/**
 * Show the project list or the selected spec and its Work Owner.
 */
export function SpecsPage({
  api,
  snapshot,
  active,
  focus,
  onOpenProject,
  workflow,
  work,
  chat,
}: {
  api: SpecsApi;
  /** The app snapshot, with the project this window shows. */
  snapshot: Snapshot & { projectId: string | null };
  /** The page is shown. Leaving it forgets the open spec, so System → Specs opens on the list. */
  active: boolean;
  /**
   * A spec another page asks for, on `tab` when named: each new request opens it. With `play`, the
   * page starts writing the spec's next step as it opens, as play on the Factory line asks.
   */
  focus?:
    | {
        project: string;
        specId: string;
        tab?: SpecTab | "workflow" | undefined;
        play?: boolean | undefined;
      }
    | undefined;
  onOpenProject(): void;
  /** The full view of the workflow building the spec, shown on its Building tab. */
  workflow?: SpecWorkflowView | undefined;
  /** What the page does with the spec's status. */
  work?: SpecWork | undefined;
  chat?: SpecChat | undefined;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  // The person's tab holds for the spec they chose it on; another spec opens where its work is.
  const [tabChoice, setTabChoice] = useState<{ specId: string; tab: SpecTab }>();
  const [refresh, reload] = useSpecRefresh(active);
  const [autoPlay, setAutoPlay] = useState<string>();
  useEffect(() => {
    if (!focus) return;
    setSelectedId(focus.specId);
    const tab = focus.tab;
    // A request with no tab lands on the spec's own stage, whatever tab was open before.
    setTabChoice(tab ? { specId: focus.specId, tab: requestedSpecTab(tab) } : undefined);
    if (focus.play) setAutoPlay(focus.specId);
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
  // The list of every spec shows each one's state, which its task holds once it leaves Draft. An
  // open spec reads it for its project's queue: only the first queued spec can be pulled.
  const statuses = useLoaded<AllProjectTasks>(
    work?.statuses && databaseEpoch !== undefined && projects.length > 0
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
    identityKey && selected && `${identityKey}:${selected.id}:${selected.revision}:${refresh}`,
    () =>
      identity && selected
        ? api.get({ ...identity, id: selected.id })
        : Promise.reject(new Error("Choose a spec")),
    "Could not read the spec.",
  );
  // The spec's task, read again after any task write, such as the Factory's. Only a page that can
  // act on the task reads it.
  const specTask = useSpecTask(
    api,
    identity,
    selected?.id,
    work && identityKey && selected
      ? `${identityKey}:${selected.id}:${selected.revision}:${taskRevision}:${factoryRevision}`
      : undefined,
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
  // The line's gates, read with the Factory: Building's says when the next build starts, and
  // Deploying's whether a merge waits for a person.
  const line = useLoaded<FactoryLine>(
    work?.line && identityKey ? `${identityKey}:${factoryRevision}:${taskRevision}` : undefined,
    () =>
      identity && work?.line
        ? work.line({ databaseEpoch: identity.databaseEpoch })
        : Promise.reject(new Error("Open a project")),
    "Could not read the Factory line.",
  );
  // The open spec's work: its status, its Factory item, the tabs it shows and the build it follows.
  const spec = detail.state === "ready" && detail.value.id === selected?.id ? detail.value : null;
  const projectFactory = factory.state === "ready" ? factory.value : undefined;
  const gates = line.state === "ready" ? line.value : undefined;
  const workspace = useSpecWorkspace({
    api,
    active,
    project,
    identity,
    selected,
    spec,
    specTask,
    projectFactory,
    gates,
    statuses: statuses.state === "ready" ? statuses.value : undefined,
    choice: tabChoice?.specId === selected?.id ? tabChoice?.tab : undefined,
    onTab: (tab) => {
      if (selected) setTabChoice({ specId: selected.id, tab });
    },
    autoPlay,
    clearPlay: () => setAutoPlay(undefined),
    reload,
    chat,
    work,
    workflow,
    detailError: detail.state === "failed" ? detail.error : undefined,
    factoryError: factory.state === "failed" ? factory.error : undefined,
  });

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

  return workspace;
}

export function useSpecTask(
  api: SpecsApi | undefined,
  identity: SpecIdentity | undefined,
  id: string | undefined,
  key: string | undefined,
) {
  const task = useLoaded<SpecTask>(
    key,
    () =>
      identity && api && id
        ? api.task({ ...identity, id })
        : Promise.reject(new Error("Choose a spec")),
    "Could not read the spec's status.",
  );
  return task.state === "ready" && task.value.specId === id ? task.value : undefined;
}

/** External edits become visible when the person returns from Finder. */
export function useSpecRefresh(active: boolean) {
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    const reload = () => setRefresh((x) => x + 1);
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [active]);
  return [refresh, () => setRefresh((n) => n + 1)] as const;
}

/** One workspace for the full page and the Factory dialog. The caller owns selection and reads. */
export function useSpecWorkspace({
  api,
  project,
  identity,
  selected,
  spec,
  specTask,
  projectFactory,
  gates,
  statuses,
  choice,
  onTab,
  reload,
  active,
  autoPlay,
  clearPlay,
  chat,
  work,
  workflow,
  detailError,
  factoryError,
}: {
  api: SpecsApi | undefined;
  project: PluginProject | undefined;
  identity: SpecIdentity | undefined;
  selected: Pick<AllSpecs["specs"][number], "id" | "title" | "steps" | "contextItems"> | undefined;
  spec: Spec | null | undefined;
  specTask: SpecTask | undefined;
  projectFactory: Factory | undefined;
  gates: LineGates | undefined;
  statuses: AllProjectTasks | undefined;
  choice: SpecTab | undefined;
  onTab(tab: SpecTab): void;
  reload(): void;
  active: boolean;
  autoPlay?: string | undefined;
  clearPlay?(): void;
  chat?: SpecChat | undefined;
  work?: SpecWork | undefined;
  workflow?: SpecWorkflowView | undefined;
  detailError?: string | undefined;
  factoryError?: string | undefined;
}) {
  const drafts = useRef(new Map<string, { text: string; expected: string | null }>());
  const [attachment, setAttachment] = useState<{ specId: string; path: string }>();
  // The spec Add to Factory queue is asking a provider for.
  const [queueing, setQueueing] = useState<{
    id: string;
    approve: boolean;
    submit(build: QueueBuild): void;
  }>();
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  // The Work Owner names the spec's project by its folder; the project need not be loaded.
  const chatProject = chat ? project?.path : undefined;
  // What Generate asked for while the Work Owner was starting; it is sent once it is ready.
  const [pendingWrite, setPendingWrite] = useState<{ specId: string; target: SpecWriteTarget }>();
  // The dialog can close without unmounting the Factory line.
  useEffect(() => {
    if (!selected?.id) {
      setActionError("");
      setAttachment(undefined);
      setQueueing(undefined);
      setPendingWrite(undefined);
    }
  }, [selected?.id]);
  const pendingStatus =
    pendingWrite && chat && chatProject ? chat.status(chatProject, pendingWrite.specId) : "none";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the request goes once, when the chat is ready.
  useEffect(() => {
    if (!pendingWrite || pendingStatus !== "ready" || !chat || !chatProject) return;
    const { specId } = pendingWrite;
    setPendingWrite(undefined);
    const entry = selected?.id === specId ? selected : undefined;
    if (!entry) return;
    const message = specWriteRequest(entry, pendingWrite.target);
    void act("Could not send the request to the Work Owner.", () =>
      chat.send(chatProject, specId, message),
    );
  }, [pendingWrite, pendingStatus]);

  const item = spec ? projectFactory?.items.find((entry) => entry.specId === spec.id) : undefined;
  const place = trajectoryPlace(spec?.steps, specTask?.status, item);
  // Play: the spec's next step, as the Factory line offers it, and whether this page can take it.
  const board = statuses?.boards.find((entry) => entry.projectId === project?.id);
  const queued = (board?.tasks ?? [])
    .filter((entry) => entry.status === "factory-queued")
    .sort((a, b) => a.position - b.position);
  const assistantStatus =
    chat && chatProject && selected
      ? pendingWrite
        ? "busy"
        : chat.status(chatProject, selected.id)
      : undefined;
  const offer = pagePlay(
    specAdvance(
      place,
      spec?.steps,
      specTask?.status === "factory-queued"
        ? pullBlock(specTask, queued, nextPullOf(projectFactory, !!project?.loaded, gates))
        : undefined,
      projectFactory?.items.find((entry) => entry.taskId === specTask?.id)?.heldFor,
    ),
    {
      assistant: assistantStatus,
      queue: !!work?.queue,
      pull: !!work?.pullNow,
      resume: !!work?.resume,
      advance: !!work?.advance,
    },
  );
  /** Has the spec's Work Owner write `step`, starting it first when there is none. */
  const write = (specId: string, step: SpecStep) => {
    if (!chat || !chatProject) return;
    onTab(step);
    if (chat.status(chatProject, specId) === "none")
      void act("Could not start the Work Owner.", async () => {
        await chat.start(chatProject, specId);
        setPendingWrite({ specId, target: step });
      });
    else setPendingWrite({ specId, target: step });
  };
  // Play on the Factory line opened this spec to write its next step: start once it is read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it starts once, when the asked spec is read.
  useEffect(() => {
    if (!autoPlay || !spec || spec.id !== autoPlay) return;
    clearPlay?.();
    if (offer.action?.kind === "write") write(spec.id, offer.action.step);
  }, [autoPlay, spec?.id]);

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

  if (!selected || !project || !api) return null;
  const chatStatus = chatProject && chat ? chat.status(chatProject, selected.id) : "none";
  const viewingDraft = choice === "requirements" || (choice ?? place.stage) === "intent";
  const combined =
    offer.action?.kind === "approve" &&
    !!work?.queue &&
    (!work.line || gates?.settings["factory-queued"].control === "human");
  const approve = (queue = false, build: QueueBuild = {}) =>
    void act("Could not complete approval.", async () => {
      if (!identity || !spec) return;
      const approved = await api
        .approve({ ...identity, id: spec.id, revision: spec.revision })
        .catch((error: unknown) => {
          reload();
          throw error;
        });
      if (!queue || !work?.queue) return;
      try {
        const task = await api.task({ ...identity, id: spec.id });
        if (task.status === "ready")
          await work.queue({
            ...identity,
            taskId: task.id,
            revision: task.revision,
            approvedRevision: approved.revision,
            ...build,
          });
      } catch (cause) {
        setActionError(
          "Approved. Check the queue before retrying. " +
            errorMessage(cause, "Try again from Ready."),
        );
      }
    });
  /**
   * Asks the spec's Work Owner to write one step from the spec so far, or the rest of the spec in
   * one turn. With no Work Owner yet, it starts one and asks once it is ready.
   */
  const generate = (target: SpecWriteTarget) => {
    if (!chat || !chatProject || !spec) return;
    if (chatStatus === "ready")
      void act("Could not send the request to the Work Owner.", () =>
        chat.send(chatProject, spec.id, writeRequest(spec, target)),
      );
    else if (chatStatus === "none")
      void act("Could not start the Work Owner.", async () => {
        await chat.start(chatProject, spec.id);
        setPendingWrite({ specId: spec.id, target });
      });
  };
  /** Asks the spec's Work Owner to change one written step, as the person describes. */
  const askForChanges = (step: SpecStep, text: string) =>
    void act("Could not send the request to the Work Owner.", async () => {
      if (!chat || !chatProject || !spec) return;
      await chat.send(chatProject, spec.id, reviseStepRequest(spec, step, text));
    });
  const taskRequest =
    identity && specTask
      ? { ...identity, taskId: specTask.id, revision: specTask.revision }
      : undefined;
  const queueSpec = (build: QueueBuild = {}) =>
    act("Could not add the spec to the Factory queue.", async () => {
      if (!taskRequest) return;
      await work?.queue?.({ ...taskRequest, ...build });
      setQueueing(undefined);
    });
  /** Play: takes the spec's one next step. */
  const play = () => {
    const action = offer.action;
    if (!action || !spec) return;
    switch (action.kind) {
      case "write":
        return write(spec.id, action.step);
      case "approve":
        if (combined && queueAsks(work?.providers))
          return setQueueing({
            id: spec.id,
            approve: true,
            submit: (build) => {
              setQueueing(undefined);
              approve(true, build);
            },
          });
        return approve(combined);
      case "queue":
        if (queueAsks(work?.providers))
          return setQueueing({ id: spec.id, approve: false, submit: queueSpec });
        return void queueSpec();
      case "pull":
        return void act("Could not pull from the queue.", async () => {
          if (identity) await work?.pullNow?.(identity);
        });
      case "continue":
        return void act("Could not continue the spec.", async () => {
          if (taskRequest) await work?.resume?.(taskRequest);
        });
      case "release":
        return void act("Could not move the spec on.", async () => {
          if (taskRequest) await work?.advance?.(taskRequest);
        });
    }
  };
  return (
    <main className="specs-page specs-workspace" aria-label="Specs">
      <div className="specs-main">
        <header className="table-controls">
          <PageTitle page="specs" className="spec-title" breadcrumbs={false}>
            {selected.title}
          </PageTitle>
        </header>
        {actionError && <ErrorNotice message={actionError} />}
        {identity && queueing?.id === selected.id && (
          <FactoryQueueDialog
            approve={queueing.approve}
            identity={identity}
            modelOptions={work?.modelOptions}
            name={selected.title}
            providers={work?.providers ?? []}
            busy={busy}
            error={actionError}
            onClose={() => {
              if (!busy) setQueueing(undefined);
            }}
            onQueue={queueing.submit}
          />
        )}
        <section className="specs-details" aria-label={selected.title}>
          {detailError && <ErrorNotice message={detailError} />}
          {factoryError && <ErrorNotice message={factoryError} />}
          {!spec && !detailError && <p className="empty">Reading the spec…</p>}
          {spec &&
            identity &&
            renderSpecDetails({
              advance:
                spec &&
                !item?.amendment &&
                choice !== "files" &&
                offer.action &&
                (offer.action.kind !== "approve" || viewingDraft)
                  ? {
                      id: "spec-play",
                      label: `Next: ${combined ? "Approve and queue" : offer.label}`,
                      alternatives: combined
                        ? {
                            label: "Approval options",
                            items: [
                              {
                                id: "approve-only",
                                label: "Approve now, queue later",
                                run: () => approve(),
                              },
                            ],
                          }
                        : undefined,
                      icon: combined ? undefined : "play--filled",
                      disabled: busy,
                      run: play,
                    }
                  : undefined,
              project: identity,
              drafts: drafts.current,
              notify:
                chat && chatProject
                  ? (text, ownerId) =>
                      chat.notifyFile
                        ? chat.notifyFile(chatProject, ownerId, text)
                        : chat.send(chatProject, ownerId, text)
                  : undefined,
              spec,
              api,
              choice,
              initialFile: attachment?.specId === spec.id ? attachment.path : undefined,
              onTab: (tab, path) => {
                setAttachment(path ? { specId: spec.id, path } : undefined);
                onTab(tab);
                if (tab === "files" || tab === "intent") reload();
              },
              place,
              specTask,
              projectFactory,
              deploying: gates?.settings["factory-deploying"],
              workflow,
              active,
              busy,
              changes:
                chat && chatProject
                  ? {
                      status: pendingWrite ? "busy" : chatStatus,
                      send: askForChanges,
                      generate,
                      open: () =>
                        void act("Could not start the Work Owner.", () =>
                          chat.start(chatProject, spec.id),
                        ),
                    }
                  : undefined,
            })}
        </section>
      </div>
      {chat &&
        chatProject &&
        specOwnerPanel(
          chat,
          chatProject,
          selected,
          item?.amendment && spec && identity && api?.decideAmendment && (
            <BuildAmendment
              proposal={item.amendment}
              spec={spec}
              previous={specTask?.lastApproved}
              busy={busy}
              decide={(choice) =>
                void act("Could not resume the build.", async () => {
                  if (!item.amendment || !api.decideAmendment) return;
                  try {
                    await api.decideAmendment({
                      ...identity,
                      id: spec.id,
                      proposal: item.amendment.id,
                      revision: item.amendment.revision,
                      choice,
                    });
                  } finally {
                    reload();
                  }
                })
              }
            />
          ),
        )}
    </main>
  );
}

/** One loaded spec. The caller owns tab selection and binds Work Owner actions to this spec. */
export function renderSpecDetails({
  advance,
  drafts,
  initialFile,
  notify,
  project,
  spec,
  api,
  choice,
  onTab,
  place,
  specTask,
  projectFactory,
  deploying,
  workflow,
  active = true,
  busy = false,
  changes,
}: {
  project: SpecIdentity;
  advance?: PrimaryPageAction | undefined;
  initialFile?: string | undefined;
  drafts?: Map<string, { text: string; expected: string | null }>;
  notify?: ((text: string, ownerId: string) => Promise<void>) | undefined;
  spec: Spec;
  api: Pick<
    SpecsApi,
    | "files"
    | "reveal"
    | "openWebLink"
    | "readWorkflow"
    | "addContext"
    | "updateContext"
    | "refreshContext"
    | "removeContext"
  >;
  choice?: SpecTab | undefined;
  onTab(tab: SpecTab, path?: string): void;
  place: TrajectoryPlace;
  specTask?: SpecTask | undefined;
  projectFactory?: Factory | undefined;
  deploying?: FactoryLineGate | undefined;
  workflow?: SpecWorkflowView | undefined;
  active?: boolean;
  busy?: boolean;
  changes?: Parameters<typeof SpecView>[0]["changes"];
}) {
  // Blank optional documents are just files. Keep a direct request (including
  // a Work Owner write) reachable while the document is being drafted.
  const tabs = shownSpecTabs({ context: true }).filter(
    (tab) =>
      tab === choice || !isSpecStep(tab) || tab === "intent" || spec.steps[tab].status !== "empty",
  );
  const tab = shownSpecTab(choice, tabs, place);
  // An in-progress request for requirements keeps the original intent in view.
  const documents: SpecStep[] = [];
  if (tab === "intent" || tab === "requirements") {
    documents.push("intent");
    if (tab === "requirements" || spec.steps.requirements.status !== "empty")
      documents.push("requirements");
  } else if (isSpecStep(tab)) documents.push(tab);
  const item = projectFactory?.items.find((entry) => entry.specId === spec.id);
  const buildId = item?.workflowId ?? spec.run?.workflowId;
  const attachments = (
    <SpecContextPanel
      context={spec.context}
      openFile={api.files ? (path) => onTab("files", path) : undefined}
      controls={specContextControls(api, {
        ...project,
        id: spec.id,
        revision: spec.revision,
      })}
      reveal={api.reveal ? (path) => api.reveal?.({ ...project, id: spec.id, path }) : undefined}
      openLink={api.openWebLink}
      active={active}
    />
  );
  return (
    <SpecTabs
      advance={advance}
      key={`${project.databaseEpoch}:${project.projectId}:${spec.id}`}
      tab={tab}
      shown={tabs}
      place={place}
      onTab={onTab}
    >
      {tab === "files" && (
        <CapabilityFiles
          key={JSON.stringify([project.databaseEpoch, project.projectId, spec.id])}
          api={api}
          project={project}
          id={spec.id}
          title={spec.title}
          initialFile={initialFile}
          drafts={drafts ?? new Map()}
          notify={notify}
        />
      )}
      {tab === "activity" && <SpecActivity task={specTask} item={item} />}
      {tab === "context" && attachments}
      {isSpecStep(tab) && (
        <Tile className="spec-paper">
          {documents.map((step) => (
            <SpecView
              key={step}
              attachments={step === "intent" ? attachments : null}
              showGenerate={step === "intent"}
              lastApproved={specTask?.lastApproved}
              spec={spec}
              step={step}
              place={place}
              busy={busy}
              active={active}
              openLink={api.openWebLink}
              readRun={api.readWorkflow}
              changes={changes}
            />
          ))}
        </Tile>
      )}
      {tab === "delivery" && (
        <SpecStage stage="delivery">
          <p>
            {specApproval(spec.steps) ??
              (spec.steps.requirements.status === "empty"
                ? "Waiting for requirements."
                : "Waiting for approval.")}
          </p>
          <div>
            <Button kind="ghost" size="sm" onClick={() => onTab("intent")}>
              View specification
            </Button>
          </div>
        </SpecStage>
      )}
      {isTrajectoryStage(tab) && !isSpecStep(tab) && (
        <SpecStage stage={tab}>
          {tab === place.stage && place.stalled && (
            <SpecAttention task={specTask} factory={projectFactory} item={item} />
          )}
          {factoryStagePanel(tab, {
            approval: specApproval(spec.steps),
            factory: projectFactory,
            deploying,
            item,
            openLink: api.openWebLink,
            workflow:
              buildId &&
              workflow?.(
                buildId,
                active && (tab === "factory-building" || tab === "factory-review"),
                "spec",
              ),
          })}
        </SpecStage>
      )}
    </SpecTabs>
  );
}

/** Asks the spec's Work Owner to write a step, or the rest of the spec. */
export const writeRequest = (spec: Spec, target: SpecWriteTarget): string =>
  specWriteRequest({ ...spec, contextItems: spec.context.length }, target);

/** Asks the spec's Work Owner to change a written `step` as the person describes. */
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
    update: (itemId, changes, expected) =>
      api.updateContext({ ...spec, itemId, changes, ...(expected ? { expected } : {}) }),
    refresh: (itemId, expected) =>
      api.refreshContext({ ...spec, itemId, ...(expected ? { expected } : {}) }),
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

const isSpecStep = (tab: string): tab is SpecStep => tab in SPEC_STEP_LABELS;

/** "Approved by Relay on 17 Dec, 10:02", or just who when the time was not recorded. */
function specApproval(steps: Spec["steps"]): string | undefined {
  const who = specApprover(steps);
  if (!who) return undefined;
  const at = steps.requirements.approvedAt;
  return at ? `${who} on ${formatDateTime(at)}` : who;
}

/** What a stage the Factory owns has to show on its tab, from the spec's Factory item. */
function factoryStagePanel(
  stage: Exclude<TrajectoryStage, SpecStep>,
  {
    approval,
    factory,
    deploying,
    item,
    openLink,
    workflow,
  }: {
    /** Who approved the spec and when, once it is approved. */
    approval: string | undefined;
    factory: Factory | undefined;
    /** Deploying's gate on the line, once read: whether a merge waits for a person. */
    deploying: FactoryLineGate | undefined;
    item: Factory["items"][number] | undefined;
    openLink: SpecsApi["openWebLink"];
    /** The full view of the workflow building the spec. */
    workflow: ReactNode;
  },
): ReactNode {
  switch (stage) {
    case "ready":
      return approval ? <p>{approval}</p> : null;
    case "factory-queued": {
      const provider = factory && specProvider(factory, item, true);
      return provider ? <p>{buildsWith(provider)}</p> : null;
    }
    case "factory-building":
      return <SpecWorkflow factory={factory} item={item} view={workflow} />;
    case "factory-review":
      return (
        <>
          <SpecPullRequest
            factory={factory}
            deploying={deploying}
            item={item}
            openLink={openLink}
          />
          {workflow}
        </>
      );
    case "factory-deploying":
    case "done":
      return <SpecDeploy factory={factory} deploying={deploying} item={item} openLink={openLink} />;
  }
}

/**
 * One step of the spec, on its tab: how the step stands, what it is for, and what is written. A
 * written step offers Edit, and while later steps are left to write, Generate full spec has the
 * Work Owner write them all in one turn. Writing the next step and approving the spec are the
 * page's play button.
 */
export function SpecView({
  attachments,
  showGenerate = true,
  lastApproved,
  spec,
  step,
  place,
  busy,
  active = true,
  openLink,
  readRun,
  changes: assistant,
}: {
  spec: Spec;
  attachments?: ReactNode;
  showGenerate?: boolean;
  lastApproved?: SpecTask["lastApproved"];
  /** The step shown. */
  step: SpecStep;
  /** Where the spec is on its trajectory. */
  place: TrajectoryPlace;
  busy: boolean;
  /** The page is shown; a hidden page stops following the plan's run. */
  active?: boolean;
  openLink: SpecsApi["openWebLink"];
  /** Reads the workflow that runs the plan, for each task's state; absent, the plan shows none. */
  readRun?: SpecsApi["readWorkflow"] | undefined;
  /**
   * The spec's Work Owner, which writes the rest of the spec on Generate full spec and takes a
   * person's changes to a written step on Edit. With no Work Owner yet, Edit starts one beside the spec, where the person says what to change.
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
  const planRun = usePlanRun(spec.run?.workflowId, readRun, active && step === "plan");

  const rest = stepsToGenerate(spec.steps);
  const label = SPEC_STEP_LABELS[step];
  const stepState = spec.steps[step];
  const written = stepState.status !== "empty";
  const warnings = written
    ? [
        ...(stepState.outdated
          ? [`An earlier step changed since the ${label.toLowerCase()} was written.`]
          : []),
        ...coverageWarnings(spec, step),
      ]
    : [];
  const assistantBusy = !assistant || assistant.status === "busy";
  // Only a draft is still written; a spec in the Factory is read.
  const drafting = isSpecStep(place.stage) && !place.stalled;
  const canEdit = written && !!assistant;
  // More than one step is left to write: one turn can write them all, from a step already reached.
  const canWriteRest =
    showGenerate && rest.includes("requirements") && (step === "intent" || step === "requirements");
  return (
    <article className="spec-document">
      <SpecStage
        stage={step}
        actions={
          drafting &&
          (canEdit || canWriteRest) &&
          changes?.step !== step && (
            <div className="spec-section-actions">
              {canEdit && assistant && (
                <Button
                  kind="ghost"
                  size="sm"
                  renderIcon={Edit}
                  aria-label={`Edit ${label.toLowerCase()}`}
                  disabled={busy || assistant.status === "busy"}
                  onClick={() =>
                    assistant.status === "none" ? assistant.open() : setChanges({ step, text: "" })
                  }
                >
                  Edit
                </Button>
              )}
              {canWriteRest && (
                <Button
                  kind="ghost"
                  size="sm"
                  disabled={busy || assistantBusy}
                  // Disabled, the hover text says why.
                  title={!assistant ? "Project closed" : undefined}
                  onClick={() => assistant?.generate("rest")}
                >
                  Generate full spec
                </Button>
              )}
            </div>
          )
        }
      >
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
        {!written && step === "requirements" && assistant?.status === "busy" && (
          <p role="status">Writing requirements…</p>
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
        {step === "intent" && lastApproved && (
          <ProposedChanges spec={spec} previous={lastApproved} />
        )}
        <StepContent
          spec={spec}
          step={step}
          openLink={openLink}
          tasks={planRun?.state === "ready" ? planRun.value.tasks : undefined}
        />
        {attachments}
      </SpecStage>
    </article>
  );
}

export function BuildAmendment({
  proposal,
  spec,
  previous,
  busy,
  decide,
}: {
  proposal: NonNullable<FactoryItem["amendment"]>;
  spec: Spec;
  previous: SpecTask["lastApproved"];
  busy: boolean;
  decide(choice: "approved" | "declined"): void;
}) {
  const stale = spec.revision !== proposal.revision;
  return (
    <section className="spec-amendment" aria-label="Build amendment">
      <h3>Change this build?</h3>
      {proposal.phase !== "pending" ? (
        <p>{proposal.phase === "holding" ? "Pausing the build…" : "Applying your decision…"}</p>
      ) : (
        <>
          <p>The build is paused. Declining keeps the original requirements.</p>
          {stale ? (
            <p>The draft changed. Ask the Work Owner to propose the latest wording.</p>
          ) : previous ? (
            <ProposedChanges spec={spec} previous={previous} expanded />
          ) : (
            <p>Loading changes…</p>
          )}
          <div>
            <Button size="sm" kind="secondary" disabled={busy} onClick={() => decide("declined")}>
              Decline and resume
            </Button>
            <Button
              size="sm"
              disabled={busy || stale || !previous}
              onClick={() => decide("approved")}
            >
              Approve and resume
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

/** Bound the review to the changed passage while preserving line order and repeated lines. */
function ProposedChanges({
  expanded = false,
  spec,
  previous,
}: {
  spec: Spec;
  expanded?: boolean;
  previous: NonNullable<SpecTask["lastApproved"]>;
}) {
  const edits = [
    ["intent.md", previous.intent, spec.intent],
    [
      "requirements.md",
      previous.requirements,
      spec.requirementsMarkdown ??
        spec.requirements.map((r) => r.id + " " + r.title + "\n" + r.text).join("\n"),
    ],
  ] as const;
  const changes = edits.filter(([, before, after]) => before !== after);
  if (!changes.length) return null;
  return (
    <details className="spec-comparison" open={expanded}>
      <summary>Changes since approval</summary>
      {changes.map(([name, before, after]) => {
        const a = before.split(/\r?\n/);
        const b = after.split(/\r?\n/);
        let start = 0;
        while (start < a.length && a[start] === b[start]) start++;
        let end = 0;
        while (
          end < Math.min(a.length, b.length) - start &&
          a[a.length - end - 1] === b[b.length - end - 1]
        )
          end++;
        const from = a.slice(start, a.length - end);
        const to = b.slice(start, b.length - end);
        return (
          <section key={name}>
            <h4>{name}</h4>
            {!from.length && !to.length ? (
              <p>Line endings changed.</p>
            ) : (
              <>
                {from.length > 0 && (
                  <>
                    <strong>Approved</strong>
                    <pre>{from.join("\n") || "(blank line)"}</pre>
                  </>
                )}
                {to.length > 0 && (
                  <>
                    <strong>Proposed</strong>
                    <pre>{to.join("\n") || "(blank line)"}</pre>
                  </>
                )}
              </>
            )}
          </section>
        );
      })}
    </details>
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
  if (step === "requirements" && spec.requirementsMarkdown)
    return markdown(spec.requirementsMarkdown);
  if (step === "design" && spec.designMarkdown) return markdown(spec.designMarkdown);
  if (step === "plan" && spec.planMarkdown) return markdown(spec.planMarkdown);
  switch (step) {
    case "intent":
      // The Work Owner writes the intent, and each requirement, in Markdown.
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
