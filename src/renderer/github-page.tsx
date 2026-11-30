import { useEffect, useId, useMemo, useState } from "react";
import type {
  ApplicationClient,
  GithubChecks,
  GithubConnectionState,
  GithubOverview,
  GithubRepository,
} from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { TextInput } from "./carbon/fields.js";
import { formatDateTime } from "./date-format.js";
import {
  createGithubModel,
  type GithubView,
  githubHasToken,
  githubNeedsMemory,
  githubProblemText,
  githubReadOnly,
  initialGithubView,
} from "./github-model.js";
import { Modal } from "./modal.js";
import { PageTitle } from "./page-title.js";
import { RefreshAction } from "./refresh-action.js";

const storageText: Record<GithubConnectionState["status"], string> = {
  connected: "Token saved in your system keychain",
  temporary: "Token kept in memory until the backend restarts",
  environment:
    "Token set in CODE60_GITHUB_TOKEN; recreate the container (or restart a native backend) after changing it",
  missing: "Not connected",
  locked: "System keychain is locked; a token can be kept in memory until restart",
  unavailable: "System keychain is unavailable; a token can be kept in memory until restart",
};
const overviewText: Partial<Record<GithubOverview["state"], string>> = {
  "no-project": "No project is open",
  "no-remote": "This project has no origin remote",
  "not-github": "The origin remote is not a github.com repository",
};
const checksText: Record<GithubChecks["state"], string> = {
  success: "Checks passed",
  failure: "Checks failed",
  pending: "Checks running",
  none: "No checks",
};

/** Links are built from the validated owner, name and number, never from GitHub response URLs. */
const link = (repository: GithubRepository, path = "") =>
  `https://github.com/${repository.owner}/${repository.name}${path}`;

function connectionText(connection: GithubView["connection"]): string {
  if (connection === "loading") return "Checking…";
  if (connection === "failed") return "Could not read the connection. Reload the page to retry.";
  if (connection.problem) return githubProblemText[connection.problem];
  if (!connection.account) return storageText[connection.status];
  const { login, name } = connection.account;
  return `${name ? `${name} (${login})` : login}. ${storageText[connection.status]}`;
}

/** Token entry. The token is write-only and is never shown again. */
function ConnectForm({ view, onConnect }: { view: GithubView; onConnect(token: string): boolean }) {
  const formId = useId();
  const [token, setToken] = useState("");
  const stored = githubHasToken(view.connection);
  return (
    <form
      id={formId}
      className="settings-row openrouter-key"
      aria-label="GitHub token"
      onSubmit={(event) => {
        event.preventDefault();
        if (onConnect(token)) setToken("");
      }}
    >
      <span>
        Personal access token
        <small role="status">{connectionText(view.connection)}</small>
      </span>
      <TextInput
        labelText="New GitHub personal access token"
        aria-label="New GitHub personal access token"
        hideLabel
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        maxLength={255}
        value={token}
        placeholder={stored ? "Replace token" : "github_pat_…"}
        onChange={(event) => setToken(event.target.value)}
      />
      <Button type="submit" form={formId} disabled={view.pending || !token.trim()}>
        {githubNeedsMemory(view.connection) ? "Keep until restart" : stored ? "Replace" : "Connect"}
      </Button>
    </form>
  );
}

