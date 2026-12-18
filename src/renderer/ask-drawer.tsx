import { Close, Maximize } from "@carbon/icons-react";
import { Button, Dropdown } from "@carbon/react";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type ApplicationClient, loadedProjects, type OrchestrationChat } from "../bridge/index.js";
import {
  ASK_DRAWER_ID,
  type AskShown,
  animationFrames,
  askChoices,
  askFocusLifecycle,
  askShown,
  closesOnEscape,
  connectedProviders,
} from "./ask-drawer-model.js";
import type { AskState } from "./ask-store.js";
import { chatDraftKey } from "./chat-draft.js";
import { ChatPage } from "./chat-page.js";
import { chatEventKey, conversationId, conversationTitle } from "./chats.js";
import { errorMessage } from "./error-message.js";
import type { ShownState } from "./shown-view.js";

export interface AskDrawerProps {
  api: ApplicationClient;
  state: ShownState | undefined;
  ask: Pick<AskState, "page" | "chat">;
  onClose(): void;
  /** Shows the drawer's chat on the Chats page instead: Relay, or a spec's chat by its ID. */
  onOpenInChats(chatId?: string): void;
  /** Shows another chat in the drawer, by the ID its menu lists. */
  onChoose?(chatId: string): void;
  onCopied(): void;
}

/** Escape closes the drawer, unless a menu, list or dialog inside it takes it first. */
export function askDrawerKeyDown(
  event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "isComposing" | "preventDefault"> & {
    target: EventTarget | null;
  },
  onClose: () => void,
): void {
  if (
    !event.target ||
    !closesOnEscape({
      key: event.key,
      defaultPrevented: event.defaultPrevented,
      isComposing: event.isComposing,
      target: event.target as unknown as Element,
    })
  )
    return;
  event.preventDefault();
  onClose();
}

/** Open in Chats: closes the drawer and shows its chat, Relay or a spec's, on the Chats page. */
export const openInChats =
  (
    close: () => void,
    openChat: (chatId?: string) => Promise<void>,
    notify: (text: string, tone: "error") => void,
  ) =>
  (chatId?: string): void => {
    close();
    void openChat(chatId).catch((cause: unknown) =>
      notify(
        errorMessage(cause, chatId ? "Could not open the chat." : "Could not open Relay."),
        "error",
      ),
    );
  };

/** The drawer's keydown handler: Escape runs `onClose`. */
export const closesDrawer =
  (onClose: () => void) =>
  (event: Parameters<typeof askDrawerKeyDown>[0]): void =>
    askDrawerKeyDown(event, onClose);

/**
 * While the drawer shows: Escape closes it, and focus moves in and back out (`askFocusLifecycle`).
 * The drawer listens on its own element rather than through React, so a page's assistant
 * rendered into it through a portal closes it too.
 */
export function drawerLifecycle(
  element: HTMLElement,
  onClose: () => void,
  page: Pick<Document, "activeElement" | "body"> = document,
  frames = animationFrames,
): () => void {
  const keydown = closesDrawer(onClose);
  element.addEventListener("keydown", keydown);
  const restore = askFocusLifecycle(element, page, frames);
  return () => {
    element.removeEventListener("keydown", keydown);
    restore();
  };
}

