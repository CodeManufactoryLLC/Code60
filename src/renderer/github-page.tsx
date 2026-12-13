import {
  Button as CarbonButton,
  preview__IconIndicator as IconIndicator,
  InlineLoading,
  InlineNotification,
  Tab,
  TabList,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableToolbar,
  TableToolbarContent,
  TableToolbarSearch,
  TabPanel,
  TabPanels,
  Tabs,
} from "@carbon/react";
import { type ComponentProps, type ReactNode, useEffect, useId, useMemo, useState } from "react";
import {
  type ApplicationClient,
  GITHUB_DEVICE_URL,
  GITHUB_LIMITS,
  type GithubChecks,
  type GithubConnectionState,
  type GithubIssue,
  type GithubOverview,
  type GithubPullRequest,
  type GithubRepository,
  type GithubWrite,
  githubAppInstallUrl,
} from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { DropdownMenu } from "./carbon/dropdown-menu.js";
import { Select, TextInput } from "./carbon/fields.js";
import { Textarea } from "./carbon/textarea.js";
import type { PageAction } from "./content-page-header.js";
import { formatDateTime } from "./date-format.js";
import { EntityMetadataCard } from "./entity-metadata-card.js";
import { ErrorNotice } from "./error-notice.js";
import {
  createGithubModel,
  type GithubView,
  type GithubWriteNotice,
  githubCanRead,
  githubHasToken,
  githubNeedsMemory,
  githubPollIntervalMs,
  githubProblemText,
  githubReadOnly,
  githubRepositoryKey,
  githubRepositoryLabel,
  githubSignInPollMs,
  githubTokenExpiring,
  initialGithubView,
} from "./github-model.js";
import { Modal } from "./modal.js";
import { PageTitle } from "./page-title.js";
import { RefreshAction } from "./refresh-action.js";
import { observeServiceStatusPolling } from "./service-status-polling.js";
import { SharingNotice } from "./sharing-notice.js";

/** A change to one listed item that the user finishes or confirms in a dialog. */
export type GithubItemDialog =
  | { kind: "comment"; target: "pull" | "issue"; number: number; title: string }
  | {
      kind: "merge";
      number: number;
      title: string;
      head: string;
      branch: string;
      base: string;
    }
  | { kind: "close"; target: "pull" | "issue"; number: number; title: string };
/** Which dialog is open: the stored token's two, or a change to one item on GitHub. */
export type GithubDialog = "replace" | "disconnect" | GithubItemDialog | null;
/** Sends one change and resolves the notice the page showed for it. */
type OnWrite = (write: GithubWrite) => Promise<GithubWriteNotice | null>;

const storageText: Partial<Record<GithubConnectionState["status"], string>> = {
  connected: "Saved in the system keychain",
  temporary: "Kept in memory until the backend restarts",
  environment: "Set in the backend environment (CODE60_GITHUB_TOKEN)",
};
const memoryText: Partial<Record<GithubConnectionState["status"], string>> = {
  locked: "The system keychain is locked. The token is kept in memory until the backend restarts.",
  unavailable:
    "The system keychain is unavailable. The token is kept in memory until the backend restarts.",
};
const overviewText: Partial<Record<GithubOverview["state"], string>> = {
  "not-connected": "GitHub is not connected",
  "no-project": "No project is open",
  "no-remote": "This project has no origin remote",
  "not-github": "The origin remote is not a github.com repository",
};
type IndicatorKind = ComponentProps<typeof IconIndicator>["kind"];
const checkIndicator: Record<
  Exclude<GithubChecks["state"], "none">,
  { kind: IndicatorKind; label: string }
> = {
  success: { kind: "succeeded", label: "Passed" },
  failure: { kind: "failed", label: "Failed" },
  pending: { kind: "in-progress", label: "Running" },
};

/** GitHub's page for a new fine-grained token, which can be limited to some repositories. */
export const githubFineGrainedTokenUrl = "https://github.com/settings/personal-access-tokens/new";
const tokenKindText = {
  "fine-grained": "Fine-grained",
  classic: "Classic",
  app: "GitHub sign-in",
  other: undefined,
};

export { githubAppInstallUrl };

const signInFailedText = {
  denied: "GitHub sign-in was cancelled on GitHub",
  expired: "The sign-in code expired before it was entered",
  failed: "GitHub sign-in did not finish",
};

/** Links are built from the validated owner, name and number, never from GitHub response URLs. */
const link = (repository: GithubRepository, path = "") =>
  `https://github.com/${repository.owner}/${repository.name}${path}`;
const external = {
  target: "_blank",
  rel: "noopener noreferrer",
  className: "github-link",
} as const;

