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
import { type CSSProperties, type DragEvent, useMemo, useState } from "react";
import type { OpenProject } from "../bridge/index.js";
import { agentLogoPartProps } from "./agent-logo.js";
import { Button as AppButton } from "./carbon/button.js";
import {
  type ChatHistoryItem,
  type ChatHistorySection,
  conversationItemSource,
  filterChatHistoryItems,
  reorderable,
  unreadLabel,
} from "./chat-history-model.js";
import {
  applyChatOrder,
  CHAT_DRAG_TYPE,
  type ChatDrag,
  type ChatMoveKind,
  chatDrop,
  chatMove,
  chatMoveForAction,
  chatMoveMenuItems,
  type DropEdge,
  dropEdge,
} from "./chat-history-order.js";
import { ProjectNewChatButton } from "./chat-history-project-action.js";
import { DatabaseActions } from "./database-actions.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import { itemAttributes, useItemSource } from "./item-commands.js";
import { Modal } from "./modal.js";
import type { NavigationActions } from "./navigation-actions.js";
import { pathLabel } from "./path-label.js";

/**
 * Only orchestrator rows (project chats, Relay, Custom Assistants) carry a provider mark and an
 * unread dot. Worker rows keep the empty, aligned gutters and never spin the working ring.
 * The dot paints from `data-unread` and its count is spoken from `--chat-history-unread-label`
 * (see `[data-unread]::part(name)` in application.scss), since the label sits in shadow DOM.
 */
function historyRowProps(item: ChatHistoryItem): {
  "data-agent"?: string;
  "data-unread"?: string;
  style?: CSSProperties;
} {
  const logo = agentLogoPartProps(item.kind === "worker" ? undefined : item.agent);
  const unread = unreadLabel(item);
  if (!unread) return logo;
  return {
    ...logo,
    "data-unread": "",
    style: {
      ...logo.style,
      "--chat-history-unread-label": JSON.stringify(unread),
    } as CSSProperties,
  };
}

export interface CarbonChatHistoryProps {
  sections: readonly ChatHistorySection[];
  collapsedGroups: ReadonlySet<string>;
  openProjects: readonly OpenProject[];
  database: string | null;
  /** An app action is running; project and database actions wait for it. */
  busy?: boolean | undefined;
  navigation: NavigationActions;
  onClose(): void;
  onOpenProject(): void;
  onConnectDatabase(mode: import("../bridge/index.js").DatabaseMode): void;
  stayOnPage?: boolean | undefined;
  idPrefix?: string | undefined;
  onConversationActivated?: ((item: ChatHistoryItem) => void) | undefined;
  onNewChatStarted?: (() => void) | undefined;
}

