import { useEffect, useRef, useState } from "react";
import type {
  ApplicationClient,
  DesktopRun,
  OpenProject,
  OrchestrationChat,
  ProjectAction,
} from "../bridge/index.js";
import {
  type ChatRequest,
  canOpenChat,
  conversationId,
  openedChat,
  relayChatKey,
  shownChatKey,
} from "./chats.js";
import { errorMessage } from "./error-message.js";
import { type PageId, resolvePage, type SettingsSectionId } from "./navigation.js";
import type { Current, Settle } from "./navigation-history.js";
import type { NavigationTarget } from "./navigation-tree.js";
import type { ShownChat } from "./shown-view.js";
import type { PageTabs } from "./tabs.js";

export type NavigationIntent = NavigationTarget | { kind: "new-conversation" };

export interface NavigationOptions {
  /** Keep the current page active instead of switching to the full Chat tab. */
  stayOnPage?: boolean;
  /** A document that requested this chat can be superseded while history loads. */
  stillWanted?: () => boolean;
}

interface Context {
  onNavigate?(target: NavigationIntent): [Settle, Current] | undefined;
  api: ApplicationClient;
  tabs: PageTabs;
  database: string | null;
  databaseEpoch: number | undefined;
  projects: readonly OpenProject[];
  chats: readonly OrchestrationChat[];
  runs: readonly DesktopRun[];
  selectedId: string | undefined;
  onPage(id: PageId): void;
  onSection(id: SettingsSectionId | null): void;
  selectWorker(
    id: string | undefined,
    projectId?: string | null,
    current?: () => boolean,
  ): undefined | Promise<boolean>;
  onArchived(): void;
  onProjectPending?(pending: boolean): void;
  /** Shows a chat in this window, by its event key; undefined follows the backend's chat. */
  showChat?(key: string | undefined): void;
}

export function createNavigationActions(
  read: () => Context,
  status: (pending: boolean, error: string, projectPending: boolean, blocking?: boolean) => void,
  reveal: (target: NavigationTarget) => void = () => {},
) {
  let pending = false;
  let serial = 0;
  const scope = () => JSON.stringify([read().database, read().databaseEpoch]);
  // A caller may need to provision a destination before it can ask us to open it.
  const checkpoint = () => {
    const ticket = serial;
    const owner = scope();
    const { active, requested, empty } = read().tabs;
    return () => {
      const tabs = read().tabs;
      return (
        ticket === serial &&
        owner === scope() &&
        tabs.active === active &&
        tabs.requested === requested &&
        tabs.empty === empty
      );
    };
  };
  async function run(
    operation: (current: () => boolean) => Promise<void>,
    success?: () => void,
    projectPending = false,
    valid: () => boolean = () => true,
    blocking = true,
    target?: NavigationIntent,
  ) {
    if (pending) return false;
    pending = true;
    ++serial;
    const unchanged = checkpoint();
    const current = () => unchanged() && valid();
    const expectation = target ? read().onNavigate?.(target) : undefined;
    let succeeded = false;
    status(true, "", projectPending, blocking);
    try {
      await operation(current);
      if (!current()) return false;
      success?.();
      succeeded = true;
      return true;
    } catch (cause) {
      if (current()) status(true, errorMessage(cause), projectPending, blocking);
      return false;
    } finally {
      expectation?.[0](succeeded);
      pending = false;
      status(false, "", false);
    }
  }
  const chatAction = (request: ChatRequest, options?: NavigationOptions) => {
    const stayOnPage = options?.stayOnPage === true;
    const before = read();
    const relay = before.chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);
    const relayId = relay && conversationId(relay);
    const id = "id" in request ? request.id : undefined;
    if (
      !before.database &&
      !before.chats.some((chat) => chat.kind === "relay" && conversationId(chat) === id)
    )
      return Promise.resolve(false);
    const archiveCurrent =
      request.type === "archive" &&
      id === before.selectedId &&
      (before.tabs.active === "chat" || stayOnPage);
    // A chat opens in this window without moving any selection in the backend: a project chat
    // loads its history first, and Relay's chats have nothing to load.
    const opened =
      request.type === "show"
        ? before.chats.find(
            (chat) => (chat.kind === "relay" || chat.projectId) && canOpenChat(chat, request.id),
          )
        : undefined;
    // The chat a `new` made, which this window then shows.
    let created: ShownChat;
    // Relay and already-open Custom Assistant chats require no backend work: switching
    // synchronously avoids flipping `busy` (which blinks header Back/Forward) or yielding a frame.
    if (request.type === "show" && opened?.kind === "relay") {
      if (pending || options?.stillWanted?.() === false) return Promise.resolve(false);
      ++serial;
      const expectation = stayOnPage
        ? undefined
        : before.onNavigate?.({ kind: "conversation", id: request.id });
      before.selectWorker(undefined, null);
      before.showChat?.(shownChatKey(opened));
      reveal({ kind: "conversation", id: request.id });
      if (!stayOnPage) before.onPage("chat");
      expectation?.[0](true);
      return Promise.resolve(true);
    }
    return run(
      async () => {
        if (request.type === "show") {
          if (!opened) throw new Error("This chat can no longer be opened");
          if (opened.kind !== "relay" && opened.projectId)
            await before.api.orchestrationChatAction({
              type: "open",
              projectId: opened.projectId,
              id: request.id,
            });
        } else created = openedChat(await before.api.orchestrationChatAction(request));
      },
      () => {
        if (archiveCurrent) {
          // Relay's chat takes the archived chat's place.
          read().showChat?.(relay ? shownChatKey(relay) : undefined);
          read().onArchived();
          read().selectWorker(undefined, null);
          if (relayId) reveal({ kind: "conversation", id: relayId });
          if (!stayOnPage) read().onPage("chat");
        } else if (request.type === "show" || request.type === "new") {
          const projectId =
            request.type === "new"
              ? request.projectId
              : before.chats.find((chat) => conversationId(chat) === request.id)?.projectId;
          read().selectWorker(undefined, projectId ?? null);
          // A new chat that has no run yet is the one the backend reports.
          read().showChat?.(opened ? shownChatKey(opened) : created);
          if (request.type === "show") reveal({ kind: "conversation", id: request.id });
          if (!stayOnPage) read().onPage("chat");
        }
      },
      false,
      () => {
        if (options?.stillWanted?.() === false) return false;
        if (request.type === "show")
          return read().chats.some((chat) => canOpenChat(chat, request.id));
        // A campaign's project may have been loaded for this, before its snapshot arrives.
        if (request.type === "new" && request.projectId && !request.campaign)
          return read().projects.some((project) => project.id === request.projectId);
        return true;
      },
      request.type !== "show",
      stayOnPage
        ? undefined
        : request.type === "show"
          ? { kind: "conversation", id: request.id }
          : request.type === "new"
            ? { kind: "new-conversation" }
            : undefined,
    );
  };
  const open = async (target: NavigationTarget, options?: NavigationOptions) => {
    const stayOnPage = options?.stayOnPage === true;
    const context = read();
    switch (target.kind) {
      case "custom-agent": {
        const existing = context.chats.find(
          (chat) =>
            chat.kind === "relay" &&
            chat.customAgentId === target.id &&
            !chat.archived &&
            conversationId(chat) !== undefined,
        );
        const existingId = existing && conversationId(existing);
        if (existingId) return chatAction({ type: "show", id: existingId }, options);
        return run(
          async () => {
            if (!context.api.customAgent) throw new Error("Custom assistants are unavailable");
            await context.api.customAgent({ type: "open", id: target.id });
          },
          () => {
            read().selectWorker(undefined, null);
            read().showChat?.(relayChatKey(target.id));
            if (!stayOnPage) read().onPage("chat");
            reveal(target);
          },
          false,
          () => true,
          false,
          stayOnPage ? undefined : target,
        );
      }
      case "page":
        ++serial;
        // Settings, and the retired pages it took over, open with no section: the Settings
        // list in the Primary Sidebar shows beside it.
        if (resolvePage(target.id) === "settings") context.onSection(null);
        context.onPage(target.id);
        return true;
      case "settings":
        ++serial;
        context.onSection(target.id);
        context.onPage("settings");
        return true;
      case "conversation":
        if (context.chats.some((chat) => canOpenChat(chat, target.id)))
          return chatAction({ type: "show", id: target.id }, options);
        if (!pending && context.runs.some((run) => run.record.id === target.id)) {
          const worker = context.runs.find((run) => run.record.id === target.id);
          if (!worker?.relay && !context.database) return false;
          return run(
            async (current) => {
              if ((await context.selectWorker(target.id, undefined, current)) === false)
                throw new Error("Could not open the conversation.");
            },
            () => {
              reveal(target);
              if (!stayOnPage) read().onPage("chat");
            },
            false,
            () => read().runs.some((run) => run.record.id === target.id),
            false,
            stayOnPage ? undefined : target,
          );
        }
        return false;
    }
  };
  return {
    open,
    chatAction,
    checkpoint,
    projectAction: (request: ProjectAction) => run(async () => read().api.projectAction(request)),
    invalidate: () => {
      ++serial;
    },
  };
}

