<<<<<<< HEAD
import { type ReactNode, useEffect, useRef, useState } from "react";
||||||| eafb7e21
import { type ReactNode, useEffect, useState } from "react";
=======
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
>>>>>>> 5be18c6e8cacf0c80a122d5f9244144b1a9a6e2b
import type {
  AllProjectTasks,
  FactoryLine,
  FactoryLineGate,
  FactoryLineStage,
  Snapshot,
} from "../../../bridge/index.js";
import { loadedProjects, recentProjects } from "../../../bridge/index.js";
import { Button as AppButton, errorMessage, type OpenWebLink } from "../../kit.js";
import { pluginProjects } from "../projects.js";
import type { ProjectTasksApi } from "../tasks/project-tasks-session.js";
import type { TaskSpecs } from "../tasks/spec-actions.js";
import type { FactoryApi } from "./factory-api.js";
import { useFactoryAppearance } from "./factory-appearance.js";
import { BackpressureDialog } from "./factory-gate-dialog.js";
import { useFactoryGlass } from "./factory-glass.js";
import type { LineRow } from "./factory-line.js";
import { factoryLine, withProgress, withProviders } from "./factory-line.js";
import { LineAnswerContext } from "./factory-line-answer.js";
import { useLineFactories, useLineSpecSteps } from "./factory-line-factories.js";
import { backpressureWarning, lineAtLimit } from "./factory-line-gates.js";
import { linePulls } from "./factory-line-pull.js";
import { PullNow, QueuedTimer } from "./factory-line-pull-view.js";
import { type LineRuns, lineHasRuns, useLineRuns, withRuns } from "./factory-line-runs.js";
import type { LineRead } from "./factory-line-view.js";
import { FactoryLineWork } from "./factory-line-work.js";
import { FactoryStream, type FactoryWorkflowView } from "./factory-stream.js";
import { FactoryTokens, useLineTokens } from "./factory-tokens-view.js";
import { useFactoryWallpaper } from "./factory-wallpaper.js";

/** A spec whose row on the line the page brings into view, each time `at` changes. */
export type FactoryFocus = { specId: string; at: number };

/**
 * Brings the spec's row on the line into view and focuses its title, once the line shows it.
 * Answers whether the row was there.
 */
export function focusLineRow(root: ParentNode, specId: string): boolean {
  const row = Array.from(root.querySelectorAll<HTMLElement>("[data-spec-id]")).find(
    (element) => element.dataset.specId === specId,
  );
  if (!row) return false;
  row.scrollIntoView({ block: "center" });
  row.querySelector<HTMLElement>(".factory-line-open")?.focus();
  return true;
}

/**
 * What the page does for a focus request: close the stream dialog only the first time it sees
 * the request, and look for the row until it was found, so a row the line does not show never
 * keeps closing the dialog a person opens later.
 */
export function lineFocusStep(
  focus: FactoryFocus | undefined,
  handled: { closed?: FactoryFocus | undefined; found?: FactoryFocus | undefined },
): { close: boolean; look: boolean } {
  if (!focus || handled.found === focus) return { close: false, look: false };
  return { close: handled.closed !== focus, look: true };
}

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
  openLink,
  tasks,
  specs = {},
  snapshot,
  onOpenProject,
  connect,
  runs,
  workflow,
  focus,
}: {
  api: FactoryApi;
  /** The app client's web-link opener: a card's pull request opens on GitHub through it. */
  openLink: OpenWebLink;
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
  /** The spec whose row the page shows and focuses, as a workflow's link asks; `at` repeats it. */
  focus?: FactoryFocus | undefined;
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
  const { summaries, steps } = useLineSpecSteps(specs.summaries, epoch, summariesKey);
  // The Factories of the projects with specs from Queued on: where a spec that needs attention
  // stopped, each spec's provider, Queued's timer, Pull now and each spec's progress.
  const { factories, show: showFactory } = useLineFactories(
    api,
    allTasks.state === "ready" ? allTasks.value : undefined,
    epoch,
    listKey,
  );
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
      ? factoryLine(allTasks.value, projects, {
          specs: summaries,
          factories,
          gates,
          asked: gates?.asked,
        })
      : undefined;
  // Each spec's running total of tokens, shown once first read.
  const spent = useLineTokens(api, epoch, listKey);
  // Building and running specs show their workflow's progress, read while the Line is shown.
  // A build's stop question is answered on its card, so the line also reads the workflows then.
  const asking = [...factories.values()].some((factory) =>
    factory.items.some((item) => item.asked),
  );
  const running = useLineRuns(runs, lineHasRuns(groups) || asking, epoch);
  const answering = runs?.answer ? { answer: runs.answer.bind(runs), runs: running } : undefined;
  const line: LineRead = groups
    ? {
        state: "ready",
        groups: withProgress(withProviders(withRuns(groups, running), factories), factories, steps),
      }
    : allTasks.state === "failed"
      ? allTasks
      : { state: "loading" };
  // A workflow's link opens the spec's row: the stream dialog closes and the row is shown.
  const handled = useRef<{ closed?: FactoryFocus; found?: FactoryFocus }>({});
  useEffect(() => {
    const step = lineFocusStep(focus, handled.current);
    if (!focus || !step.look) return;
    if (step.close) {
      handled.current.closed = focus;
      setWatched(undefined);
    }
    if (line.state === "ready" && focusLineRow(document, focus.specId))
      handled.current.found = focus;
  }, [focus, line]);
  const pullNow = async (projectId: string) => {
    if (epoch === undefined) throw new Error("Connect to a database.");
    const factory = await api.pullNow({ databaseEpoch: epoch, projectId });
    // The countdown moves to the next check at once.
    showFactory(projectId, factory);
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
  // The person's wallpaper, chosen in Settings → Appearance, in place of the page's grid.
  const wallpaper = useFactoryWallpaper();
  // How far the wallpaper fades into the theme's background, and how much the glass blurs.
  const { transparency, blur } = useFactoryAppearance();
  const look = {
    "--factory-wallpaper-transparency": `${transparency}%`,
    "--factory-glass-blur": `${blur}px`,
    ...(wallpaper ? { "--factory-wallpaper": `url("${wallpaper}")` } : {}),
  } as CSSProperties;
  // Stage headers and spec cards are liquid glass: each bends what lies behind its edge.
  const page = useRef<HTMLElement>(null);
  useFactoryGlass(page);
  return (
    <main
      ref={page}
      className="specs-page specs-page--scroll factory-page"
      aria-label="Factory"
      data-wallpaper={wallpaper ? "" : undefined}
      style={look}
    >
      <div className="specs-main">
        {needs ? (
          needs
        ) : (
<<<<<<< HEAD
          <LineAnswerContext.Provider value={answering}>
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
              pulls={pulls}
            />
          </LineAnswerContext.Provider>
||||||| eafb7e21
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
            pulls={pulls}
          />
=======
          <FactoryLineWork
            api={tasks}
            openLink={openLink}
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
            pulls={pulls}
          />
>>>>>>> 5be18c6e8cacf0c80a122d5f9244144b1a9a6e2b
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
