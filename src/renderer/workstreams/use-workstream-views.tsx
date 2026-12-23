import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ApplicationClient,
  type DesktopRun,
  loadedProjects,
  type WorkstreamAnswer,
  type WorkstreamLimits,
  type WorkstreamQuestion,
  type WorkstreamSummary,
  type WorkstreamTask,
  type WorkstreamTaskChanges,
} from "../../bridge/index.js";
import type { AssistantManager } from "../chat-history-assistants.js";
import type { StripDocument } from "../chat-tab-strip.js";
import { conversationId } from "../chats.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import type { NavigationActions } from "../navigation-actions.js";
import type { ShownSnapshot } from "../shown-view.js";
import { CreateWorkstreamDialog } from "./create-workstream.js";
import { AssistantHeader } from "./workstream-assistant.js";
import { WorkstreamBrief } from "./workstream-brief.js";
import { WorkstreamConfirmations } from "./workstream-confirmations.js";
import { WorkstreamHeader } from "./workstream-header.js";
import { HomeRepository, WorkstreamHome } from "./workstream-home.js";
import {
  fileName,
  noWorkspaceTabs,
  provisionalTitle,
  updateWorkspaceTabs,
  type WorkspaceTabAction,
  type WorkspaceTabs,
  type WorkstreamItem,
  workstreamViews,
} from "./workstream-model.js";
import { PullPanel, TaskPanel, WorkspaceFileView } from "./workstream-panel.js";
import { WorkstreamQuestions } from "./workstream-questions.js";
import { WorkstreamTree } from "./workstream-tree.js";
import {
  usePullRefresh,
  useRepository,
  useVisits,
  useWorkstreams,
  workstreamsApi,
} from "./workstreams-api.js";

interface Context {
  api: ApplicationClient;
  snapshot: ShownSnapshot | undefined;
  runs: readonly DesktopRun[];
  workerId: string | undefined;
  navigation: NavigationActions;
  /** Goes up at every open of a conversation, wherever it starts; each one ends Home. */
  conversationOpens: number;
  /** The Chats page is on screen. */
  shown: boolean;
  /** Adds, edits, archives and restores assistants. */
  assistants: AssistantManager | undefined;
  onOpenProject(): void;
  notify(text: string, tone?: "error"): void;
}

/** The parts of the Chats page that belong to workstreams. */
export interface WorkstreamParts {
  tree(query: string): ReactNode;
  header: ReactNode;
  /** Where the shown chat puts its timers; undefined when no header is shown for it. */
  timerTarget: HTMLElement | null | undefined;
  questions: ReactNode;
  /** Workstream Home, shown in the chat's place; null while a chat is shown. */
  home: ReactNode;
  /** The task or pull request open beside the shown chat. */
  panel: ReactNode;
  /** The shown chat's workstream's Workspace files, open as tabs; absent under Home. */
  documents: WorkspaceDocuments | undefined;
  dialog: ReactNode;
}

/** Workspace files in the tab strip, beside the session's own documents. */
interface WorkspaceDocuments {
  tabs: readonly StripDocument[];
  /** The file that fills the work area in the chat's place, if one does. */
  active: number | null;
  act(action: Exclude<WorkspaceTabAction, { type: "open" }>): void;
  /** The active file's view. */
  view: ReactNode;
}

