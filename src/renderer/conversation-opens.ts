import { useCallback, useState } from "react";
import type { ShownChat } from "./shown-view.js";

/**
 * Counts each time a conversation is shown or a worker's chat chosen, also the one already shown,
 * with the chat a shown one is for (undefined for a worker's chat). Every such open ends here, so
 * a view can act on it, and wait for that chat to show before it does.
 */
export function useConversationOpens(setShownChat: (key: ShownChat) => void) {
  const [opened, setOpened] = useState<{ count: number; chat?: ShownChat }>({ count: 0 });
  const countOpen = useCallback(() => setOpened(({ count }) => ({ count: count + 1 })), []);
  const showChat = useCallback(
    (key: ShownChat) => {
      setOpened(({ count }) => ({ count: count + 1, chat: key }));
      setShownChat(key);
    },
    [setShownChat],
  );
  return { opens: opened.count, openedChat: opened.chat, countOpen, showChat };
}
