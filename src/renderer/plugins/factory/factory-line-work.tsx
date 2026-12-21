import { useEffect, useMemo, useReducer, useState } from "react";
import type {
  AllProjectTasks,
  Factory,
  FactoryLineGate,
  FactoryLineStage,
  PluginProjectRequest,
} from "../../../bridge/index.js";
import { AnchoredMenu, ErrorNotice, type OpenWebLink, type Rectangle } from "../../kit.js";
import type { PluginProject } from "../projects.js";
import type { SpecsApi } from "../specs/specs-api.js";
import type { SpecWorkflowView } from "../specs/specs-page.js";
import { queuedTasks } from "../tasks/project-tasks-model.js";
import { type ProjectTasksApi, ProjectTasksSession } from "../tasks/project-tasks-session.js";
import type { QueueBuild } from "../tasks/queue-dialog.js";
import { type TaskSpecs, useSpecActions } from "../tasks/spec-actions.js";
import { BackpressureDialog } from "./factory-gate-dialog.js";
import type { LineRow } from "./factory-line.js";
import {
  backpressureWarning,
  type LineGates,
  lineAtLimit,
  playTarget,
} from "./factory-line-gates.js";
import type { LinePull } from "./factory-line-pull.js";
import {
  FactoryLine,
  type LineAsides,
  type LinePlay,
  type LineRead,
  type LineTokens,
} from "./factory-line-view.js";
import {
  type FactorySpecSelection,
  type FactorySpecTools,
  useFactorySpecDialog,
} from "./factory-spec-dialog.js";

/**
 * The line with what the Projects list can do to a spec: each row's Actions change the spec in
 * its own project, and New spec asks for the project, the first known one until another is
 * chosen. A new spec opens on the Specs page. Play on a spec's card takes its next step: approving,
 * queueing, pulling and continuing happen here; writing a step opens the spec, where its assistant
 * writes it.
 */
