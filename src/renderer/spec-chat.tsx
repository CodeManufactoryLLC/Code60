import { useEffect, useRef, useState } from "react";
import type { OrchestrationChat, OrchestrationChatAction, Snapshot } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { AskAssistant } from "./ask-assistant.js";
import type { AskStore } from "./ask-store.js";
import { Button as AppButton } from "./carbon/button.js";
import { chatDraftKey } from "./chat-draft.js";
import { ChatPage } from "./chat-page.js";
import { chatEventKey, conversationTitle, isSelectedConversation } from "./chats.js";
import { ContentHeaderSlot } from "./content-page-header.js";
import type { SpecChat } from "./plugins/index.js";
import type { ShownSnapshot } from "./shown-view.js";

export type SpecChatContext = Pick<
  AppPagesProps,
  "api" | "state" | "project" | "navigation" | "splash" | "notify"
> & {
  openReview(id: string): void;
  onOpenFullChat(): void;
  /** The Ask drawer, where the spec assistant shows. */
  ask?: Pick<AskStore, "showAssistant"> | undefined;
};

/** The spec assistant's name in the Ask drawer. */
const SPEC_ASSISTANT = "Spec assistant";

/** A spec chat of the open project `projectId`, unarchived. */
const isSpecChat = (chat: OrchestrationChat | undefined, projectId: string) =>
  !!chat?.spec && chat.kind !== "relay" && !chat.archived && chat.projectId === projectId;

/**
 * The project's chat for a spec: the current chat when it is that spec's, otherwise the first
 * listed. For `specId` undefined, a chat started from New spec that has not created its spec yet.
 */
export function specChatFor(
  snapshot: Pick<ShownSnapshot, "chat" | "chats"> | undefined,
  projectId: string,
  specId: string | undefined,
): OrchestrationChat | undefined {
  const matches = (chat: OrchestrationChat | undefined) =>
    isSpecChat(chat, projectId) && chat?.spec?.id === specId;
  if (matches(snapshot?.chat)) return snapshot?.chat;
  return snapshot?.chats.find(matches);
}

/** The current chat's spec when it is a spec chat of the project: its id, or "new" before it has one. */
export function currentSpecChat(
  snapshot: Pick<ShownSnapshot, "chat"> | undefined,
  projectId: string,
): string | null {
  const chat = snapshot?.chat;
  if (!isSpecChat(chat, projectId)) return null;
  return chat?.spec?.id ?? "new";
}

/**
 * A spec chat takes a request while it is current and no turn is in progress, by the composer's
 * own rule (`ready` in chat-page.tsx): a chat whose session ended, for example when the backend
 * restarted, starts a new one when it is sent a message.
 */
export function specChatReady(
  chat: OrchestrationChat | undefined,
  snapshot: Pick<ShownSnapshot, "chat"> | undefined,
): boolean {
  const run = chat?.run;
  return (
    !!run &&
    isSelectedConversation(chat, snapshot?.chat) &&
    (!!chat.restored || !["queued", "running", "waiting"].includes(run.status)) &&
    chat.checkpoint?.phase !== "undoing" &&
    !run.stopping &&
    !run.modeChanging
  );
}

/** The `new` request that starts a spec chat in the project, for a spec or for a new one. */
export const newSpecChat = (
  projectId: string,
  specId: string | undefined,
): OrchestrationChatAction => ({ type: "new", projectId, spec: specId ? { id: specId } : {} });

/** What the Specs page asks of the application's chats (see `SpecChat`). */
export function specChat(context: SpecChatContext, active: boolean): SpecChat {
  const { api, navigation } = context;
  const snapshot = context.state?.snapshot;
  return {
    current: (projectId) => currentSpecChat(snapshot, projectId),
    bar: (projectId, specId) => (
      <SpecAssistant
        key={`${projectId}:${specId ?? "new"}`}
        context={context}
        projectId={projectId}
        specId={specId}
        active={active}
      />
    ),
    status: (projectId, specId) => {
      const chat = specChatFor(snapshot, projectId, specId);
      return !chat ? "none" : specChatReady(chat, snapshot) ? "ready" : "busy";
    },
    async start(projectId, specId) {
      // A New spec chat that has not written yet is reused, so New spec never piles them up.
      if (
        !specChatFor(snapshot, projectId, specId) &&
        !(await navigation.chatAction(newSpecChat(projectId, specId), { stayOnPage: true }))
      )
        throw new Error("Code60 could not start the chat.");
      context.ask?.showAssistant();
    },
    async send(projectId, specId, text) {
      const chat = specChatFor(snapshot, projectId, specId);
      if (!chat?.run || !specChatReady(chat, snapshot))
        throw new Error("The spec chat is busy. Try again when it has finished.");
      await api.orchestrationChatAction({ type: "send", id: chat.run.id, text });
      // The reply shows in the drawer, as it did beside the spec.
      context.ask?.showAssistant();
    },
  };
}

