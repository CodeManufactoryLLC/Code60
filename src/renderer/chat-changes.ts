import { useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  ApplicationClient,
  ChatChangesAction,
  ChatChangesView,
  OrchestrationChat,
} from "../bridge/index.js";
import type { SessionNotice } from "./chat-timeline.js";
import { errorMessage } from "./error-message.js";

type Operation = Exclude<ChatChangesAction["type"], "status">;
type Address = Omit<ChatChangesAction, "type">;
export interface ChatChangesState {
  view: ChatChangesView | undefined;
  /** Files written by an application made from this page, until the next change. */
  applied: number | undefined;
  busy: boolean;
  error: string;
}

const files = (count: number) => `${count} ${count === 1 ? "file" : "files"}`;
const named = (paths: readonly string[], total: number) => {
  const shown = paths.slice(0, 5).join(", ");
  return total > 5 ? `${shown} and ${total - 5} more` : shown;
};

/**
 * What stands between this conversation's working tree and the project folder, as transcript
 * notices. Each notice ID names the one action that resolves it.
 */
export function chatChangesNotices(state: ChatChangesState): SessionNotice[] {
  const view = state.view;
  const notices: SessionNotice[] = state.error
    ? [{ id: "changes-error", tone: "error", text: state.error }]
    : [];
  if (!view?.available) return notices;
  if (view.recovery)
    return [
      ...notices,
      {
        id: "changes-recover",
        tone: "error",
        text: "Applying to the project folder was interrupted. Recover it before applying again.",
      },
    ];
  if (view.conflicts.length)
    notices.push({
      id: "changes-conflict",
      tone: "warning",
      text: `Nothing was applied: ${files(view.conflicts.length)} in this conversation's working tree conflict with the project folder (${named(
        view.conflicts.map((conflict) => conflict.path),
        view.conflicts.length,
      )}).`,
    });
  else if (view.pendingCount)
    notices.push({
      id: "changes-pending",
      tone: "info",
      text: `${files(view.pendingCount)} changed in this conversation's working tree and not in the project folder: ${named(view.pending, view.pendingCount)}.`,
    });
  else if (state.applied && view.undoable)
    notices.push({
      id: "changes-applied",
      tone: "info",
      text: `Applied ${files(state.applied)} to the project folder.`,
    });
  return notices;
}

/** Reads and applies one conversation's working tree. Main owns every guard and confirmation. */
export class ChatChanges {
  private state: ChatChangesState = { view: undefined, applied: undefined, busy: false, error: "" };
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  constructor(
    private readonly api: Pick<ApplicationClient, "chatChanges">,
    private readonly address: Address | undefined,
  ) {}
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = () => this.state;
  dispose(): void {
    this.disposed = true;
  }
  private set(next: Partial<ChatChangesState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }
  /** A pushed hint says the tree or its application changed; an earlier result is then stale. */
  readonly refresh = async (): Promise<void> => {
    if (!this.address || this.state.busy) return;
    try {
      const view = await this.api.chatChanges({ ...this.address, type: "status" });
      if (!this.state.busy)
        this.set({ view, ...(view.pendingCount ? { applied: undefined } : {}) });
    } catch (cause) {
      this.set({ error: errorMessage(cause) });
    }
  };
  readonly run = async (type: Operation): Promise<void> => {
    if (!this.address || this.state.busy) return;
    this.set({ busy: true, error: "" });
    try {
      const view = await this.api.chatChanges({ ...this.address, type });
      this.set({ view, applied: type === "apply" ? view.applied || undefined : undefined });
    } catch (cause) {
      this.set({ error: errorMessage(cause) });
    } finally {
      this.set({ busy: false });
    }
  };
}

export function useChatChanges(
  api: ApplicationClient,
  chat: OrchestrationChat | undefined,
  active: boolean,
) {
  const chatChanges = api.chatChanges;
  const integration = chat?.integration;
  const chatId = chat?.run?.id;
  const identity = JSON.stringify(
    integration && chatId
      ? [integration.project, integration.projectId, integration.databaseEpoch, chatId]
      : null,
  );
  const owner = useMemo(() => {
    const address = JSON.parse(identity) as [string, string?, number?, string?] | null;
    return new ChatChanges(
      { chatChanges },
      address
        ? {
            project: address[0],
            ...(address[1] === undefined || address[2] === undefined
              ? {}
              : { projectId: address[1], databaseEpoch: address[2] }),
            chatId: address[3] as string,
          }
        : undefined,
    );
  }, [chatChanges, identity]);
  useEffect(() => () => owner.dispose(), [owner]);
  const revision = integration?.revision;
  // biome-ignore lint/correctness/useExhaustiveDependencies: The pushed revision is the only refresh signal.
  useEffect(() => {
    if (active) void owner.refresh();
  }, [owner, active, revision]);
  const state = useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  return { state, notices: chatChangesNotices(state), run: owner.run };
}
