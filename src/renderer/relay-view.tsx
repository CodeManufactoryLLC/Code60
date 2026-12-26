import { Maximize } from "@carbon/icons-react";
import { Button } from "@carbon/react";
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ApplicationClient } from "../bridge/index.js";
import type { AskPage } from "./ask-store.js";
import { chatDraftKey } from "./chat-draft.js";
import { ChatPage } from "./chat-page.js";
import { chatEventKey, conversationTitle } from "./chats.js";
import { errorMessage } from "./error-message.js";
import {
  askRelayChat,
  connectedProviders,
  focusRelayLater,
  RELAY_VIEW_ID,
} from "./relay-view-model.js";
import type { ShownState } from "./shown-view.js";

export interface RelayViewProps {
  api: ApplicationClient;
  state: ShownState | undefined;
  /** The page the person is looking at, sent with each Relay message. */
  page: AskPage | undefined;
  /** Whether the Primary Sidebar shows the view now; a hidden view stays mounted. */
  active: boolean;
  /** Goes up each time Relay is asked for (its icon, Mod+K, Commands): focus moves to it. */
  focusRequest: number;
  onOpenInChats(): void;
  onCopied(): void;
}

/**
 * What the app hands the Relay view. It comes through context, so a snapshot renders only the
 * view again, not the Primary Sidebar around it.
 */
export const RelayViewContext = createContext<RelayViewProps | undefined>(undefined);

/** Leaves the Relay view and opens Relay as a main tab. */
export const openInChats =
  (
    leave: () => void,
    openChat: () => Promise<void>,
    notify: (text: string, tone: "error") => void,
  ) =>
  (): void => {
    leave();
    void openChat().catch((cause: unknown) =>
      notify(errorMessage(cause, "Could not open Relay."), "error"),
    );
  };

/**
 * Each request after the first render moves focus to the message box, once the Primary Sidebar
 * has put the view in the page; the returned function cancels it.
 */
export const focusOnRequest = (
  focusRequest: number,
  root: { current: HTMLElement | null },
  later: (run: () => void) => void = queueMicrotask,
): (() => void) | undefined =>
  focusRequest ? focusRelayLater(() => root.current, later) : undefined;

/** The Primary Sidebar's Relay view, as the app hands it over; nothing outside the app. */
export function SidebarRelay() {
  const props = useContext(RelayViewContext);
  return props ? <RelayView {...props} /> : null;
}

/**
 * Relay's chat in the Primary Sidebar: a header with Open in Chats, then the conversation filling
 * the rest. The sidebar's own panel button hides it, so it has no Close.
 */
export function RelayView({
  api,
  state,
  page,
  active,
  focusRequest,
  onOpenInChats,
  onCopied,
}: RelayViewProps) {
  const root = useRef<HTMLElement>(null);
  const snapshot = state?.snapshot;
  const chats = snapshot?.chats ?? [];
  const chat = askRelayChat(chats);
  const [timerTarget, setTimerTarget] = useState<HTMLSpanElement | null>(null);
  const providers = useMemo(() => connectedProviders(snapshot?.agentSetup), [snapshot?.agentSetup]);
  useLayoutEffect(() => focusOnRequest(focusRequest, root), [focusRequest]);
  return (
    <section ref={root} id={RELAY_VIEW_ID} className="relay-view" aria-label="Relay" tabIndex={-1}>
      <div className="relay-view-header">
        <div className="relay-view-title">
          <span className="relay-view-heading">Relay</span>
          <span ref={setTimerTarget} />
        </div>
        <Button
          type="button"
          kind="ghost"
          size="sm"
          hasIconOnly
          iconDescription="Open in Chats"
          tooltipPosition="bottom"
          tooltipAlignment="end"
          renderIcon={Maximize}
          onClick={onOpenInChats}
        />
      </div>
      <ChatPage
        key={chatDraftKey(chat)}
        api={api}
        chat={chat ? { ...chat, title: conversationTitle(chats, chat) } : undefined}
        compact
        timerTarget={timerTarget}
        events={chat ? (state?.chatEventsByRun[chatEventKey(chat)] ?? []) : []}
        database={null}
        runs={snapshot?.runs ?? []}
        reviews={snapshot?.reviews ?? []}
        providers={providers}
        page={page}
        onRevisionPreview={() => onOpenInChats()}
        active={active}
        onCopied={onCopied}
      />
    </section>
  );
}
