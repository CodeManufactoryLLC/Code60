import type { KnownProject } from "../bridge/index.js";

/**
 * Changes when a project is added or forgotten or the database is replaced, so pages that read
 * per-project data (GitHub, project MCP configuration) read again. They name a stored project by
 * its stored ID, so loading or unloading one leaves the key as it was and the page keeps its place.
 */
export function projectPagesKey(
  snapshot: { databaseEpoch?: number | undefined; knownProjects?: readonly KnownProject[] } | null,
): string {
  return JSON.stringify([
    snapshot?.databaseEpoch,
    (snapshot?.knownProjects ?? []).map((project) => project.id),
  ]);
}
