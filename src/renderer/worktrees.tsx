import type { KnownProject, PollState, WorktreeListing } from "../bridge/index.js";
import { loadedProjects, storedProjects } from "../bridge/index.js";
import { DataTable, type TableOptions } from "./data-table.js";
import { formatDateTime } from "./date-format.js";
import { ErrorNotice } from "./error-notice.js";
import { PageTitle } from "./page-title.js";
import {
  ALL_PROJECTS,
  type PluginProject,
  ProjectFilter,
  pluginProjects,
  projectLabel,
} from "./plugins/index.js";
import type { Rectangle } from "./table-types.js";

type GitWorktree = WorktreeListing["worktrees"][number];

interface WorktreeRow extends GitWorktree {
  id: string;
  /** The folder name of the project that lists the worktree. */
  project: string;
  /** That project's runtime, which the row menu acts in. */
  owner: string;
  repository: string;
}

/** What the Worktrees page lists from: each loaded project's detail stream. */
export interface WorktreeState {
  projectViews?:
    | Readonly<Record<string, { detail?: { worktrees: WorktreeListing | null } | undefined }>>
    | undefined;
  snapshot: {
    knownProjects?: readonly KnownProject[] | undefined;
    /** The app snapshot reports one project's worktree poll. */
    polling?: { sources: readonly PollState[] } | undefined;
  };
}

export interface WorktreesView {
  /** Loaded known projects, for the project filter: only a loaded project's worktrees are read. */
  projects: PluginProject[];
  /** The filter in effect: a listed project's stored ID, or `ALL_PROJECTS`. */
  filter: string;
  /** How many loaded projects are in view. */
  loaded: number;
  rows: WorktreeRow[];
  /** Projects in view whose worktrees have not been read yet. */
  pending: string[];
  /** Projects in view that are not Git repositories. */
  plain: string[];
  /** The reported poll's last error, naming its project, when that project is in view. */
  error?: string;
  /** The app's state has not arrived yet, so no project is known to be loaded or not. */
  waiting?: true;
}

/**
 * The Worktrees page: the worktrees of every loaded project, or of one when the filter names a
 * listed project. A filter naming a project no longer loaded shows every project.
 */
export function worktreesView(state: WorktreeState | undefined, filter: string): WorktreesView {
  const open = loadedProjects(state?.snapshot ?? {}).filter((project) => project.path);
  const loaded = new Set(open.flatMap((project) => project.knownId ?? []));
  const projects = pluginProjects(storedProjects(state?.snapshot ?? {}), open).filter((project) =>
    loaded.has(project.id),
  );
  const shown = projects.some((project) => project.id === filter) ? filter : ALL_PROJECTS;
  const inView = open.filter((project) => shown === ALL_PROJECTS || project.knownId === shown);
  const rows: WorktreeRow[] = [];
  const pending: string[] = [];
  const plain: string[] = [];
  for (const project of inView) {
    const label = projectLabel(project.path);
    const listing = state?.projectViews?.[project.id]?.detail?.worktrees;
    if (!listing) pending.push(label);
    else if (listing.repository === null) plain.push(label);
    else
      for (const worktree of listing.worktrees)
        rows.push({
          ...worktree,
          id: worktree.path,
          project: label,
          owner: project.id,
          repository: listing.repository,
        });
  }
  const poll = state?.snapshot.polling?.sources.find((source) => source.key === "worktrees");
  const polled =
    poll?.scope?.kind === "target"
      ? inView.find((project) => project.id === poll.scope?.id)
      : undefined;
  return {
    ...(state ? {} : { waiting: true as const }),
    projects,
    filter: shown,
    loaded: inView.length,
    rows,
    pending,
    plain,
    ...(polled && poll?.lastError
      ? {
          error: `Could not read the worktrees of ${projectLabel(polled.path)}. ${poll.lastError}`,
        }
      : {}),
  };
}

