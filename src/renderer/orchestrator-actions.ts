import { useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  ApplicationClient,
  OrchestrationChatAction,
  OrchestrationChatResult,
} from "../bridge/index.js";
import { UnknownChatOutcome } from "./browser-client.js";
import { errorMessage } from "./error-message.js";
import { ScopeLifetime } from "./scope-lifetime.js";

interface State {
  pending: OrchestrationChatAction["type"] | null;
  error: string;
}

/** Conversation actions never inherit the active project's worker recovery policy. */
export class OrchestratorActions extends ScopeLifetime {
  private state: State = { pending: null, error: "" };
  private listeners = new Set<() => void>();
  constructor(
    private api: Pick<ApplicationClient, "orchestrationChatAction">,
    identity: string,
    private enabled: boolean,
  ) {
    super(identity);
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(state: State) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  override dispose() {
    super.dispose();
    this.publish({ ...this.state, pending: null });
  }
  setError = (error: string) => {
    if (this.capture()()) this.publish({ ...this.state, error });
  };
  action = async (
    request: OrchestrationChatAction,
    receive?: (result: NonNullable<OrchestrationChatResult>) => void,
    queuedImage = false,
  ): Promise<boolean> => {
    const { accepted, current, result } = await this.dispatch(request, queuedImage);
    if (current() && result) receive?.(result);
    return accepted && current();
  };
  /** A shared draft can outlive this view. Only view effects depend on current(). */
  dispatch = async (request: OrchestrationChatAction, queuedImage = false) => {
    const current = this.capture();
    const refused = { accepted: false, unknown: false, current, result: undefined };
    if (!this.enabled || !current() || this.state.pending !== null) return refused;
    // Image receipts can take a whole turn. Leave Stop and subsequent messages
    // available, including when the image came from the queue.
    const detached =
      (request.type === "send" && !!request.images?.length) ||
      (request.type === "send-queued-now" && queuedImage);
    this.publish({ pending: detached ? null : request.type, error: "" });
    try {
      const result = await this.api.orchestrationChatAction(request);
      return { accepted: true, unknown: false, current, result };
    } catch (cause) {
      if (current()) this.setError(errorMessage(cause));
      return { ...refused, unknown: cause instanceof UnknownChatOutcome };
    } finally {
      if (!detached && current()) this.publish({ ...this.state, pending: null });
    }
  };
}
export function useOrchestratorActions(
  api: ApplicationClient,
  database: string | null,
  key: string,
  applicationOwned = false,
) {
  const orchestrationChatAction = api.orchestrationChatAction;
  const identity = JSON.stringify([applicationOwned ? null : database, key]);
  const enabled = database !== null || applicationOwned;
  const owner = useMemo(
    () => new OrchestratorActions({ orchestrationChatAction }, identity, enabled),
    [orchestrationChatAction, identity, enabled],
  );
  useEffect(() => {
    owner.activate();
    return () => owner.dispose();
  }, [owner]);
  const state = useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  return { ...state, action: owner.action, dispatch: owner.dispatch, setError: owner.setError };
}
