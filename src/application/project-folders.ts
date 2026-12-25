import type { ProjectOwner, Projects } from "./host-project-state.js";

/**
 * A project a page can read by its folder alone, loaded or not. `projectId` is the project's
 * stored ID when the database knows it, so it stays the same while the project loads and
 * unloads; a loaded project the database could not save is named by its runtime's ID.
 */
export interface ProjectFolder {
  projectId: string;
  databaseEpoch: number;
  /** The canonical folder: the database's for a stored project, else the runtime's. */
  root: string;
  /** Its runtime, while one is loaded. */
  owner?: ProjectOwner;
}

/**
 * Every project the connected database knows, and every loaded project it could not save.
 * Loaded projects come first, in load order, then stored projects that are not loaded. Nothing is
 * loaded: pages that need only a project's folder (GitHub, project MCP configuration) read it
 * from here.
 */
export function projectFolders(
  projects: Projects,
  known: readonly { id: string; path: string }[],
): ProjectFolder[] {
  const databaseEpoch = projects.databaseEpoch;
  const stored = new Map(known.map(({ id, path }) => [path, id]));
  const loaded = projects.all().flatMap((owner): ProjectFolder[] => {
    const root = owner.state.workspace?.dir;
    if (!owner.key || owner.closed || !root) return [];
    const id = stored.get(owner.key) ?? stored.get(root);
    return [{ projectId: id ?? owner.id, databaseEpoch: owner.epoch, root, owner }];
  });
  const shown = new Set(loaded.map(({ projectId }) => projectId));
  return [
    ...loaded,
    ...known.flatMap(({ id, path }) =>
      shown.has(id) ? [] : [{ projectId: id, databaseEpoch, root: path }],
    ),
  ];
}

/**
 * The project a page request names: a stored ID, loaded or not, or a loaded project's runtime
 * ID. Refused when the database changed since the page listed it or the project is not known.
 */
export function projectFolder(
  projects: Projects,
  known: readonly { id: string; path: string }[],
  request: { projectId: string; databaseEpoch: number },
): ProjectFolder {
  const found = projectFolders(projects, known).find(
    (entry) =>
      entry.projectId === request.projectId ||
      (entry.owner !== undefined && entry.owner.id === request.projectId),
  );
  if (!found || found.databaseEpoch !== request.databaseEpoch)
    throw new Error("This project or database instance is no longer open");
  return found;
}

/** Whether the project read for `request` is still the same folder after an await. */
export function sameProjectFolder(
  projects: Projects,
  known: readonly { id: string; path: string }[],
  before: ProjectFolder,
): boolean {
  try {
    return projectFolder(projects, known, before).root === before.root;
  } catch {
    return false;
  }
}
