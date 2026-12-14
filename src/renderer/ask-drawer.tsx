import { Close, Maximize } from "@carbon/icons-react";
import { Button, ContentSwitcher, Switch } from "@carbon/react";
import { type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import type { ApplicationClient } from "../bridge/index.js";
import {
  ASK_DRAWER_ID,
  animationFrames,
  askFocusLifecycle,
  askRelayChat,
  closesOnEscape,
  connectedProviders,
} from "./ask-drawer-model.js";
import type { AskState, AskView } from "./ask-store.js";
import { chatDraftKey } from "./chat-draft.js";
import { ChatPage } from "./chat-page.js";
import { chatEventKey, conversationTitle } from "./chats.js";
import { errorMessage } from "./error-message.js";
import type { ShownState } from "./shown-view.js";

export interface AskDrawerProps {
  api: ApplicationClient;
  state: ShownState | undefined;
  ask: Pick<AskState, "view" | "assistant">;
  onView(view: AskView): void;
  /** Where the page's assistant renders; called with null when it goes. */
  assistantSlot(element: HTMLElement | null): void;
  onClose(): void;
  /** Shows Relay on the Chats page instead. */
  onOpenInChats(): void;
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

/** Open in Chats: closes the drawer and shows Relay on the Chats page. */
export const openInChats =
  (
    close: () => void,
    openRelay: () => Promise<void>,
    notify: (text: string, tone: "error") => void,
  ) =>
  (): void => {
    close();
    void openRelay().catch((cause: unknown) =>
      notify(errorMessage(cause, "Could not open Relay."), "error"),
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

/** The header's choice between the page's assistant and Relay. */
function AskViews({
  assistant,
  view,
  onView,
}: {
  assistant: string;
  view: AskView;
  onView(view: AskView): void;
}) {
  return (
    <ContentSwitcher
      size="sm"
      selectedIndex={view === "assistant" ? 0 : 1}
      onChange={(selection) => onView(selection.name === "relay" ? "relay" : "assistant")}
      aria-label="Ask view"
    >
      <Switch name="assistant" text={assistant} />
      <Switch name="relay" text="Relay" />
    </ContentSwitcher>
  );
}

/**
 * Ask: Relay's conversation in a drawer on every page, or the shown page's own assistant (the
 * spec assistant on Specs). Relay is the Chats page's own chat view over the same state, so both
 * show the same messages and drafts.
 */
export function AskDrawer({
  api,
  state,
  ask,
  onView,
  assistantSlot,
  onClose,
  onOpenInChats,
  onCopied,
}: AskDrawerProps) {
  const snapshot = state?.snapshot;
  const chats = snapshot?.chats ?? [];
  const relay = askRelayChat(chats);
  const providers = useMemo(() => connectedProviders(snapshot?.agentSetup), [snapshot?.agentSetup]);
  const assistant = ask.assistant && ask.view === "assistant";
  return (
    <AskDrawerFrame
      title={
        ask.assistant ? (
          <AskViews assistant={ask.assistant} view={ask.view} onView={onView} />
        ) : (
          // The conversation carries its own heading, so the visible title is plain text.
          <span className="ask-drawer-heading">Relay</span>
        )
      }
      onClose={onClose}
      onOpenInChats={assistant ? undefined : onOpenInChats}
    >
      {assistant ? (
        // `chat-conversations` lets the assistant's chat put its title in its own header slot.
        <div className="ask-drawer-assistant chat-conversations" ref={assistantSlot} />
      ) : (
        <ChatPage
          key={`ask:${chatDraftKey(relay)}`}
          api={api}
          chat={relay ? { ...relay, title: conversationTitle(chats, relay) } : undefined}
          compact
          events={relay ? (state?.chatEventsByRun[chatEventKey(relay)] ?? []) : []}
          database={null}
          runs={snapshot?.runs ?? []}
          reviews={snapshot?.reviews ?? []}
          providers={providers}
          // A change preview needs the Chats page's side panel.
          onRevisionPreview={onOpenInChats}
          active
          onCopied={onCopied}
        />
      )}
    </AskDrawerFrame>
  );
}
