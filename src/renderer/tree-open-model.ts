import type {
  ApplicationClient,
  OpenWithApps,
  OpenWithChoice,
  OpenWithOutcome,
} from "../bridge/index.js";
import type { CampaignsApi } from "./campaigns/campaigns-api.js";
import { errorMessage } from "./error-message.js";
import { htmlPreviewUrl, previewsHtml } from "./html-preview.js";
import type { MenuActionItem } from "./menu-items.js";

/** Open and Open with for one file tree, whose items are paths inside its root. */
export interface TreeOpener {
  /** Whether this computer offers Open with (macOS and Windows; Linux has Open only). */
  readonly openWith: boolean;
  /** The apps that can open every item, the shared default first. */
  apps(paths: readonly string[]): Promise<OpenWithApps>;
  /** With `confirmed`, items that run as programs may run: the person said so. */
  open(
    paths: readonly string[],
    choice: OpenWithChoice,
    confirmed?: boolean,
  ): Promise<OpenWithOutcome>;
  /** The address that shows an HTML item as a page; absent where this page cannot reach it. */
  preview?: ((path: string) => Promise<string>) | undefined;
  /** Shows an error toast. */
  fail(text: string): void;
}

/** What the Open with submenu knows of the apps while it is open. */
export type AppsState =
  | { status: "loading" }
  | { status: "ready"; apps: OpenWithApps }
  | { status: "failed"; message: string };

/**
 * The items a right-click acts on: every selected item when the row is one of several selected,
 * otherwise the row alone.
 */
export function menuTargets(clicked: string, selection: readonly string[]): string[] {
  return selection.length > 1 && selection.includes(clicked) ? [...selection] : [clicked];
}

/** An item's name as a toast shows it: the last part of its path. */
export const itemName = (path: string) => path.split("/").at(-1) || path;

/** One error toast for each item that did not open, naming the item and the app. */
export function failureMessages(outcome: OpenWithOutcome, choice: OpenWithChoice): string[] {
  const app = outcome.app ?? (choice.kind === "default" ? "its default app" : "the chosen app");
  return outcome.failures.map(({ path, reason }) =>
    reason === "missing"
      ? `“${itemName(path)}” was moved or deleted.`
      : `Could not open “${itemName(path)}” in ${app}.`,
  );
}

/**
 * Opens the items and reports each failure as its own toast. Nothing is tried again or in another
 * app, and the tree is left as it is. When the backend says some items would run as programs,
 * nothing has opened yet: `confirm` asks the person, and only a yes sends the request again.
 */
export async function openItems(
  opener: TreeOpener,
  paths: readonly string[],
  choice: OpenWithChoice,
  confirm: (runnable: readonly string[]) => Promise<boolean>,
): Promise<void> {
  try {
    let outcome = await opener.open(paths, choice);
    if (outcome.runnable.length) {
      if (!(await confirm(outcome.runnable))) return;
      // After Other…, the app already picked: the system's chooser is not shown again.
      const again =
        choice.kind === "other" && outcome.pick ? { ...choice, pick: outcome.pick } : choice;
      outcome = await opener.open(paths, again, true);
    }
    for (const text of failureMessages(outcome, choice)) opener.fail(text);
  } catch (cause) {
    opener.fail(errorMessage(cause, "Could not open the selected items."));
  }
}

/** The Open with submenu: each app (the default first and marked), then Other…. */
export function openWithSubmenu(
  state: AppsState,
  choose: (choice: OpenWithChoice) => void,
): MenuActionItem[][] {
  const other: MenuActionItem = {
    id: "other",
    label: "Other…",
    run: () => choose({ kind: "other" }),
  };
  // Other… waits for the answer, which says whether it can open these items.
  if (state.status === "loading")
    return [[{ id: "loading", label: "Finding apps…", disabled: true, run: () => {} }]];
  if (state.status === "failed")
    return [[{ id: "failed", label: state.message, disabled: true, run: () => {} }]];
  const apps = state.apps.apps.map(
    (app): MenuActionItem => ({
      id: `app:${app.id}`,
      label: app.id === state.apps.defaultApp ? `${app.name} (default)` : app.name,
      run: () => choose({ kind: "app", id: app.id }),
    }),
  );
  if (!state.apps.other)
    return [
      apps.length
        ? apps
        : [{ id: "none", label: "No apps for folders", disabled: true, run: () => {} }],
    ];
  return apps.length ? [apps, [other]] : [[other]];
}

/** The row menu: Open, Open with where this computer offers it, then Preview for one HTML file. */
export function openMenuItems(
  opener: Pick<TreeOpener, "openWith">,
  state: AppsState,
  choose: (choice: OpenWithChoice) => void,
  preview?: () => void,
): MenuActionItem[] {
  const open: MenuActionItem = {
    id: "open",
    label: "Open",
    run: () => choose({ kind: "default" }),
  };
  const shown: MenuActionItem[] = preview
    ? [{ id: "preview", label: "Preview", run: preview }]
    : [];
  if (!opener.openWith) return [open, ...shown];
  return [
    open,
    { id: "open-with", label: "Open with", submenu: openWithSubmenu(state, choose), run: () => {} },
    ...shown,
  ];
}

/** A chat File Explorer's opener: the backend checks the root is the chat's project folder. */
export function projectTreeOpener(
  api: Pick<ApplicationClient, "openWithApps" | "openWith" | "htmlPreview">,
  target: { projectId: string; databaseEpoch: number; root: string },
  openWith: boolean,
  fail: (text: string) => void,
): TreeOpener {
  return {
    openWith,
    apps: (paths) => api.openWithApps({ ...target, paths: [...paths] }),
    open: (paths, choice, confirmed) =>
      api.openWith({
        ...target,
        paths: [...paths],
        choice,
        ...(confirmed ? { confirmed: true as const } : {}),
      }),
    preview: previewsHtml()
      ? async (path) => htmlPreviewUrl((await api.htmlPreview({ ...target, path })).id, path)
      : undefined,
    fail,
  };
}

/** A campaign workspace's opener: the backend opens only items inside the campaign's folder. */
export function campaignTreeOpener(
  api: Pick<CampaignsApi, "openWithApps" | "openWith" | "htmlPreview">,
  campaign: { projectId: string; databaseEpoch: number; id: string },
  openWith: boolean,
  fail: (text: string) => void,
): TreeOpener {
  return {
    openWith,
    apps: (paths) => api.openWithApps({ ...campaign, paths: [...paths] }),
    open: (paths, choice, confirmed) =>
      api.openWith({
        ...campaign,
        paths: [...paths],
        choice,
        ...(confirmed ? { confirmed: true as const } : {}),
      }),
    preview: previewsHtml()
      ? async (path) => htmlPreviewUrl((await api.htmlPreview({ ...campaign, path })).id, path)
      : undefined,
    fail,
  };
}

/** The confirmation before items run as programs: its title and what it says. */
export function runConfirmation(runnable: readonly string[]): { title: string; text: string } {
  const [only] = runnable;
  if (runnable.length === 1 && only !== undefined)
    return {
      title: `Run “${itemName(only)}”?`,
      text: `“${itemName(only)}” will run as a program on this computer. Open it only if you trust it.`,
    };
  return {
    title: `Run ${runnable.length} programs?`,
    text: "These items will run as programs on this computer. Open them only if you trust them:",
  };
}
