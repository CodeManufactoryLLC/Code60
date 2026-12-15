import type {
  ApplicationClient,
  KnownProject,
  Polling,
  PollState,
  ProjectRequestIdentity,
} from "../bridge/index.js";
import { loadedProjects } from "../bridge/index.js";

/** Use the displayed source address, never fetch a replacement epoch before Refresh. */
export function pollRequestIdentity(polling: Polling): ProjectRequestIdentity | undefined {
  const target = polling.sources.find((source) => source.scope?.kind === "target")?.scope;
  const database = polling.sources.find((source) => source.scope?.kind === "database")?.scope;
  if (!target && !database) return undefined;
  return {
    projectId: target?.id,
    databaseEpoch: database ? Number(database.id) : undefined,
  };
}

/** Poll one source where it lives: a project source in its own project, never the one shown. */
export function pollSourceIdentity(
  source: PollState,
  snapshot: { databaseEpoch?: number | undefined } | undefined,
): ProjectRequestIdentity {
  return {
    projectId: source.scope?.kind === "target" ? source.scope.id : undefined,
    databaseEpoch: snapshot?.databaseEpoch,
  };
}

/**
 * Poll the shared sources, then every loaded project's run history, each in its own project.
 * No project the window shows is preferred.
 */
export async function pollEveryProject(
  api: Pick<ApplicationClient, "poll">,
  snapshot:
    | { databaseEpoch?: number | undefined; knownProjects?: readonly KnownProject[] | undefined }
    | undefined,
): Promise<void> {
  const databaseEpoch = snapshot?.databaseEpoch;
  const results = await Promise.allSettled([
    api.poll(["config", "configurations"], { databaseEpoch }),
    ...loadedProjects(snapshot ?? {}).map((project) =>
      api.poll(["history"], { projectId: project.id, databaseEpoch }),
    ),
  ]);
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}
