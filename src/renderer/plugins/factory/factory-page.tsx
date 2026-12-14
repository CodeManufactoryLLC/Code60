import { IconButton, Tab, TabList, TabPanel, TabPanels, Tabs, Tag, Tile } from "@carbon/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type {
  AllFactories,
  AllProjectTasks,
  FactorySettings,
  Snapshot,
} from "../../../bridge/index.js";
import { FACTORY_CHECK_MS, loadedProjects, recentProjects } from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, errorMessage, Icon } from "../../kit.js";
import { pluginProjectIdentity, pluginProjects } from "../projects.js";
import type { FactoryApi } from "./factory-api.js";
import { FactoryDetail, type FactoryDetailTab, type FactoryTasksRead } from "./factory-detail.js";
import { FactoryHelp } from "./factory-help.js";
import { factoryLine, type LineFilter } from "./factory-line.js";
import { FactoryLine, type LineRead } from "./factory-line-view.js";
import { type FactoryCard, factoryCandidates, factoryCards } from "./factory-model.js";
import type { FactoryRead } from "./factory-settings.js";
import { FactoryWizard } from "./factory-wizard.js";

/**
 * One project's Factory: its icon and name, a green check while it is on, tasks that need
 * attention, and a gear that opens its settings. Clicking the card, or its name, opens the
 * Factory's detail page.
 */
export function FactoryCardView({
  card,
  onOpen,
  onSettings,
}: {
  card: FactoryCard;
  onOpen(card: FactoryCard): void;
  onSettings(card: FactoryCard): void;
}) {
  return (
    <li>
      {/* The name is the card's keyboard stop; a click anywhere else on the card does the same. */}
      <Tile className="factory-card" onClick={() => onOpen(card)}>
        {card.enabled && (
          <Icon
            name="checkmark"
            className="factory-card-on"
            width="20"
            height="20"
            role="img"
            aria-hidden={false}
            aria-label="Factory on"
          />
        )}
        <div className="factory-card-settings">
          <IconButton
            kind="ghost"
            size="md"
            align="left"
            label={`${card.name} settings`}
            onClick={(event) => {
              event.stopPropagation();
              onSettings(card);
            }}
          >
            <Icon name="settings" />
          </IconButton>
        </div>
        <Icon name="industry" className="factory-card-icon" width="64" height="64" />
        <h2 className="factory-card-name" title={card.path}>
          <button
            type="button"
            className="factory-card-open"
            onClick={(event) => {
              event.stopPropagation();
              onOpen(card);
            }}
          >
            {card.name}
          </button>
        </h2>
        {card.attention > 0 && (
          <div className="factory-card-state">
            <Tag type="red" size="sm">
              {card.attention} Needs attention
            </Tag>
          </div>
        )}
      </Tile>
    </li>
  );
}

type Overview =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: AllFactories };

type Dialog = { kind: "new"; error?: string };

/** The Factory whose detail page is open, on which tab, and why its last save failed. */
interface Detail {
  cardId: string;
  tab: FactoryDetailTab;
  error?: string;
}

type TasksOverview =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: AllProjectTasks };

/**
 * The page's tabs: the line of every project's specs, the workflow templates and schedules that
 * feed it, and the Factories themselves.
 */
const FACTORY_VIEWS = ["line", "templates", "schedules", "factories"] as const;
export type FactoryView = (typeof FACTORY_VIEWS)[number];
const FACTORY_VIEW_LABELS: Record<FactoryView, string> = {
  line: "Line",
  templates: "Templates",
  schedules: "Schedules",
  factories: "Factories",
};

/**
 * Factory: the line, every project's specs grouped by stage, then Factories, a card for every
 * project's Factory, New Factory to set one up for another project, and Help last. A card opens
 * that Factory's detail page; its gear opens the page's Settings tab.
 */
