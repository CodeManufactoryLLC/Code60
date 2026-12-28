import {
  HistoryContent,
  HistoryHeader,
  HistoryPanel,
  HistoryPanelItem,
  HistoryPanelItems,
  HistoryPanelMenu,
  HistorySearchItem,
  HistoryShell,
  HistoryToolbar,
} from "@carbon/ai-chat-components/es/react/history/index.js";
import { type ReactNode, useMemo, useState } from "react";
import type { OpenProject } from "../bridge/index.js";
import { activityTooltip, spotlightHostAttributes } from "./agent-activity.js";
import { agentLogoPartProps } from "./agent-logo.js";
import { Button as AppButton } from "./carbon/button.js";
import { stillHistoryShadowRoots } from "./carbon/history-shadow-styles.js";
import {
  type AssistantAction,
  type AssistantManager,
  assistantActions,
  NEW_ASSISTANT_ID,
} from "./chat-history-assistants.js";
import {
  type ChatHistoryItem,
  type ChatHistorySection,
  conversationItemSource,
  filterChatHistoryItems,
} from "./chat-history-model.js";
import type { HistorySection } from "./chat-history-panel.js";
import { NewAssistantButton, ProjectNewChatButton } from "./chat-history-project-action.js";
import { DatabaseActions } from "./database-actions.js";
import { ErrorNotice } from "./error-notice.js";
import { handleIconPartProps } from "./handle-icon.js";
import { Icon } from "./icons.js";
import { INHERITED_ACTIVITY_TEXT, shownActivity } from "./inherited-activity.js";
import { itemAttributes, useItemSource } from "./item-commands.js";
import { Modal } from "./modal.js";
import type { NavigationActions } from "./navigation-actions.js";
import { OverlayScrollbar } from "./overlay-scrollbar.js";
import { pathLabel } from "./path-label.js";
import { SelectProjectButton } from "./select-project-button.js";

// Before any row renders, so every history shadow root changes without transitions (UX-2.1.5).
stillHistoryShadowRoots();

/**
 * Project chats, subagent workers, and Custom Assistants with a handle display their origami
 * icon (replacing the provider mark for project chats and Custom Assistants) with the handle
 * name as a hover tooltip. Relay continues to carry its provider mark.
 */
function historyLogoProps(item: ChatHistoryItem) {
  if (
    (item.kind === "project-chat" || item.kind === "worker" || item.kind === "custom-agent") &&
    item.handle
  ) {
    return handleIconPartProps(item.handle);
  }
  return agentLogoPartProps(item.kind === "worker" ? undefined : item.agent);
}

/**
 * A row's mark, spotlight and tooltip. Carbon's history item draws its label in shadow DOM, so
 * the row marks itself and the spotlight is drawn on its `name` part; the row itself carries the
 * tooltip, as it does a handle's name. Only a chat's own turn puts the spotlight on its name: the
 * workers it waits on are listed under it and show their own, and its tooltip still names them.
 */
export function historyRowProps(item: ChatHistoryItem) {
  const logo = historyLogoProps(item);
  const tooltip = activityTooltip(
    item.activity,
    "data-tooltip" in logo ? logo["data-tooltip"] : undefined,
  );
  return {
    ...logo,
    ...spotlightHostAttributes(item.activity.kind === "working" ? "own" : undefined),
    ...(tooltip ? { "data-tooltip": tooltip } : {}),
  };
}

/**
 * What a group's menu carries while it is collapsed over a chat that works or waits on agents:
 * the spotlight on its title, and the words for a pointer. Open, its rows show their own.
 */
export function historyGroupProps(
  section: ChatHistorySection,
  collapsed: boolean,
): { "data-spotlight-host"?: "own" | "inherited"; "data-tooltip"?: string } {
  const shown = shownActivity({
    own: false,
    open: !collapsed,
    children: section.items.map((item) => ({ own: item.activity.kind !== "idle" })),
  });
  return shown
    ? { ...spotlightHostAttributes(shown), "data-tooltip": INHERITED_ACTIVITY_TEXT }
    : {};
}

/** The parts of a group's menu element that saying its activity needs. */
interface GroupHost {
  shadowRoot: { querySelector(selector: string): unknown } | null;
  updateComplete?: PromiseLike<unknown> | undefined;
}

