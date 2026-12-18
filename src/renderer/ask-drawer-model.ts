import type { AgentSetupSnapshot, OrchestrationChat } from "../bridge/index.js";
import type { AskPage } from "./ask-store.js";

/** The Ask drawer's element id, which the header's Ask button controls. */
export const ASK_DRAWER_ID = "ask-drawer";

/** The built-in Relay chat, which the Ask drawer shows; undefined until Relay is listed. */
export const askRelayChat = (chats: readonly OrchestrationChat[]): OrchestrationChat | undefined =>
  chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);

/** The chat of spec `specId`: its open chat, else the one closed when the spec merged. */
export function askSpecChat(
  chats: readonly OrchestrationChat[],
  specId: string,
): OrchestrationChat | undefined {
  const own = chats.filter((chat) => chat.kind === "project" && chat.spec?.id === specId);
  return own.find((chat) => !chat.archived) ?? own[0];
}

/** The open Work Owners, as the drawer's menu lists them beside Relay. */
const openSpecChats = (chats: readonly OrchestrationChat[]): OrchestrationChat[] =>
  chats.filter((chat) => chat.kind === "project" && !!chat.spec?.id && !chat.archived);

/**
 * The saved spec whose Work Owner the offered page shows: the spec on a spec page, or the one a
 * Factory build builds; undefined elsewhere and on a spec not yet created.
 */
export const askPageSpec = (page: AskPage | undefined): string | undefined =>
  page?.specId ?? (page?.page.kind === "spec" ? page.page.specId : undefined);

/** What the drawer shows: Relay, a spec's Work Owner, or the offer to start the shown spec's. */
export type AskShown =
  | { kind: "relay"; chat: OrchestrationChat | undefined }
  | { kind: "spec"; chat: OrchestrationChat }
  | { kind: "start"; specId: string; project: string };

/**
 * The chat the drawer shows: the one the person picked from its menu while it is still listed,
 * else the shown spec's Work Owner (or the offer to start it), else Relay.
 */
export function askShown(
  chats: readonly OrchestrationChat[],
  page: AskPage | undefined,
  choice: string | undefined,
): AskShown {
  const relay = askRelayChat(chats);
  if (choice !== undefined) {
    if (relay && choice === relay.conversationId) return { kind: "relay", chat: relay };
    const picked = chats.find(
      (chat) => chat.kind === "project" && chat.spec?.id && chat.run?.id === choice,
    );
    if (picked) return { kind: "spec", chat: picked };
  }
  const specId = askPageSpec(page);
  if (specId && page && "project" in page.page) {
    const own = askSpecChat(chats, specId);
    return own
      ? { kind: "spec", chat: own }
      : { kind: "start", specId, project: page.page.project };
  }
  return { kind: "relay", chat: relay };
}

/**
 * The request that loads the shown Work Owner's saved history, as opening it on the Chats page
 * does; undefined for Relay, which loads its own, and for a chat closed when its spec merged.
 */
export function askHistoryRequest(
  shown: AskShown,
): { type: "open"; projectId: string; id: string } | undefined {
  if (shown.kind !== "spec" || shown.chat.archived) return undefined;
  const { projectId } = shown.chat;
  const id = shown.chat.run?.id;
  return projectId && id ? { type: "open", projectId, id } : undefined;
}

/** The drawer menu's choices: Relay, the shown spec's Work Owner, then the other open ones. */
export function askChoices(
  chats: readonly OrchestrationChat[],
  shown: AskShown,
  title: (chat: OrchestrationChat) => string,
): { id: string; label: string }[] {
  const relay = askRelayChat(chats);
  const specs = openSpecChats(chats);
  if (shown.kind === "spec" && !specs.includes(shown.chat)) specs.unshift(shown.chat);
  return [
    ...(relay?.conversationId ? [{ id: relay.conversationId, label: "Relay" }] : []),
    ...specs.flatMap((chat) => (chat.run?.id ? [{ id: chat.run.id, label: title(chat) }] : [])),
  ];
}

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

/** The parts of a key event that decide whether Escape closes the drawer. */
export interface EscapeKey {
  key: string;
  defaultPrevented: boolean;
  isComposing?: boolean | undefined;
  target: { closest(selector: string): unknown; getAttribute?(name: string): string | null };
}

// A menu, list box or dialog inside the drawer takes Escape first, and so does an open dropdown.
const OWNS_ESCAPE = '[role="menu"], [role="listbox"], [role="dialog"], dialog';

/** Escape closes the drawer unless something inside it is using the key. */
export function closesOnEscape(event: EscapeKey): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return false;
  if (event.target.getAttribute?.("aria-expanded") === "true") return false;
  return !event.target.closest(OWNS_ESCAPE);
}

interface Focusable {
  focus(): void;
  isConnected?: boolean;
}

/**
 * Where focus goes once the drawer closes: back to what had it before the drawer opened, if focus
 * is still inside the drawer (or lost with it) and that element is still on the page.
 */
export function focusToReturn(
  previous: Focusable | null | undefined,
  active: unknown,
  inDrawer: (element: unknown) => boolean,
  body: unknown,
): Focusable | undefined {
  if (!previous || previous.isConnected === false) return undefined;
  if (active && active !== body && !inDrawer(active)) return undefined;
  return previous;
}

/** What to focus when the drawer opens: its message box when it can take text, else the drawer. */
export function openingFocus<T extends Focusable>(
  root: T & { querySelector(selector: string): T | null },
): T {
  return root.querySelector("textarea:not([disabled])") ?? root;
}

/**
 * The drawer's focus while it is open: focus moves in on the next frame, and the returned cleanup
 * hands focus back as `focusToReturn` says.
 */
export function askFocusLifecycle<T extends Focusable>(
  root: T & { querySelector(selector: string): T | null; contains(other: unknown): boolean },
  page: { activeElement: unknown; body: unknown },
  frames: { request(callback: () => void): number; cancel(frame: number): void },
): () => void {
  const previous = page.activeElement as Focusable | null;
  const frame = frames.request(() => openingFocus(root).focus());
  return () => {
    frames.cancel(frame);
    focusToReturn(
      previous,
      page.activeElement,
      (active) => root.contains(active),
      page.body,
    )?.focus();
  };
}

/** The browser's animation frames, as `askFocusLifecycle` takes them. */
export const animationFrames = {
  request: (callback: () => void) => requestAnimationFrame(callback),
  cancel: (frame: number) => cancelAnimationFrame(frame),
};
