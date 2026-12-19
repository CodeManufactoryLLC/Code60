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
import { chatDraftKey } from "./chat-draft.js";
import { ChatPage as Conversation } from "./chat-page.js";
import { chatEventKey, conversationTitle } from "./chats.js";
import { errorMessage } from "./error-message.js";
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
): Promise<void> {
  const loaded = loadedProjects(snapshot).find((entry) => entry.path === project)?.id;
  const projectId = loaded ?? (await api.openProject(project, snapshot.databaseEpoch));
  // A spec has one Work Owner: this opens the one it has, or starts it.
  await api.orchestrationChatAction({ type: "new", projectId, spec: { id: specId } });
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
        <h2 className="ask-drawer-title ask-drawer-heading">Work Owner</h2>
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
      {chat ? (
        <Conversation
          key={chatDraftKey(chat)}
          api={api}
          compact
          chat={{ ...chat, title: conversationTitle(chats, chat) }}
          events={state?.chatEventsByRun[chatEventKey(chat)] ?? []}
          database={snapshot?.database ?? null}
          runs={snapshot?.runs ?? []}
          reviews={snapshot?.reviews ?? []}
          providers={providers}
          onRevisionPreview={open}
          active={active}
          onCopied={() => notify("Copied.")}
        />
      ) : (
        <StartSpecChat start={() => startSpecChat(api, snapshot ?? {}, project, specId)} />
      )}
    </>
  );
}

/**
 * Offers to start the shown spec's Work Owner, the one place to work on the spec until it merges.
 */
function StartSpecChat({ start }: { start(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = () => {
    setBusy(true);
    setError("");
    void start()
      .catch((cause: unknown) => setError(errorMessage(cause, "Could not start the Work Owner.")))
      .finally(() => setBusy(false));
  };
  return (
    <div className="specs-chat-start">
      <p>
        This spec has no Work Owner yet. A Work Owner is the one chat that writes a spec with you,
        runs its build and answers for it until it merges.
      </p>
      {error && (
        <p className="specs-chat-error" role="alert">
          {error}
        </p>
      )}
      <Button type="button" size="sm" disabled={busy} onClick={run}>
        {busy ? "Starting" : "Start Work Owner"}
      </Button>
    </div>
  );
}
