import { Maximize } from "@carbon/icons-react";
import { Button } from "@carbon/react";
import { createContext, memo, useContext, useLayoutEffect, useRef, useState } from "react";
import type {
  ApplicationClient,
  DesktopRun,
  OrchestrationChat,
  ReviewSummary,
} from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import type { AskPage } from "./ask-store.js";
import { chatDraftKey } from "./chat-draft.js";
import { ChatPage } from "./chat-page.js";
import { errorMessage } from "./error-message.js";
import { focusRelayLater, RELAY_VIEW_ID } from "./relay-view-model.js";

/**
 * What the Relay view shows: only Relay's own chat and what it reads, so a snapshot that changes
 * nothing of Relay's leaves it as it was (`useRelayView`).
 */
export interface RelayViewProps {
  api: ApplicationClient;
  /** The built-in Relay chat, titled; undefined until Relay is listed. */
  chat: OrchestrationChat | undefined;
  events: readonly RunEvent[];
  runs: readonly DesktopRun[];
  reviews: ReviewSummary[];
  providers: readonly { id: string; name: string; logo: string }[];
  /** The page the person is looking at, sent with each Relay message. */
  page: AskPage | undefined;
  /** Whether the Primary Sidebar shows the view now; a hidden view stays mounted. */
  active: boolean;
  /** Goes up each time Relay is asked for (its icon, Mod+K, Commands): focus moves to it. */
  focusRequest: number;
  /** The last request that moved focus; it outlives the view, so a remount takes no focus. */
  focusHandled: { current: number };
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
 * A request newer than the last one handled moves focus to the message box, once the Primary
 * Sidebar has put the view in the page; the returned function cancels it. It counts as handled
 * only once focus moves, so a cancelled attempt is tried again.
 */
export const focusOnRequest = (
  focusRequest: number,
  handled: { current: number },
  root: { current: HTMLElement | null },
  later: (run: () => void) => void = queueMicrotask,
): (() => void) | undefined =>
  focusRequest > handled.current
    ? focusRelayLater(() => {
        handled.current = focusRequest;
        return root.current;
      }, later)
    : undefined;

/** The Primary Sidebar's Relay view, as the app hands it over; nothing outside the app. */
export const SidebarRelay = memo(function SidebarRelay() {
  const props = useContext(RelayViewContext);
  return props ? <RelayView {...props} /> : null;
});

/**
 * Relay's chat in the Primary Sidebar: a header with Open in Chats, then the conversation filling
 * the rest. The sidebar's own panel button hides it, so it has no Close.
 */
export function RelayView({
  api,
  chat,
  events,
  runs,
  reviews,
  providers,
  page,
  active,
  focusRequest,
  focusHandled,
  onOpenInChats,
  onCopied,
}: RelayViewProps) {
  const root = useRef<HTMLElement>(null);
  const [timerTarget, setTimerTarget] = useState<HTMLSpanElement | null>(null);
  useLayoutEffect(
    () => focusOnRequest(focusRequest, focusHandled, root),
    [focusRequest, focusHandled],
  );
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
        chat={chat}
        compact
        timerTarget={timerTarget}
        events={events}
        database={null}
        runs={runs}
        reviews={reviews}
        providers={providers}
        page={page}
        onRevisionPreview={() => onOpenInChats()}
        active={active}
        onCopied={onCopied}
      />
    </section>
  );
}