export function FactoryPage({
  api,
  snapshot,
  onOpenProject,
  onOpenSpec,
  onOpenWorkflow,
  active = true,
  view,
  onView,
  templates,
  schedules,
  connect,
}: {
  api: FactoryApi;
  /** The app snapshot, with the project this window shows. */
  snapshot: Snapshot & { projectId: string | null };
  onOpenProject(): void;
  /** Opens a spec of the project on the Specs page; absent while the Specs plugin is off. */
  onOpenSpec?: ((projectId: string, specId: string) => void) | undefined;
  /** Opens a workflow run on the Workflows page. */
  onOpenWorkflow?: ((workflowId: string) => void) | undefined;
  /** Whether the page is in front. Leaving it closes an open Factory. */
  active?: boolean;
  /** Templates or Schedules when another page asked for one; otherwise the page's own tab. */
  view?: FactoryView | undefined;
  /** Called with each tab chosen, so the app can follow Templates and Schedules. */
  onView(view: FactoryView): void;
  /** The Workflows page, shown as the Templates tab. */
  templates: ReactNode;
  /** The Scheduled Jobs page, shown as the Schedules tab. */
  schedules: ReactNode;
  /** Shown in Line and Factories while no database is connected; they need one. */
  connect?: ReactNode;
}) {
  // Line or Factories, the tab shown when no other page asked for Templates or Schedules.
  const [home, setHome] = useState<FactoryView>("line");
  const shown = view ?? home;
  const [overview, setOverview] = useState<Overview>({ state: "loading" });
  const [lineFilter, setLineFilter] = useState<LineFilter>("all");
  const [allTasks, setAllTasks] = useState<TasksOverview>({ state: "loading" });
  const [dialog, setDialog] = useState<Dialog>();
  const [detail, setDetail] = useState<Detail>();
  const [factoryRead, setFactoryRead] = useState<FactoryRead>({ state: "loading" });
  const [tasksRead, setTasksRead] = useState<FactoryTasksRead>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  // Set while a spec's workflow is checked before it opens, so its buttons wait.
  const [opening, setOpening] = useState(false);
  // Why the last Open Workflow did not open, shown on the Specs tab.
  const [workflowError, setWorkflowError] = useState<string>();
  // A change on this page raises it, so the cards read every Factory again.
  const [changes, setChanges] = useState(0);
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const epoch = snapshot.databaseEpoch;
  // A spec approval in any window changes what the Factory holds, so every page reads again.
  const revision = snapshot.pluginRevisions?.factory ?? 0;
  const tasksRevision = snapshot.pluginRevisions?.tasks ?? 0;
  const listKey =
    epoch === undefined ? undefined : `${epoch}:${revision}:${tasksRevision}:${changes}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: listKey names every input of the read.
  useEffect(() => {
    if (epoch === undefined) return;
    let live = true;
    api.listAll({ databaseEpoch: epoch }).then(
      (value) => live && setOverview({ state: "ready", value }),
      (cause: unknown) =>
        live &&
        setOverview({
          state: "failed",
          error: `Could not read every project's Factory. ${errorMessage(cause, "Try again.")}`,
        }),
    );
    api.allTasks({ databaseEpoch: epoch }).then(
      (value) => live && setAllTasks({ state: "ready", value }),
      (cause: unknown) =>
        live &&
        setAllTasks({
          state: "failed",
          error: `Could not read every project's specs. ${errorMessage(cause, "Try again.")}`,
        }),
    );
    return () => {
      live = false;
    };
  }, [listKey]);
  const all = overview.state === "ready" ? overview.value : undefined;
  const line: LineRead =
    allTasks.state === "ready"
      ? { state: "ready", groups: factoryLine(allTasks.value, projects, lineFilter) }
      : allTasks;
  const cards = factoryCards(projects, all);
  const identity = (id: string) =>
    pluginProjectIdentity(
      projects.find((project) => project.id === id),
      epoch,
    );
  const fail = (prefix: string, cause: unknown) => `${prefix} ${errorMessage(cause, "Try again.")}`;
  const done = () => {
    setDialog(undefined);
    setChanges((count) => count + 1);
  };
  const open = (card: FactoryCard, tab: FactoryDetailTab = "specs") =>
    setDetail({ cardId: card.id, tab });
  const openCard = detail && cards.find((card) => card.id === detail.cardId);
  // Counts each Factory shown, so a check that ends after it closed or changed does nothing.
  const visit = useRef(0);
  // Whether a check is running, so a second click before the buttons disable does nothing.
  const checking = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another Factory, or none, starts clear.
  useEffect(() => {
    visit.current += 1;
    checking.current = false;
    setOpening(false);
    setWorkflowError(undefined);
  }, [detail?.cardId]);
  const detailTarget = openCard ? identity(openCard.id) : undefined;
  // Raised to read the open Factory again when it had not checked its queues yet, so the
  // countdown to its next pull can start.
  const [recheck, setRecheck] = useState(0);
  // The open Factory and its tasks, read again whenever the Factory or a task changes.
  const detailKey = detailTarget && `${detailTarget.projectId}:${listKey}:${recheck}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: detailKey names every input of the read.
  useEffect(() => {
    if (!detailTarget) return;
    let live = true;
    setFactoryRead((current) => (current.state === "ready" ? current : { state: "loading" }));
    setTasksRead((current) => (current.state === "ready" ? current : { state: "loading" }));
    api.get(detailTarget).then(
      (factory) => live && setFactoryRead({ state: "ready", factory }),
      (cause: unknown) =>
        live &&
        setFactoryRead({ state: "failed", error: fail("Could not read the Factory.", cause) }),
    );
    api.tasks(detailTarget).then(
      (board) => live && setTasksRead({ state: "ready", tasks: board.tasks }),
      (cause: unknown) =>
        live &&
        setTasksRead({
          state: "failed",
          error: fail("Could not read the project's tasks.", cause),
        }),
    );
    return () => {
      live = false;
    };
  }, [detailKey]);
  // A Factory that is on but has not checked its queues since Code60 started has one within a
  // check's time: read it again then.
  const unchecked =
    factoryRead.state === "ready" && factoryRead.factory.enabled && !factoryRead.factory.checkedAt;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each read again waits for one more check.
  useEffect(() => {
    if (!unchecked) return;
    const timer = setTimeout(() => setRecheck((count) => count + 1), FACTORY_CHECK_MS);
    return () => clearTimeout(timer);
  }, [unchecked, recheck]);
  // Leaving the page closes the Factory, so the page opens on the cards again.
  useEffect(() => {
    if (active) return;
    setDetail(undefined);
    setFactoryRead({ state: "loading" });
    setTasksRead({ state: "loading" });
  }, [active]);
  const save = (settings: FactorySettings, enabled: boolean) => {
    if (!detailTarget || factoryRead.state !== "ready") return;
    const target = detailTarget;
    const read = factoryRead.factory;
    const failed = (error: string) =>
      setDetail((current) => (current ? { ...current, error } : current));
    setDetail((current) => (current ? { cardId: current.cardId, tab: current.tab } : current));
    setBusy(true);
    return api
      .saveSettings({ ...target, settings, revision: read.revision })
      .then(
        async (saved) => {
          // The settings stay in the database even if the switch fails, so a retry starts from them.
          setFactoryRead({ state: "ready", factory: saved });
          if (saved.enabled !== enabled)
            try {
              setFactoryRead({
                state: "ready",
                factory: await api.setEnabled({ ...target, enabled, revision: saved.revision }),
              });
            } catch (cause) {
              failed(fail(`Could not turn the Factory ${enabled ? "on" : "off"}.`, cause));
            }
          setChanges((count) => count + 1);
        },
        (cause: unknown) => failed(fail("Could not save the settings.", cause)),
      )
      .finally(() => setBusy(false));
  };
  /** Opens a spec's workflow once it is known to exist; nothing here writes. */
  const openWorkflow = async (workflowId: string) => {
    if (!onOpenWorkflow || checking.current) return;
    const mine = visit.current;
    checking.current = true;
    setWorkflowError(undefined);
    setOpening(true);
    try {
      const record = await api.readWorkflow(workflowId);
      if (visit.current !== mine) return;
      if (record) onOpenWorkflow(workflowId);
      else
        setWorkflowError(
          "Could not find this spec's workflow. It may have been removed after its build finished.",
        );
    } catch (cause) {
      if (visit.current === mine)
        setWorkflowError(`Could not open the workflow. ${errorMessage(cause, "Try again.")}`);
    } finally {
      // A check from an earlier visit leaves the buttons to the visit that cleared it.
      if (visit.current === mine) {
        checking.current = false;
        setOpening(false);
      }
    }
  };
  const create = (projectId: string, settings: FactorySettings) => {
    const target = identity(projectId);
    if (!target) return;
    setBusy(true);
    return api
      .get(target)
      .then((factory) => api.saveSettings({ ...target, settings, revision: factory.revision }))
      .then((saved) => api.setEnabled({ ...target, enabled: true, revision: saved.revision }))
      .then(done, (cause: unknown) =>
        setDialog((current) =>
          current?.kind === "new"
            ? { ...current, error: fail("Could not create the Factory.", cause) }
            : current,
        ),
      )
      .finally(() => setBusy(false));
  };
  if (openCard)
    return (
      <FactoryDetail
        card={openCard}
        open={loadedProjects(snapshot).some((project) => project.knownId === openCard.id)}
        factory={factoryRead}
        tasks={tasksRead}
        tab={detail?.tab ?? "specs"}
        busy={busy}
        error={detail?.error}
        onTab={(tab) => {
          setWorkflowError(undefined);
          setDetail((current) => (current ? { ...current, tab } : current));
        }}
        onSave={save}
        onOpenSpec={onOpenSpec && ((specId) => onOpenSpec(openCard.id, specId))}
        onOpenWorkflow={onOpenWorkflow && ((workflowId) => void openWorkflow(workflowId))}
        opening={opening}
        workflowError={workflowError}
      />
    );
  const welcome = (
    <section className="welcome">
      <p>Open a project to set up its Factory.</p>
      <AppButton variant="primary" onClick={onOpenProject}>
        Open Project
      </AppButton>
    </section>
  );
  // Line and Factories need a database and a project; Templates and Schedules need neither.
  const needs = connect ?? (projects.length === 0 ? welcome : undefined);
  const panels: Record<FactoryView, ReactNode> = {
    line: needs ?? (
      <FactoryLine
        read={line}
        filter={lineFilter}
        onFilter={setLineFilter}
        onOpenSpec={(projectId, specId) => onOpenSpec?.(projectId, specId)}
      />
    ),
    templates,
    schedules,
    factories: needs ?? (
      <>
        <div className="factory-toolbar">
          <AppButton
            variant="primary"
            disabled={overview.state !== "ready"}
            onClick={() => setDialog({ kind: "new" })}
          >
            New Factory
          </AppButton>
        </div>
        {overview.state === "failed" && <ErrorNotice message={overview.error} />}
        {overview.state === "loading" && <p className="empty">Reading every project's Factory…</p>}
        {overview.state === "ready" && cards.length === 0 && (
          <p className="empty">No Factories yet.</p>
        )}
        {cards.length > 0 && (
          <ul className="factory-grid" aria-label="Factories">
            {cards.map((card) => (
              <FactoryCardView
                key={card.id}
                card={card}
                onOpen={open}
                onSettings={(target) => open(target, "settings")}
              />
            ))}
          </ul>
        )}
        <FactoryHelp />
      </>
    ),
  };
  return (
    <main className="specs-page specs-page--scroll factory-page" aria-label="Factory">
      <div className="specs-main">
        <Tabs
          selectedIndex={FACTORY_VIEWS.indexOf(shown)}
          onChange={({ selectedIndex }) => {
            const next = FACTORY_VIEWS[selectedIndex] ?? "line";
            if (next === "line" || next === "factories") setHome(next);
            onView(next);
          }}
        >
          <TabList aria-label="Factory views">
            {FACTORY_VIEWS.map((id) => (
              <Tab key={id}>{FACTORY_VIEW_LABELS[id]}</Tab>
            ))}
          </TabList>
          <TabPanels>
            {FACTORY_VIEWS.map((id) => (
              <TabPanel key={id} className={`factory-view factory-view--${id}`}>
                {panels[id]}
              </TabPanel>
            ))}
          </TabPanels>
        </Tabs>
      </div>
      {dialog?.kind === "new" && (
        <FactoryWizard
          candidates={factoryCandidates(projects, all)}
          busy={busy}
          error={dialog.error}
          onCreate={create}
          onOpenProject={onOpenProject}
          onClose={() => setDialog(undefined)}
        />
      )}
    </main>
  );
}