const matches = (query: string, ...values: (string | number | null)[]) => {
  const needle = query.trim().toLowerCase();
  return (
    !needle ||
    values.some((value) =>
      String(value ?? "")
        .toLowerCase()
        .includes(needle),
    )
  );
};
/** Pull requests whose number, title, branch, author or status contains the query. */
export const filterGithubPullRequests = (pulls: readonly GithubPullRequest[], query: string) =>
  pulls.filter((pull) =>
    matches(
      query,
      `#${pull.number}`,
      pull.title,
      pull.branch,
      pull.base,
      pull.author,
      pull.draft ? "Draft" : "Open",
    ),
  );
/** Issues whose number, title, author or a label contains the query. */
export const filterGithubIssues = (issues: readonly GithubIssue[], query: string) =>
  issues.filter((issue) =>
    matches(query, `#${issue.number}`, issue.title, issue.author, ...issue.labels),
  );
/** One read returns at most `GITHUB_LIMITS.list` items, so a full list may have more. */
export const githubCount = (length: number) =>
  length >= GITHUB_LIMITS.list ? `${GITHUB_LIMITS.list}+` : String(length);

function accountText(connection: GithubConnectionState): string | null {
  if (!connection.account) return null;
  const { login, name } = connection.account;
  return name ? `${name} (${login})` : login;
}

/**
 * GitHub sign-in through the Code60 GitHub App: a button, or while it waits, the code to enter
 * on GitHub. The link is fixed (`GITHUB_DEVICE_URL`), never a URL from a GitHub response.
 */
