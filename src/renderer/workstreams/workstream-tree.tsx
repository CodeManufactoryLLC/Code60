import { Add, Document, Folder } from "@carbon/icons-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkstreamFileEntry, WorkstreamTaskFile } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { CarbonTree, type TreeItem } from "../carbon/tree.js";
import { conversationId } from "../chats.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { handleIconUrl } from "../handle-icon.js";
import {
  type AgentView,
  fileName,
  isQuiet,
  matchingViews,
  parseRow,
  pullStatus,
  rowKey,
  splitTasks,
  stepMarks,
  type WorkstreamItem,
  type WorkstreamRow,
  type WorkstreamView,
  workspaceEntries,
} from "./workstream-model.js";

/** One box per step; its words show on hover, and the next step's while the row has focus. */
function StepBoxes({ task }: { task: Pick<WorkstreamTaskFile, "steps"> }) {
  const { boxes, count, next } = stepMarks(task);
  if (!boxes.length && !count) return null;
  return (
    <span className="workstream-steps" aria-hidden="true">
      {count ??
        boxes.map((step, index) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: steps have no id and may repeat.
            key={index}
            className="workstream-step"
            data-done={step.done === true ? "" : undefined}
            title={step.text}
          />
        ))}
      {next && <span className="workstream-step-next">{next}</span>}
    </span>
  );
}

const STATE = { waiting: "Needs you", working: "Working", idle: undefined } as const;

/**
 * @param folders listed folders by `<workstream>:<path>`; one not listed yet shows Loading
 * @param quiet whether a workstream goes in the Quiet group; none does while searching
 */
