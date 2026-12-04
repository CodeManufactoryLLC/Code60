import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, expect, it } from "vitest";
import { classifyRestrictedDirectory, HostChooser } from "./chooser.js";

const onWindows = process.platform === "win32";
const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0)) {
    await chmod(path, 0o700).catch(() => {});
    await rm(path, { recursive: true, force: true }).catch(() => {});
  }
});

it("contains selections, rejects traversal, detects replacement, and shows out-of-root symlinks as disabled", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-")));
  directories.push(root);
  const home = join(root, "home");
  const outside = join(root, "outside");
  await mkdir(home);
  await mkdir(outside);
  await symlink(outside, join(home, "escape"));
  const chooser = new HostChooser([home], "database-create", { env: { HOME: root } });
  // Single healthy root auto-enters directly.
  const page = await chooser.list();
  expect(page.directory).toBe(home);
  const escapeEntry = page.entries.find((entry) => entry.name === "escape");
  expect(escapeEntry).toMatchObject({
    name: "escape",
    kind: "symlink-outside-root",
    directory: true,
  });
  expect(escapeEntry?.symlinkHint).toContain("code60 roots add");
  await expect(chooser.list(escapeEntry?.id)).rejects.toThrow("outside configured roots");
  await expect(chooser.resolve(escapeEntry?.id ?? "")).rejects.toThrow("outside configured roots");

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
  const chooser = new HostChooser([root], "database-open", { env: { HOME: "/nonexistent-home" } });
  const initial = await chooser.list();
  expect(initial.directory).toBe(root);
  const rootCurrent = initial.entries.find((entry) => entry.name === ".");
  const listing = await chooser.list(rootCurrent?.id, "project");
  expect(listing.directory).toBe(join(root, "project"));
  await writeFile(join(root, "project", "code.sqlite"), "fixture");
  const current = listing.entries.find((entry) => entry.name === ".");
  const file = (await chooser.list(current?.id)).entries.find(
    (entry) => entry.name === "code.sqlite",
  );
  expect(await chooser.resolve(file?.id ?? "")).toBe(join(root, "project", "code.sqlite"));
});

it("survives missing or unmounted roots via Promise.allSettled while keeping healthy roots browsable", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-roots-")));
  directories.push(root);
  const healthy = join(root, "healthy");
  const missing = join(root, "unmounted-ssd");
  await mkdir(join(healthy, "app"), { recursive: true });
  const chooser = new HostChooser([healthy, missing], "folder", {
    env: { HOME: "/nonexistent-home" },
  });
  const top = await chooser.list();
  expect(top.isRootsView).toBe(true);
  expect(top.directory).toBe("Workspace roots");
  expect(top.roots).toEqual([
    { path: healthy, available: true },
    { path: missing, available: false, reason: "Path not found or inaccessible" },
  ]);
  const healthyRow = top.entries.find((e) => e.name === healthy);
  const missingRow = top.entries.find((e) => e.name === missing);
  expect(healthyRow?.unavailable).toBeUndefined();
  expect(missingRow).toMatchObject({
    unavailable: true,
    unavailableReason: "Path not found or inaccessible",
  });
  await expect(chooser.list(missingRow?.id)).rejects.toThrow("unavailable");
  const inside = await chooser.list(healthyRow?.id);
  expect(inside.directory).toBe(healthy);
  expect(inside.entries.map((e) => e.name)).toContain("app");
  expect(inside.breadcrumbs?.[0]).toEqual({ label: "Workspace roots" });
});

it("supports initialDirectory validation and falls back cleanly when outside roots", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-init-")));
  directories.push(root);
  const team = join(root, "work", "acme");
  await mkdir(join(team, "service-a"), { recursive: true });
  const chooser = new HostChooser([root], "folder", {
    env: { HOME: "/nonexistent-home" },
    initialDirectory: team,
  });
  const first = await chooser.list();
  expect(first.directory).toBe(team);
  expect(first.entries.map((e) => e.name)).toContain("service-a");

  const outsideChooser = new HostChooser([team], "folder", {
    env: { HOME: "/nonexistent-home" },
    initialDirectory: root,
  });
  const fallback = await outsideChooser.list();
  expect(fallback.directory).toBe(team);
});

