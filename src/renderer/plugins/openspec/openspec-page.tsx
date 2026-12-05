import { ContentSwitcher, Switch, Tab, TabList, TabPanel, TabPanels, Tabs } from "@carbon/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type {
  OpenSpecChange,
  OpenSpecDocument,
  OpenSpecOverview,
  OpenSpecSpec,
  OpenSpecTaskList,
  Snapshot,
} from "../../../bridge/index.js";
import {
  Button as AppButton,
  ChatMarkdown,
  ErrorNotice,
  errorMessage,
  PageTitle,
  RefreshAction,
} from "../../kit.js";
import {
  ProjectPicker,
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "../projects.js";
import type { OpenSpecApi } from "./openspec-api.js";
import {
  DELTA_HEADINGS,
  keyed,
  OPENSPEC_VIEW_LABELS,
  OPENSPEC_VIEWS,
  type OpenSpecView,
  openSpecItems,
  selectedItem,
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
  const identityKey = identity && JSON.stringify(identity);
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
      <RefreshAction
        ariaLabel="Refresh OpenSpec"
        lastCheckedAt={overview.state === "ready" ? overview.at : null}
        busy={overview.state === "loading"}
        onRefresh={() => setRefreshes((count) => count + 1)}
      />
    </div>
  );
  return (
    <main className="openspec-page" aria-label="OpenSpec">
      <header className="table-controls">
        <PageTitle page="openspec" className="table-title" actionBarItems={controls} />
        {projects.length === 1 && (
          <p className="openspec-path" title={project.path}>
            {projectLabel(project.path)}
          </p>
        )}
      </header>
      {overview.state === "failed" && <ErrorNotice message={overview.error} />}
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
                        <span className="openspec-item-name">{entry.label}</span>
                        <span className="openspec-item-detail">{entry.detail}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </nav>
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
