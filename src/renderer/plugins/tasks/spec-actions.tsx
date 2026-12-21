import { useState } from "react";
import type {
  AllSpecs,
  AllSpecsRequest,
  ApproveSpec,
  Factory,
  PluginProjectRequest,
  ProjectTask,
  ProjectTaskBoard,
  QueueFactoryTask,
  ResumeFactoryTask,
} from "../../../bridge/index.js";
import type { PluginProject } from "../projects.js";
import { ProjectTaskDialog } from "./project-task-dialog.js";
import {
  emptyTaskDraft,
  type IssueRef,
  projectTags,
  type TaskAction,
  type TaskActionHandlers,
  type TaskDraft,
  taskActions,
  taskDraft,
} from "./project-tasks-model.js";
import type { ProjectTasksSession } from "./project-tasks-session.js";
import {
  FactoryQueueDialog,
  type QueueBuild,
  type QueueProvider,
  queueAsks,
  type ReadModels,
} from "./queue-dialog.js";

/** What a list of specs asks of Specs and the Factory. A test may leave a member out. */
export interface TaskSpecs {
  /**
   * Opens a spec dialog for the project named by stored ID. With `play`, the dialog
   * takes the spec's next step as it opens, as its own play button would.
   */
  open?(spec: { project: string; specId: string; play?: boolean }): void;
  /** Every project's specs, whose steps place a draft on the line. */
  summaries?(request: AllSpecsRequest): Promise<AllSpecs>;
  /** Approves a fully written spec, which makes it Ready. */
  approve?(request: ApproveSpec): Promise<unknown>;
  /** Continue: the Factory goes on with a spec in Needs attention from where it stopped. */
  resume?(request: ResumeFactoryTask): Promise<unknown>;
  /** Adds a Ready task to the end of the project's Factory queue. */
  queue?(request: QueueFactoryTask): Promise<ProjectTaskBoard>;
  factory?(request: PluginProjectRequest): Promise<Factory>;
  modelOptions?: ReadModels;
  providers?: readonly QueueProvider[];
}

/** The spec dialog's project and, when editing, its spec. */
interface Editor {
  initial: TaskDraft;
  identity: PluginProjectRequest;
  task?: ProjectTask;
}

/**
 * A spec's Actions menu and the New spec and Edit dialog, shared by the Projects list and the
 * Factory's Line. Every action changes the project it names through `session`; `show` points the
 * session at that project first, for a list of several projects' specs.
 */
