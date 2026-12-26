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