function Repository({ overview }: { overview: GithubOverview }) {
  const { repository } = overview;
  const status =
    overview.state === "failed" && overview.problem
      ? githubProblemText[overview.problem]
      : overviewText[overview.state];
  if (!repository || status)
    return (
      <p role="status">
        {repository ? `${repository.owner}/${repository.name}. ` : ""}
        {status}
      </p>
    );
  return (
    <>
      <h2>
        <a href={link(repository)} target="_blank" rel="noopener noreferrer">
          {repository.owner}/{repository.name}
        </a>
      </h2>
      <section aria-label="Open pull requests">
        <h3>Pull Requests</h3>
        {overview.pullRequests.length === 0 && <p role="status">No open pull requests</p>}
        <ul className="navigation-list">
          {overview.pullRequests.map((pull) => (
            <li key={pull.number} className="provider-row">
              <a
                href={link(repository, `/pull/${pull.number}`)}
                target="_blank"
                rel="noopener noreferrer"
              >
                #{pull.number} {pull.title}
              </a>
              <small>
                {[
                  pull.draft ? "Draft" : "",
                  `${pull.branch} into ${pull.base}`,
                  pull.author ?? "",
                  pull.checks ? checksText[pull.checks.state] : "",
                  formatDateTime(pull.updatedAt),
                ]
                  .filter(Boolean)
                  .join(", ")}
              </small>
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Open issues">
        <h3>Issues</h3>
        {overview.issues.length === 0 && <p role="status">No open issues</p>}
        <ul className="navigation-list">
          {overview.issues.map((issue) => (
            <li key={issue.number} className="provider-row">
              <a
                href={link(repository, `/issues/${issue.number}`)}
                target="_blank"
                rel="noopener noreferrer"
              >
                #{issue.number} {issue.title}
              </a>
              <small>
                {[
                  issue.author ?? "",
                  ...issue.labels,
                  issue.comments ? `${issue.comments} comments` : "",
                  formatDateTime(issue.updatedAt),
                ]
                  .filter(Boolean)
                  .join(", ")}
              </small>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/** The page without its data loading, so every state renders in a test without a browser. */
export function GithubContent({
  view,
  confirmDisconnect = false,
  onConnect,
  onDisconnect,
  onRefresh,
  onConfirmDisconnect,
}: {
  view: GithubView;
  confirmDisconnect?: boolean;
  onConnect(token: string): boolean;
  onDisconnect(): void;
  onRefresh(): void;
  onConfirmDisconnect(open: boolean): void;
}) {
  const connected = githubHasToken(view.connection);
  const readOnly = githubReadOnly(view.connection);
  return (
    <main className="home-page providers-page github-page" aria-label="GitHub">
      <div className="table-controls">
        <PageTitle
          page="github"
          className="table-title"
          actionBarItems={
            connected ? (
              <RefreshAction
                lastCheckedAt={view.overview?.checkedAt}
                busy={view.refreshing}
                disabled={view.pending}
                onRefresh={onRefresh}
              />
            ) : undefined
          }
          actions={
            connected && !readOnly
              ? [
                  {
                    id: "github-disconnect",
                    label: "Disconnect",
                    danger: true,
                    disabled: view.pending,
                    run: () => onConfirmDisconnect(true),
                  },
                ]
              : undefined
          }
        />
      </div>
      <div className="home-content">
        {readOnly ? (
          // The operator owns the token through the backend environment: status only.
          <div className="settings-row openrouter-key">
            <span>
              Personal access token
              <small role="status">{connectionText(view.connection)}</small>
            </span>
          </div>
        ) : typeof view.connection === "object" ? (
          <ConnectForm view={view} onConnect={onConnect} />
        ) : (
          <p role="status">{connectionText(view.connection)}</p>
        )}
        {view.error && <p role="alert">{view.error}</p>}
        {connected && view.overview && <Repository overview={view.overview} />}
        {connected && !view.overview && view.refreshing && <p role="status">Loading repository…</p>}
      </div>
      {confirmDisconnect && (
        <Modal
          size="sm"
          title="Disconnect GitHub?"
          busy={view.pending}
          onClose={() => onConfirmDisconnect(false)}
          footer={
            <>
              <Button
                variant="secondary"
                type="button"
                disabled={view.pending}
                onClick={() => onConfirmDisconnect(false)}
              >
                Cancel
              </Button>
              <Button
                className="destructive"
                type="button"
                disabled={view.pending}
                onClick={() => {
                  onConfirmDisconnect(false);
                  onDisconnect();
                }}
              >
                Disconnect
              </Button>
            </>
          }
        >
          <p>Remove the stored GitHub token from this computer?</p>
        </Modal>
      )}
    </main>
  );
}

export function GithubPage({ api, active = true }: { api: ApplicationClient; active?: boolean }) {
  const [view, setView] = useState(initialGithubView);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const model = useMemo(() => createGithubModel(api, setView), [api]);
  useEffect(() => {
    if (!active) return;
    void model.load();
    return model.dispose;
  }, [model, active]);
  return (
    <GithubContent
      view={view}
      confirmDisconnect={confirmDisconnect}
      onConnect={model.connect}
      onDisconnect={() => void model.disconnect()}
      onRefresh={() => void model.refresh()}
      onConfirmDisconnect={setConfirmDisconnect}
    />
  );
}
