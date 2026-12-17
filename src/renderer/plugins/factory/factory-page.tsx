import { type ReactNode, useEffect, useState } from "react";
import type {
  AllProjectTasks,
  Factory,
  FactoryLine,
  FactoryLineGate,
  FactoryLineStage,
  ProjectSpecSummary,
  Snapshot,
} from "../../../bridge/index.js";
import { loadedProjects, recentProjects } from "../../../bridge/index.js";
import { Button as AppButton, errorMessage } from "../../kit.js";
import { pluginProjects } from "../projects.js";
import type { ProjectTasksApi } from "../tasks/project-tasks-session.js";
import type { TaskSpecs } from "../tasks/spec-actions.js";
import type { FactoryApi } from "./factory-api.js";
import { BackpressureDialog } from "./factory-gate-dialog.js";
import type { LineRow } from "./factory-line.js";
import { FACTORY_READ_STATUSES, factoryLine, withProviders } from "./factory-line.js";
import { backpressureWarning, lineAtLimit } from "./factory-line-gates.js";
import { linePulls } from "./factory-line-pull.js";
import { PullNow, QueuedTimer } from "./factory-line-pull-view.js";
import { type LineRuns, lineHasRuns, useLineRuns, withRuns } from "./factory-line-runs.js";
import type { LineRead } from "./factory-line-view.js";
import { FactoryLineWork } from "./factory-line-work.js";
import { FactoryStream, type FactoryWorkflowView } from "./factory-stream.js";
import { FactoryTokens, useLineTokens } from "./factory-tokens-view.js";

type TasksOverview =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: AllProjectTasks };

/**
 * Factory: the line, every stage with every project's specs, each spec's Actions, and New spec in
 * the page's header. Each project's Factory opens from its project on the Projects page.
 */