it("separates regular files from directories, sorts before paginating, filters #250, and hides dotfiles by default", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-scale-")));
  directories.push(root);
  const nested = join(root, "repos");
  await mkdir(nested, { recursive: true });
  // Create >2,000 regular files AND 260 folders plus a hidden dotfolder.
  await Promise.all([
    ...Array.from({ length: 2100 }, (_, index) =>
      writeFile(join(nested, `file-${String(index).padStart(4, "0")}.txt`), ""),
    ),
    ...Array.from({ length: 260 }, (_, index) =>
      mkdir(join(nested, `repo-${String(index).padStart(3, "0")}`)),
    ),
    mkdir(join(nested, ".hidden-config")),
    mkdir(join(nested, "zzz-target-repo")),
  ]);
  const chooser = new HostChooser([root], "folder", { env: { HOME: "/nonexistent-home" } });
  const top = await chooser.list();
  const reposEntry = top.entries.find((e) => e.name === "repos");
  expect(reposEntry).toBeDefined();

  // Default showHidden = false hides .hidden-config; first page has 200 sorted repos.
  const page1 = await chooser.list(reposEntry?.id);
  expect(page1.showHidden).toBe(false);
  expect(page1.truncated).toBe(true);
  expect(page1.nextOffset).toBe(200);
  expect(page1.totalCount).toBe(261);
  const page1Names = page1.entries
    .filter((e) => e.name !== "." && e.name !== "..")
    .map((e) => e.name);
  expect(page1Names).toHaveLength(200);
  expect(page1Names[0]).toBe("repo-000");
  expect(page1Names).not.toContain(".hidden-config");

  // Second page via offset=200 reaches repo-250 and zzz-target-repo.
  const page2 = await chooser.list(reposEntry?.id, undefined, undefined, { offset: 200 });
  const page2Names = page2.entries
    .filter((e) => e.name !== "." && e.name !== "..")
    .map((e) => e.name);
  expect(page2Names).toContain("repo-250");
  expect(page2Names).toContain("zzz-target-repo");
  expect(page2.truncated).toBe(false);
  expect(page2.nextOffset).toBeUndefined();

  // Server-side filter finds repo-250 and zzz-target-repo directly.
  const filtered = await chooser.list(reposEntry?.id, undefined, "zzz-target");
  const target = filtered.entries.find((e) => e.name === "zzz-target-repo");
  expect(target).toBeDefined();
  expect(await chooser.resolve(target?.id ?? "")).toBe(join(nested, "zzz-target-repo"));

  // Explicit showHidden = true includes .hidden-config.
  const hidden = await chooser.list(reposEntry?.id, undefined, "hidden-config", {
    showHidden: true,
  });
  expect(hidden.showHidden).toBe(true);
  expect(hidden.entries.map((e) => e.name)).toContain(".hidden-config");
});

it("traverses in-root directory symlinks safely and rejects TOCTOU symlink swaps", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-sym-")));
  directories.push(root);
  const allowed = join(root, "allowed");
  const outside = join(root, "outside");
  const realTarget = join(allowed, "real-projects", "app");
  await mkdir(realTarget, { recursive: true });
  await mkdir(outside, { recursive: true });
  const linkPath = join(allowed, "dev-link");
  await symlink(join(allowed, "real-projects"), linkPath);

  const chooser = new HostChooser([allowed], "folder", { env: { HOME: "/nonexistent-home" } });
  const listing = await chooser.list();
  const linkEntry = listing.entries.find((e) => e.name === "dev-link");
  expect(linkEntry).toMatchObject({ name: "dev-link", kind: "symlink-in-root", directory: true });

  // Traversing in-root symlink works.
  const insideLink = await chooser.list(linkEntry?.id);
  expect(insideLink.directory).toBe(join(allowed, "real-projects"));
  expect(insideLink.entries.map((e) => e.name)).toContain("app");

  // TOCTOU swap of the symlink to point outside configured roots must be rejected.
  await unlink(linkPath);
  await symlink(outside, linkPath);
  await expect(chooser.resolve(linkEntry?.id ?? "")).rejects.toThrow("changed");
});

