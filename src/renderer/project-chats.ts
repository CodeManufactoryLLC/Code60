import { loadedProjects, type Snapshot } from "../bridge/index.js";
import { projectConversations } from "./navigation-tree.js";
import type { ProjectChat, ProjectChatsApi } from "./plugins/index.js";

/**
 * The chats of the known project `storedId` as the chat history lists them, without their
 * workers; undefined while the project is not open, as its chats are not in the snapshot then.
 */
export function projectChatList(
  snapshot: Pick<Snapshot, "chats" | "knownProjects">,
  storedId: string,
): ProjectChat[] | undefined {
  const project = loadedProjects(snapshot).find((entry) => entry.knownId === storedId);
  if (!project) return undefined;
  return projectConversations(project, snapshot.chats, []).flatMap((entry) =>
    entry.role === "orchestrator" ? [{ id: entry.id, title: entry.label }] : [],
  );
}

/** The Projects page's Chats tab over the snapshot; absent outside the app shell. */
export function projectChatsApi(
  snapshot: Pick<Snapshot, "chats" | "knownProjects">,
  open: ((id: string) => void) | undefined,
): ProjectChatsApi | undefined {
  if (!open) return undefined;
  return { list: (storedId) => projectChatList(snapshot, storedId), open };
}
