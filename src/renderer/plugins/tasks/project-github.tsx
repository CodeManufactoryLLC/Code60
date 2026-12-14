import {
  InlineLoading,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
<<<<<<< HEAD
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";
import type {
  ApplicationClient,
  GithubIssue,
  GithubIssueRequest,
  GithubIssueText,
=======
import { type ReactNode, useEffect, useState } from "react";
import type {
  ApplicationClient,
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
  GithubMergedPullRequest,
  GithubProjectOverview,
  GithubProjects,
  GithubProjectsRequest,
  GithubRepository,
  PluginProjectRequest,
<<<<<<< HEAD
  ProjectTask,
} from "../../../bridge/index.js";
import {
  DropdownMenu,
=======
} from "../../../bridge/index.js";
import {
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
  ErrorNotice,
  errorMessage,
  formatDateTime,
  GithubChecksCell,
  githubExternal,
  githubLink,
  githubOverviewText,
  githubProblemText,
} from "../../kit.js";

/** How the Projects page reads one project's repository on GitHub. */
export interface ProjectGithubApi {
  read(request: GithubProjectsRequest): Promise<GithubProjects>;
<<<<<<< HEAD
  /** One issue's title and body, of an open project; absent when the client cannot read one. */
  issue?(request: GithubIssueRequest): Promise<GithubIssueText>;
=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
}

const adapters = new WeakMap<object, ProjectGithubApi>();

/**
 * GitHub for the Projects page, one adapter per client so the page keeps a stable api; absent
 * when the client cannot read projects' repositories.
 */
export function projectGithubApi(
<<<<<<< HEAD
  client: Pick<ApplicationClient, "githubProjects" | "githubIssue">,
=======
  client: Pick<ApplicationClient, "githubProjects">,
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
): ProjectGithubApi | undefined {
  const read = client.githubProjects;
  if (!read) return undefined;
  let api = adapters.get(client);
  if (!api) {
<<<<<<< HEAD
    const issue = client.githubIssue;
    api = {
      read: (request) => read(request),
      ...(issue ? { issue: (request: GithubIssueRequest) => issue(request) } : {}),
    };
=======
    api = { read: (request) => read(request) };
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
    adapters.set(client, api);
  }
  return api;
}

<<<<<<< HEAD
/** What the Issues tab asks of the project's specs: Make spec, or Open spec once it has one. */
export interface IssueSpecs {
  /** The spec made from the issue, if any. */
  of(number: number): ProjectTask | undefined;
  /** Whether the project's specs are read, so `of` can be trusted. */
  loaded: boolean;
  /** A change is pending or the project has all the specs it can hold. */
  busy: boolean;
  make(issue: GithubIssue): void;
  open?(task: ProjectTask): void;
}

type RowAction = NonNullable<ComponentProps<typeof DropdownMenu>["items"]>[number];

/** An issue's one action: Open spec when a spec was made from it, Make spec otherwise. */
export function issueActions(issue: GithubIssue, specs: IssueSpecs): RowAction[] {
  const spec = specs.loaded ? specs.of(issue.number) : undefined;
  if (spec) {
    const open = specs.open;
    return [{ id: "open-spec", label: "Open spec", disabled: !open, run: () => open?.(spec) }];
  }
  return [
    {
      id: "make-spec",
      label: "Make spec",
      disabled: !specs.loaded || specs.busy,
      run: () => specs.make(issue),
    },
  ];
}

=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
export type ProjectGithubRead =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; overview: GithubProjectOverview };

/**
 * The chosen project's repository, read once each time `shown` turns on, the project changes or
 * `retry` is called; nothing is read while `shown` is off. A read that ends after any of those
 * changes is dropped.
 */
export function useProjectGithub(
  api: ProjectGithubApi | undefined,
  identity: PluginProjectRequest | undefined,
  shown: boolean,
): { read: ProjectGithubRead; retry(): void } {
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{ key: string; read: ProjectGithubRead }>();
  const key =
    api && identity && shown ? `${identity.projectId}:${identity.databaseEpoch}:${attempt}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names every input of the read.
  useEffect(() => {
    if (!key || !api || !identity) return;
    let live = true;
    const { projectId, databaseEpoch } = identity;
    api.read({ projectIds: [projectId], databaseEpoch }).then(
      (result) => {
        if (!live) return;
        const overview = result.projects.find((entry) => entry.projectId === projectId);
        setRead({
          key,
          read: overview ? { state: "ready", overview } : { state: "failed", error: "Try again." },
        });
      },
      (cause: unknown) =>
        live &&
        setRead({ key, read: { state: "failed", error: errorMessage(cause, "Try again.") } }),
    );
    return () => {
      live = false;
    };
  }, [key]);
  return {
    read: read?.key === key ? read.read : { state: "loading" },
    retry: () => setAttempt((count) => count + 1),
  };
}

/** What a Pull requests or Issues tab shows for one read of the project's repository. */
export type GithubTabView =
  | { kind: "loading" }
  | { kind: "line"; text: string }
  | { kind: "failed"; title: string; message: string | undefined }
  | { kind: "ready"; overview: GithubProjectOverview; repository: GithubRepository };

/**
 * Not connected, no remote and not GitHub each show the GitHub page's line; a read that failed
 * names the project and what could not be read.
 */
export function githubTabView(
  read: ProjectGithubRead,
  name: string,
  what: "pull requests" | "issues",
): GithubTabView {
  const title = `Could not read ${name}'s ${what}.`;
  if (read.state === "loading") return { kind: "loading" };
  if (read.state === "failed") return { kind: "failed", title, message: read.error };
  const { overview } = read;
  const line = overview.state === "no-project" ? undefined : githubOverviewText[overview.state];
  if (line) return { kind: "line", text: line };
  if (overview.state === "ready" && overview.repository)
    return { kind: "ready", overview, repository: overview.repository };
  return {
    kind: "failed",
    title,
    message: overview.problem ? githubProblemText[overview.problem] : undefined,
  };
}

/** Merged pull requests, the newest merge first; an unreadable date sorts last. */
export function mergedNewestFirst(pulls: readonly GithubMergedPullRequest[]) {
  const time = (pull: GithubMergedPullRequest) => {
    const at = Date.parse(pull.mergedAt);
    return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
  };
  return [...pulls].sort((left, right) => time(right) - time(left));
}

const When = ({ value }: { value: string }) => (
  <time dateTime={value}>{formatDateTime(value, { empty: "Unknown", invalid: "Unknown" })}</time>
);

<<<<<<< HEAD
/**
 * One titled Carbon table of GitHub items; an empty list says so in a row. With `actions`, each
 * row ends in its Actions menu, as on the GitHub page.
 */
=======
/** One titled Carbon table of GitHub items; an empty list says so in a row. */
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
function GithubTable<Row extends { number: number }>({
  title,
  headers,
  rows,
  empty,
  cells,
<<<<<<< HEAD
  actions,
=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
}: {
  title: string;
  headers: readonly string[];
  rows: readonly Row[];
  empty: string;
  cells(row: Row): ReactNode;
<<<<<<< HEAD
  actions?: ((row: Row) => RowAction[]) | undefined;
=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
}) {
  return (
    <TableContainer title={title} className="project-github-table">
      <Table size="md" aria-label={title}>
        <TableHead>
          <TableRow>
            {headers.map((header) => (
              <TableHeader key={header} scope="col">
                {header}
              </TableHeader>
            ))}
<<<<<<< HEAD
            {actions && (
              <TableHeader scope="col" className="project-github-actions">
                <span className="cds--visually-hidden">Actions</span>
              </TableHeader>
            )}
=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
<<<<<<< HEAD
              <TableCell
                colSpan={headers.length + (actions ? 1 : 0)}
                className="project-github-empty"
              >
=======
              <TableCell colSpan={headers.length} className="project-github-empty">
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
                {empty}
              </TableCell>
            </TableRow>
          ) : (
<<<<<<< HEAD
            rows.map((row) => (
              <TableRow key={row.number}>
                {cells(row)}
                {actions && (
                  <TableCell className="project-github-actions">
                    <RowActions label={`Actions for #${row.number}`} items={actions(row)} />
                  </TableCell>
                )}
              </TableRow>
            ))
=======
            rows.map((row) => <TableRow key={row.number}>{cells(row)}</TableRow>)
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
          )}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

<<<<<<< HEAD
const RowActions = ({ label, items }: { label: string; items: RowAction[] }) => (
  <DropdownMenu
    iconOnly
    label={label}
    active
    disabled={items.every((item) => item.disabled)}
    items={items}
  />
);

=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
/** The loading line, the GitHub page's line or the failure, else the tab's tables. */
function GithubTab({
  view,
  onRetry,
  children,
}: {
  view: GithubTabView;
  onRetry(): void;
  children(ready: Extract<GithubTabView, { kind: "ready" }>): ReactNode;
}) {
  if (view.kind === "loading") return <InlineLoading description="Reading GitHub…" />;
  if (view.kind === "line")
    return (
      <p className="project-tab-line" role="status">
        {view.text}
      </p>
    );
  if (view.kind === "failed")
    return (
      <ErrorNotice
        title={view.title}
        message={view.message}
        action={{ label: "Retry", onClick: onRetry }}
      />
    );
  return <div className="project-github">{children(view)}</div>;
}

const NumberCell = ({ value }: { value: number }) => (
  <TableCell className="project-github-id">#{value}</TableCell>
);
const TitleCell = ({ href, title }: { href: string; title: string }) => (
  <TableCell className="project-github-title">
    <a href={href} {...githubExternal}>
      {title}
    </a>
  </TableCell>
);

/** The project's open pull requests with their checks, then its merged ones, newest first. */
export function ProjectPullRequests({
  read,
  name,
  onRetry,
}: {
  read: ProjectGithubRead;
  /** The project's name. */
  name: string;
  onRetry(): void;
}) {
  return (
    <GithubTab view={githubTabView(read, name, "pull requests")} onRetry={onRetry}>
      {({ overview, repository }) => (
        <>
          <GithubTable
            title="Open pull requests"
            headers={["Number", "Title", "Branch", "Author", "Checks", "Updated"]}
            rows={overview.pullRequests}
            empty="No open pull requests"
            cells={(pull) => (
              <>
                <NumberCell value={pull.number} />
                <TitleCell
                  href={githubLink(repository, `/pull/${pull.number}`)}
                  title={pull.title}
                />
                <TableCell className="project-github-branch">
                  {pull.branch} into {pull.base}
                </TableCell>
                <TableCell>{pull.author ?? "Unknown"}</TableCell>
                <TableCell className="project-github-nowrap">
                  <GithubChecksCell checks={pull.checks} />
                </TableCell>
                <TableCell className="project-github-nowrap">
                  <When value={pull.updatedAt} />
                </TableCell>
              </>
            )}
          />
          <GithubTable
            title="Merged pull requests"
            headers={["Number", "Title", "Branch", "Author", "Merged"]}
            rows={mergedNewestFirst(overview.mergedPullRequests)}
            empty="No merged pull requests"
            cells={(pull) => (
              <>
                <NumberCell value={pull.number} />
                <TitleCell
                  href={githubLink(repository, `/pull/${pull.number}`)}
                  title={pull.title}
                />
                <TableCell className="project-github-branch">
                  {pull.branch} into {pull.base}
                </TableCell>
                <TableCell>{pull.author ?? "Unknown"}</TableCell>
                <TableCell className="project-github-nowrap">
                  <When value={pull.mergedAt} />
                </TableCell>
              </>
            )}
          />
        </>
      )}
    </GithubTab>
  );
}

<<<<<<< HEAD
/** The project's open issues; with `specs`, each has Make spec or Open spec in its Actions. */
=======
/** The project's open issues. */
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
export function ProjectIssues({
  read,
  name,
  onRetry,
<<<<<<< HEAD
  specs,
=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
}: {
  read: ProjectGithubRead;
  name: string;
  onRetry(): void;
<<<<<<< HEAD
  specs?: IssueSpecs | undefined;
=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
}) {
  return (
    <GithubTab view={githubTabView(read, name, "issues")} onRetry={onRetry}>
      {({ overview, repository }) => (
        <GithubTable
          title="Open issues"
          headers={["Number", "Title", "Author", "Labels", "Updated"]}
          rows={overview.issues}
          empty="No open issues"
<<<<<<< HEAD
          actions={specs && ((issue) => issueActions(issue, specs))}
=======
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
          cells={(issue) => (
            <>
              <NumberCell value={issue.number} />
              <TitleCell
                href={githubLink(repository, `/issues/${issue.number}`)}
                title={issue.title}
              />
              <TableCell>{issue.author ?? "Unknown"}</TableCell>
              <TableCell>{issue.labels.length ? issue.labels.join(", ") : "None"}</TableCell>
              <TableCell className="project-github-nowrap">
                <When value={issue.updatedAt} />
              </TableCell>
            </>
          )}
        />
      )}
    </GithubTab>
  );
}
