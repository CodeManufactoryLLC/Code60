import { useCallback, useState } from "react";
import type { ShownChat } from "./shown-view.js";

/**
 * Which opens come from the Main Tab Area's tabs: a switch back to a chat, not an open the person
 * asked for. A tab's open marks the chat it opens, by the key the window shows it by, while that
 * open runs, and the mark is cleared once it settles, whatever the result. Only the open of that
 * same chat while the mark stands is the tab's (`claims`).
 */
export class StripOpens {
  private mark: { key: string } | undefined;

  async run(key: string | undefined, open: () => Promise<boolean>): Promise<boolean> {
    const mark = key === undefined ? undefined : { key };
    this.mark = mark;
    try {
      return await open();
    } finally {
      if (this.mark === mark) this.mark = undefined;
    }
  }

  /** The open of this chat, counted now, is the one a tab's open asked for. */
  claims(key: ShownChat): boolean {
    return key !== undefined && this.mark?.key === key;
  }
}

/**
 * Counts each time a conversation is shown or a worker's chat chosen, also the one already shown,
 * with the chat a shown one is for (undefined for a worker's chat) and whether a Main Tab Area tab
 * asked for it (`strip`). Every such open ends here, so a view can act on it, and wait for that
 * chat to show before it does.
 */
export function useConversationOpens(setShownChat: (key: ShownChat) => void) {
  const [strip] = useState(() => new StripOpens());
  const [opened, setOpened] = useState<{ count: number; chat?: ShownChat; strip?: boolean }>({
    count: 0,
  });
  const countOpen = useCallback(() => setOpened(({ count }) => ({ count: count + 1 })), []);
  const showChat = useCallback(
    (key: ShownChat) => {
      // Decided as the open is counted, while the tab's own open still runs.
      const fromStrip = strip.claims(key);
      setOpened(({ count }) => ({ count: count + 1, chat: key, strip: fromStrip }));
      setShownChat(key);
    },
    [setShownChat, strip],
  );
  return {
    opens: opened.count,
    openedChat: opened.chat,
    openedFromStrip: opened.strip === true,
    strip,
    countOpen,
    showChat,
  };
}
