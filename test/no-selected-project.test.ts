import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

// KB-ARCH-020: Code60 has no selected project. Every known project is usable at any time, and a
// command names the project it addresses. These names belonged to the old selection; none may
// come back in shipped code.
const forbidden: readonly [RegExp, string][] = [
  [/\bscopeOrSelected\b/, "ProjectHost.scopeOrSelected"],
  [/\bselectedRuntime\b/, "ProjectHost's selected runtime"],
  [/\b(?:projects|projectHost)\.selected\b/, "ProjectHost.selected"],
  [/\b(?:projects|projectHost)\.select\(/, "ProjectHost.select"],
  [/\b(?:projects|projectHost)\.implied\(/, "ProjectHost.implied"],
  [/\bprojectInstanceId\b/, "the snapshot's projectInstanceId"],
  [/\bselectedProjectId\b/, "a selectedProjectId"],
  [/\bopenProjects\b/, "the snapshot's openProjects: loaded projects are on knownProjects"],
];

async function sources(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(?:ts|tsx|mjs)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !/\.test\.(?:ts|tsx|mjs)$/.test(path));
}

it("keeps the selected project out of shipped code", async () => {
  const root = join(import.meta.dirname, "..");
  const found: string[] = [];
  for (const path of await sources(join(root, "src"))) {
    const text = await readFile(path, "utf8");
    for (const [pattern, name] of forbidden)
      if (pattern.test(text)) found.push(`${relative(root, path)}: ${name}`);
  }
  expect(found).toEqual([]);
});

it("recognizes each name it forbids", () => {
  for (const sample of [
    "this.projectHost.scopeOrSelected",
    "private selectedRuntime",
    "this.ports.projects.selected.id",
    "this.projectHost.select(owner)",
    "this.ports.projects.implied()",
    "snapshot.projectInstanceId",
    "{ selectedProjectId: id }",
    "snapshot.openProjects",
  ])
    expect(forbidden.some(([pattern]) => pattern.test(sample))).toBe(true);
  // The renderer's own view state and unrelated words stay allowed.
  for (const sample of ["panel.selected", "callerScope()", "selectedConfiguration"])
    expect(forbidden.some(([pattern]) => pattern.test(sample))).toBe(false);
});
