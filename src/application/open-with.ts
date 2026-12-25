import { randomUUID } from "node:crypto";
import { lstat, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  type OpenWithApp,
  type OpenWithApps,
  type OpenWithChoice,
  type OpenWithFailure,
  type OpenWithOutcome,
  openWithChoiceSchema,
  openWithPathsSchema,
  parseValue,
} from "../bridge/index.js";
import {
  type AppsForPath,
  containedPath,
  type HostPlatform,
  hostPlatform,
} from "../platform/index.js";

/** Thrown when an item named by the browser is not inside the tree's root any longer. */
class MissingItem extends Error {}

const missingCodes = new Set(["ENOENT", "ENOTDIR"]);

/**
 * The item at `path` inside `root`, a root `realpath` already resolved. Every part is checked
 * without following links, so a link can never lead out of the root; the result is the item's
 * real path, inside the root. A missing item is a {@link MissingItem}.
 */
async function treeItem(root: string, path: string): Promise<string> {
  let target = root;
  try {
    for (const part of path.split("/")) {
      target = join(target, part);
      if ((await lstat(target)).isSymbolicLink()) throw new Error("Symbolic links are not opened.");
    }
    const resolved = await realpath(target);
    if (!containedPath(root, resolved)) throw new Error("This item is outside the tree.");
    return resolved;
  } catch (error) {
    if (missingCodes.has((error as NodeJS.ErrnoException).code ?? "")) throw new MissingItem();
    throw error;
  }
}

/** A tree's root as the system names it. A root that became a link is refused. */
export async function treeRoot(root: string): Promise<string> {
  if ((await lstat(root)).isSymbolicLink())
    throw new Error("The folder has moved or become a symbolic link.");
  return realpath(root);
}

/**
 * The programs every item can be opened in, in the first item's order. A default is given only
 * when every item has the same one, and it is listed first.
 */
export function commonApps(lists: readonly AppsForPath[]): Omit<OpenWithApps, "other"> {
  const [first, ...rest] = lists;
  if (!first) return { apps: [], defaultApp: null };
  const apps: OpenWithApp[] = first.apps
    .filter((app) => rest.every((list) => list.apps.some((other) => other.id === app.id)))
    .map(({ id, name }) => ({ id, name }));
  const shared = first.defaultApp;
  const defaultApp =
    shared !== null &&
    rest.every((list) => list.defaultApp === shared) &&
    apps.some((app) => app.id === shared)
      ? shared
      : null;
  if (defaultApp === null) return { apps, defaultApp };
  const index = apps.findIndex((app) => app.id === defaultApp);
  return { apps: [...apps.splice(index, 1), ...apps], defaultApp };
}

const pathKey = (host: HostPlatform, path: string) => host.pathKey(path.replace(/[\\/]+$/, ""));

/** How long a picked app waits for the person to confirm that it may run. */
const PICK_MS = 10 * 60_000;
const PICKS = 16;

interface Pick {
  base: string;
  paths: string;
  app: { id: string; name: string };
  until: number;
}

const unavailable = () => new Error("Open with is not available on this computer.");

/**
 * Open and Open with for a file tree's items, which the browser names by their paths inside the
 * tree's root. Each path is checked to be inside the root, and an app is opened only when the
 * system offers it for every item or the person picked it in the system's own chooser.
 */
export class OpenWithService {
  /** Apps picked in Other… that wait for the person to confirm they may run. */
  private readonly picks = new Map<string, Pick>();

  constructor(
    private readonly host: () => HostPlatform = hostPlatform,
    private readonly now: () => number = Date.now,
  ) {}

  /** The tree path of a picked app inside the root, which would run as a program; else null. */
  private async inside(base: string, app: string): Promise<string | null> {
    let real: string;
    try {
      real = await realpath(app);
    } catch {
      return null;
    }
    if (!containedPath(base, real) || real === base) return null;
    return relative(base, real).split(sep).join("/");
  }

  /** The apps that can open every item. */
  async apps(root: string, paths: readonly string[]): Promise<OpenWithApps> {
    paths = parseValue(openWithPathsSchema, paths);
    const openWith = this.host().openWith;
    if (!openWith) throw unavailable();
    const base = await treeRoot(root);
    const targets: string[] = [];
    for (const path of paths) {
      try {
        targets.push(await treeItem(base, path));
      } catch (error) {
        if (error instanceof MissingItem) throw new Error(`“${path}” was moved or deleted.`);
        throw error;
      }
    }
    const folders = await Promise.all(
      targets.map(async (target) => (await stat(target)).isDirectory()),
    );
    return {
      ...commonApps(await openWith.apps(targets)),
      other: openWith.otherOpensFolders || !folders.includes(true),
    };
  }

