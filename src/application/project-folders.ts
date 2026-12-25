import { stat } from "node:fs/promises";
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

type Known = readonly { id: string; path: string }[];

/** A folder's identity on disk, the same through a symlink or a different letter case. */
async function folderIdentity(path: string): Promise<string | undefined> {
  try {
    const info = await stat(path, { bigint: true });
    return info.isDirectory() ? `${info.dev}:${info.ino}` : undefined;
  } catch {
    return undefined;
  }
}

/** How long a folder's identity is reused while the stored list and the runtimes stay the same. */
const IDENTITY_FRESH_MS = 30_000;

/**
 * Folder identities by stored ID and by runtime, kept while the database, the stored list and
 * the loaded runtimes stay the same, so listing again soon stats nothing.
 */
const identities = new WeakMap<
  Projects,
  { signature: string; at: number; stored: Map<string, string>; loaded: Map<string, string> }
>();

async function folderIdentities(
  projects: Projects,
  known: Known,
  owners: readonly ProjectOwner[],
): Promise<{ stored: Map<string, string>; loaded: Map<string, string> }> {
  const signature = JSON.stringify([
    projects.databaseEpoch,
    known.map(({ id, path }) => [id, path]),
    owners.map((owner) => [owner.id, owner.state.workspace?.dir]),
  ]);
  const cached = identities.get(projects);
  if (cached?.signature === signature && Date.now() - cached.at < IDENTITY_FRESH_MS) return cached;
  const stored = new Map<string, string>();
  const loaded = new Map<string, string>();
  const read = async (map: Map<string, string>, id: string, path: string) => {
    const identity = await folderIdentity(path);
    if (identity) map.set(id, identity);
  };
  await Promise.all([
    ...known.map(({ id, path }) => read(stored, id, path)),
    ...owners.map((owner) => read(loaded, owner.id, owner.state.workspace?.dir as string)),
  ]);
  identities.set(projects, { signature, at: Date.now(), stored, loaded });
  return { stored, loaded };
}

/**
 * Every project the connected database knows, and every loaded project it could not save.
 * Loaded projects come first, in load order, then stored projects that are not loaded. Nothing is
 * loaded: pages that need only a project's folder (GitHub, project MCP configuration) read it
 * from here. Projects are told apart by folder identity (device and inode), so a stored path
 * that is a symlink or spelled in a different case names the same project as the runtime loaded
 * from its real path, and two stored rows of one folder are listed once.
 */
export async function projectFolders(projects: Projects, known: Known): Promise<ProjectFolder[]> {
  // Captured before any await: a database change during the lookups refuses the whole list.
  const databaseEpoch = projects.databaseEpoch;
  const byPath = new Map(known.map(({ id, path }) => [path, id]));
  const owners = projects
    .all()
    .filter((owner) => owner.key && !owner.closed && owner.state.workspace?.dir);
  const identity = await folderIdentities(projects, known, owners);
  if (projects.databaseEpoch !== databaseEpoch)
    throw new Error("This project or database instance is no longer open");
  const storedByIdentity = new Map<string, string>();
  for (const { id } of known) {
    const folder = identity.stored.get(id);
    if (folder && !storedByIdentity.has(folder)) storedByIdentity.set(folder, id);
  }
  const shownIds = new Set<string>();
  const shownFolders = new Set<string>();
  const loaded = owners.flatMap((owner): ProjectFolder[] => {
    const root = owner.state.workspace?.dir as string;
    const folder = identity.loaded.get(owner.id);
    // The same stored ID as before it loaded, so a page showing it keeps its place.
    const projectId =
      (folder ? storedByIdentity.get(folder) : undefined) ??
      byPath.get(owner.key as string) ??
      byPath.get(root) ??
      owner.id;
    // Two runtimes of one folder are one project to these pages: the first one loaded.
    if (shownIds.has(projectId) || (folder && shownFolders.has(folder))) return [];
    shownIds.add(projectId);
    if (folder) shownFolders.add(folder);
    return [{ projectId, databaseEpoch: owner.epoch, root, owner }];
  });
  const stored = known.flatMap(({ id, path }): ProjectFolder[] => {
    const folder = identity.stored.get(id);
    if (shownIds.has(id) || (folder && shownFolders.has(folder))) return [];
    shownIds.add(id);
    if (folder) shownFolders.add(folder);
    return [{ projectId: id, databaseEpoch, root: path }];
  });
  return [...loaded, ...stored];
}

/**
 * The project a page request names: a stored ID, loaded or not, or a loaded project's runtime
 * ID. Refused when the database changed since the page listed it or the project is not known.
 */
export async function projectFolder(
  projects: Projects,
  known: Known,
  request: { projectId: string; databaseEpoch: number },
): Promise<ProjectFolder> {
  const found = (await projectFolders(projects, known)).find(
    (entry) =>
      entry.projectId === request.projectId ||
      (entry.owner !== undefined && entry.owner.id === request.projectId),
  );
  if (!found || found.databaseEpoch !== request.databaseEpoch)
    throw new Error("This project or database instance is no longer open");
  return found;
}

/** Whether the project read for `request` is still the same folder after an await. */
export async function sameProjectFolder(
  projects: Projects,
  known: Known,
  before: ProjectFolder,
): Promise<boolean> {
  try {
    return (await projectFolder(projects, known, before)).root === before.root;
  } catch {
    return false;
  }
}