export function FactoryLineWork({
  api,
  openLink,
  specs,
  specApi,
  specSelection,
  specTools,
  specsRevision,
  factories,
  workflow,
  projects,
  databaseEpoch,
  all,
  read,
  asides,
  onPull,
  tokens,
  gates,
  onSaveGate,
  onAdvance,
  pulls,
}: {
  /** Each project's queue and next pull, for the progress strips. */
  pulls?: readonly LinePull[] | undefined;
  /** The line's gates: play past a stage's backpressure limit asks first. */
  gates?: LineGates | undefined;
  onSaveGate?: ((stage: FactoryLineStage, gate: FactoryLineGate) => Promise<unknown>) | undefined;
  /** Lets a spec a gate holds go on: the push, the merge or Done. */
  onAdvance?:
    | ((request: PluginProjectRequest & { taskId: string; revision: number }) => Promise<unknown>)
    | undefined;
  /** Pull now for one project's Factory, for play on its first queued spec. */
  onPull?: ((projectId: string) => Promise<unknown>) | undefined;
  api: ProjectTasksApi;
  /** Opens a spec's pull request on GitHub, once main confirms the address. */
  openLink: OpenWebLink;
  specs: TaskSpecs;
  specSelection: FactorySpecSelection;
  specTools?: FactorySpecTools | undefined;
  specApi?: SpecsApi | undefined;
  specsRevision?: number | undefined;
  factories?: ReadonlyMap<string, Factory> | undefined;
  workflow?: SpecWorkflowView | undefined;
  projects: readonly PluginProject[];
  databaseEpoch: number | undefined;
  /** Every project's specs as last read; an action starts from its project's board. */
  all: AllProjectTasks | undefined;
  read: LineRead;
  /** What each stage shows at its card's upper right. */
  asides?: LineAsides | undefined;
  /** Each spec's tokens, and what opens their breakdown. */
  tokens?: LineTokens | undefined;
}) {
  const [, render] = useReducer((count: number) => count + 1, 0);
  const session = useMemo(() => new ProjectTasksSession(api, render), [api]);
  useEffect(() => () => session.dispose(), [session]);
  const [menu, setMenu] = useState<{ row: LineRow; bounds: Rectangle }>();
  const boardOf = (projectId: string) => all?.boards.find((board) => board.projectId === projectId);
  /** Points the session at a project: its board from the read, or read on its own. */
  const show = (identity: PluginProjectRequest) => {
    const board = boardOf(identity.projectId);
    if (board) session.adopt(identity, board);
    else if (!session.shows(identity)) void session.load(identity);
  };
  const details = useFactorySpecDialog({
    selection: specSelection,
    specTools,
    api: specApi,
    projects,
    databaseEpoch,
    revision: specsRevision,
    all,
    factories,
    workflow,
    gates,
  });
  const work = useSpecActions({ session, specs, show, projects, onOpenExisting: details.open });
  const identityOf = (projectId: string | undefined): PluginProjectRequest | undefined =>
    projectId === undefined || databaseEpoch === undefined
      ? undefined
      : { projectId, databaseEpoch };
  const first = identityOf(projects[0]?.id);
  // A pull that would take a stage past its backpressure limit, waiting for the person's answer.
  const [warning, setWarning] = useState<{
    stage: FactoryLineStage;
    message: string;
    run(): void;
  }>();
  /** Runs `run` at once, or asks first when it pulls a spec into a stage at its limit. */
  const guard = (stage: FactoryLineStage | undefined, run: () => void) => {
    const gate = stage && gates?.settings[stage];
    const count =
      (read.state === "ready" && read.groups.find((group) => group.stage === stage)?.rows.length) ||
      0;
    if (stage && gate && lineAtLimit(gate, count))
      setWarning({ stage, message: backpressureWarning(stage, count, gate.limit), run });
    else run();
  };
  const play: LinePlay = (row) =>
    guard(
      row.advance?.action?.kind === "approve" &&
        gates?.settings["factory-queued"].control === "human"
        ? "factory-queued"
        : row.stage && playTarget({ advance: row.advance, stage: row.stage }),
      () => take(row),
    );
  const take: LinePlay = (row) => {
    const identity = identityOf(row.projectId);
    const action = row.advance?.action;
    if (!identity || !action) return;
    const act = (failure: string, run: () => Promise<unknown>) => {
      show(identity);
      void session.act(identity, failure, run);
    };
    const task = { ...identity, taskId: row.task.id, revision: row.task.revision };
    switch (action.kind) {
      case "write":
        return specs.open?.({ project: row.projectId, specId: row.specId, play: true });
      case "approve": {
        const spec = row.spec;
        if (!spec || !specs.approve) return;
        const combine =
          gates?.settings["factory-queued"].control === "human" && specApi && specs.queue;
        const approve = (build: QueueBuild) =>
          act("Could not complete approval.", async () => {
            const request = { ...identity, id: spec.id };
            await specs.approve?.({ ...request, revision: spec.revision });
            if (!combine || !specApi) return;
            try {
              const fresh = await specApi.task(request);
              if (fresh.status === "ready")
                await combine({
                  ...identity,
                  taskId: fresh.id,
                  revision: fresh.revision,
                  approvedRevision: spec.revision + 1,
                  ...build,
                });
            } catch {
              throw new Error("Approved. Check the queue before retrying from Ready.");
            }
          });
        return combine ? work.queue?.(identity, row.task, approve) : approve({});
      }
      case "queue":
        return work.queue?.(identity, row.task);
      case "pull":
        return act("Could not pull from the queue.", () =>
          Promise.resolve(onPull?.(row.projectId)),
        );
      case "continue":
        return act("Could not continue the spec.", () => Promise.resolve(specs.resume?.(task)));
      case "release":
        return act("Could not move the spec on.", () => Promise.resolve(onAdvance?.(task)));
    }
  };
  const menuAt = menu && identityOf(menu.row.projectId);
  return (
    <>
      {session.error && !work.editing && <ErrorNotice message={session.error} />}
      <FactoryLine
        read={read}
        openLink={openLink}
        onOpenSpec={details.open}
        onActions={(row, bounds) => setMenu({ row, bounds })}
        onPlay={play}
        playDisabled={session.busy}
        onNew={() => guard("intent", () => first && work.openEditor(first))}
        newDisabled={session.busy || !first}
        omitted={all?.omitted ?? 0}
        asides={asides}
        tokens={tokens}
        gates={gates}
        onSaveGate={onSaveGate}
        pulls={pulls}
      />
      {menu && menuAt && (
        <AnchoredMenu
          x={menu.bounds.x}
          y={menu.bounds.y + menu.bounds.height}
          label={`More actions for ${menu.row.title}`}
          groups={work.actions(
            menuAt,
            menu.row.task,
            queuedTasks(boardOf(menu.row.projectId)?.tasks ?? []),
            () => setMenu(undefined),
          )}
          onClose={() => setMenu(undefined)}
        />
      )}
      {details.dialog}
      {work.dialog}
      {work.queueDialog}
      {warning && (
        <BackpressureDialog
          stage={warning.stage}
          message={warning.message}
          onPull={() => {
            setWarning(undefined);
            warning.run();
          }}
          onClose={() => setWarning(undefined)}
        />
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {session.announcement}
      </p>
    </>
  );
}