  /**
   * Opens each item in `choice`. One item's failure never stops the others, and nothing is tried
   * again or in another app: each failure is reported for the person to see. The question before
   * a program runs guards against mistakes and is not a security boundary: `confirmed` is trusted
   * from the page, and a page that holds a session can already use the Terminal and agents.
   */
  async open(
    root: string,
    paths: readonly string[],
    choice: OpenWithChoice,
    confirmed = false,
  ): Promise<OpenWithOutcome> {
    paths = parseValue(openWithPathsSchema, paths);
    choice = parseValue(openWithChoiceSchema, choice);
    const host = this.host();
    if (choice.kind !== "default" && !host.openWith) throw unavailable();
    const base = await treeRoot(root);
    const failures: OpenWithFailure[] = [];
    const items: { path: string; target: string }[] = [];
    for (const path of paths) {
      try {
        items.push({ path, target: await treeItem(base, path) });
      } catch (error) {
        if (!(error instanceof MissingItem)) throw error;
        failures.push({ path, reason: "missing" });
      }
    }
    const each = async (open: (target: string) => Promise<void>) => {
      for (const item of items) {
        // Checked again just before the system opens it: an earlier app may have taken a while.
        // This narrows, but cannot close, the race in which the item is swapped for a link
        // after this check and before the system opens the path.
        let target: string;
        try {
          target = await treeItem(base, item.path);
        } catch (error) {
          if (!(error instanceof MissingItem)) throw error;
          failures.push({ path: item.path, reason: "missing" });
          continue;
        }
        try {
          await open(target);
        } catch {
          failures.push({ path: item.path, reason: "failed" });
        }
      }
    };
    const outcome = (app: string | null, cancelled = false): OpenWithOutcome => ({
      cancelled,
      app,
      failures: failures.sort((a, b) => paths.indexOf(a.path) - paths.indexOf(b.path)),
      runnable: [],
    });
    // Opening a program, installer or script in its default app, or in itself, runs it: that
    // waits until the person confirms. Nothing opens until then, not even the other items.
    if (!confirmed && (choice.kind === "default" || choice.kind === "app")) {
      const runnable: string[] = [];
      for (const item of items)
        if (
          (choice.kind === "default" || pathKey(host, choice.id) === pathKey(host, item.target)) &&
          host.runsAsProgram(item.target, await stat(item.target))
        )
          runnable.push(item.path);
      if (runnable.length) return { cancelled: false, app: null, failures: [], runnable };
    }
    if (choice.kind === "default") {
      await each((target) => host.openPath(target));
      return outcome(null);
    }
    const openWith = host.openWith;
    if (!openWith) throw unavailable();
    if (items.length === 0) return outcome(null);
    if (choice.kind === "app") {
      const offered = commonApps(await openWith.apps(items.map((item) => item.target)));
      const app = offered.apps.find((entry) => entry.id === choice.id);
      if (!app) throw new Error("That app can no longer open these items. Choose another.");
      await each((target) => openWith.open(target, app.id));
      return outcome(app.name);
    }
    const [first, ...rest] = items;
    if (!first) return outcome(null);
    const asked = JSON.stringify(items.map((item) => item.path));
    for (const [key, pick] of this.picks) if (pick.until <= this.now()) this.picks.delete(key);
    if (choice.pick !== undefined) {
      // The app the person picked before confirming; never another, and never twice.
      const pick = this.picks.get(choice.pick);
      this.picks.delete(choice.pick);
      if (!confirmed || !pick || pick.base !== base || pick.paths !== asked)
        throw new Error("The app you chose is no longer waiting. Choose it again.");
      await each((target) => openWith.open(target, pick.app.id));
      return outcome(pick.app.name);
    }
    let picked: Awaited<ReturnType<typeof openWith.other>>;
    try {
      picked = await openWith.other(first.target);
    } catch {
      failures.push({ path: first.path, reason: "failed" });
      return outcome(null);
    }
    if (picked.kind === "cancelled") return outcome(null, true);
    if (picked.kind === "app") {
      // An app inside the tree (an item itself, or any bundle beside them) is something an
      // agent may have written: it runs only once the person confirms.
      const app = confirmed ? null : await this.inside(base, picked.app.id);
      if (app !== null) {
        while (this.picks.size >= PICKS)
          this.picks.delete(this.picks.keys().next().value as string);
        const pick = randomUUID();
        this.picks.set(pick, { base, paths: asked, app: picked.app, until: this.now() + PICK_MS });
        return { cancelled: false, app: null, failures: [], runnable: [app], pick };
      }
      await each((target) => openWith.open(target, picked.app.id));
      return outcome(picked.app.name);
    }
    // The system's own dialog opened the first item; it asks again for each of the rest.
    for (const item of rest) {
      try {
        await openWith.other(item.target);
      } catch {
        failures.push({ path: item.path, reason: "failed" });
      }
    }
    return outcome(null);
  }
}
