import { useMemo } from "react";
import type { CustomAgentSummary, DesktopRun, OrchestrationChat } from "../bridge/index.js";
import { ChatTabStrip } from "./chat-tab-strip.js";
import { conversations } from "./chats.js";
import type { NavigationActions } from "./navigation-actions.js";
import {
  chatIconUrls,
  type MainTabArea,
  stripSelection,
  stripTabs,
  workAreaActions,
  workingChatIds,
} from "./work-area-tabs.js";

const noDocuments: readonly never[] = [];
const ignore = () => {};

/**
 * The Main Tab Area's strip over a page or the default page: the same chat and page tabs as over
 * Chats. Campaign documents belong to the chat on show, so only Chats lists them.
 */
export function PageTabStrip({
  mainTabs,
  chats,
  runs,
  customAgents,
  selectedId,
  navigation,
}: {
  mainTabs: MainTabArea;
  chats: readonly OrchestrationChat[];
  runs: readonly DesktopRun[];
  customAgents: readonly CustomAgentSummary[];
  /** The chat on show on Chats, behind the page. */
  selectedId: string | undefined;
  navigation: Pick<NavigationActions, "open">;
}) {
  const tabs = useMemo(
    () =>
      stripTabs(
        mainTabs.tabs,
        conversations(chats, runs, selectedId),
        workingChatIds(chats, runs),
        chatIconUrls(chats, runs, customAgents),
        mainTabs.pageLabels,
      ),
    [mainTabs.tabs, chats, runs, selectedId, customAgents, mainTabs.pageLabels],
  );
  const actions = workAreaActions({
    tabs: mainTabs.tabs,
    shown: selectedId,
    displayed: mainTabs.displayed,
    blank: mainTabs.blank,
    dispatch: mainTabs.dispatch,
    open: (id) => navigation.open({ kind: "conversation", id }),
    showPage: mainTabs.showPage,
    showChats: mainTabs.showChats,
    clear: mainTabs.clear,
  });
  return (
    <ChatTabStrip
      tabs={tabs}
      documents={noDocuments}
      selected={stripSelection(mainTabs.displayed)}
      onTab={actions.openTab}
      onKeepTab={actions.keepTab}
      onCloseTab={actions.closeTab}
      onMoveTab={actions.moveTab}
      onDocument={ignore}
      onCloseDocument={ignore}
      onMoveDocument={ignore}
      blank={mainTabs.blank.open}
      onBlank={actions.showBlank}
      onCloseBlank={actions.closeBlank}
      onNewTab={actions.newTab}
    />
  );
}
