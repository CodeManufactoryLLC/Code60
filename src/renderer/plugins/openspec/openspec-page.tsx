import {
  ContentSwitcher,
  Switch,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Tag,
} from "@carbon/react";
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
import {
  Button as AppButton,
  ChatMarkdown,
  ErrorNotice,
  errorMessage,
  PageTitle,
} from "../../kit.js";
import {
  ProjectPicker,
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "../projects.js";
import { cliNote, NewChangeDialog, ValidationResults } from "./openspec-actions.js";
import type { OpenSpecApi } from "./openspec-api.js";
import {
  DELTA_LABELS,
  keyed,
  OPENSPEC_VIEW_LABELS,
  OPENSPEC_VIEWS,
  type OpenSpecView,
  openSpecItems,
  selectedItem,
  taskProgress,
  taskSections,
} from "./openspec-model.js";

type Loaded<T> =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: T };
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
      (value) => current && setLoaded({ state: "ready", value }),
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

/** Apps → OpenSpec: a project's OpenSpec changes, specs and archive, read-only (KB-ARCH-016). */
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
  const [chosen, setChosen] = useState<string>();
  const [view, setView] = useState<OpenSpecView>("changes");
  const [item, setItem] = useState<string>();
  // Bumped by Refresh and each time the page is shown again, since files are not watched.
  const [refreshes, setRefreshes] = useState(0);
  const shown = useRef(active);
  useEffect(() => {
    if (active && !shown.current) setRefreshes((count) => count + 1);
    shown.current = active;
  }, [active]);
  const projects = pluginProjects(snapshot.openProjects ?? [], snapshot.projects ?? []);
  const project = selectedPluginProject(projects, chosen);
  const identity = pluginProjectIdentity(project, snapshot.databaseEpoch);
  // A command action in any window bumps the plugin's revision, so every OpenSpec page re-reads.
  const revision = snapshot.pluginRevisions?.openspec ?? 0;
  const identityKey = identity && `${JSON.stringify(identity)}:${revision}`;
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
  const validate = (name?: string) =>
    act(
      "validate",
      async () => {
        if (!identity) return;
        setValidation(await api.validate(name ? { ...identity, name } : identity));
      },
      "Could not validate.",
    );
  const archive = (name: string) =>
    act(
      "archive",
      async () => {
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
  async function create(request: { name: string; description?: string }) {
    if (!identity || busy) return;
    setBusy("create");
    setCreateError("");
    try {
      const created = await api.create({ ...identity, ...request });
      setCreating(false);
      setValidation(null);
      setView("changes");
      setItem(created.name);
      setRefreshes((count) => count + 1);
    } catch (cause) {
      setCreateError(`Could not create ${request.name}. ${errorMessage(cause, "Try again.")}`);
    } finally {
      setBusy(null);
    }
  }
  const overview = useLoaded<OpenSpecOverview>(
    identityKey && `${identityKey}:${refreshes}`,
    () => (identity ? api.overview(identity) : Promise.reject(new Error("Choose a project"))),
    "Could not read the openspec folder.",
  );
  const items = overview.state === "ready" ? openSpecItems(overview.value, view) : [];
  const selected = selectedItem(items, item);
  const details = useLoaded<Details>(
    identityKey && selected && `${identityKey}:${refreshes}:${view}:${selected.name}`,
    async () => {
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
  const found = overview.state === "ready" && overview.value.found;
  const note =
    cli.state === "failed" ? cli.error : cliNote(cli.state === "ready" ? cli.value : undefined);
  const markdown = (text: string) => <ChatMarkdown text={text} openLink={api.openWebLink} />;

  if (!project)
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
    overview.state === "ready"
      ? {
          changes: overview.value.changes.length,
          specs: overview.value.specs.length,
          archive: overview.value.archived.length,
        }
      : undefined;
  const controls = (
    <div className="openspec-controls">
      <ProjectPicker projects={projects} project={project} onChoose={setChosen} />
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
    </div>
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
            reason: !found ? "This project has no openspec folder" : (note ?? undefined),
            run: () => {
              setCreateError("");
              setCreating(true);
            },
          }}
          actions={[
            {
              id: "openspec-refresh",
              label: "Refresh",
              disabled: overview.state === "loading",
              run: () => setRefreshes((count) => count + 1),
            },
            {
              id: "openspec-validate",
              label: "Validate all",
              disabled: !ready || busy !== null || !found,
              reason: note ?? undefined,
              run: () => void validate(),
            },
          ]}
          actionBarItems={controls}
        />
        {projects.length === 1 && (
          <p className="openspec-path" title={project.path}>
            {projectLabel(project.path)}
          </p>
        )}
      </header>
      {overview.state === "failed" && <ErrorNotice message={overview.error} />}
      {found && note && <p className="openspec-note">{note}</p>}
      {actionError && <ErrorNotice message={actionError} />}
      {busy === "validate" && <p className="openspec-note">Running openspec validate…</p>}
      {busy === "archive" && <p className="openspec-note">Running openspec archive…</p>}
      {validation && <ValidationResults result={validation} onClose={() => setValidation(null)} />}
      {creating && (
        <NewChangeDialog
          taken={
            overview.state === "ready" ? overview.value.changes.map((change) => change.name) : []
          }
          busy={busy === "create"}
          error={createError}
          onCreate={(request) => void create(request)}
          onClose={() => setCreating(false)}
        />
      )}
      {overview.state === "loading" && <p className="empty">Reading the openspec folder…</p>}
      {overview.state === "ready" && !overview.value.found && (
        <section className="welcome">
          <p>
            {projectLabel(project.path)} has no openspec folder. Run <code>openspec init</code> in
            the project to start using OpenSpec, then Refresh.
          </p>
        </section>
      )}
      {overview.state === "ready" && overview.value.found && (
        <>
          {overview.value.truncated && (
            <p className="openspec-note">Only the first 500 entries of each list are shown.</p>
          )}
          <div className="openspec-body">
            <nav aria-label={OPENSPEC_VIEW_LABELS[view]} className="openspec-list">
              {items.length === 0 ? (
                <p className="empty">
                  {view === "changes"
                    ? "No active changes."
                    : view === "specs"
                      ? "No specs yet."
                      : "No archived changes."}
                </p>
              ) : (
                <ul>
                  {items.map((entry) => (
                    <li key={entry.name}>
                      <button
                        type="button"
                        className="openspec-item"
                        aria-current={entry.name === selected?.name ? "true" : undefined}
                        onClick={() => setItem(entry.name)}
                      >
                        <span className="openspec-item-name">{entry.name}</span>
                        <span className="openspec-item-detail">{entry.detail}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </nav>
            {selected && (
              <section className="openspec-details" aria-label={selected.name}>
                {details.state === "loading" && <p className="empty">Reading {selected.name}…</p>}
                {details.state === "failed" && <ErrorNotice message={details.error} />}
                {details.state === "ready" &&
                  (details.value.kind === "spec" ? (
                    <SpecDetails spec={details.value.spec} markdown={markdown} />
                  ) : (
                    <>
                      {view === "changes" && (
                        <div className="openspec-actions">
                          <AppButton
                            type="button"
                            variant="secondary"
                            disabled={!ready || busy !== null}
                            title={note ?? undefined}
                            onClick={() => void validate(selected.name)}
                          >
                            Validate
                          </AppButton>
                          <AppButton
                            type="button"
                            variant="secondary"
                            disabled={!ready || busy !== null}
                            title={note ?? undefined}
                            onClick={() => void archive(selected.name)}
                          >
                            Archive
                          </AppButton>
                        </div>
                      )}
                      <ChangeDetails change={details.value.change} markdown={markdown} />
                    </>
                  ))}
              </section>
            )}
          </div>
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
          <DocumentView document={delta.document} markdown={markdown} />
        </section>
      )),
    });
  return (
    <>
      <h2 className="openspec-details-title">{change.name}</h2>
      {change.tasks && <p className="openspec-note">{taskProgress(change.tasks)}</p>}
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
      <h2 className="openspec-details-title">{spec.document.title || spec.name}</h2>
      <DocumentView document={spec.document} markdown={markdown} />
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

function DocumentView({ document, markdown }: { document: OpenSpecDocument; markdown: Markdown }) {
  return (
    <>
      {document.preamble && markdown(document.preamble)}
      {keyed(document.requirements, (requirement) => requirement.name).map(
        ({ key, item: requirement }) => (
          <Requirement key={key} requirement={requirement} markdown={markdown} />
        ),
      )}
      {keyed(document.deltas, (delta) => delta.operation).map(({ key, item: delta }) => (
        <section key={key} className="openspec-delta-section">
          {delta.requirements.length === 0 && (
            <Tag type={DELTA_LABELS[delta.operation].type} size="sm">
              {DELTA_LABELS[delta.operation].text}
            </Tag>
          )}
          {delta.text && markdown(delta.text)}
          {keyed(delta.requirements, (requirement) => requirement.name).map(
            ({ key: id, item: requirement }) => (
              <Requirement
                key={id}
                requirement={requirement}
                markdown={markdown}
                operation={delta.operation}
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
  operation,
}: {
  requirement: OpenSpecDocument["requirements"][number];
  markdown: Markdown;
  operation?: keyof typeof DELTA_LABELS;
}) {
  return (
    <article className="openspec-requirement">
      <h4>
        {operation && (
          <Tag type={DELTA_LABELS[operation].type} size="sm">
            {DELTA_LABELS[operation].text}
          </Tag>
        )}
        {requirement.name}
      </h4>
      {requirement.text && markdown(requirement.text)}
      {keyed(requirement.scenarios, (scenario) => scenario.name).map(({ key, item: scenario }) => (
        <section key={key} className="openspec-scenario">
          <h5>Scenario: {scenario.name}</h5>
          {markdown(scenario.body)}
        </section>
      ))}
    </article>
  );
}