/**
 * The open spec's assistant: its chat follows the spec while the Specs page shows, so the page's
 * step requests reach it, and the chat itself shows in the Ask drawer.
 */
function SpecAssistant({
  context,
  projectId,
  specId,
  active,
}: {
  context: SpecChatContext;
  projectId: string;
  specId: string | undefined;
  active: boolean;
}) {
  const { state, navigation } = context;
  const snapshot = state?.snapshot;
  const chat = specChatFor(snapshot, projectId, specId);
  const selected = !!chat && isSelectedConversation(chat, snapshot?.chat);
  const [failed, setFailed] = useState(false);
  const asked = useRef<string | null>(null);
  const chatId = chat?.run?.id;

  // Opening a spec opens its chat, in its project. Each chat is asked for once, so a refusal
  // does not loop; the navigation shows why it failed.
  useEffect(() => {
    if (!active || selected || !chatId || asked.current === chatId) return;
    asked.current = chatId;
    void navigation
      .chatAction({ type: "show", id: chatId }, { stayOnPage: true })
      .then((opened) => setFailed(!opened));
  }, [active, selected, chatId, navigation]);

  return (
    <AskAssistant label={SPEC_ASSISTANT} active={active}>
      <SpecChatBar
        context={context}
        projectId={projectId}
        specId={specId}
        active={active}
        failed={failed}
      />
    </AskAssistant>
  );
}

/** The spec assistant in the Ask drawer: the spec's chat, or a way to start one. */
function SpecChatBar({
  context,
  projectId,
  specId,
  active,
  failed,
}: {
  context: SpecChatContext;
  projectId: string;
  specId: string | undefined;
  active: boolean;
  failed: boolean;
}) {
  const { api, state, project, navigation, splash, notify } = context;
  const snapshot = state?.snapshot;
  const chat = specChatFor(snapshot, projectId, specId);
  const selected = !!chat && isSelectedConversation(chat, snapshot?.chat);

  if (!snapshot) return null;
  if (!chat)
    return (
      <section className="specs-chat-start">
        <p>
          {specId
            ? "This spec has no assistant chat yet. Start one to write and change its steps."
            : "Start a spec chat, then tell it what you want to build."}
        </p>
        <AppButton
          variant="primary"
          disabled={navigation.pending}
          onClick={() =>
            void navigation.chatAction(newSpecChat(projectId, specId), { stayOnPage: true })
          }
        >
          Start spec chat
        </AppButton>
      </section>
    );
  if (!selected)
    return (
      <section className="specs-chat-start">
        <p>{failed ? "Could not open the spec's chat." : "Opening the spec's chat…"}</p>
      </section>
    );
  const selectionPending = navigation.projectPending || navigation.conversationPending;
  return (
    <>
      <ContentHeaderSlot />
      <ChatPage
        key={`spec:${chatDraftKey(chat)}`}
        api={api}
        chat={{ ...chat, title: conversationTitle(snapshot.chats, chat) }}
        hidden={false}
        selectionPending={selectionPending}
        compact
        events={state?.chatEventsByRun[chatEventKey(chat)] ?? []}
        request={chat.projectId === snapshot.projectId ? project.chatRequest : undefined}
        database={project.scope.database}
        commands={snapshot.commands ?? []}
        runs={snapshot.runs}
        reviews={snapshot.reviews ?? []}
        onReview={(reviewId) => {
          context.openReview(reviewId);
          context.onOpenFullChat();
        }}
        active={active && !splash && !selectionPending}
        onCopied={() => notify("Copied.")}
      />
    </>
  );
}
