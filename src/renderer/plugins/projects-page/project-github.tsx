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
import { type ReactNode, useEffect, useState } from "react";
import type {
  ApplicationClient,
  GithubMergedPullRequest,
  GithubProjectOverview,
  GithubProjects,
  GithubProjectsRequest,
  GithubRepository,
  PluginProjectRequest,
} from "../../../bridge/index.js";
import {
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
}

const adapters = new WeakMap<object, ProjectGithubApi>();

/**
 * GitHub for the Projects page, one adapter per client so the page keeps a stable api; absent
 * when the client cannot read projects' repositories.
 */
export function projectGithubApi(
  client: Pick<ApplicationClient, "githubProjects">,
): ProjectGithubApi | undefined {
  const read = client.githubProjects;
  if (!read) return undefined;
  let api = adapters.get(client);
  if (!api) {
    api = { read: (request) => read(request) };
    adapters.set(client, api);
  }
  return api;
}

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
  const said = overview.detail ? `GitHub said: ${overview.detail}` : "";
  const problem = overview.problem ? githubProblemText[overview.problem] : "";
  return {
    kind: "failed",
    title,
    message: [problem, said].filter(Boolean).join(" ") || undefined,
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

/** One titled Carbon table of GitHub items; an empty list says so in a row. */
function GithubTable<Row extends { number: number }>({
  title,
  headers,
  rows,
  empty,
  cells,
}: {
  title: string;
  headers: readonly string[];
  rows: readonly Row[];
  empty: string;
  cells(row: Row): ReactNode;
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
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={headers.length} className="project-github-empty">
                {empty}
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => <TableRow key={row.number}>{cells(row)}</TableRow>)
          )}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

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

/** The project's open issues. */
export function ProjectIssues({
  read,
  name,
  onRetry,
}: {
  read: ProjectGithubRead;
  name: string;
  onRetry(): void;
}) {
  return (
    <GithubTab view={githubTabView(read, name, "issues")} onRetry={onRetry}>
      {({ overview, repository }) => (
        <GithubTable
          title="Open issues"
          headers={["Number", "Title", "Author", "Labels", "Updated"]}
          rows={overview.issues}
          empty="No open issues"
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