it("enforces tiered restricted-folder guards (hard-block Code60/.git, warn $HOME/.ssh/.aws)", async () => {
  const fakeHome = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-guard-")));
  directories.push(fakeHome);
  const env = {
    HOME: fakeHome,
    XDG_STATE_HOME: join(fakeHome, ".local", "state"),
    XDG_DATA_HOME: join(fakeHome, ".local", "share"),
  };
  await mkdir(join(fakeHome, ".local", "state", "code60", "logs"), { recursive: true });
  await mkdir(join(fakeHome, ".local", "share", "code60", "databases"), { recursive: true });
  await mkdir(join(fakeHome, ".code60_workspace"), { recursive: true });
  await mkdir(join(fakeHome, "repo", ".git"), { recursive: true });
  await mkdir(join(fakeHome, ".ssh"), { recursive: true });
  await mkdir(join(fakeHome, ".aws"), { recursive: true });

  expect(
    (await classifyRestrictedDirectory(join(fakeHome, ".local", "state", "code60"), env, "folder"))
      .level,
  ).toBe("blocked");
  expect(
    (await classifyRestrictedDirectory(join(fakeHome, ".local", "share", "code60"), env, "folder"))
      .level,
  ).toBe("blocked");
  expect(
    (
      await classifyRestrictedDirectory(
        join(fakeHome, ".local", "share", "code60", "databases"),
        env,
        "database-open",
      )
    ).level,
  ).toBe("none");
  expect(
    (await classifyRestrictedDirectory(join(fakeHome, "repo", ".git"), env, "folder")).level,
  ).toBe("blocked");
  expect(
    (await classifyRestrictedDirectory(join(fakeHome, ".code60_workspace"), env, "folder")).level,
  ).toBe("blocked");
  expect((await classifyRestrictedDirectory(fakeHome, env, "folder")).level).toBe("warn");
  expect((await classifyRestrictedDirectory(join(fakeHome, ".ssh"), env, "folder")).level).toBe(
    "warn",
  );
  expect((await classifyRestrictedDirectory(join(fakeHome, ".aws"), env, "folder")).level).toBe(
    "warn",
  );
  expect((await classifyRestrictedDirectory(join(fakeHome, "repo"), env, "folder")).level).toBe(
    "none",
  );

  const chooser = new HostChooser([fakeHome], "folder", { env });
  const listing = await chooser.list(undefined, undefined, undefined, { showHidden: true });
  const currentHome = listing.entries.find((e) => e.name === ".");
  const ssh = listing.entries.find((e) => e.name === ".ssh");
  const workspace = listing.entries.find((e) => e.name === ".code60_workspace");
  const repo = listing.entries.find((e) => e.name === "repo");

  expect(currentHome?.restriction).toBe("warn");
  expect(ssh?.restriction).toBe("warn");
  expect(workspace?.restriction).toBe("blocked");
  expect(repo?.restriction).toBe("none");
  expect(repo?.isGitRepo).toBe(true);

  // Hard-blocked cannot be resolved even with acknowledgeWarning.
  await expect(
    chooser.resolve(workspace?.id ?? "", undefined, { acknowledgeWarning: true }),
  ).rejects.toThrow("cannot be opened");

  // Warn-level rejects without acknowledgeWarning and succeeds with explicit acknowledgeWarning.
  await expect(chooser.resolve(ssh?.id ?? "")).rejects.toThrow("Explicit confirmation");
  expect(await chooser.resolve(ssh?.id ?? "", undefined, { acknowledgeWarning: true })).toBe(
    join(fakeHome, ".ssh"),
  );
});

it("repository chooser marks Git roots, hides dotfolders and refuses folders that are not roots", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-repo-")));
  directories.push(root);
  const env = { HOME: join(root, "home-elsewhere") };
  await mkdir(join(root, "repo", ".git"), { recursive: true });
  await mkdir(join(root, "repo", "sub"));
  await mkdir(join(root, "worktree"));
  await writeFile(join(root, "worktree", ".git"), "gitdir: /elsewhere\n");
  await mkdir(join(root, "plain"));
  await mkdir(join(root, ".hidden"));
  const chooser = new HostChooser([root], "repository", { env });

  const roots = await chooser.list(undefined, undefined, undefined, { rootsView: true });
  expect(roots.entries[0]).toMatchObject({ name: root, isGitRepo: false });

  const listing = await chooser.list();
  const entry = (name: string) => listing.entries.find((item) => item.name === name);
  expect(entry("repo")?.isGitRepo).toBe(true);
  expect(entry("worktree")?.isGitRepo).toBe(true);
  expect(entry("plain")?.isGitRepo).toBe(false);
  expect(entry(".hidden")).toBeUndefined();
  expect(await chooser.resolve(entry("repo")?.id ?? "")).toBe(join(root, "repo"));
  expect(await chooser.resolve(entry("worktree")?.id ?? "")).toBe(join(root, "worktree"));
  await expect(chooser.resolve(entry("plain")?.id ?? "")).rejects.toThrow(
    "Choose a Git repository root.",
  );
  const repo = await chooser.list(entry("repo")?.id);
  const sub = repo.entries.find((item) => item.name === "sub");
  expect(sub?.isGitRepo).toBe(false);
  await expect(chooser.resolve(sub?.id ?? "")).rejects.toThrow("Choose a Git repository root.");
});

