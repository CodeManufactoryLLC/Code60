import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { HostChooser } from "./chooser.js";

const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});
it("contains selections, rejects traversal and detects replacement", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-")));
  directories.push(root);
  const home = join(root, "home");
  await mkdir(home);
  await mkdir(join(root, "outside"));
  await symlink(join(root, "outside"), join(home, "escape"));
  const chooser = new HostChooser([home], "database-create");
  const choice = (await chooser.list()).entries[0];
  expect(choice).toBeDefined();
  const page = await chooser.list(choice?.id);
  expect(page.entries.map((entry) => entry.name)).not.toContain("escape");
  const selected = page.entries.find((entry) => entry.name === ".");
  await expect(chooser.resolve(selected?.id ?? "", "../outside/stolen.sqlite")).rejects.toThrow(
    "filename",
  );
  await writeFile(join(home, "existing.sqlite"), "keep");
  await expect(chooser.resolve(selected?.id ?? "", "existing.sqlite")).rejects.toThrow(
    "already exists",
  );
  await rename(home, `${home}-old`);
  await mkdir(home);
  await expect(chooser.resolve(selected?.id ?? "", "new.sqlite")).rejects.toThrow("changed");
});
it("creates folders through captured directory identities and selects database files", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-")));
  directories.push(root);
  const chooser = new HostChooser([root], "database-open");
  const home = (await chooser.list()).entries[0];
  const listing = await chooser.list(home?.id, "project");
  expect(listing.directory).toBe(join(root, "project"));
  await writeFile(join(root, "project", "code.sqlite"), "fixture");
  const current = listing.entries.find((entry) => entry.name === ".");
  const file = (await chooser.list(current?.id)).entries.find(
    (entry) => entry.name === "code.sqlite",
  );
  expect(await chooser.resolve(file?.id ?? "")).toBe(join(root, "project", "code.sqlite"));
});
it("supports bounded server-side filtering and opaque ancestor breadcrumbs", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-filter-")));
  directories.push(root);
  const nested = join(root, "team", "apps");
  await mkdir(nested, { recursive: true });
  await Promise.all(
    Array.from({ length: 210 }, (_, index) =>
      mkdir(join(nested, `folder-${String(index).padStart(3, "0")}`)),
    ),
  );
  await mkdir(join(nested, "zzz-target-repo"));
  const chooser = new HostChooser([root], "folder");
  const rootEntry = (await chooser.list()).entries[0];
  const team = (await chooser.list(rootEntry?.id)).entries.find((e) => e.name === "team");
  const apps = (await chooser.list(team?.id)).entries.find((e) => e.name === "apps");
  const full = await chooser.list(apps?.id);
  expect(full.truncated).toBe(true);
  expect(full.breadcrumbs?.map((crumb) => crumb.label)).toEqual([root, "team", "apps"]);
  const filtered = await chooser.list(apps?.id, undefined, "zzz-target");
  expect(filtered.entries.map((entry) => entry.name)).toContain("zzz-target-repo");
  const target = filtered.entries.find((entry) => entry.name === "zzz-target-repo");
  expect(await chooser.resolve(target?.id ?? "")).toBe(join(nested, "zzz-target-repo"));
  const teamCrumb = full.breadcrumbs?.[1];
  const backToTeam = await chooser.list(teamCrumb?.id);
  expect(backToTeam.directory).toBe(join(root, "team"));
});
