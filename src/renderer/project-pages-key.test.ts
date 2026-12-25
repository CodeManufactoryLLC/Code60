import { expect, it } from "vitest";
import type { KnownProject } from "../bridge/index.js";
import { projectPagesKey } from "./project-pages-key.js";

const alpha: KnownProject = { id: "a", path: "/p/alpha", openedAt: "2026-12-01T00:00:00Z" };
const beta: KnownProject = { id: "b", path: "/p/beta", openedAt: "2026-12-02T00:00:00Z" };
const loaded = (project: KnownProject, instanceId: string): KnownProject => ({
  ...project,
  instanceId,
  loaded: { active: false, chatIds: [], workerIds: [] },
});

it("keeps the key while a stored project loads or unloads, and changes it on add, forget or a new database", () => {
  const unloaded = projectPagesKey({ databaseEpoch: 1, knownProjects: [alpha, beta] });
  expect(
    projectPagesKey({ databaseEpoch: 1, knownProjects: [alpha, loaded(beta, "runtime-1")] }),
  ).toBe(unloaded);
  expect(
    projectPagesKey({ databaseEpoch: 1, knownProjects: [alpha, loaded(beta, "runtime-2")] }),
  ).toBe(unloaded);
  expect(projectPagesKey({ databaseEpoch: 1, knownProjects: [alpha] })).not.toBe(unloaded);
  expect(projectPagesKey({ databaseEpoch: 2, knownProjects: [alpha, beta] })).not.toBe(unloaded);
  // A loaded project the database could not save is named by its runtime ID.
  const unsaved: KnownProject = { ...loaded(beta, "runtime-3"), id: "runtime-3", unsaved: true };
  expect(projectPagesKey({ databaseEpoch: 1, knownProjects: [alpha, beta, unsaved] })).not.toBe(
    unloaded,
  );
  expect(projectPagesKey(null)).toBe(JSON.stringify([null, []]));
});