export default function CarbonChatHistory({
  sections,
  collapsedGroups,
  openProjects,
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
}: CarbonChatHistoryProps) {
  const [query, setQuery] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [newChatOpen, setNewChatOpen] = useState(false);
  // A reorder shown before the host confirms it: kept while the request runs and, once it
  // succeeded, until the next snapshot replaces `base`. A failure reverts it.
  const [optimistic, setOptimistic] = useState<
    | { sectionId: string; ids: string[]; base: readonly ChatHistorySection[]; inFlight: boolean }
    | undefined
  >(undefined);
  const [drag, setDrag] = useState<ChatDrag | undefined>(undefined);
  const [dropLine, setDropLine] = useState<{ id: string; edge: DropEdge } | undefined>(undefined);
  const shown = useMemo(
    () =>
      optimistic && (optimistic.inFlight || optimistic.base === sections)
        ? sections.map((section) =>
            section.id === optimistic.sectionId
              ? { ...section, items: applyChatOrder(section.items, optimistic.ids) }
              : section,
          )
        : sections,
    [sections, optimistic],
  );

  const searching = query.trim().length > 0;
  const searchMatches = useMemo(
    () => (searching ? filterChatHistoryItems(shown, query) : []),
    [shown, query, searching],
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

  const reorder = (projectId: string, sectionId: string, ids: string[]) => {
    const next = { sectionId, ids, base: sections, inFlight: true };
    setOptimistic(next);
    void navigation
      .chatAction({ type: "reorder", projectId, ids }, navOptions)
      .then((done) => setOptimistic(done ? { ...next, inFlight: false } : undefined));
  };
  const moveItem = (item: ChatHistoryItem, kind: ChatMoveKind) => {
    const place = reorderable(shown, item.id);
    const ids = place && !navigation.pending && chatMove(place.ids, item.id, kind);
    if (place && ids) reorder(place.projectId, place.sectionId, ids);
  };
  const endDrag = () => {
    setDrag(undefined);
    setDropLine(undefined);
  };

  const renameItem = (item: ChatHistoryItem) => setRenamingId(item.id);
  const archiveItem = (item: ChatHistoryItem) => {
    setRenamingId(null);
    void navigation.chatAction({ type: "archive", id: item.id }, navOptions);
  };
  useItemSource(
    conversationItemSource(
      () => shown,
      () => navigation.pending,
      {
        rename: renameItem,
        archive: archiveItem,
        open: activateItem,
        move: moveItem,
      },
    ),
  );

  const renderPanelItem = (item: ChatHistoryItem, section?: ChatHistorySection) => {
    // Project chats of an open project move within it, by drag, the row menu or Alt+Up/Down.
    const place = section?.projectId && item.canManage ? reorderable(shown, item.id) : undefined;
    const actions = item.canManage
      ? [
          {
            text: "Rename",
            disabled: navigation.pending,
            onClick: () => {},
          },
          ...(place
            ? chatMoveMenuItems(place.ids, item.id, navigation.pending).map((move) => ({
                ...move,
                onClick: () => {},
              }))
            : []),
          {
            text: "Archive",
            delete: true,
            disabled: navigation.pending,
            ...(place ? { divider: true } : {}),
            onClick: () => {},
          },
        ]
      : [];
    const draggable = !!place && !item.disabled && !navigation.pending && renamingId !== item.id;
    const dropProps =
      section?.kind === "project" && section.projectId
        ? {
            onDragOver: (event: DragEvent<HTMLElement>) => {
              if (!event.dataTransfer.types.includes(CHAT_DRAG_TYPE)) return;
              const drop = chatDrop(
                section.items,
                section.id,
                drag,
                item.id,
                dropEdge(event.clientY, event.currentTarget.getBoundingClientRect()),
              );
              if (!drop) {
                if (dropLine) setDropLine(undefined);
                return;
              }
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              if (dropLine?.id !== drop.line.id || dropLine.edge !== drop.line.edge)
                setDropLine(drop.line);
            },
            onDragLeave: (event: DragEvent<HTMLElement>) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                setDropLine(undefined);
            },
            onDrop: (event: DragEvent<HTMLElement>) => {
              const drop = chatDrop(
                section.items,
                section.id,
                drag,
                item.id,
                dropEdge(event.clientY, event.currentTarget.getBoundingClientRect()),
              );
              endDrag();
              if (!drop || !section.projectId || navigation.pending) return;
              event.preventDefault();
              reorder(section.projectId, section.id, drop.ids);
            },
          }
        : {};
    const dragProps =
      draggable && place
        ? {
            draggable: true,
            onDragStart: (event: DragEvent<HTMLElement>) => {
              event.dataTransfer.setData(CHAT_DRAG_TYPE, item.id);
              event.dataTransfer.effectAllowed = "move";
              setDrag({ sectionId: place.sectionId, id: item.id });
            },
            onDragEnd: endDrag,
          }
        : {};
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
        {...(item.kind === "new-project-session" ? {} : itemAttributes("conversation", item.id))}
        {...historyRowProps(item)}
        {...dragProps}
        {...dropProps}
        data-dragging={drag?.id === item.id ? "" : undefined}
        data-drop-edge={dropLine?.id === item.id ? dropLine.edge : undefined}
        data-working={item.working ? "" : undefined}
        name={renamingId === item.id ? item.rawLabel : item.label}
        selected={item.selected}
        rename={renamingId === item.id}
        actions={actions}
        overflowMenuLabel={`Actions for ${item.rawLabel}`}
        onSelected={() => activateItem(item)}
        onMenuAction={(event: Event) => {
          const detail = (event as CustomEvent<{ action?: string }>).detail;
          const move = chatMoveForAction(detail?.action);
          if (detail?.action === "Rename") renameItem(item);
          else if (detail?.action === "Archive") archiveItem(item);
          else if (move) moveItem(item, move);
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
        {!item.canManage && <span slot="actions" hidden />}
      </HistoryPanelItem>
    );
  };

  return (
    <>
      <HistoryShell className="carbon-chat-history-shell">
        <HistoryHeader
          headerTitle="Chats"
          showCloseAction
          closeButtonLabel="Close chat history"
          onClose={onClose}
        />
        <HistoryToolbar
          newChatLabel="New chat"
          searchAttributes={searchAttributes}
          onSearchInput={(event: Event) => {
            const detail = (event as CustomEvent<{ value?: string }>).detail;
            setQuery(typeof detail?.value === "string" ? detail.value : "");
          }}
          onNewChatClick={() => {
            if (openProjects.length === 0 && database && !busy) {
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
                      {...historyRowProps(item)}
                      data-working={item.working ? "" : undefined}
                      name={item.label}
                      date={item.groupLabel}
                      onSelected={() => activateItem(item)}
                    />
                  ))
                ) : (
                  <p className="chat-history-empty">No matching chats.</p>
                )
              ) : (
                shown.flatMap((section) => {
                  if (
                    section.kind === "custom-agents" ||
                    (section.kind === "relay" && section.items.length === 1 && section.items[0])
                  ) {
                    return section.items.map((item) => renderPanelItem(item));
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
                      >
                        {section.kind === "project" && <Icon name="folder" slot="title-icon" />}
                        {section.items.map((item) => renderPanelItem(item, section))}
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
                      >
                        <Icon name="folder" slot="title-icon" />
                        {section.items.map((item) => renderPanelItem(item, section))}
                      </HistoryPanelMenu>
                    </li>,
                  ];
                })
              )}
            </HistoryPanelItems>
            {!searching && (
              <section className="chat-history-projects-bar" aria-label="Projects">
                <div className="chat-history-projects-header">
                  <AppButton
                    type="button"
                    variant="quiet"
                    className="chat-history-add-project"
                    disabled={navigation.pending || busy || !database}
                    onClick={onOpenProject}
                  >
                    <Icon name="add" />
                    Add Project
                  </AppButton>
                </div>
                {openProjects.length === 0 && (
                  <p className="chat-history-projects-empty">
                    {database
                      ? "No projects open yet."
                      : "Connect to a database to open a project."}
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
            {openProjects.length > 0 ? (
              <div className="chat-history-project-list">
                <p className="chat-history-modal-heading">Open projects</p>
                <ul className="chat-history-projects" aria-label="Open projects">
                  {openProjects.map((project) => {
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
                            aria-label={`Close Project ${name}`}
                            onClick={() => {
                              setNewChatOpen(false);
                              void navigation.projectAction({
                                type: "stop-folder",
                                projectId: project.id,
                              });
                            }}
                          >
                            Close Project
                          </AppButton>
                          <AppButton
                            type="button"
                            variant="quiet"
                            className="destructive"
                            disabled={navigation.pending}
                            aria-label={`Remove Project ${name}`}
                            title="Close the project and remove it from recent projects. Its folder, chats and runs are kept."
                            onClick={() => {
                              setNewChatOpen(false);
                              void navigation.projectAction({
                                type: "remove",
                                projectId: project.id,
                              });
                            }}
                          >
                            <Icon name="trash-can" />
                            Remove Project
                          </AppButton>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <p className="chat-history-modal-empty">
                {database
                  ? "Open a project folder to start a project session."
                  : "Connect to a database to open a project folder."}
              </p>
            )}
            <div className="chat-history-modal-footer">
              {database ? (
                <AppButton
                  type="button"
                  className="primary"
                  disabled={navigation.pending || busy}
                  onClick={() => {
                    setNewChatOpen(false);
                    onOpenProject();
                  }}
                >
                  <Icon name="folder" />
                  Open Project Folder
                </AppButton>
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
