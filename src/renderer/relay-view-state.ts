import { useMemo, useRef, useState } from "react";
import type { ApplicationClient, OrchestrationChat } from "../bridge/index.js";
import type { AskPage } from "./ask-store.js";
import type { PrimarySidebarViewId } from "./primary-sidebar-views.js";
import { openInChats, type RelayViewProps } from "./relay-view.js";
import { askRelayChat } from "./relay-view-model.js";
import type { ShownState } from "./shown-view.js";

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
  if (sidebar.view === "relay" && !relay.kept) relay.setKept(true);
  const latest = useRef(inputs);
  latest.current = inputs;
  const active = sidebar.shown && sidebar.view === "relay";
  const props = useMemo<RelayViewProps>(
    () => ({
      api,
      state,
      page,
      active,
      focusRequest: relay.focusRequest,
      // It leaves the Relay view for Chat History, where Relay's row shows the tab it opens.
      onOpenInChats: () => {
        const now = latest.current;
        openInChats(() => now.sidebar.selectView("chats"), now.openRelay, now.notify)();
      },
      onCopied: () => latest.current.notify("Copied."),
    }),
    [api, state, page, active, relay.focusRequest],
  );
  const show = () => {
    latest.current.sidebar.selectView("relay");
    relay.setFocusRequest((count) => count + 1);
  };
  return { props, show };
}