export function workstreamItems(
  views: readonly WorkstreamView[],
  folders: ReadonlyMap<string, readonly WorkstreamFileEntry[]>,
  quiet: (view: WorkstreamView) => boolean = () => false,
): TreeItem[] {
  const files = (workstreamId: string, path: string): TreeItem[] | undefined => {
    const entries = folders.get(`${workstreamId}:${path}`);
    return entries
      ? workspaceEntries(path, entries).map((entry) =>
          entry.directory
            ? {
                id: rowKey({ kind: "folder", workstreamId, path: entry.path }),
                label: fileName(entry.path),
                branch: true,
                icon: Folder,
                children: files(workstreamId, entry.path),
              }
            : {
                id: rowKey({ kind: "file", workstreamId, path: entry.path }),
                label: fileName(entry.path),
                branch: false,
                icon: Document,
              },
        )
      : undefined;
  };
  const taskItem = (workstreamId: string, task: WorkstreamTaskFile): TreeItem => ({
    id: rowKey({ kind: "task", workstreamId, taskId: task.id }),
    label: task.title,
    branch: false,
    detail:
      task.status === "blocked" ? "Blocked" : task.status === "cancelled" ? "Cancelled" : undefined,
    mark: task.steps?.length ? <StepBoxes task={task} /> : undefined,
    spoken: stepMarks(task).spoken,
  });
  const active = views.filter((view) => !view.summary.archived && !quiet(view));
  const resting = views.filter((view) => !view.summary.archived && quiet(view));
  const archived = views.filter(({ summary }) => summary.archived);
  const workstreamItem = ({
    summary,
    owner,
    agents,
    assistants,
    waiting,
    held,
  }: WorkstreamView): TreeItem => {
    const workstreamId = summary.id;
    const group = (name: Extract<WorkstreamRow, { kind: "group" }>["group"]) =>
      rowKey({ kind: "group", workstreamId, group: name });
    const retired = assistants.filter(({ agent }) => agent.archived);
    const { open, finished } = splitTasks(summary);
    const ownerId = owner && conversationId(owner);
    const agentItem = (agent: AgentView): TreeItem => {
      const iconUrl = agent.handle ? handleIconUrl(agent.handle) : undefined;
      return {
        id: rowKey({ kind: "agent", workstreamId, runId: agent.id }),
        label: agent.label,
        branch: false,
        detail: STATE[agent.state],
        ...(iconUrl ? { iconUrl } : {}),
        ...(agent.handle ? { tooltip: agent.handle.name } : {}),
      };
    };
    const subagents = agents.filter(({ id }) => id !== ownerId);
    const over = subagents.filter((agent) => agent.archived);
    return {
      id: rowKey({ kind: "workstream", workstreamId }),
      label: summary.title,
      branch: true,
      detail: waiting ? STATE.waiting : held ? "Daily limit reached" : undefined,
      children: [
        {
          id: group("assistants"),
          label: "Assistants",
          branch: true,
          children: [
            ...assistants
              .filter(({ agent }) => !agent.archived)
              .map(({ agent, state }) => ({
                id: rowKey({ kind: "assistant", workstreamId, assistantId: agent.id }),
                label: agent.name,
                branch: false,
                detail: STATE[state],
              })),
            {
              id: rowKey({ kind: "new-assistant", workstreamId }),
              label: "Add assistant",
              branch: false,
            },
            ...(retired.length
              ? [
                  {
                    id: group("archived-assistants"),
                    label: "Archived",
                    branch: true,
                    children: retired.map(({ agent }) => ({
                      id: rowKey({
                        kind: "archived-assistant",
                        workstreamId,
                        assistantId: agent.id,
                      }),
                      label: agent.name,
                      branch: false,
                      title: "Restore",
                    })),
                  },
                ]
              : []),
          ],
        },
        {
          id: group("workspace"),
          label: "Workspace",
          branch: true,
          children: summary.problem ? [] : files(workstreamId, ""),
        },
        // An empty group is left out: a workstream not opened yet has no agents.
        ...(agents.length
          ? [
              {
                id: group("agents"),
                label: "Agents",
                branch: true,
                children: [
                  ...agents.filter(({ id }) => id === ownerId).map(agentItem),
                  ...(subagents.length
                    ? [
                        {
                          id: group("subagents"),
                          label: "Subagents",
                          branch: true,
                          children: [
                            ...subagents.filter((agent) => !agent.archived).map(agentItem),
                            ...(over.length
                              ? [
                                  {
                                    id: group("archived-agents"),
                                    label: "Archived",
                                    branch: true,
                                    detail: String(over.length),
                                    children: over.map(agentItem),
                                  },
                                ]
                              : []),
                          ],
                        },
                      ]
                    : []),
                ],
              },
            ]
          : []),
        {
          id: group("tasks"),
          label: "Tasks",
          branch: true,
          children: [
            ...open.map((task) => taskItem(workstreamId, task)),
            ...summary.unreadable.map(({ id, problem }) => ({
              id: rowKey({ kind: "unreadable", workstreamId, taskId: id }),
              label: id,
              branch: false,
              disabled: true,
              detail: "Unreadable",
              title: problem,
            })),
            {
              id: rowKey({ kind: "new-task", workstreamId }),
              label: "Add task",
              branch: false,
            },
            ...(finished.length
              ? [
                  {
                    id: group("finished"),
                    label: "Finished",
                    branch: true,
                    detail: String(finished.length),
                    children: finished.map((task) => taskItem(workstreamId, task)),
                  },
                ]
              : []),
          ],
        },
        ...(summary.pullRequests.length
          ? [
              {
                id: group("pulls"),
                label: "Pull requests",
                branch: true,
                children: summary.pullRequests.map((pull) => ({
                  id: rowKey({ kind: "pull", workstreamId, number: pull.number }),
                  label: `${pull.number} ${pull.title}`,
                  branch: false,
                  detail: pullStatus(pull),
                })),
              },
            ]
          : []),
      ],
    };
  };
  return [
    ...active.map(workstreamItem),
    ...(resting.length
      ? [
          {
            id: rowKey({ kind: "quiet" }),
            label: "Quiet",
            branch: true,
            children: resting.map(workstreamItem),
          },
        ]
      : []),
    ...(archived.length
      ? [
          {
            id: rowKey({ kind: "archive" }),
            label: "Archived",
            branch: true,
            children: archived.map(({ summary }) => ({
              id: rowKey({ kind: "archived", workstreamId: summary.id }),
              label: summary.title,
              branch: false,
              title: "Reopen",
            })),
          },
        ]
      : []),
  ];
}

export interface WorkstreamTreeProps {
  views: readonly WorkstreamView[] | undefined;
  error: string;
  /** Read listed folders again when this goes up. */
  version: number;
  query: string;
  selected: WorkstreamRow | undefined;
  disabled: boolean;
  files(workstreamId: string, path: string): Promise<WorkstreamFileEntry[]>;
  onCreate(): void;
  onOpen(workstreamId: string): void;
  onReopen(workstreamId: string): void;
  onAgent(runId: string): void;
  onAssistant(assistantId: string): void;
  onNewAssistant(workstreamId: string): void;
  onRestoreAssistant(assistantId: string): void;
  onItem(item: WorkstreamItem): void;
}

