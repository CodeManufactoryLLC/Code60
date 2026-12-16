// Decides which worker chats the chat workspace keeps rendered. Pure and React-free:
// callers hold the kept list in state and skip updates when these return the same array.

/** The most worker chats kept rendered at once, across every open project and Relay. */
export const KEPT_WORKER_CHATS = 8;

/** A kept worker chat. `owner` is the project's viewKey, or "relay" for Relay workers. */
export type KeptChat = { key: string; id: string; owner: string };

/**
 * A kept chat's run as its owner's run list reports it. `unknown` means the list has not
 * loaded, so the chat is never released for it.
 */
export type RunState = "live" | "ended" | "missing" | "unknown";

/** Marks `chat` as the most recently shown: moves or appends it to the end of the list. */
export function showChat(kept: KeptChat[], chat: KeptChat): KeptChat[] {
  const last = kept.at(-1);
  if (last && sameChat(last, chat)) return kept;
  return [...kept.filter((entry) => entry.key !== chat.key), chat];
}

/**
 * Applies the retention rules to `kept`, which is in recency order, oldest first. Protected
 * keys (shown, selected, in flight) survive every rule, even when they alone exceed the limit.
 * Returns `kept` itself when nothing is released.
 */
export function keptChats(
  kept: KeptChat[],
  input: {
    runState(chat: KeptChat): RunState;
    ownerOpen(owner: string): boolean;
    protectedKeys: ReadonlySet<string>;
    limit?: number;
  },
): KeptChat[] {
  const { protectedKeys } = input;
  const limit = Math.max(0, input.limit ?? KEPT_WORKER_CHATS);
  const survivors = kept.filter((chat) => {
    if (protectedKeys.has(chat.key)) return true;
    if (!input.ownerOpen(chat.owner)) return false;
    const state = input.runState(chat);
    return state !== "missing" && state !== "ended";
  });
  let excess = survivors.length - limit;
  const result =
    excess > 0
      ? survivors.filter((chat) => {
          if (excess <= 0 || protectedKeys.has(chat.key)) return true;
          excess -= 1;
          return false;
        })
      : survivors;
  return result.length === kept.length ? kept : result;
}

function sameChat(a: KeptChat, b: KeptChat): boolean {
  return a.key === b.key && a.id === b.id && a.owner === b.owner;
}
