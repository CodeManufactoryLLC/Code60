import { useEffect, useMemo, useReducer, useState } from "react";
import type { AllProjectTasks, PluginProjectRequest } from "../../../bridge/index.js";
import { AnchoredMenu, ErrorNotice, type Rectangle } from "../../kit.js";
import type { PluginProject } from "../projects.js";
import { queuedTasks } from "../tasks/project-tasks-model.js";
import { type ProjectTasksApi, ProjectTasksSession } from "../tasks/project-tasks-session.js";
import { type TaskSpecs, useSpecActions } from "../tasks/spec-actions.js";
import type { LineRow } from "./factory-line.js";
import {
  FactoryLine,
  type LineAsides,
  type LinePlay,
  type LineRead,
  type LineTokens,
  type LineWatch,
} from "./factory-line-view.js";

/**
 * The line with what the Projects list can do to a spec: each row's Actions change the spec in
 * its own project, and New spec asks for the project, the first known one until another is
 * chosen. A new spec opens on the Specs page. Play on a spec's card takes its next step: approving,
 * queueing, pulling and continuing happen here; writing a step opens the spec, where its assistant
 * writes it.
 */
export function FactoryLineWork({
  api,
  specs,
  projects,
  databaseEpoch,
  all,
  read,
  asides,
  onWatch,
  onPull,
  tokens,
}: {
  /** Pull now for one project's Factory, for play on its first queued spec. */
  onPull?: ((projectId: string) => Promise<unknown>) | undefined;
  api: ProjectTasksApi;
  specs: TaskSpecs;
  projects: readonly PluginProject[];
  databaseEpoch: number | undefined;
  /** Every project's specs as last read; an action starts from its project's board. */
  all: AllProjectTasks | undefined;
  read: LineRead;
  /** What each stage shows at its card's upper right. */
  asides?: LineAsides | undefined;
  /** Opens a spec's stream in a dialog. */
  onWatch?: LineWatch | undefined;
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
  const work = useSpecActions({ session, specs, show, projects });
  const identityOf = (projectId: string | undefined): PluginProjectRequest | undefined =>
    projectId === undefined || databaseEpoch === undefined
      ? undefined
      : { projectId, databaseEpoch };
  const first = identityOf(projects[0]?.id);
  const play: LinePlay = (row) => {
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
        return act("Could not approve the spec.", () =>
          Promise.resolve(specs.approve?.({ ...identity, id: spec.id, revision: spec.revision })),
        );
      }
      case "queue":
        return work.queue?.(identity, row.task);
      case "pull":
        return act("Could not pull from the queue.", () =>
          Promise.resolve(onPull?.(row.projectId)),
        );
      case "continue":
        return act("Could not continue the spec.", () => Promise.resolve(specs.resume?.(task)));
    }
  };
  const menuAt = menu && identityOf(menu.row.projectId);
  return (
    <>
      {session.error && !work.editing && <ErrorNotice message={session.error} />}
      <FactoryLine
        read={read}
        onOpenSpec={(project, specId) => specs.open?.({ project, specId })}
        onActions={(row, bounds) => setMenu({ row, bounds })}
        onWatch={onWatch}
        onPlay={play}
        playDisabled={session.busy}
        onNew={() => first && work.openEditor(first)}
        newDisabled={session.busy || !first}
        omitted={all?.omitted ?? 0}
        asides={asides}
        tokens={tokens}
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
      {work.dialog}
      {work.queueDialog}
      <p className="sr-only" role="status" aria-live="polite">
        {session.announcement}
      </p>
    </>
  );
}
