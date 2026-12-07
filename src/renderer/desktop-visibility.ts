import { useEffect } from "react";
import type { ApplicationClient } from "../bridge/index.js";
import { useConnectionState } from "./connection-state.js";
import { errorMessage } from "./error-message.js";
import type { PageId } from "./navigation.js";

export function useDesktopVisibility(
  api: ApplicationClient,
  page: PageId,
  splash: boolean,
  filesActive: boolean,
  fail: (message: string) => void,
) {
  const { connected, epoch } = useConnectionState();
  // biome-ignore lint/correctness/useExhaustiveDependencies: epoch intentionally triggers a fresh visibility sync after SSE reconnect.
  useEffect(() => {
    if (!connected) return;
    let alive = true;
    const visibility = () => {
      void api
        .setVisibility({
          visible: !document.hidden && !splash,
          worktrees: page === "worktrees",
          files: filesActive,
        })
        .catch((cause: unknown) => {
          if (alive) fail(errorMessage(cause));
        });
    };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [api, page, splash, filesActive, fail, connected, epoch]);
}
