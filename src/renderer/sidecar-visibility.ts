import { useCallback, useState } from "react";

/**
 * Whether the Chat Sidecar shows for a chat: the window's choice, or the one chat Code60 opened
 * it for by itself (`revealedFor`) while the window keeps it hidden.
 */
export const sidecarShownFor = (
  open: boolean,
  revealedFor: string | undefined,
  key: string | undefined,
): boolean => open || (revealedFor !== undefined && revealedFor === key);

/**
 * The Chat Sidecar's visibility. The person's choice (the header's toggle, or closing its last
 * tab) is one setting for the whole window, as it has always been. Code60 opens it by itself only
 * for the Campaign Manager's chat on its first visit (R5.4), and then for that chat alone
 * (`revealFor`, by its `shownChatKey`), so every other chat keeps the Sidecar as the person left
 * it (R5.5). The person's next choice ends that and applies to the window again. Kept in memory
 * only, as the Sidecar's tabs are.
 */
export function useSidecarVisibility() {
  const [open, setOpen] = useState(true);
  const [mobileExplicit, setMobileExplicit] = useState(false);
  const [revealedFor, setRevealedFor] = useState<string>();
  const change = useCallback((next: boolean) => {
    setRevealedFor(undefined);
    setOpen(next);
    setMobileExplicit(next);
    if (!next && typeof document !== "undefined") {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest("#chat-sidecar")) {
        requestAnimationFrame(() => document.getElementById("header-sidecar-toggle")?.focus());
      }
    }
  }, []);
  // A Sidecar the window shows already needs nothing of its own.
  const revealFor = useCallback(
    (key: string) => {
      if (!open) setRevealedFor(key);
    },
    [open],
  );
  return {
    open,
    revealedFor,
    change,
    revealFor,
    shownFor: (key: string | undefined) => sidecarShownFor(open, revealedFor, key),
    mobileExplicitFor: (key: string | undefined) =>
      mobileExplicit || (revealedFor !== undefined && revealedFor === key),
  };
}