function SignIn({
  state,
  view,
  button,
  onSignIn,
  onCancelSignIn,
}: {
  state: GithubConnectionState;
  view: GithubView;
  /** Offer the sign-in button; a connected page only shows a sign-in already under way. */
  button: boolean;
  onSignIn?: (() => void) | undefined;
  onCancelSignIn?: (() => void) | undefined;
}) {
  const { app, signIn } = state;
  if (!app || !onSignIn) return null;
  if (signIn?.state === "waiting")
    return (
      <section className="github-sign-in" aria-label="GitHub sign-in">
        <p>Enter this code on GitHub to let Code60 use your account:</p>
        <code className="github-sign-in-code">{signIn.userCode}</code>
        <p className="github-token-help">
          The code expires {formatDateTime(signIn.expiresAt, { invalid: "soon" })}. This page
          connects once you approve Code60 on GitHub.
        </p>
        <div className="github-sign-in-actions">
          <CarbonButton
            kind="primary"
            size="lg"
            href={GITHUB_DEVICE_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open GitHub
          </CarbonButton>
          {onCancelSignIn && (
            <Button
              variant="secondary"
              type="button"
              disabled={view.pending}
              onClick={onCancelSignIn}
            >
              Cancel
            </Button>
          )}
        </div>
      </section>
    );
  return (
    <>
      {signIn?.state === "failed" && <Alert title={signInFailedText[signIn.reason]} />}
      {button && (
        <section className="github-sign-in" aria-label="GitHub sign-in">
          <Button type="button" variant="primary" disabled={view.pending} onClick={onSignIn}>
            Sign In with GitHub
          </Button>
          <p className="github-token-help">
            GitHub shows a code to enter, then asks you to approve Code60. Code60 can reach only the
            repositories where you{" "}
            <a href={githubAppInstallUrl(app.slug)} {...external}>
              install the Code60 app
            </a>
            . Or connect with a personal access token instead.
          </p>
        </section>
      )}
    </>
  );
}

/** Token entry. The token is write-only: it is never shown again and the field is cleared. */
function TokenForm({
  formId,
  view,
  button,
  onConnect,
  onConnected,
}: {
  formId: string;
  view: GithubView;
  /** The in-page form carries its own submit; a dialog submits from its footer. */
  button: boolean;
  onConnect(token: string): Promise<boolean>;
  onConnected?(): void;
}) {
  const [token, setToken] = useState("");
  const status = typeof view.connection === "object" ? view.connection.status : "missing";
  return (
    <form
      id={formId}
      className="github-token-form"
      aria-label="GitHub token"
      onSubmit={(event) => {
        event.preventDefault();
        const submitted = token;
        // Never keep a submitted token in the page, whether or not the backend accepts it.
        setToken("");
        void onConnect(submitted).then((accepted) => {
          if (accepted) onConnected?.();
        });
      }}
    >
      <TextInput
        labelText="Personal access token"
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        maxLength={GITHUB_LIMITS.token}
        value={token}
        placeholder="github_pat_…"
        helperText={memoryText[status]}
        invalid={Boolean(view.changeError)}
        invalidText={view.changeError}
        disabled={view.pending}
        onChange={(event) => setToken(event.target.value)}
      />
      <p className="github-token-help">
        Use a{" "}
        <a href={githubFineGrainedTokenUrl} {...external}>
          fine-grained token
        </a>{" "}
        limited to the repositories you open in Code60. Give it read access to Metadata, Pull
        requests, Issues, Checks and Commit statuses, and write access to Pull requests, Issues,
        Contents and Actions to make changes.
      </p>
      {button && (
        <Button type="submit" variant="primary" disabled={view.pending || !token.trim()}>
          {githubNeedsMemory(view.connection) ? "Keep until restart" : "Connect"}
        </Button>
      )}
    </form>
  );
}

function Checks({ checks }: { checks: GithubChecks | null }) {
  if (!checks) return <>Not read</>;
  if (checks.state === "none") return <>No checks</>;
  const { kind, label } = checkIndicator[checks.state];
  const count =
    checks.state === "success"
      ? checks.total
      : checks.state === "failure"
        ? checks.failed
        : checks.pending;
  const running = checks.state === "failure" && checks.pending ? `, ${checks.pending} running` : "";
  return (
    <span className="github-checks">
      <IconIndicator kind={kind} label={label} size={16} />
      <span className="github-checks-detail">
        {count} of {checks.total}
        {running}
      </span>
    </span>
  );
}

const Updated = ({ value }: { value: string }) => (
  <time dateTime={value}>{formatDateTime(value, { empty: "Unknown", invalid: "Unknown" })}</time>
);

/** What a column sorts by. Null (an unknown author, unread checks) always sorts last. */
type SortValue = string | number | null;
export interface GithubColumn<Row> {
  header: string;
  className?: string;
  value(row: Row): SortValue;
}
export interface GithubSort {
  /** A column's header. */
  column: string;
  descending: boolean;
}
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Rows ordered by one column. Equal values keep the order GitHub returned them in. */
export function sortGithubRows<Row>(
  rows: readonly Row[],
  columns: readonly GithubColumn<Row>[],
  sort: GithubSort,
): Row[] {
  const column = columns.find((entry) => entry.header === sort.column);
  if (!column) return [...rows];
  const direction = sort.descending ? -1 : 1;
  return rows
    .map((row) => ({ row, value: column.value(row) }))
    .sort((left, right) => {
      if (left.value === null || right.value === null)
        return left.value === right.value ? 0 : left.value === null ? 1 : -1;
      return typeof left.value === "number" && typeof right.value === "number"
        ? (left.value - right.value) * direction
        : collator.compare(String(left.value), String(right.value)) * direction;
    })
    .map(({ row }) => row);
}

/**
 * One filterable, sortable Carbon table; an empty list and a filter with no match each say so in
 * a row.
 */
function ListTable<Row extends { number: number }>({
  label,
  filterLabel,
  placeholder,
  columns,
  rows,
  total,
  empty,
  noMatch,
  query,
  onQuery,
  cells,
  actions,
}: {
  label: string;
  filterLabel: string;
  placeholder: string;
  columns: readonly GithubColumn<Row>[];
  rows: readonly Row[];
  total: number;
  empty: string;
  noMatch: string;
  query: string;
  onQuery(value: string): void;
  cells(row: Row): ReactNode;
  /** The row's menu of changes on GitHub; the column is left out without it. */
  actions?: ((row: Row) => PageAction[]) | undefined;
}) {
  // Unsorted is the order GitHub returns: most recently updated first.
  const [sort, setSort] = useState<GithubSort | null>(null);
  const sorted = sort ? sortGithubRows(rows, columns, sort) : rows;
  return (
    <TableContainer className="github-table-container">
      <TableToolbar aria-label={filterLabel}>
        <TableToolbarContent>
          <TableToolbarSearch
            persistent
            labelText={filterLabel}
            placeholder={placeholder}
            value={query}
            onChange={(event) => onQuery(typeof event === "string" ? event : event.target.value)}
            onClear={() => onQuery("")}
          />
        </TableToolbarContent>
      </TableToolbar>
      <div className="github-table-scroll">
        <Table size="md" aria-label={label}>
          <TableHead>
            <TableRow>
              {columns.map((column) => (
                <TableHeader
                  key={column.header}
                  scope="col"
                  isSortable
                  isSortHeader={sort?.column === column.header}
                  sortDirection={
                    sort?.column === column.header ? (sort.descending ? "DESC" : "ASC") : "NONE"
                  }
                  // Carbon's cycle, which its screen reader text describes: ascending, then
                  // descending, then back to unsorted.
                  onClick={() =>
                    setSort(
                      sort?.column !== column.header
                        ? { column: column.header, descending: false }
                        : sort.descending
                          ? null
                          : { column: column.header, descending: true },
                    )
                  }
                  {...(column.className ? { className: column.className } : {})}
                >
                  {column.header}
                </TableHeader>
              ))}
              {actions && (
                <TableHeader scope="col" className="github-cell-actions">
                  <span className="cds--visually-hidden">Actions</span>
                </TableHeader>
              )}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={columns.length + (actions ? 1 : 0)}
                  className="github-table-empty"
                >
                  {total === 0 ? empty : noMatch}
                </TableCell>
              </TableRow>
            ) : (
              sorted.map((row) => (
                <TableRow key={row.number}>
                  {cells(row)}
                  {actions && (
                    <TableCell className="github-cell-actions">
                      <RowActions label={`Actions for #${row.number}`} items={actions(row)} />
                    </TableCell>
                  )}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </TableContainer>
  );
}

const updated = (value: string): SortValue => {
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
};
/** Ascending puts what needs attention first: failed, then running, then passed, then none. */
const checkRank: Record<GithubChecks["state"], number> = {
  failure: 0,
  pending: 1,
  success: 2,
  none: 3,
};
export const githubPullRequestColumns: readonly GithubColumn<GithubPullRequest>[] = [
  { header: "Number", value: (pull) => pull.number },
  { header: "Pull Request", value: (pull) => pull.title },
  { header: "Status", value: (pull) => (pull.draft ? "Draft" : "Open") },
  { header: "Branch", value: (pull) => pull.branch },
  { header: "Author", value: (pull) => pull.author },
  { header: "Checks", value: (pull) => (pull.checks ? checkRank[pull.checks.state] : null) },
  { header: "Updated", value: (pull) => updated(pull.updatedAt) },
];
export const githubIssueColumns: readonly GithubColumn<GithubIssue>[] = [
  { header: "Number", value: (issue) => issue.number },
  { header: "Issue", value: (issue) => issue.title },
  { header: "Author", value: (issue) => issue.author },
  { header: "Labels", value: (issue) => issue.labels.join(", ") || null },
  { header: "Comments", className: "github-cell-number", value: (issue) => issue.comments },
  { header: "Updated", value: (issue) => updated(issue.updatedAt) },
];

const RowActions = ({ label, items }: { label: string; items: PageAction[] }) => (
  <DropdownMenu
    iconOnly
    label={label}
    active
    disabled={items.every((item) => item.disabled)}
    items={items}
  />
);

/** What can be changed on an open pull request, each through the user's click. */
export function githubPullRequestActions(
  pull: GithubPullRequest,
  busy: boolean,
  onDialog: (dialog: GithubItemDialog) => void,
  onWrite: OnWrite,
): PageAction[] {
  const failed = pull.checks?.failed ?? 0;
  return [
    {
      id: "comment",
      label: "Comment",
      disabled: busy,
      run: () =>
        onDialog({ kind: "comment", target: "pull", number: pull.number, title: pull.title }),
    },
    {
      id: "merge",
      label: "Merge",
      disabled: busy || pull.draft,
      reason: pull.draft ? "A draft pull request cannot be merged" : undefined,
      run: () =>
        onDialog({
          kind: "merge",
          number: pull.number,
          title: pull.title,
          head: pull.head,
          branch: pull.branch,
          base: pull.base,
        }),
    },
    {
      id: "rerun-failed",
      label: "Rerun Failed Checks",
      disabled: busy || failed === 0,
      reason: failed === 0 ? "No check has failed" : undefined,
      run: () => void onWrite({ action: "rerun-failed", number: pull.number, head: pull.head }),
    },
    {
      id: "close",
      label: "Close",
      danger: true,
      disabled: busy,
      run: () =>
        onDialog({ kind: "close", target: "pull", number: pull.number, title: pull.title }),
    },
  ];
}

/** What can be changed on an open issue, each through the user's click. */
export function githubIssueActions(
  issue: GithubIssue,
  busy: boolean,
  onDialog: (dialog: GithubItemDialog) => void,
): PageAction[] {
  return [
    {
      id: "comment",
      label: "Comment",
      disabled: busy,
      run: () =>
        onDialog({ kind: "comment", target: "issue", number: issue.number, title: issue.title }),
    },
    {
      id: "close",
      label: "Close",
      danger: true,
      disabled: busy,
      run: () =>
        onDialog({ kind: "close", target: "issue", number: issue.number, title: issue.title }),
    },
  ];
}

/** Pull requests and issues of one repository. Remounted per repository, so filters start empty. */
function RepositoryLists({
  overview,
  busy,
  onDialog,
  onWrite,
}: {
  overview: GithubOverview & { repository: GithubRepository };
  busy: boolean;
  onDialog?: ((dialog: GithubItemDialog) => void) | undefined;
  onWrite?: OnWrite | undefined;
}) {
  const [tab, setTab] = useState(0);
  const [pullQuery, setPullQuery] = useState("");
  const [issueQuery, setIssueQuery] = useState("");
  const { repository, pullRequests, issues } = overview;
  return (
    <Tabs selectedIndex={tab} onChange={({ selectedIndex }) => setTab(selectedIndex)}>
      <TabList aria-label="Pull requests and issues">
        <Tab>Pull Requests ({githubCount(pullRequests.length)})</Tab>
        <Tab>Issues ({githubCount(issues.length)})</Tab>
      </TabList>
      <TabPanels>
        <TabPanel>
          <ListTable
            label="Open pull requests"
            filterLabel="Filter pull requests"
            placeholder="Filter by number, title, branch, or author"
            columns={githubPullRequestColumns}
            rows={filterGithubPullRequests(pullRequests, pullQuery)}
            total={pullRequests.length}
            empty="No open pull requests"
            noMatch="No pull requests match the filter"
            query={pullQuery}
            onQuery={setPullQuery}
            actions={
              onDialog && onWrite
                ? (pull) => githubPullRequestActions(pull, busy, onDialog, onWrite)
                : undefined
            }
            cells={(pull) => (
              <>
                <TableCell className="github-cell-id">#{pull.number}</TableCell>
                <TableCell className="github-cell-title">
                  <a href={link(repository, `/pull/${pull.number}`)} {...external}>
                    {pull.title}
                  </a>
                </TableCell>
                <TableCell className="github-cell-nowrap">
                  {pull.draft ? "Draft" : "Open"}
                </TableCell>
                <TableCell className="github-cell-branch">
                  {pull.branch} into {pull.base}
                </TableCell>
                <TableCell>{pull.author ?? "Unknown"}</TableCell>
                <TableCell className="github-cell-nowrap">
                  <Checks checks={pull.checks} />
                </TableCell>
                <TableCell className="github-cell-nowrap">
                  <Updated value={pull.updatedAt} />
                </TableCell>
              </>
            )}
          />
        </TabPanel>
        <TabPanel>
          <ListTable
            label="Open issues"
            filterLabel="Filter issues"
            placeholder="Filter by number, title, label, or author"
            columns={githubIssueColumns}
            rows={filterGithubIssues(issues, issueQuery)}
            total={issues.length}
            empty="No open issues"
            noMatch="No issues match the filter"
            query={issueQuery}
            onQuery={setIssueQuery}
            actions={onDialog ? (issue) => githubIssueActions(issue, busy, onDialog) : undefined}
            cells={(issue) => (
              <>
                <TableCell className="github-cell-id">#{issue.number}</TableCell>
                <TableCell className="github-cell-title">
                  <a href={link(repository, `/issues/${issue.number}`)} {...external}>
                    {issue.title}
                  </a>
                </TableCell>
                <TableCell>{issue.author ?? "Unknown"}</TableCell>
                <TableCell>{issue.labels.length ? issue.labels.join(", ") : "None"}</TableCell>
                <TableCell className="github-cell-number">{issue.comments}</TableCell>
                <TableCell className="github-cell-nowrap">
                  <Updated value={issue.updatedAt} />
                </TableCell>
              </>
            )}
          />
        </TabPanel>
      </TabPanels>
    </Tabs>
  );
}

const Alert = ({
  title,
  subtitle,
  action,
  onAction,
}: {
  title: string;
  subtitle?: string | undefined;
  action?: string;
  onAction?(): void;
}) => (
  <div className="github-alert">
    <ErrorNotice
      title={title}
      message={subtitle}
      action={action && onAction ? { label: action, onClick: onAction } : undefined}
    />
  </div>
);

/** The repository switcher and the selected repository's lists, for a token that works. */
function Repository({
  view,
  notice,
  onSelect,
  onRefresh,
  onDialog,
  onWrite,
  onDismissNotice,
}: {
  view: GithubView;
  /** False while a dialog shows the notice instead. */
  notice: boolean;
  onSelect(key: string): void;
  onRefresh(): void;
  onDialog?: ((dialog: GithubItemDialog) => void) | undefined;
  onWrite?: OnWrite | undefined;
  onDismissNotice?: (() => void) | undefined;
}) {
  const { overview, repositories } = view;
  const targets = repositories?.repositories ?? [];
  const target = targets.find((entry) => githubRepositoryKey(entry.repository) === view.selected);
  const repository = target?.repository ?? overview?.repository ?? null;
  const status = overview ? overviewText[overview.state] : undefined;
  const app = typeof view.connection === "object" ? view.connection.app : undefined;
  return (
    <div className="github-repository">
      {view.listError && (
        <Alert
          title="Could not read the open projects"
          subtitle={view.listError}
          action="Retry"
          onAction={onRefresh}
        />
      )}
      {(repository || view.refreshing) && (
        <div className="github-repository-bar">
          {targets.length > 1 ? (
            <Select
              labelText="Repository"
              value={view.selected ?? ""}
              disabled={view.refreshing || view.pending}
              onChange={(event) => onSelect(event.target.value)}
            >
              {targets.map((entry) => {
                const key = githubRepositoryKey(entry.repository);
                return (
                  <option key={key} value={key}>
                    {githubRepositoryLabel(entry)}
                  </option>
                );
              })}
            </Select>
          ) : (
            repository && (
              <h2 className="github-repository-name">
                {target ? githubRepositoryLabel(target) : `${repository.owner}/${repository.name}`}
              </h2>
            )
          )}
          {repository && (
            <a href={link(repository)} {...external}>
              Open on GitHub
            </a>
          )}
          {view.refreshing && <InlineLoading description="Reading repository…" />}
        </div>
      )}
      {view.error && (
        <Alert
          title="Could not read the repository"
          subtitle={view.error}
          action="Retry"
          onAction={onRefresh}
        />
      )}
      {repositories && targets.length === 0 && repositories.otherProjects > 0 && (
        <p className="github-empty" role="status">
          No open project has a github.com origin remote
        </p>
      )}
      {status && (
        <p className="github-empty" role="status">
          {status}
        </p>
      )}
      {overview?.state === "failed" && (
        <Alert
          title={
            overview.problem ? githubProblemText[overview.problem] : "Could not read the repository"
          }
          subtitle={repository ? `${repository.owner}/${repository.name}` : undefined}
          action="Retry"
          onAction={onRefresh}
        />
      )}
      {view.writing && <InlineLoading description="Sending the change to GitHub…" />}
      {notice && view.writeNotice && (
        <InlineNotification
          className="github-write-notice"
          role={view.writeNotice.kind === "success" ? "status" : "alert"}
          kind={view.writeNotice.kind}
          lowContrast
          title={view.writeNotice.text}
          hideCloseButton={!onDismissNotice}
          onCloseButtonClick={() => onDismissNotice?.()}
        />
      )}
      {notice && view.writeNotice?.install && app && (
        <p className="github-token-help">
          <a href={githubAppInstallUrl(app.slug)} {...external}>
            Install the Code60 app on this repository
          </a>
          , then try again.
        </p>
      )}
      {overview?.state === "ready" && overview.repository && (
        <RepositoryLists
          key={githubRepositoryKey(overview.repository)}
          overview={{ ...overview, repository: overview.repository }}
          busy={view.writing || view.pending}
          onDialog={onDialog}
          onWrite={onWrite}
        />
      )}
    </div>
  );
}

/** The page without its data loading, so every state renders in a test without a browser. */
export function GithubContent({
  view,
  now = Date.now(),
  dialog = null,
  onConnect,
  onDisconnect,
  onSignIn,
  onCancelSignIn,
  onRefresh,
  onSelect,
  onDialog,
  onWrite,
  onDismissNotice,
}: {
  view: GithubView;
  /** The time the token's expiry is compared with; a test passes a fixed one. */
  now?: number;
  dialog?: GithubDialog;
  onConnect(token: string): Promise<boolean>;
  onDisconnect(): void;
  /** Absent when the backend cannot sign in: only a token connects. */
  onSignIn?: (() => void) | undefined;
  onCancelSignIn?: (() => void) | undefined;
  onRefresh(): void;
  onSelect(key: string): void;
  onDialog(dialog: GithubDialog): void;
  /** Absent when the backend cannot change anything on GitHub: the lists stay read-only. */
  onWrite?: OnWrite | undefined;
  onDismissNotice?: (() => void) | undefined;
}) {
  const pageForm = useId();
  const replaceForm = useId();
  const { connection } = view;
  const stored = githubHasToken(connection);
  const readOnly = githubReadOnly(connection);
  const state = typeof connection === "object" ? connection : null;
  return (
    <main className="github-page" aria-label="GitHub">
      <header className="table-controls">
        <PageTitle
          page="github"
          className="table-title"
          actionBarItems={
            stored ? (
              <RefreshAction
                lastCheckedAt={view.overview?.checkedAt}
                busy={view.refreshing}
                disabled={view.pending}
                onRefresh={onRefresh}
              />
            ) : undefined
          }
          actions={
            stored && !readOnly
              ? [
                  {
                    id: "github-replace-token",
                    label: "Replace Token",
                    disabled: view.pending,
                    run: () => onDialog("replace"),
                  },
                  {
                    id: "github-disconnect",
                    label: "Disconnect",
                    danger: true,
                    disabled: view.pending,
                    run: () => onDialog("disconnect"),
                  },
                ]
              : undefined
          }
        />
      </header>
      {connection === "loading" && <InlineLoading description="Checking connection…" />}
      {connection === "failed" && (
        <Alert title="Could not read the GitHub connection" action="Retry" onAction={onRefresh} />
      )}
      {state && (
        <SignIn
          state={state}
          view={view}
          button={!stored}
          onSignIn={readOnly ? undefined : onSignIn}
          onCancelSignIn={onCancelSignIn}
        />
      )}
      {state && !stored && <TokenForm formId={pageForm} view={view} button onConnect={onConnect} />}
      {state && !stored && (
        <SharingNotice>
          Code60 reads your pull requests, issues and checks from GitHub and sends it the comments
          and changes you make. Disconnect any time from Actions on this page.
        </SharingNotice>
      )}
      {state && stored && (
        <>
          <EntityMetadataCard
            compact
            className="github-connection"
            label="GitHub connection"
            fields={[
              accountText(state) ? { label: "Account", value: accountText(state) } : null,
              { label: "Token", value: storageText[state.status] },
              state.token && tokenKindText[state.token.kind]
                ? { label: "Token type", value: tokenKindText[state.token.kind] }
                : null,
              state.token
                ? {
                    label: "Expires",
                    value: state.token.expiresAt
                      ? formatDateTime(state.token.expiresAt, { invalid: "Unknown" })
                      : "Never",
                  }
                : null,
            ]}
          />
          {state.token?.kind === "app" && state.app && (
            <p className="github-token-help">
              Code60 can reach only the repositories where the Code60 app is installed.{" "}
              <a href={githubAppInstallUrl(state.app.slug)} {...external}>
                Choose repositories
              </a>
            </p>
          )}
          {state.token?.kind === "app" && githubTokenExpiring(connection, now) && onSignIn && (
            <Alert
              title={`The GitHub sign-in ends ${formatDateTime(state.token.expiresAt, { invalid: "soon" })}`}
              subtitle="Sign in again before then, or GitHub stops answering."
              action="Sign In Again"
              onAction={onSignIn}
            />
          )}
          {state.token && state.token.kind !== "app" && githubTokenExpiring(connection, now) && (
            <Alert
              title={`The GitHub token expires ${formatDateTime(state.token.expiresAt, { invalid: "soon" })}`}
              subtitle={
                readOnly
                  ? "Change CODE60_GITHUB_TOKEN in the backend environment before then, then restart the backend."
                  : "Replace it before then, or GitHub stops answering."
              }
              {...(readOnly
                ? {}
                : { action: "Replace Token", onAction: () => onDialog("replace") })}
            />
          )}
          {state.token?.kind === "classic" && (
            <InlineNotification
              className="github-write-notice"
              kind="info"
              lowContrast
              hideCloseButton
              title="A classic token can reach every repository this account can"
            >
              <p className="github-token-help">
                A{" "}
                <a href={githubFineGrainedTokenUrl} {...external}>
                  fine-grained token
                </a>{" "}
                can be limited to the repositories you open in Code60.
              </p>
            </InlineNotification>
          )}
          {state.problem === "unauthorized" &&
            (readOnly ? (
              <Alert
                title={githubProblemText.unauthorized}
                subtitle="Change CODE60_GITHUB_TOKEN in the backend environment, then restart the backend."
              />
            ) : (
              <Alert
                title={githubProblemText.unauthorized}
                {...(state.app && onSignIn
                  ? { action: "Sign In Again", onAction: onSignIn }
                  : { action: "Replace Token", onAction: () => onDialog("replace") })}
              />
            ))}
          {state.problem && state.problem !== "unauthorized" && (
            <Alert title={githubProblemText[state.problem]} action="Retry" onAction={onRefresh} />
          )}
          {/* A change made from a dialog reports there; this covers a failed disconnect. */}
          {view.changeError && dialog === null && <Alert title={view.changeError} />}
          {githubCanRead(connection) && (
            <Repository
              view={view}
              notice={typeof dialog !== "object" || dialog === null}
              onSelect={onSelect}
              onRefresh={onRefresh}
              onDialog={onWrite ? onDialog : undefined}
              onWrite={onWrite}
              onDismissNotice={onDismissNotice}
            />
          )}
        </>
      )}
      {dialog === "replace" && (
        <Modal
          size="sm"
          title="Replace Token"
          busy={view.pending}
          onClose={() => onDialog(null)}
          footer={
            <>
              <Button
                variant="secondary"
                type="button"
                disabled={view.pending}
                onClick={() => onDialog(null)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" form={replaceForm} disabled={view.pending}>
                {githubNeedsMemory(connection) ? "Keep until restart" : "Replace"}
              </Button>
            </>
          }
        >
          <TokenForm
            formId={replaceForm}
            view={view}
            button={false}
            onConnect={onConnect}
            onConnected={() => onDialog(null)}
          />
        </Modal>
      )}
      {dialog === "disconnect" && (
        <Modal
          size="sm"
          title="Disconnect GitHub?"
          busy={view.pending}
          onClose={() => onDialog(null)}
          footer={
            <>
              <Button
                variant="secondary"
                type="button"
                disabled={view.pending}
                onClick={() => onDialog(null)}
              >
                Cancel
              </Button>
              <Button
                className="destructive"
                type="button"
                disabled={view.pending}
                onClick={() => {
                  onDialog(null);
                  onDisconnect();
                }}
              >
                Disconnect
              </Button>
            </>
          }
        >
          <p>
            {state?.status === "temporary"
              ? "The token is removed from backend memory."
              : "The token is removed from the system keychain."}
          </p>
        </Modal>
      )}
      {typeof dialog === "object" && dialog !== null && onWrite && (
        <ItemDialog dialog={dialog} view={view} onClose={() => onDialog(null)} onWrite={onWrite} />
      )}
    </main>
  );
}

const methodText = {
  merge: "Create a merge commit",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};

/**
 * Finishes or confirms one change. It stays open, with the reason, when GitHub refuses; it
 * closes once the change is done or its outcome is unknown, which the page then reports.
 */
function ItemDialog({
  dialog,
  view,
  onClose,
  onWrite,
}: {
  dialog: GithubItemDialog;
  view: GithubView;
  onClose(): void;
  onWrite: OnWrite;
}) {
  const formId = useId();
  const [body, setBody] = useState("");
  const [method, setMethod] = useState<keyof typeof methodText>("merge");
  const busy = view.writing;
  const issue = dialog.kind !== "merge" && dialog.target === "issue";
  const name = `${issue ? "Issue" : "Pull Request"} #${dialog.number}`;
  const tooLong = body.trim().length > GITHUB_LIMITS.comment;
  const ready = dialog.kind !== "comment" || (body.trim().length > 0 && !tooLong);
  const write: GithubWrite =
    dialog.kind === "comment"
      ? { action: "comment", target: dialog.target, number: dialog.number, body }
      : dialog.kind === "merge"
        ? { action: "merge", number: dialog.number, method, head: dialog.head }
        : { action: "set-state", target: dialog.target, number: dialog.number, state: "closed" };
  const submit = async () => {
    if (busy || !ready) return;
    const notice = await onWrite(write);
    if (notice && notice.kind !== "error") onClose();
  };
  const error = view.writeNotice?.kind === "error" ? view.writeNotice.text : "";
  const title =
    dialog.kind === "comment"
      ? `Comment on ${name}`
      : dialog.kind === "merge"
        ? `Merge ${name}?`
        : `Close ${name}?`;
  const action =
    dialog.kind === "comment" ? "Comment" : dialog.kind === "merge" ? "Merge" : "Close";
  return (
    <Modal
      size="sm"
      title={title}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" type="button" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={busy || !ready}
            {...(dialog.kind === "close"
              ? { className: "destructive" }
              : { variant: "primary" as const })}
          >
            {action}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="github-item-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="github-item-title">{dialog.title}</p>
        {dialog.kind === "comment" && (
          <Textarea
            labelText="Comment"
            hideLabel={false}
            rows={6}
            value={body}
            disabled={busy}
            invalid={tooLong}
            invalidText={`A comment can be at most ${GITHUB_LIMITS.comment.toLocaleString("en")} characters`}
            helperText="Posted on GitHub as the connected account."
            onChange={(event) => setBody(event.target.value)}
          />
        )}
        {dialog.kind === "merge" && (
          <>
            <p>
              Merges {dialog.branch} into {dialog.base} at commit {dialog.head.slice(0, 7)}. If the
              branch has moved since the list was read, GitHub refuses the merge.
            </p>
            <Select
              labelText="Merge method"
              value={method}
              disabled={busy}
              onChange={(event) => setMethod(event.target.value as keyof typeof methodText)}
            >
              {Object.entries(methodText).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </Select>
          </>
        )}
        {dialog.kind === "close" && <p>It stays on GitHub and can be reopened there.</p>}
        {error && <Alert title={error} />}
      </form>
    </Modal>
  );
}

export function GithubPage({
  api,
  active = true,
  contextKey = "",
  pollingPaused = false,
}: {
  api: ApplicationClient;
  active?: boolean;
  /** Changes when a project opens or closes or the database is replaced: the page reads again. */
  contextKey?: string;
  /** The application's polling switch: when paused, the page reads only on load and Refresh. */
  pollingPaused?: boolean;
}) {
  const [view, setView] = useState(initialGithubView);
  const [dialog, setDialog] = useState<GithubDialog>(null);
  const model = useMemo(() => createGithubModel(api, setView), [api]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: contextKey is a reload signal.
  useEffect(() => {
    if (!active) return;
    void model.load();
    return model.dispose;
  }, [model, active, contextKey]);
  // While the page is showing and the tab is visible, quietly read the open project again.
  useEffect(() => {
    if (!active || pollingPaused) return;
    return observeServiceStatusPolling(model.poll, () => githubPollIntervalMs);
  }, [model, active, pollingPaused]);
  // While a sign-in waits for the user on GitHub, watch for it to connect.
  const signingIn =
    typeof view.connection === "object" && view.connection.signIn?.state === "waiting";
  useEffect(() => {
    if (!active || !signingIn) return;
    return observeServiceStatusPolling(model.watchSignIn, () => githubSignInPollMs);
  }, [model, active, signingIn]);
  return (
    <GithubContent
      view={view}
      dialog={dialog}
      onConnect={model.connect}
      onDisconnect={() => void model.disconnect()}
      onSignIn={() => void model.signIn()}
      onCancelSignIn={() => void model.cancelSignIn()}
      onRefresh={() => void model.refresh()}
      onSelect={(key) => void model.select(key)}
      onDialog={(next) => {
        // A dialog for a change starts without the last change's outcome.
        if (typeof next === "object" && next !== null) model.dismissNotice();
        setDialog(next);
      }}
      onWrite={api.githubWrite ? model.write : undefined}
      onDismissNotice={model.dismissNotice}
    />
  );
}
