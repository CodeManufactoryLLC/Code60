import { Button as CarbonButton, Search } from "@carbon/react";
import { useEffect, useId, useRef, useState } from "react";
import type { ApplicationClient, Snapshot } from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { messageAgeText } from "./chat-presentation.js";
import { formatDateTime } from "./date-format.js";
import { ErrorNotice } from "./error-notice.js";
import { githubExternal, githubLink } from "./github-rows.js";
import { Icon } from "./icons.js";
import { Modal } from "./modal.js";
import { pathLabel } from "./path-label.js";
import type { useProjectConnection } from "./project-connection.js";
import {
  matchingProjects,
  type ProjectFacts,
  type ProjectRequest,
  selectorProjects,
  useProjectFacts,
} from "./project-selector.js";

interface SelectorProject {
  id: string;
  path: string;
  openedAt: string;
}

/** Search, select, add or forget a project: the one dialog the app chooses projects in. */
export function ProjectSelector({
  projects,
  facts,
  selected,
  action,
  busy,
  error,
  now = Date.now(),
  onSelect,
  onNew,
  onForget,
  onClose,
}: {
  /** In the order they are listed. */
  projects: readonly SelectorProject[];
  facts: ProjectFacts;
  /** The stored ID of the project selected at first; without one, the first listed. */
  selected?: string | undefined;
  /** What the main button does with the selected project. */
  action: "Open" | "Select";
  busy: boolean;
  error: string;
  now?: number;
  onSelect(project: SelectorProject): void;
  onNew(): void;
  onForget(project: SelectorProject): void;
  onClose(): void;
}) {
  const form = useId();
  const body = useRef<HTMLFormElement>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState(selected);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const matches = matchingProjects(projects, query);
  // The main button always acts on a listed project, so Enter in the search opens a match.
  const current = matches.find(({ id }) => id === chosen) ?? matches[0];
  const count = projects.length;
  const listed = useRef(count);
  useEffect(() => {
    // The row a person forgot held the focus.
    if (count < listed.current) search.current?.focus();
    listed.current = count;
  }, [count]);
  return (
    <Modal
      title="Projects"
      className="project-selector"
      busy={busy}
      initialFocus={count ? "input[type=search]" : ".project-selector-new"}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={form} variant="primary" disabled={busy || !current}>
            {action}
          </Button>
        </>
      }
    >
      <form
        ref={body}
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          if (current && !busy) onSelect(current);
        }}
      >
        <div className="project-selector-bar">
          <Search
            ref={search}
            size="lg"
            labelText="Search projects"
            placeholder="Search projects"
            value={query}
            onChange={(event) => {
              // The dialog keeps its height as a search narrows the list, so nothing moves.
              if (!query && body.current)
                body.current.style.minBlockSize = `${body.current.offsetHeight}px`;
              setQuery(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown") return;
              event.preventDefault();
              list.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
            }}
          />
          <CarbonButton
            type="button"
            kind="tertiary"
            size="lg"
            className="project-selector-new"
            // Never disabled: it takes the focus back when the folder chooser closes.
            onClick={() => {
              if (!busy) onNew();
            }}
          >
            <Icon name="add" />
            New Project
          </CarbonButton>
        </div>
        {error && <ErrorNotice message={error} />}
        {matches.length ? (
          <ul ref={list} className="project-selector-list" aria-label="Projects">
            {matches.map((project) => {
              const name = pathLabel(project.path);
              const repository = facts.github?.get(project.id);
              const campaigns = facts.campaigns && (facts.campaigns.get(project.id) ?? 0);
              return (
                <li key={project.id} className="project-selector-row">
                  <label
                    onDoubleClick={() => {
                      if (!busy) onSelect(project);
                    }}
                  >
                    <input
                      type="radio"
                      name={`${form}-project`}
                      className="cds--visually-hidden"
                      value={project.id}
                      checked={project.id === current?.id}
                      onChange={() => setChosen(project.id)}
                    />
                    <span className="project-selector-title">
                      <span className="project-selector-name">{name}</span>{" "}
                      <span
                        className="project-selector-age"
                        title={formatDateTime(Date.parse(project.openedAt))}
                      >
                        {messageAgeText(Date.parse(project.openedAt), now)}
                      </span>
                    </span>{" "}
                    <span className="project-selector-location">
                      <span className="project-selector-path" data-tooltip={project.path}>
                        <bdi dir="ltr">{project.path}</bdi>
                      </span>
                      {repository && (
                        <span>
                          {" ("}
                          <a
                            {...githubExternal}
                            href={githubLink(repository)}
                            aria-label={`GitHub: ${repository.owner}/${repository.name}`}
                            data-tooltip={`${repository.owner}/${repository.name}`}
                            // Opens the repository, never the project the row stands for.
                            onDoubleClick={(event) => event.stopPropagation()}
                          >
                            GitHub
                          </a>
                          )
                        </span>
                      )}
                      {facts.noRemote?.has(project.id) && <span> (no remote)</span>}
                    </span>{" "}
                    {campaigns !== undefined && (
                      <span className="project-selector-campaigns">
                        {campaigns} {campaigns === 1 ? "campaign" : "campaigns"}
                      </span>
                    )}
                  </label>
                  <Button
                    variant="quiet"
                    className="icon-button project-selector-forget"
                    aria-label={`Forget ${name}`}
                    disabled={busy}
                    onClick={() => onForget(project)}
                  >
                    <Icon name="close" />
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="project-selector-empty" role="status">
            {count ? "No matching projects" : "No projects yet"}
          </p>
        )}
      </form>
    </Modal>
  );
}

/** The Project Selector over the app's projects, for the request that opened it. */
export function ProjectSelectorDialog({
  api,
  snapshot,
  request,
  connection,
  busy,
  error,
  onClose,
}: {
  api: ApplicationClient;
  snapshot: Snapshot;
  request: ProjectRequest;
  connection: Pick<
    ReturnType<typeof useProjectConnection>,
    "openProjectFolder" | "openRecentProject" | "addProject" | "removeRecentProject"
  >;
  busy: boolean;
  error: string;
  onClose(): void;
}) {
  const projects = selectorProjects(snapshot);
  const facts = useProjectFacts(api, snapshot.databaseEpoch, projects);
  const { onChoose } = request;
  const choose = (id: string) => {
    onChoose?.(id);
    onClose();
  };
  return (
    <ProjectSelector
      projects={projects}
      facts={facts}
      selected={request.selected}
      action={onChoose ? "Select" : "Open"}
      busy={busy}
      error={error}
      onSelect={({ id, path }) =>
        onChoose ? choose(id) : connection.openRecentProject(path, onClose)
      }
      onNew={() =>
        onChoose ? connection.addProject(choose) : connection.openProjectFolder(onClose)
      }
      onForget={({ path }) => connection.removeRecentProject(path)}
      onClose={onClose}
    />
  );
}
