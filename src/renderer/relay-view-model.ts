import type { AgentSetupSnapshot, OrchestrationChat } from "../bridge/index.js";

/** The Relay view's element id: Relay's chat in the Primary Sidebar, chosen by the Relay icon. */
export const RELAY_VIEW_ID = "relay-view";

/** The built-in Relay chat, which the Relay view shows; undefined until Relay is listed. */
export const askRelayChat = (chats: readonly OrchestrationChat[]): OrchestrationChat | undefined =>
  chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);

/** The providers an orchestrator chat can switch to, as the composer's provider menu lists them. */
export function connectedProviders(
  setup: Pick<AgentSetupSnapshot, "enabled" | "providers"> | undefined,
): { id: string; name: string; logo: string }[] {
  if (!setup?.enabled.length) return [];
  const byId = new Map(setup.providers.map((provider) => [provider.id, provider]));
  return setup.enabled.map((id) => {
    const info = byId.get(id);
    return { id, name: info?.name ?? id, logo: info?.logo ?? id };
  });
}

interface Focusable {
  focus(options?: FocusOptions): void;
}

/** What to focus when Relay is asked for: its message box when it can take text, else the view. */
export function openingFocus<T extends Focusable>(
  root: T & { querySelector(selector: string): T | null },
): T {
  return root.querySelector("textarea:not([disabled])") ?? root;
}

/**
 * Focuses the Relay view's message box once the Primary Sidebar has put the view in the page
 * (`later`: a microtask, after the commit's layout effects and before the frame paints), without
 * scrolling anything. Returns the function that cancels it.
 */
export function focusRelayLater<T extends Focusable>(
  root: () => (T & { querySelector(selector: string): T | null }) | null,
  later: (run: () => void) => void,
): () => void {
  let cancelled = false;
  later(() => {
    const element = cancelled ? null : root();
    if (element) openingFocus(element).focus({ preventScroll: true });
  });
  return () => {
    cancelled = true;
  };
}