export function FactoryPage({
  api,
  tasks,
  specs = {},
  snapshot,
  onOpenProject,
  connect,
  runs,
  workflow,
}: {
  api: FactoryApi;
  /** The Projects plugin, which the line's Actions and New spec change. */
  tasks: ProjectTasksApi;
  /** What a spec's Actions ask of Specs and the Factory; a test may leave a member out. */
  specs?: TaskSpecs;
  /** The app snapshot. */
  snapshot: Snapshot;
  onOpenProject(): void;
  /** Shown in Line while no database is connected; it needs one. */
  connect?: ReactNode;
  /** The workflows building and running the line's specs, whose progress the cards show. */
  runs?: LineRuns | undefined;
  /** The full view of a workflow, which a spec's Watch opens in a dialog; absent, no Watch. */
  workflow?: FactoryWorkflowView | undefined;
}) {
  const [allTasks, setAllTasks] = useState<TasksOverview>({ state: "loading" });
  const [watched, setWatched] = useState<LineRow>();
  const [counted, setCounted] = useState<LineRow>();
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const epoch = snapshot.databaseEpoch;
  // A spec change in any window changes the line, so it reads again.
  const revision = snapshot.pluginRevisions?.factory ?? 0;
  const tasksRevision = snapshot.pluginRevisions?.tasks ?? 0;
  const listKey = epoch === undefined ? undefined : `${epoch}:${revision}:${tasksRevision}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: listKey names every input of the read.
  useEffect(() => {
    if (epoch === undefined) return;
    let live = true;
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
  // Every spec's steps, which place a draft on the stage of its next step. A failed read leaves
  // drafts on Intent rather than hiding the line.
  const specsRevision = snapshot.pluginRevisions?.specs ?? 0;
  const summariesKey = epoch === undefined ? undefined : `${epoch}:${specsRevision}:${listKey}`;
  const readSummaries = specs.summaries;
  const [summaries, setSummaries] = useState<ReadonlyMap<string, ProjectSpecSummary>>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: summariesKey names every input of the read.
  useEffect(() => {
    if (epoch === undefined || !readSummaries) return setSummaries(new Map());
    let live = true;
    readSummaries({ databaseEpoch: epoch }).then(
      (read) => live && setSummaries(new Map(read.specs.map((spec) => [spec.id, spec]))),
      () => live && setSummaries((shown) => shown ?? new Map()),
    );
    return () => {
      live = false;
    };
  }, [summariesKey]);
  // The Factories of the projects with specs from Queued on: where a spec that needs attention
  // stopped, each spec's provider, Queued's timer and Pull now.
  const factoryProjects = [
    ...new Set(
      allTasks.state === "ready"
        ? allTasks.value.boards
            .filter((board) => board.tasks.some((task) => FACTORY_READ_STATUSES.has(task.status)))
            .map((board) => board.projectId)
        : [],
    ),
  ].sort();
  const factoriesKey = `${listKey}:${factoryProjects.join(",")}`;
  const [factories, setFactories] = useState<ReadonlyMap<string, Factory>>(new Map());
  // biome-ignore lint/correctness/useExhaustiveDependencies: factoriesKey names every input of the read.
  useEffect(() => {
    if (epoch === undefined || factoryProjects.length === 0) return setFactories(new Map());
    let live = true;
    void Promise.all(
      factoryProjects.map((projectId) =>
        api.get({ databaseEpoch: epoch, projectId }).then(
          (factory) => [projectId, factory] as const,
          () => undefined,
        ),
      ),
    ).then((read) => live && setFactories(new Map(read.filter((entry) => entry !== undefined))));
    return () => {
      live = false;
    };
  }, [factoriesKey]);
  // The line's gates, read again with the line; a failed read shows the line without them.
  const [gates, setGates] = useState<FactoryLine>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: listKey names every input of the read.
  useEffect(() => {
    if (epoch === undefined) return;
    let live = true;
    api.line({ databaseEpoch: epoch }).then(
      (read) => live && setGates(read),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [listKey]);
  const saveGate = async (stage: FactoryLineStage, gate: FactoryLineGate) => {
    if (epoch === undefined || !gates) throw new Error("Connect to a database.");
    const saved = await api.saveLine({
      databaseEpoch: epoch,
      settings: { ...gates.settings, [stage]: gate },
      revision: gates.revision,
    });
    setGates(saved);
  };
  const groups =
    allTasks.state === "ready" && summaries
      ? factoryLine(allTasks.value, projects, { specs: summaries, factories, gates })
      : undefined;
  // Each spec's running total of tokens, shown once first read.
  const spent = useLineTokens(api, epoch, listKey);
  // Building and running specs show their workflow's progress, read while the Line is shown.
  const running = useLineRuns(runs, lineHasRuns(groups), epoch);
  const line: LineRead = groups
    ? { state: "ready", groups: withProviders(withRuns(groups, running), factories) }
    : allTasks.state === "failed"
      ? allTasks
      : { state: "loading" };
  const pullNow = async (projectId: string) => {
    if (epoch === undefined) throw new Error("Connect to a database.");
    const factory = await api.pullNow({ databaseEpoch: epoch, projectId });
    // The countdown moves to the next check at once.
    setFactories((shown) => new Map(shown).set(projectId, factory));
  };
  const pulls = groups ? linePulls(groups, factories, projects, gates) : [];
  // Pull now past Building's backpressure limit asks first.
  const [pullWarning, setPullWarning] = useState<{
    message: string;
    run(): void;
    cancel(): void;
  }>();
  const buildingGate = gates?.settings["factory-building"];
  const building = groups?.find((group) => group.stage === "factory-building")?.rows.length ?? 0;
  const guardedPull = (projectId: string) =>
    lineAtLimit(buildingGate, building) && buildingGate
      ? new Promise<void>((resolve, reject) =>
          setPullWarning({
            message: backpressureWarning("factory-building", building, buildingGate.limit),
            run: () => void pullNow(projectId).then(resolve, reject),
            // Cancelled, nothing is pulled and Pull now is free again.
            cancel: resolve,
          }),
        )
      : pullNow(projectId);
  const asides = {
    "factory-queued": <QueuedTimer pulls={pulls} />,
    "factory-building": <PullNow pulls={pulls} onPull={guardedPull} />,
  };
  const welcome = (
    <section className="welcome">
      <p>Open a project to set up its Factory.</p>
      <AppButton variant="primary" onClick={onOpenProject}>
        Open Project
      </AppButton>
    </section>
  );
  // The line needs a database and a project.
  const needs = connect ?? (projects.length === 0 ? welcome : undefined);
  return (
    <main className="specs-page specs-page--scroll factory-page" aria-label="Factory">
      <div className="specs-main">
        {needs ? (
          needs
        ) : (
          <FactoryLineWork
            api={tasks}
            specs={specs}
            projects={projects}
            databaseEpoch={epoch}
            all={allTasks.state === "ready" ? allTasks.value : undefined}
            read={line}
            asides={asides}
            onWatch={workflow && epoch !== undefined ? setWatched : undefined}
            onPull={pullNow}
            tokens={spent && { spent, onOpen: setCounted }}
            gates={gates}
            onSaveGate={epoch === undefined ? undefined : saveGate}
            onAdvance={api.advance}
          />
        )}
        {watched && workflow && epoch !== undefined && (
          <FactoryStream
            api={api}
            databaseEpoch={epoch}
            row={watched}
            workflow={workflow}
            onClose={() => setWatched(undefined)}
          />
        )}
        {pullWarning && (
          <BackpressureDialog
            stage="factory-building"
            message={pullWarning.message}
            onPull={() => {
              setPullWarning(undefined);
              pullWarning.run();
            }}
            onClose={() => {
              setPullWarning(undefined);
              pullWarning.cancel();
            }}
          />
        )}
        {counted && epoch !== undefined && (
          <FactoryTokens
            api={api}
            databaseEpoch={epoch}
            row={counted}
            onClose={() => setCounted(undefined)}
          />
        )}
      </div>
    </main>
  );
}
