import { useCallback, useEffect, useRef, useState } from "react";
import { type ArchiveOpenTarget, loadedProjects, type Snapshot } from "../bridge/index.js";
import { type ChatRequest, canOpenChat } from "./chats.js";
import { errorMessage } from "./error-message.js";
import type { NavigationTarget } from "./navigation-tree.js";

export interface OpenRestoredPorts {
  snapshot(): Snapshot | undefined;
  openProject(path: string, databaseEpoch?: number): Promise<string>;
  open(target: NavigationTarget): Promise<boolean>;
  chatAction(request: ChatRequest): Promise<boolean>;
  /** The chat is shown once the window's snapshot has it. */
  waitFor(id: string): void;
}

/**
 * Leaves Settings and shows a restored item (REQ-008): its chat, its campaign's Work Owner or its
 * assistant. A project that is not loaded is loaded first.
 */
export async function openRestored(
  target: ArchiveOpenTarget,
  project: string | undefined,
  ports: OpenRestoredPorts,
): Promise<void> {
  if (target.kind === "custom-agent") {
    await ports.open({ kind: "custom-agent", id: target.id });
    return;
  }
  const snapshot = ports.snapshot();
  const loaded = loadedProjects(snapshot ?? {}).find(({ path }) => path === project)?.id;
  if (!loaded && !project) throw new Error("Could not open the item. Its project is unknown.");
  const projectId = loaded ?? (await ports.openProject(project ?? "", snapshot?.databaseEpoch));
  if (target.kind === "campaign") {
    await ports.chatAction({ type: "new", projectId, campaign: { id: target.campaignId } });
    return;
  }
  if (snapshot?.chats.some((chat) => canOpenChat(chat, target.id)))
    await ports.open({ kind: "conversation", id: target.id });
  else ports.waitFor(target.id);
}

/** Open in the restore toast, for the Archive page. */
export function useOpenRestored({
  api,
  snapshot,
  navigation,
  notify,
}: {
  api: { openProject(path: string, databaseEpoch?: number): Promise<string> };
  snapshot: Snapshot | undefined;
  navigation: Pick<OpenRestoredPorts, "open" | "chatAction">;
  notify(text: string, tone: "error"): void;
}) {
  const [waiting, setWaiting] = useState<string>();
  const latest = useRef(snapshot);
  latest.current = snapshot;
  useEffect(() => {
    if (!waiting || !snapshot?.chats.some((chat) => canOpenChat(chat, waiting))) return;
    setWaiting(undefined);
    void navigation.open({ kind: "conversation", id: waiting });
  }, [waiting, snapshot, navigation]);
  return useCallback(
    (target: ArchiveOpenTarget, project: string | undefined) =>
      void openRestored(target, project, {
        snapshot: () => latest.current,
        openProject: (path, epoch) => api.openProject(path, epoch),
        open: (to) => navigation.open(to),
        chatAction: (request) => navigation.chatAction(request),
        waitFor: setWaiting,
      }).catch((cause) => notify(errorMessage(cause, "Could not open the item."), "error")),
    [api, navigation, notify],
  );
}
