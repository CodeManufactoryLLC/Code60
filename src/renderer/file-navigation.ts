import type { ApplicationClient, FileContext, Snapshot } from "../bridge/index.js";
import { loadedProjects } from "../bridge/index.js";
import { campaignAssistantProject, type ShownSnapshot } from "./shown-view.js";

export function sameFileContext(
  first: FileContext | null | undefined,
  second: FileContext | null | undefined,
): boolean {
  return (
    !!first &&
    !!second &&
    first.projectId === second.projectId &&
    first.databaseEpoch === second.databaseEpoch &&
    first.project === second.project &&
    first.root === second.root &&
    first.preview === second.preview &&
    (first.active ?? true) === (second.active ?? true) &&
    first.directories.length === second.directories.length &&
    first.directories.every((path, index) => path === second.directories[index])
  );
}

/**
 * Project workers retain their bound file view, independent of Relay's selection. A campaign
 * assistant browses its campaign's project, as its Work Owner does, never its private folder.
 */
export function showsProjectFiles(
  snapshot: Pick<ShownSnapshot, "chat" | "runs" | "chats" | "customAgents"> | undefined,
  workerId: string | undefined,
): boolean {
  if (!snapshot) return false;
  if (workerId) {
    const worker = snapshot.runs.find((run) => run.record.id === workerId);
    return !!worker && !worker.relay;
  }
  return (
    snapshot.chat.kind !== "relay" ||
    campaignAssistantProject(snapshot, snapshot.chat) !== undefined
  );
}

/** Legacy links always browse the project; discard navigation if its scope changed. */
export async function prepareFileNavigation(
  api: Pick<ApplicationClient, "snapshot">,
  scope: Pick<ShownSnapshot, "database" | "directory" | "databaseEpoch"> & {
    projectId?: string | null;
  },
  _root?: string,
): Promise<Snapshot | null> {
  if (!scope.directory) throw new Error("Open a project to browse files.");
  const latest = await api.snapshot();
  // A delayed read must not navigate a project that closed since, or another database.
  const open = loadedProjects(latest)?.find((project) =>
    scope.projectId ? project.id === scope.projectId : project.path === scope.directory,
  );
  if (
    latest.database !== scope.database ||
    open?.path !== scope.directory ||
    (scope.databaseEpoch !== undefined && latest.databaseEpoch !== scope.databaseEpoch)
  )
    return null;
  return latest;
}

/**
 * The project whose folder the chat File Explorer's Open and Open with act in: a project chat's,
 * and a campaign assistant's once its campaign's project is the one shown. Relay, its workers
 * and other assistants browse no project root, so their rows have no menu.
 */
export function fileOpenerProject(
  snapshot: Pick<ShownSnapshot, "chat" | "chats" | "customAgents" | "projectId"> | undefined,
): string | null {
  const projectId = snapshot?.projectId;
  if (!snapshot || !projectId) return null;
  if (snapshot.chat.kind !== "relay") return projectId;
  return campaignAssistantProject(snapshot, snapshot.chat) === projectId ? projectId : null;
}

/**
 * Where the chat File Explorer's Open and Open with act: the project of `fileOpenerProject` and
 * the tree's root. For a campaign assistant the root must also be the shown project's own folder,
 * so a tree still drawn from another root never acts there; the backend checks the root again.
 */
export function fileOpenerTarget(
  snapshot:
    | Pick<ShownSnapshot, "chat" | "chats" | "customAgents" | "projectId" | "directory">
    | undefined,
  root: string | null,
): { projectId: string; root: string } | null {
  const projectId = fileOpenerProject(snapshot);
  if (!snapshot || !projectId || !root) return null;
  // Both normally come from the same shown project, so this fails only for a root left from an
  // earlier snapshot or taken from another source (a private or another project's folder). It
  // fails closed: no opener, so no Open or Open with.
  if (snapshot.chat.kind === "relay" && root !== snapshot.directory) return null;
  return { projectId, root };
}
