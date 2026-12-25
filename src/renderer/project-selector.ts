import { createContext, useContext, useEffect, useState } from "react";
import {
  type ApplicationClient,
  type GithubRepository,
  type KnownProject,
  type Snapshot,
  storedProjects,
} from "../bridge/index.js";
import { campaignsApi } from "./campaigns/campaigns-api.js";

/** Why the Project Selector was opened, which decides what choosing a project does. */
export interface ProjectRequest {
  /** The stored ID of the project selected at first. */
  selected?: string | undefined;
  /**
   * Takes the chosen project's stored ID, for a form or page that needs a project. Absent, the
   * chosen project is opened in Chats.
   */
  onChoose?: ((id: string) => void) | undefined;
}

/** Opens the app's one Project Selector. Does nothing outside the app shell. */
export const ProjectSelectorContext = createContext<(request?: ProjectRequest) => void>(() => {});

export function useSelectProject() {
  return useContext(ProjectSelectorContext);
}

/** Every stored project, most recently opened first. */
export function selectorProjects(snapshot: Pick<Snapshot, "knownProjects">): KnownProject[] {
  return storedProjects(snapshot).sort(
    (a, b) => b.openedAt.localeCompare(a.openedAt) || a.path.localeCompare(b.path),
  );
}

/** The projects whose path has every word of the query, in any letter case. */
export function matchingProjects<Project extends { path: string }>(
  projects: readonly Project[],
  query: string,
): Project[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return projects.filter(({ path }) => {
    const text = path.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** What the selector adds to a project beyond its folder. Each part is absent until it is read. */
export interface ProjectFacts {
  /** The GitHub repository a project's `origin` names, by stored project ID. */
  github?: ReadonlyMap<string, GithubRepository>;
  /** Stored IDs of the projects without an `origin`. One on another host is in neither. */
  noRemote?: ReadonlySet<string>;
  /** Campaigns that are not archived, by stored project ID. */
  campaigns?: ReadonlyMap<string, number>;
}

type FactsClient = Pick<ApplicationClient, "githubRepositories" | "pluginCall">;

/** Reads the facts; one that cannot be read is left out, as the selector works without it. */
export async function readProjectFacts(
  api: FactsClient,
  databaseEpoch: number,
): Promise<ProjectFacts> {
  const [github, campaigns] = await Promise.allSettled([
    api.githubRepositories?.(),
    campaignsApi(api).listAll(databaseEpoch),
  ]);
  const counts = new Map<string, number>();
  if (campaigns.status === "fulfilled")
    for (const { projectId, archived } of campaigns.value)
      if (!archived) counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
  return {
    ...(github.status === "fulfilled" && github.value
      ? {
          github: new Map(
            github.value.repositories.flatMap(({ repository, projects }) =>
              projects.map(({ projectId }) => [projectId, repository] as const),
            ),
          ),
          noRemote: new Set(github.value.noRemote),
        }
      : {}),
    ...(campaigns.status === "fulfilled" ? { campaigns: counts } : {}),
  };
}

/** The facts of the listed projects, read again when one is added or forgotten. */
export function useProjectFacts(
  api: FactsClient,
  databaseEpoch: number | undefined,
  projects: readonly { id: string }[],
): ProjectFacts {
  const [facts, setFacts] = useState<ProjectFacts>({});
  const ids = JSON.stringify(projects.map(({ id }) => id).sort());
  // biome-ignore lint/correctness/useExhaustiveDependencies: ids is a reread trigger
  useEffect(() => {
    if (databaseEpoch === undefined) return;
    let live = true;
    void readProjectFacts(api, databaseEpoch).then((read) => {
      if (live) setFacts(read);
    });
    return () => {
      live = false;
    };
  }, [api, databaseEpoch, ids]);
  return facts;
}