export function useNavigationActions(context: Context) {
  const mounted = useRef(true);
  const latest = useRef(context);
  latest.current = context;
  const [state, setState] = useState<{
    pending: boolean;
    /** Any navigation is in flight, including non-blocking selections that ignore new clicks. */
    busy: boolean;
    error: string;
    projectPending: boolean;
    destination?: NavigationTarget;
    expectedConversation?: NavigationTarget | undefined;
  }>({ pending: false, busy: false, error: "", projectPending: false });
  const [actions] = useState(() =>
    createNavigationActions(
      () => latest.current,
      (pending, error, projectPending, blocking = true) => {
        // Suspend selected details before project selection can publish a different owner.
        latest.current.onProjectPending?.(projectPending);
        if (mounted.current)
          setState((previous) => ({
            ...previous,
            pending: pending && blocking,
            busy: pending,
            projectPending,
            error: pending ? error : previous.error,
          }));
      },
      (destination) => {
        if (mounted.current)
          setState((previous) => ({
            ...previous,
            destination,
            expectedConversation:
              destination.kind === "custom-agent" || destination.kind === "conversation"
                ? destination
                : undefined,
          }));
      },
    ),
  );
  const expected = state.expectedConversation;
  // IPC completion can precede the app-stream selection update. Never expose the old composer.
  const conversationPending =
    expected?.kind === "custom-agent"
      ? !context.chats.some(
          (chat) =>
            chat.customAgentId === expected.id &&
            conversationId(chat) !== undefined &&
            conversationId(chat) === context.selectedId,
        )
      : expected?.kind === "conversation" && context.selectedId !== expected.id;
  useEffect(() => {
    if (expected && !conversationPending)
      setState((previous) =>
        previous.expectedConversation === expected
          ? { ...previous, expectedConversation: undefined }
          : previous,
      );
  }, [expected, conversationPending]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      actions.invalidate();
    };
  }, [actions]);
  return { ...actions, ...state, conversationPending };
}

export type NavigationActions = ReturnType<typeof useNavigationActions>;