export function useSpecActions({
  session,
  specs,
  show,
  onOpenExisting,
  projects,
}: {
  session: ProjectTasksSession;
  specs: TaskSpecs;
  show?(identity: PluginProjectRequest): void;
  /** Overrides the menu action only. Newly created specs still open for writing. */
  onOpenExisting?(projectId: string, specId: string): void;
  /** Projects New spec can choose from; with fewer than two the dialog does not ask. */
  projects?: readonly PluginProject[];
}) {
  const [editor, setEditor] = useState<Editor>();
  /** The spec Add to Factory queue is asking a provider for. */
  const [queueing, setQueueing] = useState<{
    identity: PluginProjectRequest;
    task: ProjectTask;
    approve?: (build: QueueBuild) => void;
  }>();
  const at = (identity: PluginProjectRequest) => {
    show?.(identity);
    return identity;
  };
  const openEditor = (identity: PluginProjectRequest, task?: ProjectTask) => {
    at(identity);
    session.error = "";
    setEditor(
      task ? { identity, task, initial: taskDraft(task) } : { identity, initial: emptyTaskDraft() },
    );
  };
  const openSpec =
    specs.open &&
    ((identity: PluginProjectRequest, task: ProjectTask) =>
      specs.open?.({ project: identity.projectId, specId: task.specId }));
  const queueTask = (identity: PluginProjectRequest, task: ProjectTask, build: QueueBuild = {}) =>
    session.act(
      at(identity),
      "Could not add the spec to the Factory queue.",
      () =>
        specs.queue?.({
          ...identity,
          taskId: task.id,
          revision: task.revision,
          ...build,
        }) ?? Promise.resolve(),
    );
  /** Add to Factory queue: at once, or after asking which provider builds it. */
  const queue = (
    identity: PluginProjectRequest,
    task: ProjectTask,
    approve?: (build: QueueBuild) => void,
  ) => {
    if (!queueAsks(specs.providers)) return approve ? approve({}) : void queueTask(identity, task);
    session.error = "";
    setQueueing({ identity: at(identity), task, ...(approve ? { approve } : {}) });
  };
  const handlers = (identity: PluginProjectRequest, close: () => void): TaskActionHandlers => ({
    close,
    edit: (task) => openEditor(identity, task),
    move: (task, to) => void session.move(at(identity), task, to),
    reorder: (task, index) => void session.reorder(at(identity), task, index),
    remove: (task) => void session.remove(at(identity), task),
    ...(onOpenExisting
      ? { spec: (task: ProjectTask) => onOpenExisting(identity.projectId, task.specId) }
      : openSpec
        ? { spec: (task: ProjectTask) => openSpec(identity, task) }
        : {}),
    ...(specs.queue ? { queue: (task: ProjectTask) => queue(identity, task) } : {}),
  });
  const save = ({ identity, task }: Editor, draft: TaskDraft) => {
    const before = new Set(session.tasks.map((entry) => entry.id));
    void session.save(identity, draft, task).then((saved) => {
      if (!saved) return;
      setEditor(undefined);
      if (task || !openSpec) return;
      const added = saved.tasks.filter((entry) => !before.has(entry.id));
      const created = saved.creation
        ? saved.tasks.find((entry) => entry.id === saved.creation?.taskId)
        : added.length === 1
          ? added[0]
          : undefined;
      void session.openCreated(identity, created ? () => openSpec(identity, created) : undefined);
    });
  };
  /** Make spec on a GitHub issue, then open the new spec, as New spec does. */
  const makeSpec = (
    identity: PluginProjectRequest,
    issue: IssueRef,
    body?: () => Promise<string>,
  ) =>
    void session.makeSpec(at(identity), issue, body).then((task) => {
      if (task) openSpec?.(identity, task);
    });
  const choose =
    editor && !editor.task && projects && projects.length > 1
      ? {
          project: {
            projects,
            value: editor.identity.projectId,
            onChoose: (projectId: string) => {
              const identity = at({ projectId, databaseEpoch: editor.identity.databaseEpoch });
              session.error = "";
              setEditor({ ...editor, identity });
            },
          },
        }
      : {};
  return {
    /** The grouped Actions menu of a spec of the project; `queue` is that project's queue. */
    actions: (
      identity: PluginProjectRequest,
      task: ProjectTask,
      queue: readonly ProjectTask[],
      close: () => void,
    ): TaskAction[][] => taskActions(task, session.busy, handlers(identity, close), queue),
    /** Add to Factory queue for a Ready spec of the project; absent where specs cannot be queued. */
    queue: specs.queue && queue,
    /** New spec in the project, or Edit of one of its specs. */
    openEditor,
    openSpec,
    makeSpec,
    /** Whether a dialog is open; it shows the session's error itself. */
    editing: !!editor || !!queueing,
    queueDialog: queueing && (
      <FactoryQueueDialog
        key={queueing.task.id}
        name={queueing.task.name}
        approve={!!queueing.approve}
        identity={queueing.identity}
        readFactory={specs.factory}
        modelOptions={specs.modelOptions}
        providers={specs.providers ?? []}
        busy={session.busy}
        error={session.error}
        onClose={() => {
          if (!session.busy) setQueueing(undefined);
        }}
        onQueue={(build) => {
          if (queueing.approve) {
            setQueueing(undefined);
            return queueing.approve(build);
          }
          void queueTask(queueing.identity, queueing.task, build).then((queued) => {
            if (queued) setQueueing(undefined);
          });
        }}
      />
    ),
    dialog: editor && (
      <ProjectTaskDialog
        editing={!!editor.task}
        initial={editor.initial}
        knownTags={projectTags(session.tasks)}
        busy={session.busy}
        error={session.error}
        {...choose}
        onClose={() => {
          if (session.busy) return;
          session.error = "";
          setEditor(undefined);
        }}
        onSave={(draft) => save(editor, draft)}
      />
    ),
  };
}
