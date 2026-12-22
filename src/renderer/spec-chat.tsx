import { Maximize } from "@carbon/icons-react";
import { Button } from "@carbon/react";
import { useEffect, useMemo, useState } from "react";
import {
  type ApplicationClient,
  type ChatPage,
  type KnownProject,
  loadedProjects,
  type OrchestrationChat,
} from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import {
  askHistoryRequest,
  askRelayChat,
  askSpecChat,
  connectedProviders,
} from "./ask-drawer-model.js";
import { type AskStore, useAskPage } from "./ask-store.js";
import { specDraftKey } from "./chat-draft.js";
import { ChatPage as Conversation } from "./chat-page.js";
import { chatEventKey, conversationTitle } from "./chats.js";
import type { SpecChat } from "./plugins/index.js";
import type { ShownSnapshot } from "./shown-view.js";

export type SpecChatContext = Pick<AppPagesProps, "api" | "state" | "notify"> & {
  openConversation: ((id: string) => void) | undefined;
  ask?: Pick<AskStore, "setOpen"> | undefined;
};

/** The page a message about spec `specId` in `project` carries; no id before it is created. */
export const specPage = (project: string, specId: string | undefined): ChatPage => ({
  kind: "spec",
  project,
  ...(specId ? { specId } : {}),
});

/** The Ask drawer's label for a spec, or for a new one not created yet. */
export const specPageLabel = (title: string | undefined): string =>
  title ? `Spec: ${title}` : "New spec";

/**
 * Relay takes a request whenever it is connected: a message sent while it works waits in its
 * queue and goes next, so the Specs page never has to wait for another assistant.
 */
export function relayStatus(
  relay: Pick<OrchestrationChat, "run"> | undefined,
): "none" | "ready" | "busy" {
  if (!relay?.run) return "none";
  return relay.run.stopping || relay.run.modeChanging ? "busy" : "ready";
}

/**
 * Whether a spec's Work Owner can take a request now: none while it has no live session or was
 * closed when its spec merged, busy while it changes. A message sent while it works waits in its
 * queue.
 */
export const specChatStatus = (chat: OrchestrationChat | undefined): "none" | "ready" | "busy" =>
  chat && !chat.archived ? relayStatus(chat) : "none";

/**
 * Starts the Work Owner of spec `specId` in the project at folder `project`, or opens the one it
 * has. A Work Owner lives in its project's runtime, so a project that is not loaded is opened
 * first: no project is active, and a spec may be open on its page while its project is closed.
 */
export async function startSpecChat(
  api: Pick<ApplicationClient, "openProject" | "orchestrationChatAction">,
  snapshot: { knownProjects?: KnownProject[] | undefined; databaseEpoch?: number | undefined },
  project: string,
  specId: string,
): Promise<string> {
  const loaded = loadedProjects(snapshot).find((entry) => entry.path === project)?.id;
  const projectId = loaded ?? (await api.openProject(project, snapshot.databaseEpoch));
  // A spec has one Work Owner: this opens the one it has, or starts it.
  const opened = await api.orchestrationChatAction({
    type: "new",
    projectId,
    spec: { id: specId },
  });
  if (opened?.type !== "chat-opened" || opened.projectId !== projectId || !opened.id)
    throw new Error("Could not open the Work Owner for this spec.");
  return opened.id;
}

/**
 * Route saved specs to their embedded Work Owner. Relay handles unsaved specs in Ask.
 */
