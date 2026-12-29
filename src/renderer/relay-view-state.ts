import { useEffect, useMemo, useRef, useState } from "react";
import type { ApplicationClient, OrchestrationChat } from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import type { AskPage } from "./ask-store.js";
import { chatEventKey, conversationTitle } from "./chats.js";
import type { PrimarySidebarViewId } from "./primary-sidebar-views.js";
import { openInChats, type RelayViewProps } from "./relay-view.js";
import { askRelayChat, connectedProviders } from "./relay-view-model.js";
import type { ShownState } from "./shown-view.js";
import { sameJson, useStable } from "./use-stable.js";

/**
 * What the app keeps about the Relay view from its first render: whether the Primary Sidebar has
 * shown it (it then stays mounted, so its chat keeps streaming), and how often Relay was asked
 * for, which moves focus to its message box each time.
 */
export function useRelayViewState() {
  const [kept, setKept] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  return { kept, focusRequest, setKept, setFocusRequest };
}

export type RelayViewState = ReturnType<typeof useRelayViewState>;

/** The Relay chat whose details stream: Relay's, once its view has shown. */
export const watchedRelay = (
  state: Pick<RelayViewState, "kept">,
  chats: readonly OrchestrationChat[],
): OrchestrationChat | undefined => (state.kept ? askRelayChat(chats) : undefined);

const noChats: OrchestrationChat[] = [];
const noEvents: RunEvent[] = [];
const noRuns: RelayViewProps["runs"] = [];
const noReviews: RelayViewProps["reviews"] = [];
const noProviders: RelayViewProps["providers"] = [];

/** True when two event lists hold the same events: a transcript read often repeats them. */
const sameItems = (a: readonly RunEvent[], b: readonly RunEvent[]) =>
  a.length === b.length && a.every((event, index) => Object.is(event, b[index]));

/**
 * The runs Relay's chat reads: the workers it lists (`delegatedActivity`) and the runs it started
 * itself (`useConversationRevisions` keeps those of its generation).
 */
const relayRuns = (chat: OrchestrationChat, runs: RelayViewProps["runs"]): RelayViewProps["runs"] =>
  runs.filter(
    (run) =>
      chat.workers?.includes(run.record.id) ||
      (run.relay?.conversationId === chat.conversationId &&
        run.relay?.generation === chat.generation),
  );

/** The reviews of Relay's own run, the only ones a chat lists among the snapshot's. */
const relayReviews = (
  chat: OrchestrationChat,
  reviews: RelayViewProps["reviews"],
): RelayViewProps["reviews"] =>
  chat.run ? reviews.filter((review) => review.chatId === chat.run?.id) : noReviews;

export interface RelayViewInputs {
  api: ApplicationClient;
  state: ShownState | undefined;
  page: AskPage | undefined;
  sidebar: {
    view: PrimarySidebarViewId;
    shown: boolean;
    selectView(view: PrimarySidebarViewId): void;
  };
  /** Opens Relay as a main tab. */
  openRelay(): Promise<void>;
  notify(text: string, tone?: "error"): void;
}

/**
 * The Relay view's props, which change only with what it shows, and `show`, which shows Relay in
 * the Primary Sidebar (its icon, Mod+K, Commands), opens no tab and moves focus to it. Its
 * actions run what the latest render offers.
 */
export function useRelayView(relay: RelayViewState, inputs: RelayViewInputs) {
  const { api, state, page, sidebar } = inputs;
  // Once shown, the view stays mounted. The render that shows it already reads Relay's chat
  // (`kept` below), so marking it here, after that render, never sets state during one.
  const { setKept } = relay;
  const showing = sidebar.view === "relay";
  useEffect(() => {
    if (showing) setKept(true);
  }, [showing, setKept]);
  const latest = useRef(inputs);
  latest.current = inputs;
  const focusHandled = useRef(0);
  const active = sidebar.shown && sidebar.view === "relay";
  // Only Relay's own chat and what it reads: a snapshot that repeats them, whatever else it
  // changes, keeps the view's props, so a hidden Relay view does not render again. Until the
  // view first shows, nothing is read or compared.
  const kept = relay.kept || showing;
  const snapshot = kept ? state?.snapshot : undefined;
  const chats = snapshot?.chats ?? noChats;
  const found = askRelayChat(chats);
  const chat = useStable(found && { ...found, title: conversationTitle(chats, found) }, sameJson);
  const events = useStable(
    (found && state?.chatEventsByRun[chatEventKey(found)]) || noEvents,
    sameItems,
  );
  // Only Relay's own runs and reviews, so another chat's run neither renders the view again nor
  // costs a comparison of every run on each snapshot.
  const runs = useStable(found ? relayRuns(found, snapshot?.runs ?? noRuns) : noRuns, sameJson);
  const reviews = useStable(
    found ? relayReviews(found, snapshot?.reviews ?? noReviews) : noReviews,
    sameJson,
  );
  const providers = useStable(
    snapshot ? connectedProviders(snapshot.agentSetup) : noProviders,
    sameJson,
  );
  const shownPage = useRef<AskPage | undefined>(page);
  if (active) shownPage.current = page;
  const activePage = active ? page : shownPage.current;
  const props = useMemo<RelayViewProps>(
    () => ({
      api,
      chat,
      events,
      runs,
      reviews,
      providers,
      page: activePage,
      active,
      focusRequest: relay.focusRequest,
      focusHandled,
      // It leaves the Relay view for Chat History, where Relay's row shows the tab it opens.
      onOpenInChats: () => {
        const now = latest.current;
        openInChats(() => now.sidebar.selectView("chats"), now.openRelay, now.notify)();
      },
      onCopied: () => latest.current.notify("Copied."),
    }),
    [api, chat, events, runs, reviews, providers, activePage, active, relay.focusRequest],
  );
  const show = () => {
    latest.current.sidebar.selectView("relay");
    relay.setFocusRequest((count) => count + 1);
  };
  return { props, show };
}
