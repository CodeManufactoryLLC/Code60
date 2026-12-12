import { ContentSwitcher, Switch, Tab, TabList, TabPanel, TabPanels, Tabs } from "@carbon/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type {
  OpenSpecChange,
  OpenSpecCli,
  OpenSpecDocument,
  OpenSpecOverview,
  OpenSpecSpec,
  OpenSpecTaskList,
  OpenSpecValidation,
  Snapshot,
} from "../../../bridge/index.js";
import { loadedProjects, recentProjects } from "../../../bridge/index.js";
import {
  Button as AppButton,
  ChatMarkdown,
  DropdownMenu,
  ErrorNotice,
  errorMessage,
  PageTitle,
  RefreshAction,
} from "../../kit.js";
import {
  ALL_PROJECTS,
  type PluginProject,
  ProjectFilter,
  pluginProjects,
  projectLabel,
} from "../projects.js";
import { cliNote, NewChangeDialog, ValidationResults } from "./openspec-actions.js";
import type { OpenSpecApi } from "./openspec-api.js";
import {
  DELTA_HEADINGS,
  keyed,
  OPENSPEC_VIEW_LABELS,
  OPENSPEC_VIEWS,
  type OpenSpecView,
  openSpecCounts,
  openSpecItems,
  type ProjectOpenSpecItem,
  taskSections,
} from "./openspec-model.js";

type Loaded<T> =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: T; at: number };
type Details = { kind: "change"; change: OpenSpecChange } | { kind: "spec"; spec: OpenSpecSpec };

/** Loads `load()` whenever `key` changes, dropping answers that arrive after a newer request. */
function useLoaded<T>(key: string | undefined, load: () => Promise<T>, failure: string) {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: "loading" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names every input of load.
  useEffect(() => {
    if (key === undefined) return;
    let current = true;
    setLoaded({ state: "loading" });
    load().then(
      (value) => current && setLoaded({ state: "ready", value, at: Date.now() }),
      (cause: unknown) =>
        current &&
        setLoaded({ state: "failed", error: `${failure} ${errorMessage(cause, "Try again.")}` }),
    );
    return () => {
      current = false;
    };
  }, [key]);
  return loaded;
}

type Overview =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: OpenSpecOverview; at: number };

/** Overviews read at the same time while the page lists every project's folder. */
const OVERVIEW_READS = 4;
const NO_OVERVIEWS: ReadonlyMap<string, Overview> = new Map();

/**
 * Each target project's `openspec/` overview, read a few at a time whenever `key` changes and
 * shown as each arrives. A project not read yet is absent from the map.
 */