/** A worktree the Worktrees page lists, and the runtime of the project that lists it. */
export function findWorktree(
  state: WorktreeState | undefined,
  path: string | undefined,
): { worktree: GitWorktree; owner: string } | undefined {
  const row = path
    ? worktreesView(state, ALL_PROJECTS).rows.find((entry) => entry.id === path)
    : undefined;
  return row ? { worktree: row, owner: row.owner } : undefined;
}

/** The repository usually repeats the project, so it stays hidden until shown. */
const DEFAULT_HIDDEN = ["repository"];

const columns = [
  { key: "project", title: "Project", width: 160 },
  { key: "path", title: "Worktree", width: 360 },
  { key: "branch", title: "Branch", width: 180 },
  { key: "createdAt", title: "Created", width: 180, filter: "date" },
  { key: "repository", title: "Repository", width: 180 },
  { key: "sizeBytes", title: "Size", width: 110, filter: "number" },
] satisfies {
  key: keyof WorktreeRow & string;
  title: string;
  width: number;
  filter?: "date" | "number";
}[];

const size = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const units = ["KiB", "MiB", "GiB", "TiB", "PiB"];

export function formatWorktreeSize(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return "Unknown";
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes;
  let unit = "B";
  for (const candidate of units) {
    value /= 1024;
    unit = candidate;
    if (value < 1024) break;
  }
  return `${size.format(value)} ${unit}`;
}

const display = (row: WorktreeRow, key: keyof WorktreeRow & string): string => {
  switch (key) {
    case "branch":
      return row.branch ?? "Detached HEAD";
    case "createdAt":
      return formatDateTime(row.createdAt, { empty: "Unknown", invalid: "Unknown" });
    case "sizeBytes":
      return formatWorktreeSize(row.sizeBytes);
    default:
      return String(row[key]);
  }
};

export function WorktreesPage({
  view,
  workspace,
  lines,
  density,
  fit,
  textStyles,
  onFilter,
  onActions,
}: Pick<TableOptions, "workspace" | "lines" | "density" | "fit" | "textStyles"> & {
  view: WorktreesView;
  onFilter(value: string): void;
  onActions(path: string, bounds: Rectangle): void;
}) {
  const { rows, pending, plain, loaded, error } = view;
  const single = view.filter !== ALL_PROJECTS;
  const filter = <ProjectFilter projects={view.projects} value={view.filter} onChoose={onFilter} />;
  const table = rows.length > 0 || (loaded > 0 && pending.length === 0 && plain.length < loaded);
  return (
    <main className="sessions" aria-label="Worktrees" data-heading-lines={lines.heading}>
      {!table && (
        <header className="table-controls">
          <PageTitle page="worktrees" className="table-title" actionBarItems={filter} />
        </header>
      )}
      {pending.length > 0 && (
        <p className="configuration-empty muted" role="status">
          {single || loaded === 1 ? "Loading…" : `Loading ${pending.join(", ")}…`}
        </p>
      )}
      {error && <ErrorNotice message={error} />}
      {loaded === 0 && !view.waiting && (
        <p className="configuration-empty muted">Open a project to view its worktrees.</p>
      )}
      {plain.length > 0 && (
        <p className="configuration-empty muted">
          {single || loaded === 1
            ? "This project is not a Git repository."
            : `Not Git repositories, so they have no worktrees: ${plain.join(", ")}.`}
        </p>
      )}
      {table && rows.length === 0 && (
        <p className="configuration-empty muted">No worktrees were found.</p>
      )}
      {table && (
        <DataTable
          defaultHidden={DEFAULT_HIDDEN}
          tableId="worktrees"
          workspace={workspace}
          pageActionBar={filter}
          rows={rows}
          columns={columns}
          display={display}
          initialSort="createdAt"
          initialDescending
          selected={undefined}
          onSelect={() => {}}
          onActions={onActions}
          lines={lines}
          density={density}
          fit={fit}
          textStyles={textStyles}
          align={(key) => (key === "sizeBytes" ? "right" : "left")}
        />
      )}
    </main>
  );
}
