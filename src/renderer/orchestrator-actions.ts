import { useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  ApplicationClient,
  OrchestrationChatAction,
  OrchestrationChatResult,
} from "../bridge/index.js";
import { errorMessage, UnknownOutcomeError } from "./error-message.js";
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
  ): Promise<boolean> => (await this.outcome(request, receive, queuedImage)) === "accepted";
  /**
   * Like `action`, but tells a refusal from an outcome that could not be confirmed, which must
   * neither restore a draft for resending nor drop what the request carried.
   */
  outcome = async (
    request: OrchestrationChatAction,
    receive?: (result: NonNullable<OrchestrationChatResult>) => void,
    queuedImage = false,
  ): Promise<"accepted" | "refused" | "unknown"> => {
    const current = this.capture();
    if (!this.enabled || !current() || this.state.pending !== null) return "refused";
    // Image receipts can take a whole turn. Leave Stop and subsequent messages
    // available, including when the image came from the queue.
    const detached =
      (request.type === "send" && !!request.images?.length) ||
      (request.type === "send-queued-now" && queuedImage);
    this.publish({ pending: detached ? null : request.type, error: "" });
    try {
      const result = await this.api.orchestrationChatAction(request);
      if (current() && result) receive?.(result);
      return current() ? "accepted" : "refused";
    } catch (cause) {
      if (current()) this.setError(errorMessage(cause));
      return cause instanceof UnknownOutcomeError ? "unknown" : "refused";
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
  return { ...state, action: owner.action, outcome: owner.outcome, setError: owner.setError };
}
