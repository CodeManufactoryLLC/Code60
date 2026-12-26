// The project the Projects page shows, through `useProjectPage`: the one last chosen, else the
// first, with every project's tab named for its folder, and kept while the known projects are.
import { describe, expect, it, vi } from "vitest";
import type { Snapshot } from "../src/bridge/index.js";
import type { createHookHarness } from "./support/hook-harness.js";

const runtime = vi.hoisted(() => ({
  current: undefined as ReturnType<typeof createHookHarness> | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

const { useProjectPage } = await import("../src/renderer/projects-view.js");

const known = (id: string, path: string, openedAt: string) => ({ id, path, openedAt });

describe("the project a Projects page tab shows", () => {
  it("is the first known project until another is chosen, and has no projects without a snapshot", () => {
    const harness = runtime.current;
    if (!harness) throw new Error("Hook runtime missing");
    const render = (snapshot: Snapshot | undefined, database: string | null = "/db") =>
      harness.render(() => useProjectPage(snapshot, database));
    const none = render(undefined);
    expect(none.projects).toEqual([]);
    expect(none.shown).toBeUndefined();
    expect(none.labels.size).toBe(0);

    const knownProjects = [
      known("p-1", "/work/alpha", "2026-12-02T00:00:00.000Z"),
      known("p-2", "/work/beta", "2026-12-01T00:00:00.000Z"),
    ];
    const snapshot = { knownProjects } as unknown as Snapshot;
    const first = render(snapshot);
    // Latest opened first, as the Projects page listed them.
    expect(first.projects.map((project) => project.id)).toEqual(["p-1", "p-2"]);
    expect(first.shown).toBe("p-1");
    expect(first.labels.get("page:projects:p-2")).toBe("beta");

    first.choose("p-2");
    const chosen = render({ ...snapshot } as Snapshot);
    expect(chosen.shown).toBe("p-2");
    // A new snapshot with the same known projects keeps the same lists.
    expect(chosen.projects).toBe(first.projects);
    expect(chosen.labels).toBe(first.labels);
    // Every tab of a known project, kept while the projects are.
    expect(chosen.tabs).toBe("page:projects:p-1\npage:projects:p-2");

    // Another database forgets the project chosen in the old one.
    const other = render({ ...snapshot } as Snapshot, "/other");
    expect(other.shown).toBe("p-1");
    other.choose("p-2");
    expect(render({ ...snapshot } as Snapshot, "/other").shown).toBe("p-2");
    // With no project known, the bare Projects tab is the one project page tab.
    expect(render(undefined).tabs).toBe("page:projects");
  });
});
