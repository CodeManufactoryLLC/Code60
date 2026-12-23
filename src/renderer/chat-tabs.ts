/**
 * The chats open as tabs in one window. A chat chosen with a plain click shows in the single
 * preview tab, replacing whichever chat was there; a kept tab stays until it is closed.
 */
interface ChatTab {
  /** The chat's history id: a conversation's or a worker's. */
  id: string;
  kept: boolean;
}

export interface ChatTabs {
  entries: readonly ChatTab[];
}

export const emptyChatTabs: ChatTabs = { entries: [] };

export type ChatTabAction =
  /** A chat became the one shown. `how` is what the person asked for when choosing it. */
  | { type: "show"; id: string; from?: string | undefined; how?: TabIntent | undefined }
  | { type: "keep" | "close"; id: string }
  | { type: "move"; id: string; to: number }
  /** Drops tabs whose chats no longer exist, except the shown one. */
  | { type: "prune"; known: ReadonlySet<string>; shown?: string | undefined };

/** `keep`: keep the chosen chat's tab. `new`: open it beside the current tab, kept. */
export type TabIntent = "keep" | "new";

export function updateChatTabs(state: ChatTabs, action: ChatTabAction): ChatTabs {
  const { entries } = state;
  const index = "id" in action ? entries.findIndex((tab) => tab.id === action.id) : -1;
  const keep = (at: number) =>
    entries[at]?.kept === false
      ? { entries: entries.map((tab, i) => (i === at ? { ...tab, kept: true } : tab)) }
      : state;
  switch (action.type) {
    case "show": {
      if (index !== -1) return action.how ? keep(index) : state;
      const tab = { id: action.id, kept: action.how !== undefined };
      const preview = entries.findIndex((entry) => !entry.kept);
      // Only "new" leaves the preview tab alone; a kept choice takes its place.
      if (preview !== -1 && action.how !== "new")
        return { entries: entries.map((entry, i) => (i === preview ? tab : entry)) };
      const after = entries.findIndex((entry) => entry.id === action.from);
      const at = after === -1 ? entries.length : after + 1;
      return { entries: [...entries.slice(0, at), tab, ...entries.slice(at)] };
    }
    case "keep":
      return keep(index);
    case "close":
      return index === -1 ? state : { entries: entries.filter((tab) => tab.id !== action.id) };
    case "move": {
      const to = Math.max(0, Math.min(entries.length - 1, action.to));
      if (index === -1 || to === index) return state;
      const next = entries.filter((tab) => tab.id !== action.id);
      next.splice(to, 0, entries[index] as ChatTab);
      return { entries: next };
    }
    case "prune": {
      const next = entries.filter((tab) => tab.id === action.shown || action.known.has(tab.id));
      return next.length === entries.length ? state : { entries: next };
    }
  }
}

/** The tab to show once `id` closes: the next one, else the one before it. */
export function tabAfterClose(state: ChatTabs, id: string): string | undefined {
  const index = state.entries.findIndex((tab) => tab.id === id);
  if (index === -1) return undefined;
  return (state.entries[index + 1] ?? state.entries[index - 1])?.id;
}