function useOverviews(
  api: OpenSpecApi,
  targets: readonly PluginProject[],
  databaseEpoch: number | undefined,
  key: string | undefined,
): ReadonlyMap<string, Overview> {
  const [read, setRead] = useState<{ key?: string; overviews: ReadonlyMap<string, Overview> }>({
    overviews: NO_OVERVIEWS,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names every input of the reads.
  useEffect(() => {
    if (key === undefined || databaseEpoch === undefined) return;
    let current = true;
    setRead({ key, overviews: NO_OVERVIEWS });
    const queue = targets.map((project) => project.id);
    const next = async () => {
      for (let projectId = queue.shift(); projectId && current; projectId = queue.shift()) {
        const id = projectId;
        let overview: Overview;
        try {
          const value = await api.overview({ projectId: id, databaseEpoch });
          overview = { state: "ready", value, at: Date.now() };
        } catch (cause) {
          overview = { state: "failed", error: errorMessage(cause, "Try again.") };
        }
        if (current)
          setRead((last) =>
            last.key === key ? { key, overviews: new Map(last.overviews).set(id, overview) } : last,
          );
      }
    };
    for (let reader = 0; reader < OVERVIEW_READS; reader++) void next();
    return () => {
      current = false;
    };
  }, [key]);
  return read.key === key ? read.overviews : NO_OVERVIEWS;
}

/**
 * Apps → OpenSpec: the OpenSpec changes, specs and archive of every project, or of the one the
 * filter names, read-only (KB-ARCH-016). Each item keeps the project whose folder it is in.
 */
export function OpenSpecPage({
  api,
  snapshot,
  active,
  onOpenProject,
}: {
  api: OpenSpecApi;
  snapshot: Snapshot;
  active: boolean;
  onOpenProject(): void;
}) {
  const [filter, setFilter] = useState(ALL_PROJECTS);
  const [view, setView] = useState<OpenSpecView>("changes");
  const [item, setItem] = useState<{ projectId: string; name: string }>();
  const [newIn, setNewIn] = useState<string>();
  // Bumped by Refresh and each time the page is shown again, since files are not watched.
  const [refreshes, setRefreshes] = useState(0);
  const shown = useRef(active);
  useEffect(() => {
    if (active && !shown.current) setRefreshes((count) => count + 1);
    shown.current = active;
  }, [active]);
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const filtered = projects.find((entry) => entry.id === filter);
  // Several projects listed together; otherwise `project` is the one the page shows.
  const spanning = !filtered && projects.length > 1;
  const project = spanning ? undefined : (filtered ?? projects[0]);
  const targets = spanning ? projects : project ? [project] : [];
  const epoch = snapshot.databaseEpoch;
  const identityOf = (projectId: string) =>
    epoch === undefined ? undefined : { projectId, databaseEpoch: epoch };
  // A command action in any window bumps the plugin's revision, so every OpenSpec page re-reads.
  const revision = snapshot.pluginRevisions?.openspec ?? 0;
  const readKey =
    epoch === undefined || targets.length === 0
      ? undefined
      : `${epoch}:${revision}:${refreshes}:${targets.map((entry) => entry.id).join(",")}`;
  const overviews = useOverviews(api, targets, epoch, readKey);
  const cli = useLoaded<OpenSpecCli>(
    `cli:${refreshes}`,
    () => api.cli(),
    "Could not check for the openspec command.",
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [validation, setValidation] = useState<OpenSpecValidation | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const ready = cli.state === "ready" && cli.value.installed;
  /** Runs one command action at a time and reports its failure above the list. */
  async function act(name: string, action: () => Promise<void>, failure: string) {
    if (busy) return;
    setBusy(name);
    setActionError("");
    try {
      await action();
    } catch (cause) {
      setActionError(`${failure} ${errorMessage(cause, "Try again.")}`);
    } finally {
      setBusy(null);
    }
  }
  const validate = (projectId: string, name?: string) =>
    act(
      "validate",
      async () => {
        const identity = identityOf(projectId);
        if (!identity) return;
        setValidation(await api.validate(name ? { ...identity, name } : identity));
      },
      "Could not validate.",
    );
  const archive = (projectId: string, name: string) =>
    act(
      "archive",
      async () => {
        const identity = identityOf(projectId);
        if (!identity) return;
        const archived = await api.archive({ ...identity, name });
        if (!archived) return;
        // Earlier results describe the folder before the archive.
        setValidation(null);
        setItem(undefined);
        setRefreshes((count) => count + 1);
      },
      `Could not archive ${name}.`,
    );

  const readOverviews = targets.flatMap((entry) => {
    const overview = overviews.get(entry.id);
    return overview?.state === "ready" ? [{ project: entry, overview: overview.value }] : [];
  });
  // Projects with an openspec folder, which a new change can go in.
  const withFolder = readOverviews.filter(({ overview }) => overview.found);
  const groups = withFolder.map(({ project: entry, overview }) => ({
    project: entry,
    items: openSpecItems(overview, view).map(
      (row): ProjectOpenSpecItem => ({ ...row, projectId: entry.id }),
    ),
  }));
  const rows = groups.flatMap((group) => group.items);
  const selected =
    rows.find((row) => row.projectId === item?.projectId && row.name === item?.name) ?? rows[0];
  const details = useLoaded<Details>(
    epoch === undefined || !selected
      ? undefined
      : `${epoch}:${revision}:${refreshes}:${view}:${selected.projectId}:${selected.name}`,
    async () => {
      const identity = selected && identityOf(selected.projectId);
      if (!identity || !selected) throw new Error("Choose an item");
      return view === "specs"
        ? { kind: "spec", spec: await api.spec({ ...identity, name: selected.name }) }
        : {
            kind: "change",
            change: await api.change({
              ...identity,
              name: selected.name,
              archived: view === "archive",
            }),
          };
    },
    "Could not read it.",
  );
  // The project a new change goes in: the one shown, or the one chosen in the dialog.
  const newTarget = spanning
    ? (withFolder.find(({ project: entry }) => entry.id === newIn) ??
      withFolder.find(({ project: entry }) => entry.id === selected?.projectId) ??
      withFolder[0])
    : withFolder[0];
  async function create(request: { name: string; description?: string }) {
    const identity = newTarget && identityOf(newTarget.project.id);
    if (!identity || busy) return;
    setBusy("create");
    setCreateError("");
    try {
      const created = await api.create({ ...identity, ...request });
      setCreating(false);
      setValidation(null);
      setView("changes");
      setItem({ projectId: identity.projectId, name: created.name });
      setRefreshes((count) => count + 1);
    } catch (cause) {
      setCreateError(`Could not create ${request.name}. ${errorMessage(cause, "Try again.")}`);
    } finally {
      setBusy(null);
    }
  }
  const overview: Overview = (project && overviews.get(project.id)) ?? { state: "loading" };
  const waiting = targets.filter((entry) => !overviews.has(entry.id)).length;
  const failures = targets.flatMap((entry) => {
    const read = overviews.get(entry.id);
    return read?.state === "failed" ? [{ project: entry, error: read.error }] : [];
  });
  const found = withFolder.length > 0;
  const note =
    cli.state === "failed" ? cli.error : cliNote(cli.state === "ready" ? cli.value : undefined);
  const markdown = (text: string) => <ChatMarkdown text={text} openLink={api.openWebLink} />;

  if (projects.length === 0)
    return (
      <main className="openspec-page" aria-label="OpenSpec">
        <header className="table-controls">
          <PageTitle page="openspec" className="table-title" />
        </header>
        <section className="welcome">
          <p>Open a project to browse its OpenSpec changes and specs.</p>
          <AppButton variant="primary" onClick={onOpenProject}>
            Open Project
          </AppButton>
        </section>
      </main>
    );

  const counts =
    waiting === targets.length
      ? undefined
      : openSpecCounts(withFolder.map((entry) => entry.overview));
  const lastRead = Math.max(
    ...targets.map((entry) => {
      const read = overviews.get(entry.id);
      return read?.state === "ready" ? read.at : 0;
    }),
  );
  const controls = (
    <div className="openspec-controls">
      <ProjectFilter
        projects={projects}
        value={filtered ? filtered.id : ALL_PROJECTS}
        onChoose={setFilter}
      />
      <ContentSwitcher
        size="sm"
        className="openspec-view"
        selectedIndex={OPENSPEC_VIEWS.indexOf(view)}
        onChange={({ name }) => {
          if (OPENSPEC_VIEWS.includes(name as OpenSpecView)) setView(name as OpenSpecView);
        }}
        aria-label="OpenSpec view"
      >
        {OPENSPEC_VIEWS.map((id) => (
          <Switch
            key={id}
            name={id}
            text={counts ? `${OPENSPEC_VIEW_LABELS[id]} (${counts[id]})` : OPENSPEC_VIEW_LABELS[id]}
          />
        ))}
      </ContentSwitcher>
      <RefreshAction
        ariaLabel="Refresh OpenSpec"
        lastCheckedAt={lastRead > 0 ? lastRead : null}
        busy={waiting > 0}
        onRefresh={() => setRefreshes((count) => count + 1)}
      />
    </div>
  );
  const list = (
    <nav aria-label={OPENSPEC_VIEW_LABELS[view]} className="openspec-list">
      {rows.length === 0 ? (
        <p className="empty">
          {view === "changes"
            ? "No active changes."
            : view === "specs"
              ? "No specs yet."
              : "No archived changes."}
        </p>
      ) : (
        groups
          .filter((group) => group.items.length > 0)
          .map((group) => (
            <section
              key={group.project.id}
              className="openspec-group"
              aria-label={spanning ? projectLabel(group.project.path) : undefined}
            >
              {spanning && (
                <h3 className="openspec-group-name" title={group.project.path}>
                  {projectLabel(group.project.path)}
                </h3>
              )}
              <ul>
                {group.items.map((entry) => (
                  <li key={entry.name} className="openspec-row">
                    <button
                      type="button"
                      className="openspec-item"
                      aria-current={
                        entry.projectId === selected?.projectId && entry.name === selected.name
                          ? "true"
                          : undefined
                      }
                      onClick={() => setItem({ projectId: entry.projectId, name: entry.name })}
                    >
                      <span className="openspec-item-name">{entry.label}</span>
                      <span className="openspec-item-detail">{entry.detail}</span>
                    </button>
                    {view === "changes" && (
                      // Item actions live on their row (UX-1.3.6).
                      <DropdownMenu
                        iconOnly
                        label={
                          spanning
                            ? `More actions for ${entry.label} in ${projectLabel(group.project.path)}`
                            : `More actions for ${entry.label}`
                        }
                        active={active}
                        disabled={!ready || busy !== null}
                        groups={[
                          [
                            {
                              id: "openspec-validate-change",
                              label: "Validate",
                              reason: note ?? undefined,
                              run: () => void validate(entry.projectId, entry.name),
                            },
                          ],
                          [
                            {
                              id: "openspec-archive-change",
                              label: "Archive",
                              reason: note ?? undefined,
                              run: () => void archive(entry.projectId, entry.name),
                            },
                          ],
                        ]}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))
      )}
    </nav>
  );
  const body = (
    <>
      {readOverviews.some(({ overview: read }) => read.truncated) && (
        <p className="openspec-note">Only the first 500 entries of each list are shown.</p>
      )}
      <div className="openspec-body">
        {list}
        {selected && (
          <section className="openspec-details" aria-label={selected.label}>
            {details.state === "loading" && <p className="empty">Reading {selected.name}…</p>}
            {details.state === "failed" && <ErrorNotice message={details.error} />}
            {details.state === "ready" &&
              (details.value.kind === "spec" ? (
                <SpecDetails spec={details.value.spec} markdown={markdown} />
              ) : (
                <ChangeDetails change={details.value.change} markdown={markdown} />
              ))}
          </section>
        )}
      </div>
    </>
  );
  return (
    <main className="openspec-page" aria-label="OpenSpec">
      <header className="table-controls">
        <PageTitle
          page="openspec"
          className="table-title"
          primaryAction={{
            id: "openspec-new-change",
            label: "New change",
            disabled: !ready || busy !== null || !found,
            reason: !found
              ? spanning
                ? "No project has an openspec folder"
                : "This project has no openspec folder"
              : (note ?? undefined),
            run: () => {
              setCreateError("");
              setNewIn(undefined);
              setCreating(true);
            },
          }}
          actions={[
            {
              id: "openspec-validate",
              label: "Validate all",
              disabled: !ready || busy !== null || !found || spanning,
              reason: spanning
                ? "Choose a project to validate all of its changes and specs"
                : (note ?? undefined),
              run: () => void (project && validate(project.id)),
            },
          ]}
          actionBarItems={controls}
        />
        {projects.length === 1 && project && (
          <p className="openspec-path" title={project.path}>
            {projectLabel(project.path)}
          </p>
        )}
      </header>
      {spanning
        ? failures.map((failure) => (
            <ErrorNotice
              key={failure.project.id}
              message={`Could not read the openspec folder of ${projectLabel(failure.project.path)}. ${failure.error}`}
            />
          ))
        : overview.state === "failed" && (
            <ErrorNotice message={`Could not read the openspec folder. ${overview.error}`} />
          )}
      {found && note && <p className="openspec-note">{note}</p>}
      {actionError && <ErrorNotice message={actionError} />}
      {busy === "validate" && <p className="openspec-note">Running openspec validate…</p>}
      {busy === "archive" && <p className="openspec-note">Running openspec archive…</p>}
      {validation && <ValidationResults result={validation} onClose={() => setValidation(null)} />}
      {creating && newTarget && (
        <NewChangeDialog
          taken={newTarget.overview.changes.map((change) => change.name)}
          project={
            spanning && withFolder.length > 1
              ? {
                  projects: withFolder.map(({ project: entry }) => entry),
                  value: newTarget.project,
                  onChoose: setNewIn,
                }
              : undefined
          }
          busy={busy === "create"}
          error={createError}
          onCreate={(request) => void create(request)}
          onClose={() => setCreating(false)}
        />
      )}
      {spanning ? (
        <>
          {waiting > 0 && (
            <p className="openspec-note">
              Reading the openspec folders of {waiting} more{" "}
              {waiting === 1 ? "project" : "projects"}…
            </p>
          )}
          {waiting === 0 && !found && failures.length === 0 && (
            <section className="welcome">
              <p>
                No project has an openspec folder. Run <code>openspec init</code> in a project to
                start using OpenSpec, then Refresh.
              </p>
            </section>
          )}
          {found && body}
        </>
      ) : (
        <>
          {overview.state === "loading" && <p className="empty">Reading the openspec folder…</p>}
          {overview.state === "ready" && !overview.value.found && project && (
            <section className="welcome">
              <p>
                {projectLabel(project.path)} has no openspec folder. Run <code>openspec init</code>{" "}
                in the project to start using OpenSpec, then Refresh.
              </p>
            </section>
          )}
          {overview.state === "ready" && overview.value.found && body}
        </>
      )}
    </main>
  );
}

/** Renders a markdown string; the page passes ChatMarkdown with link confirmation. */
export type Markdown = (text: string) => ReactNode;

export function ChangeDetails({
  change,
  markdown,
}: {
  change: OpenSpecChange;
  markdown: Markdown;
}) {
  const tabs: { id: string; label: string; content: ReactNode }[] = [];
  if (change.proposal !== null)
    tabs.push({ id: "proposal", label: "Proposal", content: markdown(change.proposal) });
  if (change.design !== null)
    tabs.push({ id: "design", label: "Design", content: markdown(change.design) });
  if (change.tasks !== null)
    tabs.push({ id: "tasks", label: "Tasks", content: <TaskList list={change.tasks} /> });
  if (change.deltas.length > 0)
    tabs.push({
      id: "deltas",
      label: "Spec changes",
      content: change.deltas.map((delta) => (
        <section key={delta.capability} className="openspec-delta">
          <h3>{delta.capability}</h3>
          <DocumentView document={delta.document} markdown={markdown} level={4} />
        </section>
      )),
    });
  return (
    <>
      {/* The list beside the details already shows the name and task progress. */}
      <h2 className="cds--visually-hidden">{change.name}</h2>
      {change.skipped.length > 0 && (
        <p className="openspec-note">
          Too large to show here: {change.skipped.join(", ")}. Open them in an editor.
        </p>
      )}
      {tabs.length === 0 ? (
        <p className="empty">This change has no proposal, design, tasks or spec changes yet.</p>
      ) : (
        <Tabs>
          <TabList aria-label={`${change.name} documents`} contained>
            {tabs.map((tab) => (
              <Tab key={tab.id}>{tab.label}</Tab>
            ))}
          </TabList>
          <TabPanels>
            {tabs.map((tab) => (
              <TabPanel key={tab.id}>{tab.content}</TabPanel>
            ))}
          </TabPanels>
        </Tabs>
      )}
    </>
  );
}

export function SpecDetails({ spec, markdown }: { spec: OpenSpecSpec; markdown: Markdown }) {
  return (
    <>
      <h2 className="cds--visually-hidden">{spec.document.title || spec.name}</h2>
      <div className="openspec-document">
        <DocumentView document={spec.document} markdown={markdown} level={3} />
      </div>
    </>
  );
}

function TaskList({ list }: { list: OpenSpecTaskList }) {
  if (list.total === 0) return <p className="empty">tasks.md has no checklist items.</p>;
  return keyed(taskSections(list), (entry) => entry.section ?? "").map(
    ({ key, item: { section, tasks } }) => (
      <section key={key} className="openspec-tasks">
        {section && <h3>{section}</h3>}
        <ul>
          {keyed(tasks, (task) => task.number ?? task.text).map(({ key: id, item: task }) => (
            <li key={id} className={task.done ? "done" : undefined}>
              <span className="openspec-task-state">{task.done ? "Done" : "To do"}</span>
              {task.number && <span className="openspec-task-number">{task.number}</span>}
              <span>{task.text}</span>
            </li>
          ))}
        </ul>
      </section>
    ),
  );
}

type HeadingLevel = 3 | 4 | 5;
const headingTag = (level: HeadingLevel) => `h${level}` as const;

/**
 * A spec or one capability's spec changes. Requirements take heading `level`; spec changes are
 * grouped under an "Added requirements"-style heading at `level`, as OpenSpec's delta files are.
 */
function DocumentView({
  document,
  markdown,
  level,
}: {
  document: OpenSpecDocument;
  markdown: Markdown;
  level: 3 | 4;
}) {
  const Group = headingTag(level);
  return (
    <>
      {document.preamble && markdown(document.preamble)}
      {keyed(document.requirements, (requirement) => requirement.name).map(
        ({ key, item: requirement }) => (
          <Requirement key={key} requirement={requirement} markdown={markdown} level={level} />
        ),
      )}
      {keyed(document.deltas, (delta) => delta.operation).map(({ key, item: delta }) => (
        <section key={key} className="openspec-delta-section">
          <Group className="openspec-delta-heading">{DELTA_HEADINGS[delta.operation]}</Group>
          {delta.text && markdown(delta.text)}
          {keyed(delta.requirements, (requirement) => requirement.name).map(
            ({ key: id, item: requirement }) => (
              <Requirement
                key={id}
                requirement={requirement}
                markdown={markdown}
                level={(level + 1) as HeadingLevel}
              />
            ),
          )}
        </section>
      ))}
    </>
  );
}

function Requirement({
  requirement,
  markdown,
  level,
}: {
  requirement: OpenSpecDocument["requirements"][number];
  markdown: Markdown;
  level: HeadingLevel;
}) {
  const Name = headingTag(level);
  return (
    <article className="openspec-requirement">
      <Name className="openspec-requirement-name">{requirement.name}</Name>
      {requirement.text && markdown(requirement.text)}
      {keyed(requirement.scenarios, (scenario) => scenario.name).map(({ key, item: scenario }) => (
        <section key={key} className="openspec-scenario" aria-label={`Scenario: ${scenario.name}`}>
          <p className="openspec-scenario-name">Scenario: {scenario.name}</p>
          {markdown(scenario.body)}
        </section>
      ))}
    </article>
  );
}