/**
 * Says a collapsed group's inherited activity to assistive technology. The group's toggle is a
 * button inside Carbon's shadow root, which no attribute of the menu reaches, so the description
 * is set on that button itself: now if it is drawn, and again after the menu's next update. The
 * toggle is the button Carbon's side nav menu marks `part="expando"`; without that part nothing
 * is described, since any other button there is not the group's toggle.
 */
export function describeHistoryGroup(host: GroupHost | null, text: string | undefined): void {
  if (!host) return;
  const apply = () => {
    const button = host.shadowRoot?.querySelector('button[part="expando"]') as
      | Pick<Element, "setAttribute" | "removeAttribute">
      | null
      | undefined;
    if (!button) return;
    if (text) button.setAttribute("aria-description", text);
    else button.removeAttribute("aria-description");
  };
  apply();
  void host.updateComplete?.then(apply);
}

// Stable action lists keep Lit's HistoryPanelItem from re-rendering its Shadow DOM on every parent render.
const noopAction = () => {};
const NO_ITEM_ACTIONS: {
  text: string;
  delete?: boolean;
  disabled: boolean;
  onClick: () => void;
}[] = [];
const MANAGE_ITEM_ACTIONS = {
  enabled: [
    { text: "Rename", disabled: false, onClick: noopAction },
    { text: "Archive", delete: true, disabled: false, onClick: noopAction },
  ],
  disabled: [
    { text: "Rename", disabled: true, onClick: noopAction },
    { text: "Archive", delete: true, disabled: true, onClick: noopAction },
  ],
};
type ItemAction = (typeof NO_ITEM_ACTIONS)[number];
/** One stable list per set of assistant actions and their state, built on first use. */
const ASSISTANT_ITEM_ACTIONS = new Map<string, ItemAction[]>();
const assistantItemActions = (actions: readonly AssistantAction[], disabled: boolean) => {
  const key = `${actions.join()}:${disabled}`;
  let list = ASSISTANT_ITEM_ACTIONS.get(key);
  if (!list) {
    list = actions.map((text) => ({
      text,
      ...(text === "Archive" || text === "Delete" ? { delete: true } : {}),
      disabled,
      onClick: noopAction,
    }));
    ASSISTANT_ITEM_ACTIONS.set(key, list);
  }
  return list;
};

function panelItemActions(
  canManage: boolean,
  forAssistant: readonly AssistantAction[],
  manageDisabled: boolean,
  assistantDisabled: boolean,
) {
  if (canManage) return manageDisabled ? MANAGE_ITEM_ACTIONS.disabled : MANAGE_ITEM_ACTIONS.enabled;
  if (forAssistant.length === 0) return NO_ITEM_ACTIONS;
  // No Restore: Settings, Archive is the one place that restores an assistant (REQ-015).
  return assistantItemActions(forAssistant, assistantDisabled);
}

export interface CarbonChatHistoryProps {
  section?: HistorySection | undefined;
  sections: readonly ChatHistorySection[];
  collapsedGroups: ReadonlySet<string>;
  loadedProjects: readonly OpenProject[];
  database: string | null;
  /** An app action is running; project and database actions wait for it. */
  busy?: boolean | undefined;
  navigation: NavigationActions;
  onClose?: (() => void) | undefined;
  onOpenProject(): void;
  onConnectDatabase(mode: import("../bridge/index.js").DatabaseMode): void;
  stayOnPage?: boolean | undefined;
  idPrefix?: string | undefined;
  onConversationActivated?: ((item: ChatHistoryItem) => void) | undefined;
  onNewChatStarted?: (() => void) | undefined;
  /** Custom Assistants are created and changed here; absent, their rows only open them. */
  assistants?: AssistantManager | undefined;
  campaigns?: ((query: string) => ReactNode) | undefined;
  onCreateCampaign?: (() => void) | undefined;
  /** Conversation IDs that currently have a permanent (kept) tab open. */
  keptChats?: ReadonlySet<string> | undefined;
}

