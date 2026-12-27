import { z } from "zod";
import { type AgentHandle, parseValue } from "../contracts/index.js";

const projectActionSchema = z.strictObject({
  /** `index-chats` lists a known project's saved chats, by its stored ID, without loading it. */
  type: z.enum(["remove", "stop-folder", "index-chats"]),
  projectId: z.string().uuid(),
});
export type ProjectAction = z.infer<typeof projectActionSchema>;
export const parseProjectAction = (value: unknown): ProjectAction =>
  parseValue(projectActionSchema, value);

/**
 * A project the connected database knows, whether or not it is loaded. `id` is its stored ID,
 * stable until the project is forgotten; `instanceId` names its runtime while one is loaded.
 */
export interface KnownProject {
  id: string;
  path: string;
  openedAt: string;
  instanceId?: string;
  /** The live summary of its runtime, while one is loaded. */
  loaded?: LoadedProject;
  /**
   * Loaded, but the database could not save it: `id` is then its runtime's instance ID, and
   * nothing that reads stored projects lists it.
   */
  unsaved?: true;
  /**
   * Saved chats of a project that is not loaded, read without loading it. Absent while the
   * project is loaded (its live chats are in `chats`) or before its chats were read.
   */
  chats?: IndexedChat[];
  /** Some of its saved chats could not be read. */
  chatsUnreadable?: true;
  /** Some of its saved chats were left out by the total size limit; they are not broken. */
  chatsNotLoaded?: true;
}

/** A saved chat listed from storage; `id` is its run ID, as in `OpenProject.chatIds`. */
export interface IndexedChat {
  id: string;
  title?: string;
  /** Randomly generated origami handle; absent in older saved chats. */
  handle?: AgentHandle;
  archived: boolean;
  /** When the chat was last shown, in milliseconds since the epoch. */
  selectedAt: number;
}

/** What a loaded project's runtime reports about itself. */
export interface LoadedProject {
  /** Loaded for a request, not opened by a person; it unloads once idle. */
  onDemand?: true;
  active: boolean;
  chatIds: string[];
  workerIds: string[];
  workerSummaries?: import("./index.js").DesktopRun[];
}

/** A loaded project, as `loadedProjects` derives it from `knownProjects`. */
export interface OpenProject extends LoadedProject {
  /** The runtime instance: it changes each time the project is loaded. */
  id: string;
  /** The project's stored ID, when the database knows it. */
  knownId?: string;
  path: string;
}

/** Stored projects only: the entries a database read lists, without unsaved runtimes. */
export function storedProjects(snapshot: {
  knownProjects?: readonly KnownProject[] | undefined;
}): KnownProject[] {
  return (snapshot.knownProjects ?? []).filter((entry) => !entry.unsaved);
}

const loadedCache = new WeakMap<readonly KnownProject[], OpenProject[]>();

/**
 * Every loaded project, in `knownProjects` order. The same list comes back for the same
 * snapshot, so views can depend on it.
 */
export function loadedProjects(snapshot: {
  knownProjects?: readonly KnownProject[] | undefined;
}): OpenProject[] {
  const known = snapshot.knownProjects;
  if (!known) return [];
  const cached = loadedCache.get(known);
  if (cached) return cached;
  const loaded = known.flatMap((entry) =>
    entry.loaded && entry.instanceId
      ? [
          {
            id: entry.instanceId,
            ...(entry.unsaved ? {} : { knownId: entry.id }),
            path: entry.path,
            ...entry.loaded,
          },
        ]
      : [],
  );
  loadedCache.set(known, loaded);
  return loaded;
}

/** How many projects the recent list shows, newest first. */
const RECENT_PROJECT_LIMIT = 200;

const recentCache = new WeakMap<readonly KnownProject[], KnownProject[]>();

/** Stored projects, most recently opened first, at most `RECENT_PROJECT_LIMIT`. */
export function recentProjects(snapshot: {
  knownProjects?: readonly KnownProject[] | undefined;
}): KnownProject[] {
  const known = snapshot.knownProjects;
  if (!known) return [];
  const cached = recentCache.get(known);
  if (cached) return cached;
  const recent = storedProjects(snapshot)
    .sort((a, b) =>
      a.openedAt === b.openedAt ? a.path.localeCompare(b.path) : a.openedAt < b.openedAt ? 1 : -1,
    )
    .slice(0, RECENT_PROJECT_LIMIT);
  recentCache.set(known, recent);
  return recent;
}