export function WorkstreamTree({
  views,
  error,
  version,
  query,
  selected,
  disabled,
  files,
  onCreate,
  onOpen,
  onReopen,
  onAgent,
  onAssistant,
  onNewAssistant,
  onRestoreAssistant,
  onItem,
}: WorkstreamTreeProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [folders, setFolders] = useState<ReadonlyMap<string, readonly WorkstreamFileEntry[]>>(
    () => new Map(),
  );
  const [failure, setFailure] = useState("");
  const list = useRef(files);
  list.current = files;
  // Listed when opened, and again when anything in a workstream changed.
  const read = useCallback(async (key: string) => {
    const at = key.indexOf(":");
    try {
      const entries = await list.current(key.slice(0, at), key.slice(at + 1));
      setFolders((now) => new Map(now).set(key, entries));
      setFailure("");
    } catch (cause) {
      setFolders((now) => new Map(now).set(key, []));
      setFailure(errorMessage(cause));
    }
  }, []);
  const opened = [...expanded].flatMap((id) => {
    const row = parseRow(id);
    if (row.kind === "folder") return [`${row.workstreamId}:${row.path}`];
    return row.kind === "group" && row.group === "workspace" ? [`${row.workstreamId}:`] : [];
  });
  const openedKey = JSON.stringify(opened);
  useEffect(() => {
    void version;
    for (const key of JSON.parse(openedKey) as string[]) void read(key);
  }, [read, openedKey, version]);

  const shown = useMemo(() => matchingViews(views ?? [], query), [views, query]);
  const shownId = selected && "workstreamId" in selected ? selected.workstreamId : undefined;
  const open = views?.find(({ summary }) => summary.id === shownId);
  const openQuiet = !!open && isQuiet(open);
  // One that falls quiet while it is open keeps its place until the person leaves it.
  const [kept, setKept] = useState<string>();
  const keep = shownId && (!openQuiet || kept === shownId) ? shownId : undefined;
  if (open && kept !== keep) setKept(keep);
  const searching = query.trim() !== "";
  const items = useMemo(
    () =>
      workstreamItems(
        shown,
        folders,
        (view) => !searching && view.summary.id !== keep && isQuiet(view),
      ),
    [shown, folders, searching, keep],
  );
  const toggle = (id: string) =>
    setExpanded((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  // Opening a workstream shows what is in it: its assistants, agents and tasks.
  const unfold = useCallback(
    (workstreamId: string) =>
      setExpanded(
        (now) =>
          new Set([
            ...now,
            rowKey({ kind: "workstream", workstreamId }),
            ...(["assistants", "agents", "subagents", "tasks", "pulls"] as const).map((group) =>
              rowKey({ kind: "group", workstreamId, group }),
            ),
          ]),
      ),
    [],
  );
  useEffect(() => {
    if (shownId) unfold(shownId);
  }, [shownId, unfold]);
  // Its group opens too, so the shown workstream is always in sight.
  const inQuiet = openQuiet && !keep;
  useEffect(() => {
    if (inQuiet) setExpanded((now) => new Set([...now, rowKey({ kind: "quiet" })]));
  }, [inQuiet]);
  // So does Archived under Subagents while one of its subagents is shown.
  const inArchived =
    selected?.kind === "agent" &&
    !!open?.agents.some((agent) => agent.id === selected.runId && agent.archived);
  useEffect(() => {
    if (!inArchived || !shownId) return;
    const ids = (["subagents", "archived-agents"] as const).map((group) =>
      rowKey({ kind: "group", workstreamId: shownId, group }),
    );
    setExpanded((now) => new Set([...now, ...ids]));
  }, [inArchived, shownId]);
  const select = (id: string) => {
    const row = parseRow(id);
    switch (row.kind) {
      case "group":
      case "folder":
      case "quiet":
      case "archive":
        return toggle(id);
      case "workstream":
        if (disabled) return;
        unfold(row.workstreamId);
        return onOpen(row.workstreamId);
      case "archived":
        return disabled ? undefined : onReopen(row.workstreamId);
      case "agent":
        return onAgent(row.runId);
      case "assistant":
        return disabled ? undefined : onAssistant(row.assistantId);
      case "new-assistant":
        return disabled ? undefined : onNewAssistant(row.workstreamId);
      case "archived-assistant":
        return disabled ? undefined : onRestoreAssistant(row.assistantId);
      case "unreadable":
        return;
      default:
        return onItem(row);
    }
  };
  if (query.trim() && !shown.length) return null;
  return (
    <section className="workstream-list" aria-label="Workstreams">
      <Button
        type="button"
        variant="quiet"
        className="small"
        disabled={disabled}
        onClick={onCreate}
      >
        <Add />
        Create Workstream
      </Button>
      {(error || failure) && <ErrorNotice message={error || failure} />}
      {items.length > 0 && (
        <CarbonTree
          label="Workstreams"
          size="sm"
          chevrons="end"
          items={items}
          expanded={expanded}
          onExpandedChange={setExpanded}
          selected={selected && rowKey(selected)}
          onSelect={select}
          emptyLabel="No files"
        />
      )}
    </section>
  );
}