export default function CarbonChatHistory({
  section = "chats",
  sections,
  collapsedGroups,
  loadedProjects,
  database,
  busy = false,
  navigation,
  onClose,
  onOpenProject,
  onConnectDatabase,
  stayOnPage = false,
  idPrefix = "",
  onConversationActivated,
  onNewChatStarted,
  assistants,
  campaigns,
  onCreateCampaign,
  keptChats,
}: CarbonChatHistoryProps) {
  const [query, setQuery] = useState("");
  const [campaignQuery, setCampaignQuery] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [newChatOpen, setNewChatOpen] = useState(false);

  const searching = query.trim().length > 0;
  const searchMatches = useMemo(
    () => (searching ? filterChatHistoryItems(sections, query) : []),
    [sections, query, searching],
  );
  const searchAttributes = useMemo(
    () => ({
      "label-text": "Search chats",
      placeholder: "Search chats",
      value: query,
      "close-button-label-text": "Clear search",
    }),
    [query],
  );
  const campaignSearchAttributes = useMemo(
    () => ({
      "label-text": "Search campaigns",
      placeholder: "Search campaigns",
      value: campaignQuery,
      "close-button-label-text": "Clear search",
    }),
    [campaignQuery],
  );

  const navOptions = stayOnPage ? { stayOnPage: true } : undefined;

  const startProjectChat = (projectId: string) => {
    onNewChatStarted?.();
    void navigation.chatAction({ type: "new", projectId }, navOptions);
  };

  const activateItem = (item: ChatHistoryItem) => {
    if (item.disabled || renamingId === item.id) return;
    if (item.target.kind === "new-session") {
      startProjectChat(item.target.projectId);
      return;
    }
    onConversationActivated?.(item);
    void navigation.open(item.target, navOptions);
  };

  const renameItem = (item: ChatHistoryItem) => setRenamingId(item.id);
  const archiveItem = (item: ChatHistoryItem) => {
    setRenamingId(null);
    void navigation.chatAction({ type: "archive", id: item.id }, navOptions);
  };
  useItemSource(
    conversationItemSource(
      () => (section === "chats" ? sections : []),
      () => navigation.pending,
      {
        rename: renameItem,
        archive: archiveItem,
        open: activateItem,
      },
    ),
  );

  /** A group's spotlight, tooltip and spoken description, for its menu element. */
  const groupProps = (section: ChatHistorySection) => {
    const props = historyGroupProps(section, collapsedGroups.has(section.id));
    return {
      ...props,
      ref: (host: HTMLElement | null) =>
        describeHistoryGroup(host as GroupHost | null, props["data-tooltip"]),
    };
  };
  const assistantMenu = (item: ChatHistoryItem): AssistantAction[] =>
    assistants ? assistantActions(item) : [];
  const renderPanelItem = (item: ChatHistoryItem) => {
    const forAssistant = assistantMenu(item);
    const actions = panelItemActions(
      item.canManage,
      forAssistant,
      navigation.pending,
      navigation.pending || !!assistants?.pending,
    );
    const baseElementId =
      item.kind === "custom-agent" && item.id.startsWith("custom-agent:")
        ? item.id
        : item.kind === "new-project-session"
          ? item.id
          : `conversation-${item.id}`;
    const elementId = idPrefix ? `${idPrefix}${baseElementId}` : baseElementId;
    return (
      <HistoryPanelItem
        key={item.id}
        id={elementId}
        data-conversation-id={item.id}
        data-kept-tab={keptChats?.has(item.id) ? "" : undefined}
        {...(item.kind === "new-project-session" ? {} : itemAttributes("conversation", item.id))}
        {...historyRowProps(item)}
        name={renamingId === item.id ? item.rawLabel : item.label}
        selected={item.selected}
        rename={renamingId === item.id}
        actions={actions}
        overflowMenuLabel={`Actions for ${item.rawLabel}`}
        onSelected={() => activateItem(item)}
        onMenuAction={(event: Event) => {
          const action = (event as CustomEvent<{ action?: string }>).detail?.action;
          const assistantAction = forAssistant.find((entry) => entry === action);
          if (assistantAction && item.assistant) assistants?.run(assistantAction, item.assistant);
          else if (action === "Rename") renameItem(item);
          else if (action === "Archive") archiveItem(item);
        }}
        onRenameSave={(event: Event) => {
          const newName = (event as CustomEvent<{ newName?: string }>).detail?.newName?.trim();
          setRenamingId(null);
          if (newName && newName !== item.rawLabel) {
            void navigation.chatAction({ type: "rename", id: item.id, title: newName }, navOptions);
          }
        }}
        onRenameCancel={() => setRenamingId(null)}
      >
        {actions.length === 0 && (
          <span slot="actions" className="chat-history-actions-placeholder" aria-hidden="true" />
        )}
      </HistoryPanelItem>
    );
  };

  if (section === "campaigns") {
    return (
      <HistoryShell className="carbon-chat-history-shell">
        {onClose && (
          <HistoryHeader
            headerTitle="Campaigns"
            showCloseAction
            closeButtonLabel="Close campaigns history"
            onClose={onClose}
          />
        )}
        <HistoryToolbar
          newChatLabel="Create Campaign"
          searchAttributes={campaignSearchAttributes}
          onSearchInput={(event: Event) => {
            const detail = (event as CustomEvent<{ value?: string }>).detail;
            setCampaignQuery(typeof detail?.value === "string" ? detail.value : "");
          }}
          onNewChatClick={() => {
            if (database && !busy && !navigation.pending && !assistants?.pending) {
              onCreateCampaign?.();
            }
          }}
        />
        <HistoryContent data-overlay-scroll="">
          <OverlayScrollbar />
          {navigation.error && (
            <ErrorNotice message={navigation.error} className="chat-history-error" />
          )}
          {campaigns?.(campaignQuery)}
        </HistoryContent>
      </HistoryShell>
    );
  }

  return (
    <>
      <HistoryShell className="carbon-chat-history-shell">
        {onClose && (
          <HistoryHeader
            headerTitle="Chats"
            showCloseAction
            closeButtonLabel="Close chat history"
            onClose={onClose}
          />
        )}
        <HistoryToolbar
          newChatLabel="New chat"
          searchAttributes={searchAttributes}
          onSearchInput={(event: Event) => {
            const detail = (event as CustomEvent<{ value?: string }>).detail;
            setQuery(typeof detail?.value === "string" ? detail.value : "");
          }}
          onNewChatClick={() => {
            if (loadedProjects.length === 0 && database && !busy) {
              onOpenProject();
              return;
            }
            setNewChatOpen(true);
          }}
        />
        <HistoryContent
          resultsLabel="Results"
          resultsCount={searching ? searchMatches.length : undefined}
        >
          {navigation.error && (
            <ErrorNotice message={navigation.error} className="chat-history-error" />
          )}
          <HistoryPanel expanded isNotChildOfHeader>
            <HistoryPanelItems>
              {searching ? (
                searchMatches.length > 0 ? (
                  searchMatches.map((item) => (
                    <HistorySearchItem
                      key={item.id}
                      id={idPrefix ? `${idPrefix}${item.id}` : item.id}
                      data-kept-tab={keptChats?.has(item.id) ? "" : undefined}
                      {...historyRowProps(item)}
                      name={item.label}
                      date={item.groupLabel}
                      onSelected={() => activateItem(item)}
                    />
                  ))
                ) : (
                  <p className="chat-history-empty">No matching chats.</p>
                )
              ) : (
                sections.flatMap((section) => {
                  if (section.kind === "custom-agents" && assistants) {
                    // New Assistant sits on the group's header, as New chat does on a project's.
                    return [
                      <li
                        key={section.id}
                        className="chat-history-project-group"
                        data-history-assistants-group=""
                      >
                        <NewAssistantButton
                          id={`${idPrefix}${NEW_ASSISTANT_ID}`}
                          disabled={navigation.pending || assistants.pending}
                          onCreate={assistants.create}
                        />
                        <HistoryPanelMenu
                          title={section.title}
                          role="none"
                          data-history-group={section.title}
                          data-history-section-id={section.id}
                          expanded={!collapsedGroups.has(section.id)}
                          {...groupProps(section)}
                        >
                          {section.items.map(renderPanelItem)}
                        </HistoryPanelMenu>
                      </li>,
                    ];
                  }
                  if (
                    section.kind === "custom-agents" ||
                    (section.kind === "relay" && section.items.length === 1 && section.items[0])
                  ) {
                    return section.items.map(renderPanelItem);
                  }
                  const projectId = section.kind === "project" ? section.projectId : undefined;
                  if (!projectId) {
                    return [
                      <HistoryPanelMenu
                        key={section.id}
                        title={section.title}
                        data-history-group={section.title}
                        data-history-section-id={section.id}
                        expanded={!collapsedGroups.has(section.id)}
                        {...groupProps(section)}
                      >
                        {section.kind === "project" && <Icon name="folder" slot="title-icon" />}
                        {section.items.map(renderPanelItem)}
                      </HistoryPanelMenu>,
                    ];
                  }
                  // Carbon's panel menu header is a single toggle button with no action slot, so
                  // the project's New chat action overlays the header from the wrapping list item.
                  return [
                    <li
                      key={section.id}
                      className="chat-history-project-group"
                      data-history-project-group={section.title}
                    >
                      <ProjectNewChatButton
                        projectName={section.title}
                        disabled={navigation.pending || !database}
                        onNewChat={() => startProjectChat(projectId)}
                      />
                      <HistoryPanelMenu
                        title={section.title}
                        role="none"
                        data-history-group={section.title}
                        data-history-section-id={section.id}
                        expanded={!collapsedGroups.has(section.id)}
                        {...groupProps(section)}
                      >
                        <Icon name="folder" slot="title-icon" />
                        {section.items.map(renderPanelItem)}
                      </HistoryPanelMenu>
                    </li>,
                  ];
                })
              )}
            </HistoryPanelItems>
            {!searching && (
              <section className="chat-history-projects-bar" aria-label="Projects">
                <div className="chat-history-projects-header">
                  <SelectProjectButton
                    disabled={navigation.pending || busy || !database}
                    onClick={onOpenProject}
                  />
                </div>
                {loadedProjects.length === 0 && (
                  <p className="chat-history-projects-empty">
                    {database ? "No projects open yet." : "Connect to a database to add a project."}
                  </p>
                )}
              </section>
            )}
          </HistoryPanel>
        </HistoryContent>
      </HistoryShell>
      {newChatOpen && (
        <Modal
          passive
          title="New chat"
          busy={navigation.pending}
          onClose={() => setNewChatOpen(false)}
        >
          <div className="chat-history-new-modal">
            {loadedProjects.length > 0 ? (
              <div className="chat-history-project-list">
                <ul className="chat-history-projects" aria-label="Open projects">
                  {loadedProjects.map((project) => {
                    const name = pathLabel(project.path);
                    return (
                      <li key={project.id} className="chat-history-project-row">
                        <div className="chat-history-project-meta">
                          <span className="chat-history-project-name">{name}</span>
                          <span className="chat-history-project-path" title={project.path}>
                            {project.path}
                          </span>
                        </div>
                        <div className="chat-history-project-actions">
                          <AppButton
                            type="button"
                            disabled={navigation.pending || !database}
                            onClick={() => {
                              setNewChatOpen(false);
                              startProjectChat(project.id);
                            }}
                          >
                            <Icon name="add" />
                            New Session
                          </AppButton>
                          <AppButton
                            type="button"
                            variant="quiet"
                            className="destructive"
                            disabled={navigation.pending}
                            aria-label={`Stop project work in ${name}`}
                            onClick={() => {
                              setNewChatOpen(false);
                              void navigation.projectAction({
                                type: "stop-folder",
                                projectId: project.id,
                              });
                            }}
                          >
                            Stop project work
                          </AppButton>
                          <AppButton
                            type="button"
                            variant="quiet"
                            className="destructive"
                            disabled={navigation.pending}
                            aria-label={`Forget ${name}`}
                            onClick={() => {
                              setNewChatOpen(false);
                              void navigation.projectAction({
                                type: "remove",
                                projectId: project.id,
                              });
                            }}
                          >
                            <Icon name="trash-can" />
                            Forget
                          </AppButton>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <p className="chat-history-modal-empty">
                {database ? "No projects" : "Connect to a database to add a project."}
              </p>
            )}
            <div className="chat-history-modal-footer">
              {database ? (
                <SelectProjectButton
                  disabled={navigation.pending || busy}
                  onClick={() => {
                    setNewChatOpen(false);
                    onOpenProject();
                  }}
                />
              ) : (
                <DatabaseActions
                  disabled={navigation.pending || busy}
                  onConnect={(mode) => {
                    setNewChatOpen(false);
                    onConnectDatabase(mode);
                  }}
                />
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