it("repository chooser keeps the restricted-folder acknowledgement", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-repo-home-")));
  directories.push(home);
  await mkdir(join(home, ".git"));
  const chooser = new HostChooser([home], "repository", { env: { HOME: home } });
  const listing = await chooser.list();
  const current = listing.entries.find((item) => item.name === ".");
  expect(current).toMatchObject({ restriction: "warn", isGitRepo: true });
  await expect(chooser.resolve(current?.id ?? "")).rejects.toThrow("Explicit confirmation");
  expect(await chooser.resolve(current?.id ?? "", undefined, { acknowledgeWarning: true })).toBe(
    home,
  );
});

it.runIf(onWindows)("does not treat a folder on another drive as Code60's own state", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-drive-")));
  directories.push(root);
  // `path.relative` between two drives is the absolute target, which is not "inside" the first.
  const otherDrive = root.toUpperCase().startsWith("Q:") ? "R:" : "Q:";
  const home = join(`${otherDrive}${sep}`, "nonexistent-home");
  expect(await classifyRestrictedDirectory(root, { HOME: home })).toEqual({ level: "none" });
});

// A mode of 000 denies the owner on POSIX only; Windows ignores it, so nothing is denied there.
it.runIf(!onWindows)(
  "classifies EACCES/EPERM errors into structured macOS TCC vs POSIX diagnostics",
  async () => {
    if (process.getuid?.() === 0) return;
    const fakeHome = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-perm-")));
    directories.push(fakeHome);
    const docs = join(fakeHome, "Documents");
    const locked = join(fakeHome, "private-dir");
    await mkdir(docs);
    await mkdir(locked);
    await chmod(docs, 0o000);
    await chmod(locked, 0o000);
    try {
      const macChooser = new HostChooser([fakeHome], "folder", {
        env: { HOME: fakeHome },
        platform: "darwin",
        execPath: "/opt/homebrew/bin/node",
      });
      const top = await macChooser.list();
      const docsEntry = top.entries.find((e) => e.name === "Documents");
      const lockedEntry = top.entries.find((e) => e.name === "private-dir");
      expect(docsEntry?.access).toBe("denied");
      expect(lockedEntry?.access).toBe("denied");

      const docsResult = await macChooser.list(docsEntry?.id);
      expect(docsResult.diagnostic).toMatchObject({
        category: "macos-tcc",
        runtimePath: "/opt/homebrew/bin/node",
        folderLabel: "Documents",
      });

      const lockedResult = await macChooser.list(lockedEntry?.id);
      expect(lockedResult.diagnostic).toMatchObject({
        category: "posix-permission",
        runtimePath: "/opt/homebrew/bin/node",
        folderLabel: "private-dir",
      });
    } finally {
      await chmod(docs, 0o700).catch(() => {});
      await chmod(locked, 0o700).catch(() => {});
    }
  },
);

it("prunes stale page IDs during deep browsing (>25 directories) without hitting the 4096 UUID cap", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-chooser-deep-")));
  directories.push(root);
  // Create 30 sibling directories each containing 120 subfolders (3,600+ total visited entries).
  for (let dirIndex = 0; dirIndex < 30; dirIndex++) {
    const dir = join(root, `group-${String(dirIndex).padStart(2, "0")}`);
    await mkdir(dir);
    await Promise.all(
      Array.from({ length: 120 }, (_, childIndex) =>
        mkdir(join(dir, `sub-${String(childIndex).padStart(3, "0")}`)),
      ),
    );
  }
  const chooser = new HostChooser([root], "folder", { env: { HOME: "/nonexistent-home" } });
  const rootListing = await chooser.list();
  const rootCurrentId = rootListing.entries.find((e) => e.name === ".")?.id;
  let lastListing = rootListing;
  for (let dirIndex = 0; dirIndex < 30; dirIndex++) {
    const freshRoot = await chooser.list(rootCurrentId);
    const group = freshRoot.entries.find(
      (e) => e.name === `group-${String(dirIndex).padStart(2, "0")}`,
    );
    expect(group).toBeDefined();
    lastListing = await chooser.list(group?.id);
    expect(lastListing.entries.length).toBeGreaterThan(100);
  }
  // Active page entry and breadcrumbs remain resolvable after pruning older pages.
  const target = lastListing.entries.find((e) => e.name === "sub-050");
  expect(target).toBeDefined();
  expect(await chooser.resolve(target?.id ?? "")).toBe(join(root, "group-29", "sub-050"));
  const rootCrumb = lastListing.breadcrumbs?.[0];
  expect((await chooser.list(rootCrumb?.id)).directory).toBe(root);
});