export function specChat(context: SpecChatContext, active: boolean): SpecChat {
  const snapshot: Pick<ShownSnapshot, "chats" | "knownProjects" | "databaseEpoch"> | undefined =
    context.state?.snapshot;
  const chats = snapshot?.chats ?? [];
  const relay = askRelayChat(chats);
  const own = (specId: string | undefined) => (specId ? askSpecChat(chats, specId) : undefined);
  return {
    bar: (project, specId, view) => (
      <SpecConversation
        key={`${project}:${specId ?? "new"}`}
        context={context}
        project={project}
        specId={specId}
        title={view.title}
        active={active}
      />
    ),
    status: (_project, specId) => (specId ? specChatStatus(own(specId)) : relayStatus(relay)),
    async start(project, specId) {
      if (specId && specChatStatus(own(specId)) === "none")
        await startSpecChat(context.api, snapshot ?? {}, project, specId);
      if (!specId) context.ask?.setOpen(true);
    },
    async notifyFile(project, specId, text) {
      const chat = own(specId);
      const status = specChatStatus(chat);
      const id =
        status === "none"
          ? await startSpecChat(context.api, snapshot ?? {}, project, specId)
          : chat?.run?.id;
      if (!id || status === "busy") throw new Error("The file’s Work Owner is not ready.");
      await context.api.orchestrationChatAction({ type: "send", id, text });
    },
    async send(project, specId, text) {
      if (specId) {
        const chat = own(specId);
        if (!chat?.run || specChatStatus(chat) !== "ready")
          throw new Error("The spec's Work Owner is not ready.");
        await context.api.orchestrationChatAction({ type: "send", id: chat.run.id, text });
      } else {
        if (!relay?.run || relayStatus(relay) !== "ready") throw new Error("Relay is not ready.");
        await context.api.orchestrationChatAction({
          type: "send",
          id: relay.run.id,
          text,
          page: specPage(project, specId),
        });
      }
      if (!specId) context.ask?.setOpen(true);
    },
  };
}

/** Offers the open spec to Relay and embeds the spec's Work Owner. */
function SpecConversation({
  context,
  project,
  specId,
  title,
  active,
}: {
  context: SpecChatContext;
  project: string;
  specId: string | undefined;
  title: string | undefined;
  active: boolean;
}) {
  useAskPage({ label: specPageLabel(title), page: specPage(project, specId) }, active);
  const { api, state, openConversation, notify } = context;
  const snapshot = state?.snapshot;
  const chats = snapshot?.chats ?? [];
  const chat = specId ? askSpecChat(chats, specId) : undefined;
  const [timerTarget, setTimerTarget] = useState<HTMLSpanElement | null>(null);
  const providers = useMemo(() => connectedProviders(snapshot?.agentSetup), [snapshot?.agentSetup]);
  const history = active ? askHistoryRequest(chat) : undefined;
  const projectId = history?.projectId;
  const id = history?.id;
  useEffect(() => {
    if (projectId && id)
      void api.orchestrationChatAction({ type: "open", projectId, id }).catch(() => undefined);
  }, [api, projectId, id]);
  if (!specId) return null;
  const runId = chat?.run?.id;
  const open = () => {
    if (runId) openConversation?.(runId);
  };
  return (
    <>
      <div className="ask-drawer-header">
        <div className="ask-drawer-title">
          <h2 className="ask-drawer-heading">Work Owner</h2>
          <span ref={setTimerTarget} />
        </div>
        {runId && !chat?.archived && openConversation && (
          <Button
            type="button"
            kind="ghost"
            size="sm"
            hasIconOnly
            iconDescription="Open in Chats"
            tooltipPosition="bottom"
            renderIcon={Maximize}
            onClick={open}
          />
        )}
      </div>
      <Conversation
        api={api}
        compact
        timerTarget={timerTarget}
        chat={chat && { ...chat, title: conversationTitle(chats, chat) }}
        startOnSend={
          !chat
            ? {
                draftKey: specDraftKey(specId),
                open: () => startSpecChat(api, snapshot ?? {}, project, specId),
              }
            : undefined
        }
        events={chat ? (state?.chatEventsByRun[chatEventKey(chat)] ?? []) : []}
        database={snapshot?.database ?? null}
        runs={snapshot?.runs ?? []}
        reviews={snapshot?.reviews ?? []}
        providers={providers}
        onRevisionPreview={open}
        active={active}
        onCopied={() => notify("Copied.")}
      />
    </>
  );
}
