import { Close, Maximize } from "@carbon/icons-react";
import { Button, Dropdown } from "@carbon/react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ApplicationClient, OrchestrationChat } from "../bridge/index.js";
import {
  ASK_DRAWER_ID,
  type AskShown,
  animationFrames,
  askChoices,
  askFocusLifecycle,
  askHistoryRequest,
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
import { startSpecChat } from "./spec-chat.js";

export interface AskDrawerProps {
  api: ApplicationClient;
  state: ShownState | undefined;
  ask: Pick<AskState, "page" | "chat">;
  onClose(): void;
  /** Shows the drawer's chat on the Chats page instead: Relay, or a spec's Work Owner by its ID. */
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
          className="close-button"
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

/** The drawer's menu of chats: Relay and the open Work Owners; plain text with nothing to pick. */
function AskChatMenu({
  choices,
  selected,
  fallback,
  onChoose,
}: {
  choices: { id: string; label: string }[];
  selected: string | undefined;
  /** The title while nothing listed is shown, such as a spec whose Work Owner is not started. */
  fallback: string;
  onChoose: ((chatId: string) => void) | undefined;
}) {
  const shown = choices.find((choice) => choice.id === selected);
  if (!onChoose || choices.length < 2)
    // The conversation carries its own heading, so the visible title is plain text.
    return <span className="ask-drawer-heading">{shown?.label ?? fallback}</span>;
  return (
    <Dropdown
      id="ask-drawer-chat"
      type="inline"
      size="sm"
      titleText="Chat"
      hideLabel
      label={fallback}
      items={choices}
      itemToString={(item) => item?.label ?? ""}
      selectedItem={shown ?? null}
      onChange={({ selectedItem }) => {
        if (selectedItem) onChoose(selectedItem.id);
      }}
    />
  );
}

/** The menu's ID for what the drawer shows; undefined while a spec's Work Owner is not started. */
const shownChoice = (shown: AskShown): string | undefined =>
  shown.kind === "relay"
    ? shown.chat?.conversationId
    : shown.kind === "spec"
      ? shown.chat.run?.id
      : undefined;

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
    <div className="ask-drawer-start">
      <p>
        This spec has no Work Owner yet. A Work Owner is the one chat that writes a spec with you,
        runs its build and answers for it until it merges.
      </p>
      {error && <p className="ask-drawer-error">{error}</p>}
      <Button type="button" size="sm" disabled={busy} onClick={run}>
        {busy ? "Starting" : "Start Work Owner"}
      </Button>
    </div>
  );
}

/**
 * Ask: a chat in a drawer on every page. On a spec it shows that spec's Work Owner, the one place
 * to coordinate the spec from its writing to its merge; elsewhere it shows Relay, which coordinates
 * the Work Owners. Its menu switches between Relay and the open Work Owners. Relay gets the page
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
  // A saved Work Owner shows its history once it is loaded, as the Chats page loads it.
  const history = askHistoryRequest(shown);
  const historyKey = history ? `${history.projectId}:${history.id}` : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: it loads once per shown chat.
  useEffect(() => {
    if (history) void api.orchestrationChatAction(history).catch(() => undefined);
  }, [historyKey]);
  return (
    <AskDrawerFrame
      title={
        <AskChatMenu
          choices={choices}
          selected={shownChoice(shown)}
          fallback={shown.kind === "start" ? "Work Owner" : "Relay"}
          onChoose={onChoose}
        />
      }
      onClose={onClose}
      onOpenInChats={shown.kind === "start" ? undefined : open}
    >
      {shown.kind === "start" ? (
        <StartSpecChat
          start={() => startSpecChat(api, snapshot ?? {}, shown.project, shown.specId)}
        />
      ) : (
        <ChatPage
          key={`ask:${chatDraftKey(chat)}`}
          api={api}
          chat={chat ? { ...chat, title: conversationTitle(chats, chat) } : undefined}
          compact
          events={chat ? (state?.chatEventsByRun[chatEventKey(chat)] ?? []) : []}
          // A project chat writes through the connected database; Relay needs none.
          database={shown.kind === "spec" ? (snapshot?.database ?? null) : null}
          runs={snapshot?.runs ?? []}
          reviews={snapshot?.reviews ?? []}
          providers={providers}
          // Relay reads the page; a Work Owner already knows its spec.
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