export function useWorkstreamViews({
  api: client,
  snapshot,
  runs,
  workerId,
  navigation,
  conversationOpens,
  shown,
  assistants,
  onOpenProject,
  notify,
}: Context): WorkstreamParts {
  const api = workstreamsApi(client);
  const epoch = snapshot?.databaseEpoch;
  const connected = !!snapshot?.database;
  const { workstreams, error, version, refresh } = useWorkstreams(
    api,
    connected ? epoch : undefined,
    snapshot?.pluginRevisions?.workstreams ?? 0,
    shown,
  );
  const chats = snapshot?.chats;
  const customAgents = snapshot?.customAgents;
  const views = useMemo(
    () => workstreams && workstreamViews(workstreams, chats ?? [], runs, customAgents),
    [workstreams, chats, runs, customAgents],
  );
  // The limits the open Create dialog starts with.
  const [creating, setCreating] = useState<WorkstreamLimits>();
  const [item, setItem] = useState<WorkstreamItem>();
  const [timerTarget, setTimerTarget] = useState<HTMLElement | null>(null);
  // An answer Code60 recorded but could not deliver; its card is gone, so it is offered here.
  const [unsent, setUnsent] = useState<{ id: string; message: string; error: string }>();
  const shownId = workerId ?? (snapshot && conversationId(snapshot.chat));
  const shownAssistant = workerId ? undefined : snapshot?.chat.customAgentId;
  // The workstream whose Home takes the chat's place, with the conversation it was opened over
  // and the count of opens then. Any open of a conversation since ends it, also of that same
  // one, and so does another conversation being shown; it is then forgotten, so it never comes
  // back by itself.
  const [home, setHome] = useState<{ id: string; over: string; opens: number }>();
  const over = JSON.stringify([shownAssistant, shownId]);
  const homeStands = home?.over === over && home.opens === conversationOpens;
  if (home && !homeStands) setHome(undefined);
  const homeView = homeStands
    ? views?.find(({ summary }) => summary.id === home.id && !summary.archived)
    : undefined;
  // The workstream of the conversation on show, whatever Home stands over it.
  const chatView = views?.find(
    ({ agents, assistants }) =>
      (!shownAssistant && agents.some((agent) => agent.id === shownId)) ||
      assistants.some(({ agent }) => agent.id === shownAssistant),
  );
  const view = homeView ?? chatView;
  // Each workstream's open Workspace files, kept while the window is.
  const [files, setFiles] = useState<Record<string, WorkspaceTabs>>({});
  const fileAction = (id: string, action: WorkspaceTabAction) =>
    setFiles((all) => {
      const before = all[id] ?? noWorkspaceTabs;
      const after = updateWorkspaceTabs(before, action);
      return after === before ? all : { ...all, [id]: after };
    });
  const assistant = homeView
    ? undefined
    : view?.assistants.find(({ agent }) => agent.id === shownAssistant)?.agent;
  const ownerShown =
    !homeView && !workerId && !assistant && snapshot?.chat.workstream?.id === view?.summary.id;
  const headed = !!assistant || !!(view && ownerShown && !view.summary.archived);
  const openItem = item && view?.summary.id === item.workstreamId ? item : undefined;

  /** The folder's runtime, loaded first when no window has it open. */
  const projectOf = async (summary: Pick<WorkstreamSummary, "projectId">) => {
    const known = snapshot?.knownProjects?.find(
      (entry) => entry.id === summary.projectId || entry.instanceId === summary.projectId,
    );
    const loaded = known && loadedProjects(snapshot ?? {}).find(({ path }) => path === known.path);
    if (loaded) return loaded.id;
    if (!known) throw new Error("This workstream's project is not known here.");
    return client.openProject(known.path, epoch);
  };
  /** The workstream's Work Owner with its history loaded, started when it has none. */
  const ensureOwner = async (summary: Pick<WorkstreamSummary, "id" | "projectId">) => {
    const projectId = await projectOf(summary);
    const opened = await client.orchestrationChatAction({
      type: "new",
      projectId,
      workstream: { id: summary.id },
    });
    if (opened?.type !== "chat-opened" || !opened.id)
      throw new Error("Could not open this workstream's Work Owner.");
    await client.orchestrationChatAction({ type: "open", projectId, id: opened.id });
    return { projectId, id: opened.id };
  };
  const show = async (summary: Pick<WorkstreamSummary, "id" | "projectId">) => {
    const owner = views?.find((entry) => entry.summary.id === summary.id)?.owner;
    const id = owner && !owner.archived ? conversationId(owner) : undefined;
    if (id && (await navigation.open({ kind: "conversation", id }))) return;
    const { projectId } = await ensureOwner(summary);
    await navigation.chatAction({ type: "new", projectId, workstream: { id: summary.id } });
  };
  const attempt = (operation: () => Promise<unknown>) =>
    void operation().catch((cause) => notify(errorMessage(cause), "error"));
  const identity = (summary: WorkstreamSummary) => {
    if (epoch === undefined) throw new Error("Connect to a database first.");
    return { projectId: summary.projectId, databaseEpoch: epoch, id: summary.id };
  };
  const find = (id: string) => workstreams?.find((entry) => entry.id === id);

  const deliver = async (id: string, message: string) => {
    const summary = find(id);
    if (!summary) return;
    try {
      const owner = await ensureOwner(summary);
      await client.orchestrationChatAction({ type: "send", id: owner.id, text: message });
      setUnsent(undefined);
    } catch (cause) {
      setUnsent({ id, message, error: errorMessage(cause) });
    }
  };

  const summary = view?.summary;
  const present =
    shown && summary && !summary.archived && epoch !== undefined
      ? { projectId: summary.projectId, databaseEpoch: epoch, id: summary.id }
      : undefined;
  usePullRefresh(api, present);
  useVisits(api, present);
  // A pull request names the repository; without one, GitHub is asked once Home is shown.
  const named = summary?.pullRequests[0]?.repository;
  const storedProject = snapshot?.knownProjects?.find(
    (entry) => entry.id === summary?.projectId || entry.instanceId === summary?.projectId,
  )?.id;
  const repository = useRepository(
    client,
    homeView && !named && shown && storedProject && epoch !== undefined
      ? { projectId: storedProject, databaseEpoch: epoch }
      : undefined,
  );
  // A brief the person closed stays closed; a newer one opens.
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const briefKey = `${summary?.id}:${summary?.brief?.at}`;
  const readFile = useCallback(
    (path: string) => {
      if (!summary || epoch === undefined)
        return Promise.reject(new Error("Connect to a database first."));
      return api.readFile({
        projectId: summary.projectId,
        databaseEpoch: epoch,
        id: summary.id,
        path,
      });
    },
    [api, summary, epoch],
  );
  const openLink = useCallback((link: { url: string }) => client.openWebLink(link), [client]);
  // Another conversation has no use for what was open beside this one.
  const workstreamId = summary?.id;
  useEffect(() => {
    setItem((now) => (now && workstreamId && now.workstreamId !== workstreamId ? undefined : now));
  }, [workstreamId]);

  const open = (next: WorkstreamItem) => {
    const target = find(next.workstreamId);
    if (next.kind === "file") {
      // A file opens as a tab over its workstream's chat, so Home gives way to that chat.
      fileAction(next.workstreamId, { type: "open", path: next.path });
      if (chatView?.summary.id === next.workstreamId) setHome(undefined);
      else if (target) attempt(() => show(target));
      return;
    }
    setItem(next);
    if (target && next.workstreamId !== workstreamId) attempt(() => show(target));
  };
  const openAgent = (id: string) => {
    void navigation.open({ kind: "conversation", id });
  };

  const taskId = openItem?.kind === "task" ? openItem.taskId : undefined;
  const task = summary?.tasks.find((entry) => entry.task.id === taskId);
  const saveTask = async (changes: WorkstreamTaskChanges, base: WorkstreamTask | undefined) => {
    if (!summary) throw new Error("This workstream is not available.");
    const saved = await api.saveTask({
      ...identity(summary),
      ...(base ? { taskId: base.task.id, expected: base.digest } : {}),
      changes,
    });
    await refresh();
    // Still on the same task or its form; the person may have opened something else meanwhile.
    setItem((now) =>
      now?.kind === "new-task"
        ? { kind: "task", workstreamId: summary.id, taskId: saved.task.id }
        : now,
    );
    return saved;
  };
  const close = () => setItem(undefined);
  const drafts = useRef(new Map<string, unknown>());
  const panelKey = summary && openItem ? `${summary.id}:${openItem.kind}:${taskId ?? ""}` : "";
  // The Workspace files of the chat on show; under Home there is no tab strip to list them.
  const chatSummary = homeView ? undefined : chatView?.summary;
  const openFiles = (chatSummary && files[chatSummary.id]) || noWorkspaceTabs;
  const activeFile = openFiles.entries.find((tab) => tab.id === openFiles.active);
  const fileKey = chatSummary && activeFile ? `${chatSummary.id}:file:${activeFile.path}` : "";
  const keep = (key: string) => ({
    get: () => drafts.current.get(key),
    set: (value: unknown) => {
      if (value === undefined) drafts.current.delete(key);
      else drafts.current.set(key, value);
    },
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `keep` reads only the drafts ref.
  const kept = useMemo(() => keep(panelKey), [panelKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `keep` reads only the drafts ref.
  const keptFile = useMemo(() => keep(fileKey), [fileKey]);
  const fileEntries = openFiles.entries;
  const fileTabs = useMemo(
    () =>
      fileEntries.map(({ id, path }) => ({
        id,
        label: fileName(path),
        title: path,
        icon: "document" as const,
      })),
    [fileEntries],
  );
  const documents: WorkspaceDocuments | undefined = chatSummary && {
    tabs: fileTabs,
    active: activeFile?.id ?? null,
    act: (action) => fileAction(chatSummary.id, action),
    view: activeFile ? (
      <WorkspaceFileView
        key={fileKey}
        kept={keptFile}
        path={activeFile.path}
        version={version}
        readFile={(path) => {
          if (epoch === undefined) return Promise.reject(new Error("Connect to a database first."));
          return api.readFile({
            projectId: chatSummary.projectId,
            databaseEpoch: epoch,
            id: chatSummary.id,
            path,
          });
        }}
        openLink={openLink}
        onSave={(path, text, expected) =>
          api.writeFile({ ...identity(chatSummary), path, text, expected })
        }
      />
    ) : null,
  };

  let panel: ReactNode = null;
  if (openItem?.kind === "pull") {
    const pull = summary?.pullRequests.find(({ number }) => number === openItem.number);
    if (pull) panel = <PullPanel pull={pull} openLink={openLink} onClose={close} />;
  } else if (summary && (openItem?.kind === "new-task" || task))
    panel = (
      <TaskPanel
        key={panelKey}
        kept={kept}
        saved={task}
        agents={view?.agents ?? []}
        onSave={saveTask}
        onAgent={openAgent}
        onFile={(path) => open({ kind: "file", workstreamId: summary.id, path })}
        onPull={(number) => open({ kind: "pull", workstreamId: summary.id, number })}
        onClose={close}
      />
    );

  const questions: ReactNode =
    summary &&
    (ownerShown || homeView) &&
    (summary.questions.length > 0 ||
      summary.confirmations.length > 0 ||
      unsent?.id === summary.id) ? (
      <>
        {unsent?.id === summary.id && (
          <ErrorNotice
            title="Your answer is saved but did not reach the Work Owner."
            message={unsent.error}
            action={{
              label: "Send Again",
              onClick: () => void deliver(unsent.id, unsent.message),
            }}
          />
        )}
        <WorkstreamConfirmations
          confirmations={summary.confirmations}
          openLink={openLink}
          onConfirm={async (action, confirmed) => {
            const { message } = await api.confirm({
              ...identity(summary),
              actionId: action.id,
              confirmed,
            });
            await deliver(summary.id, message);
            await refresh();
          }}
        />
        <WorkstreamQuestions
          questions={summary.questions}
          readFile={readFile}
          openLink={openLink}
          onOpenFile={(path) => open({ kind: "file", workstreamId: summary.id, path })}
          onAnswer={async (
            question: WorkstreamQuestion,
            answer: WorkstreamAnswer,
            note: string,
          ) => {
            const { message } = await api.answer({
              ...identity(summary),
              questionId: question.id,
              answer,
              ...(note ? { note } : {}),
            });
            await deliver(summary.id, message);
            await refresh();
          }}
        />
      </>
    ) : null;
  // A project that is not loaded is loaded when its Work Owner starts.
  const projects = (snapshot?.knownProjects ?? []).filter((project) => !project.unsaved);
  return {
    tree: (query) =>
      connected ? (
        <WorkstreamTree
          views={views}
          error={error}
          version={version}
          query={query}
          selected={
            (chatSummary && activeFile
              ? { kind: "file", workstreamId: chatSummary.id, path: activeFile.path }
              : undefined) ??
            openItem ??
            (summary && assistant
              ? { kind: "assistant", workstreamId: summary.id, assistantId: assistant.id }
              : summary && shownId
                ? ownerShown || homeView
                  ? { kind: "workstream", workstreamId: summary.id }
                  : { kind: "agent", workstreamId: summary.id, runId: shownId }
                : undefined)
          }
          disabled={navigation.pending}
          files={(id, path) => {
            const target = find(id);
            return target
              ? api.files({ ...identity(target), path })
              : Promise.reject(new Error("This workstream is not available."));
          }}
          onCreate={() => {
            if (epoch !== undefined) attempt(async () => setCreating(await api.defaults(epoch)));
          }}
          onOpen={(id) => {
            setItem(undefined);
            setHome({ id, over, opens: conversationOpens });
          }}
          onReopen={(id) => {
            const target = find(id);
            if (!target) return;
            attempt(async () => {
              await api.archive({ ...identity(target), archived: false });
              await refresh();
              await show(target);
            });
          }}
          onAgent={openAgent}
          onAssistant={(id) => void navigation.open({ kind: "custom-agent", id })}
          onNewAssistant={(id) =>
            assistants?.createIn(id, (agent) => {
              void navigation.open({ kind: "custom-agent", id: agent.id });
            })
          }
          onRestoreAssistant={(id) => {
            const agent = customAgents?.find((entry) => entry.id === id);
            if (agent) assistants?.run("Restore", agent);
          }}
          onItem={open}
        />
      ) : null,
    timerTarget: headed ? timerTarget : undefined,
    header: assistant ? (
      <AssistantHeader
        timers={setTimerTarget}
        key={assistant.id}
        id={assistant.id}
        name={assistant.name}
        onAction={(action) => assistants?.run(action, assistant)}
      />
    ) : summary && (ownerShown || homeView) && !summary.archived ? (
      <>
        <WorkstreamHeader
          key={summary.id}
          timers={setTimerTarget}
          briefing={!!summary.briefing}
          onCatchUp={() =>
            attempt(async () => {
              await api.brief(identity(summary));
              await refresh();
            })
          }
          ownerKey={`workstream-${summary.id}`}
          title={summary.title}
          limits={summary.limits}
          onLimits={async (limits, asDefault) => {
            await api.setLimits({ ...identity(summary), limits, asDefault });
            await refresh();
          }}
          onRename={async (title) => {
            await api.rename({ ...identity(summary), title });
            await refresh();
          }}
          onArchive={async () => {
            await api.archive({ ...identity(summary), archived: true });
            setItem(undefined);
            await refresh();
          }}
        />
        {homeView && <HomeRepository repository={named ?? repository} />}
        <WorkstreamBrief
          brief={summary.brief}
          briefing={summary.briefing}
          open={!closed.has(briefKey)}
          onToggle={(open) =>
            setClosed((now) => {
              const next = new Set(now);
              if (open) next.delete(briefKey);
              else next.add(briefKey);
              return next;
            })
          }
          openLink={openLink}
        />
      </>
    ) : null,
    questions,
    home: homeView ? (
      <WorkstreamHome
        key={homeView.summary.id}
        view={homeView}
        questions={questions}
        onOwner={() => attempt(() => show(homeView.summary))}
        onAgent={openAgent}
        onAssistant={(id) => void navigation.open({ kind: "custom-agent", id })}
        onItem={open}
      />
    ) : null,
    panel,
    documents,
    dialog: creating ? (
      <CreateWorkstreamDialog
        projects={projects}
        initialProject={projects.find((project) => project.instanceId === snapshot?.projectId)?.id}
        defaults={creating}
        onCreate={async (id, projectId, request, limits) => {
          if (epoch === undefined) throw new Error("Connect to a database first.");
          await api.create({
            projectId,
            databaseEpoch: epoch,
            id,
            title: provisionalTitle(request),
            request,
            limits,
          });
          const owner = await ensureOwner({ id, projectId });
          await client.orchestrationChatAction({ type: "send", id: owner.id, text: request });
          await refresh();
          await navigation.chatAction({
            type: "new",
            projectId: owner.projectId,
            workstream: { id },
          });
        }}
        onOpenProject={onOpenProject}
        onClose={() => setCreating(undefined)}
      />
    ) : null,
  };
}