/** The drawer's frame: a header with its actions, then one conversation filling the rest. */
function AskDrawerFrame({
  title,
  onClose,
  onOpenInChats,
  children,
}: {
  title: ReactNode;
  onClose(): void;
  onOpenInChats: (() => void) | undefined;
  children: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(
    () => (root.current ? drawerLifecycle(root.current, () => close.current()) : undefined),
    [],
  );
  return (
    <aside ref={root} id={ASK_DRAWER_ID} className="ask-drawer" aria-label="Ask" tabIndex={-1}>
      <div className="ask-drawer-header">
        <div className="ask-drawer-title">{title}</div>
        {onOpenInChats && (
          <Button
            type="button"
            kind="ghost"
            size="sm"
            hasIconOnly
            iconDescription="Open in Chats"
            tooltipPosition="bottom"
            renderIcon={Maximize}
            onClick={onOpenInChats}
          />
        )}
        <Button
          type="button"
          kind="ghost"
          size="sm"
          hasIconOnly
          iconDescription="Close"
          tooltipPosition="bottom"
          tooltipAlignment="end"
          renderIcon={Close}
          onClick={onClose}
        />
      </div>
      {children}
    </aside>
  );
}

/** The drawer's menu of chats: Relay and the open spec chats; plain text with nothing to pick. */
function AskChatMenu({
  choices,
  selected,
  onChoose,
}: {
  choices: { id: string; label: string }[];
  selected: string | undefined;
  onChoose: ((chatId: string) => void) | undefined;
}) {
  const shown = choices.find((choice) => choice.id === selected);
  if (!onChoose || choices.length < 2)
    // The conversation carries its own heading, so the visible title is plain text.
    return <span className="ask-drawer-heading">{shown?.label ?? "Relay"}</span>;
  return (
    <Dropdown
      id="ask-drawer-chat"
      type="inline"
      size="sm"
      titleText="Chat"
      hideLabel
      label="Relay"
      items={choices}
      itemToString={(item) => item?.label ?? ""}
      selectedItem={shown ?? null}
      onChange={({ selectedItem }) => {
        if (selectedItem) onChoose(selectedItem.id);
      }}
    />
  );
}

/** The menu's ID for what the drawer shows; undefined while a spec's chat is not started. */
const shownChoice = (shown: AskShown): string | undefined =>
  shown.kind === "relay"
    ? shown.chat?.conversationId
    : shown.kind === "spec"
      ? shown.chat.run?.id
      : undefined;

/** Offers to start the shown spec's chat, the one place to work on that spec until it merges. */
function StartSpecChat({
  api,
  specId,
  projectId,
}: {
  api: ApplicationClient;
  specId: string;
  projectId: string | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const start = () => {
    if (!projectId) return;
    setBusy(true);
    setError("");
    void api
      .orchestrationChatAction({ type: "new", projectId, spec: { id: specId } })
      .catch((cause: unknown) => setError(errorMessage(cause, "Could not start the chat.")))
      .finally(() => setBusy(false));
  };
  return (
    <div className="ask-drawer-start">
      <p>
        This spec has no chat yet. Its chat writes the spec with you, runs its build and answers for
        it until it merges.
      </p>
      {error && <p className="ask-drawer-error">{error}</p>}
      <Button type="button" size="sm" disabled={busy || !projectId} onClick={start}>
        {busy ? "Starting" : "Start chat"}
      </Button>
    </div>
  );
}

/**
 * Ask: a chat in a drawer on every page. On a spec it shows that spec's chat, the one place to
 * coordinate the spec from its writing to its merge; elsewhere it shows Relay, which coordinates
 * the spec chats. Its menu switches between Relay and the open spec chats. Relay gets the page
 * the person is looking at with each message. Each chat is the Chats page's own chat view over
 * the same state, so both show the same messages and drafts.
 */
export function AskDrawer({
  api,
  state,
  ask,
  onClose,
  onOpenInChats,
  onChoose,
  onCopied,
}: AskDrawerProps) {
  const snapshot = state?.snapshot;
  const chats = snapshot?.chats ?? [];
  const shown = askShown(chats, ask.page, ask.chat);
  const choices = askChoices(chats, shown, (chat) => conversationTitle(chats, chat));
  const providers = useMemo(() => connectedProviders(snapshot?.agentSetup), [snapshot?.agentSetup]);
  const chat: OrchestrationChat | undefined = shown.kind === "start" ? undefined : shown.chat;
  const chatId = shown.kind === "spec" ? conversationId(shown.chat) : undefined;
  const open = () => onOpenInChats(chatId);
  return (
    <AskDrawerFrame
      title={<AskChatMenu choices={choices} selected={shownChoice(shown)} onChoose={onChoose} />}
      onClose={onClose}
      onOpenInChats={shown.kind === "start" ? undefined : open}
    >
      {shown.kind === "start" ? (
        <StartSpecChat
          api={api}
          specId={shown.specId}
          projectId={
            loadedProjects(snapshot ?? {}).find((project) => project.path === shown.project)?.id
          }
        />
      ) : (
        <ChatPage
          key={`ask:${chatDraftKey(chat)}`}
          api={api}
          chat={chat ? { ...chat, title: conversationTitle(chats, chat) } : undefined}
          compact
          events={chat ? (state?.chatEventsByRun[chatEventKey(chat)] ?? []) : []}
          database={null}
          runs={snapshot?.runs ?? []}
          reviews={snapshot?.reviews ?? []}
          providers={providers}
          // Relay reads the page; a spec's chat already knows its spec.
          page={shown.kind === "relay" ? ask.page : undefined}
          // A change preview needs the Chats page's side panel.
          onRevisionPreview={open}
          active
          onCopied={onCopied}
        />
      )}
    </AskDrawerFrame>
  );
}
