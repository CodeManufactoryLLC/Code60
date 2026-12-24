import {
  Add,
  Branch,
  Chat,
  ChevronDown,
  Edit,
  TaskEdit,
  TrashCan,
  Workspace,
} from "@carbon/icons-react";
import { Checkbox, ContentSwitcher, IconSwitch } from "@carbon/react";
import { type ReactNode, useId } from "react";
import type { AgentHandle, WorkstreamPull, WorkstreamTaskFile } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { conversationId } from "../chats.js";
import { ErrorNotice } from "../error-notice.js";
import { handleIconUrl, workOwnerIconUrl } from "../handle-icon.js";
import { WorkspaceFiles } from "./workstream-files.js";
import { Group } from "./workstream-group.js";
import type { WorkstreamHandlers } from "./workstream-list.js";
import {
  type AgentView,
  checkCounts,
  pullStatus,
  rowKey,
  splitPulls,
  splitTasks,
  stepMarks,
  type WorkstreamRow,
  type WorkstreamView,
} from "./workstream-model.js";
import { Reveal } from "./workstream-reveal.js";

const STATE = { waiting: "Needs you", working: "Working", idle: undefined } as const;

/** Two arrows around a gear: agents that come back to their work by themselves. */
function AssistantsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
      <path d="M16,28A12.0134,12.0134,0,0,1,4,16H2A14.0158,14.0158,0,0,0,16,30Z" />
      <path d="M12,8H7.0784A11.9843,11.9843,0,0,1,28,16h2A13.9778,13.9778,0,0,0,6,6.2344V2H4v8h8Z" />
      <g fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="24" cy="24" r="4" />
        <path d="M24,17v3M24,28v3M17,24h3M28,24h3M19.05,19.05l2.12,2.12M26.83,26.83l2.12,2.12M19.05,28.95l2.12,-2.12M26.83,21.17l2.12,-2.12" />
      </g>
    </svg>
  );
}

// In the order a person works: talk, see the work, its files, who helps, what comes out of it.
const TABS = [
  { id: "chats", label: "Chats", icon: <Chat /> },
  { id: "tasks", label: "Tasks", icon: <TaskEdit /> },
  { id: "workspace", label: "Workspace", icon: <Workspace /> },
  { id: "assistants", label: "Assistants", icon: <AssistantsIcon /> },
  { id: "pulls", label: "Pull Requests", icon: <Branch /> },
] as const;
export type CardTab = (typeof TABS)[number]["id"];

/** What one tab shows. The others stay in place, hidden, so they come back as they were left. */
function Panel({
  id,
  tabsId,
  shown,
  children,
}: {
  id: CardTab;
  tabsId: string;
  shown: CardTab;
  children: ReactNode;
}) {
  return (
    <div
      aria-labelledby={`${tabsId}-${id}`}
      id={`${tabsId}-${id}-panel`}
      role="tabpanel"
      className="workstream-card-panel"
      hidden={id !== shown}
    >
      {children}
    </div>
  );
}

const named = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(", ");

function ChatRow({
  label,
  detail,
  working = false,
  handle,
  iconUrl,
  selected,
  disabled,
  onOpen,
}: {
  label: string;
  detail: string | undefined;
  working?: boolean | undefined;
  /** A subagent's handle: its icon before the name, and its own name on hover. */
  handle?: AgentHandle | undefined;
  /** An icon before the name for a row without a handle. */
  iconUrl?: string | undefined;
  selected: boolean;
  disabled?: boolean;
  onOpen(): void;
}) {
  const icon = (handle && handleIconUrl(handle)) || iconUrl;
  return (
    <li>
      <button
        type="button"
        className="workstream-row"
        data-tooltip={handle?.name}
        aria-label={named(label, detail)}
        aria-current={selected || undefined}
        disabled={disabled}
        onClick={onOpen}
      >
        <span
          className="agent-working-slot"
          data-working={working ? "" : undefined}
          aria-hidden="true"
        />
        {icon && <img className="workstream-row-icon" src={icon} alt="" width={16} height={16} />}
        <span className="workstream-row-name">{label}</span>
        {detail && <span className="workstream-row-detail">{detail}</span>}
      </button>
    </li>
  );
}

/** A task as a box: its name, steps done of all, and a segment for each step. */
function TaskBox({
  task,
  selected,
  onOpen,
}: {
  task: WorkstreamTaskFile;
  selected: boolean;
  onOpen(): void;
}) {
  const { boxes, count, share, next, spoken } = stepMarks(task);
  const detail =
    task.status === "blocked" ? "Blocked" : task.status === "cancelled" ? "Cancelled" : undefined;
  return (
    <li>
      <button
        type="button"
        className="workstream-box"
        aria-label={named(task.title, detail, spoken)}
        aria-current={selected || undefined}
        onClick={onOpen}
      >
        <span className="workstream-box-heading">
          <span className="workstream-row-name">{task.title}</span>
          <span className="workstream-row-detail">{[detail, count].filter(Boolean).join(" ")}</span>
        </span>
        {/* Focus shows the words of the next step; hover names each segment. */}
        {next && <span className="workstream-step-next">{next}</span>}
        {count && (
          <span className="workstream-bar">
            {boxes.length ? (
              boxes.map((step, index) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: steps have no id and may repeat.
                  key={index}
                  className="workstream-step"
                  data-done={step.done === true ? "" : undefined}
                  title={step.text}
                />
              ))
            ) : (
              <span className="workstream-bar-fill" style={{ inlineSize: `${share * 100}%` }} />
            )}
          </span>
        )}
      </button>
    </li>
  );
}

/** A pull request as a box: its number and title, and checks passed of all. */
function PullBox({
  pull,
  selected,
  onOpen,
}: {
  pull: WorkstreamPull;
  selected: boolean;
  onOpen(): void;
}) {
  const checks = checkCounts(pull);
  const status = pullStatus(pull);
  // The bar says that checks run; anything else is said in words.
  const shown = status === "Open" || (checks && status === "Checks running") ? undefined : status;
  return (
    <li>
      <button
        type="button"
        className="workstream-box"
        aria-label={named(
          `#${pull.number} ${pull.title}`,
          status,
          checks && `${checks.passed} of ${checks.total} checks passed`,
        )}
        aria-current={selected || undefined}
        title={pull.title}
        onClick={onOpen}
      >
        <span className="workstream-box-heading">
          <Branch aria-hidden="true" />
          <span className="workstream-row-name">{`#${pull.number} ${pull.title}`}</span>
          <span className="workstream-row-detail">
            {[shown, checks && `${checks.passed}/${checks.total}`].filter(Boolean).join(" ")}
          </span>
        </span>
        {checks && (
          <span className="workstream-bar">
            <span
              className="workstream-bar-fill"
              style={{ inlineSize: `${(checks.passed / checks.total) * 100}%` }}
            />
          </span>
        )}
      </button>
    </li>
  );
}

function AddBox({ label, disabled, onAdd }: { label: string; disabled?: boolean; onAdd(): void }) {
  return (
    <li>
      <button type="button" className="workstream-add" disabled={disabled} onClick={onAdd}>
        <Add aria-hidden="true" />
        {label}
      </button>
    </li>
  );
}

const Rows = ({ children }: { children: ReactNode }) => (
  <ul className="workstream-rows">{children}</ul>
);
const Boxes = ({ children }: { children: ReactNode }) => (
  <ul className="workstream-boxes">{children}</ul>
);

export interface WorkstreamCardProps extends Omit<WorkstreamHandlers, "onOpen"> {
  view: WorkstreamView;
  version: number;
  /** What of this workstream is shown now. */
  selected: WorkstreamRow | undefined;
  disabled: boolean;
  open: boolean;
  onToggle(open: boolean): void;
  onOpen(): void;
  tab: CardTab;
  onTab(tab: CardTab): void;
  subagents: boolean;
  onSubagents(shown: boolean): void;
}

/** One workstream: its name over a tab each for chats, tasks, files, assistants and pull requests. */
export function WorkstreamCard({
  view,
  version,
  selected,
  disabled,
  open,
  onToggle,
  onOpen,
  tab,
  onTab,
  subagents,
  onSubagents,
  files,
  onOwner,
  onAgent,
  onAssistant,
  onNewAssistant,
  onEditAssistant,
  onArchiveAssistant,
  onRestoreAssistant,
  onItem,
}: WorkstreamCardProps) {
  const checkbox = useId();
  const tabsId = useId();
  const { summary, owner, agents, assistants, waiting, held } = view;
  const workstreamId = summary.id;
  const chosen = selected && rowKey(selected);
  const is = (row: WorkstreamRow) => chosen === rowKey(row);
  const detail = waiting ? STATE.waiting : held ? "Daily limit reached" : undefined;

  const ownerId = owner && conversationId(owner);
  const ownerView = agents.find(({ id }) => id === ownerId);
  const isAgent = ({ id }: AgentView) => is({ kind: "agent", workstreamId, runId: id });
  // One that needs the person, or is shown now, is listed also while subagents are left out.
  const workers = agents.filter(
    (agent) => agent.id !== ownerId && (subagents || agent.state === "waiting" || isAgent(agent)),
  );
  const agentRow = (agent: AgentView) => (
    <ChatRow
      key={agent.id}
      label={agent.label}
      detail={STATE[agent.state]}
      working={agent.state === "working"}
      handle={agent.handle}
      selected={isAgent(agent)}
      onOpen={() => onAgent(agent.id)}
    />
  );
  const over = workers.filter((agent) => agent.archived);
  const active = assistants.filter(({ agent }) => !agent.archived);
  const retired = assistants.filter(({ agent }) => agent.archived);
  const tasks = splitTasks(summary);
  const taskBox = (task: WorkstreamTaskFile) => (
    <TaskBox
      key={task.id}
      task={task}
      selected={is({ kind: "task", workstreamId, taskId: task.id })}
      onOpen={() => onItem({ kind: "task", workstreamId, taskId: task.id })}
    />
  );
  const pulls = splitPulls(summary.pullRequests);
  const pullBox = (pull: WorkstreamPull) => (
    <PullBox
      key={`${pull.repository}#${pull.number}`}
      pull={pull}
      selected={is({ kind: "pull", workstreamId, number: pull.number })}
      onOpen={() => onItem({ kind: "pull", workstreamId, number: pull.number })}
    />
  );
  const holds = (kind: "task" | "pull", rows: readonly { id?: string; number?: number }[]) =>
    selected?.kind === kind &&
    rows.some((row) =>
      selected.kind === "task" ? row.id === selected.taskId : row.number === selected.number,
    );

  const panels = { tabsId, shown: tab };

  return (
    <article className="workstream-card" aria-label={summary.title}>
      <div className="workstream-card-header">
        <button
          type="button"
          className="workstream-card-title"
          aria-label={named(summary.title, detail)}
          aria-current={is({ kind: "workstream", workstreamId }) || undefined}
          title={summary.title}
          disabled={disabled}
          onClick={onOpen}
        >
          <span className="workstream-row-name">{summary.title}</span>
          {detail && <span className="workstream-row-detail">{detail}</span>}
        </button>
        <Button
          className="icon-button"
          aria-label={open ? "Collapse" : "Expand"}
          aria-expanded={open}
          onClick={() => onToggle(!open)}
        >
          <ChevronDown />
        </Button>
      </div>
      <Reveal open={open}>
        <ContentSwitcher
          aria-label={summary.title}
          className="workstream-card-tabs"
          size="sm"
          selectedIndex={TABS.findIndex(({ id }) => id === tab)}
          onChange={({ name }) => {
            const next = TABS.find(({ id }) => id === name);
            if (next) onTab(next.id);
          }}
        >
          {TABS.map(({ id, label, icon }) => (
            <IconSwitch
              key={id}
              id={`${tabsId}-${id}`}
              aria-controls={`${tabsId}-${id}-panel`}
              name={id}
              text={label}
              align="bottom"
              enterDelayMs={400}
            >
              {icon}
            </IconSwitch>
          ))}
        </ContentSwitcher>
        <Panel id="chats" {...panels}>
          <Rows>
            <ChatRow
              label="Work Owner"
              iconUrl={workOwnerIconUrl}
              detail={ownerView && STATE[ownerView.state]}
              working={ownerView?.state === "working"}
              selected={!!ownerView && isAgent(ownerView)}
              disabled={disabled}
              onOpen={() => onOwner(workstreamId)}
            />
            {active.map(({ agent, state }) => (
              <ChatRow
                key={agent.id}
                label={agent.name}
                detail={STATE[state]}
                working={state === "working"}
                selected={is({ kind: "assistant", workstreamId, assistantId: agent.id })}
                disabled={disabled}
                onOpen={() => onAssistant(agent.id)}
              />
            ))}
            {workers.filter((agent) => !agent.archived).map(agentRow)}
          </Rows>
          {over.length > 0 && (
            <Group label="Archived" count={over.length} reveal={over.some(isAgent)}>
              <Rows>{over.map(agentRow)}</Rows>
            </Group>
          )}
          <div className="workstream-card-footer">
            <Checkbox
              id={checkbox}
              labelText="Show Subagents"
              checked={subagents}
              onChange={(_event, { checked }) => onSubagents(checked)}
            />
          </div>
        </Panel>
        <Panel id="tasks" {...panels}>
          <Boxes>
            <AddBox label="New Task" onAdd={() => onItem({ kind: "new-task", workstreamId })} />
            {tasks.open.map(taskBox)}
            {summary.unreadable.map(({ id, problem }) => (
              <li key={id} className="workstream-box" title={problem}>
                <span className="workstream-box-heading">
                  <span className="workstream-row-name">{id}</span>
                  <span className="workstream-row-detail">Unreadable</span>
                </span>
              </li>
            ))}
          </Boxes>
          {tasks.finished.length > 0 && (
            <Group
              label="Finished"
              count={tasks.finished.length}
              reveal={holds("task", tasks.finished)}
            >
              <Boxes>{tasks.finished.map(taskBox)}</Boxes>
            </Group>
          )}
        </Panel>
        <Panel id="workspace" {...panels}>
          {summary.problem ? (
            <ErrorNotice message={summary.problem} />
          ) : (
            <WorkspaceFiles
              active={open && tab === "workspace"}
              version={version}
              selected={selected?.kind === "file" ? selected.path : undefined}
              list={(path) => files(workstreamId, path)}
              onFile={(path) => onItem({ kind: "file", workstreamId, path })}
            />
          )}
        </Panel>
        <Panel id="assistants" {...panels}>
          <Boxes>
            <AddBox
              label="New Assistant"
              disabled={disabled}
              onAdd={() => onNewAssistant(workstreamId)}
            />
            {active.map(({ agent, state }) => (
              <li key={agent.id} className="workstream-assistant">
                {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields. */}
                <div role="group" aria-label={agent.name}>
                  <span
                    className="agent-working-slot"
                    data-working={state === "working" ? "" : undefined}
                    aria-hidden="true"
                  />
                  <span className="workstream-row-name" title={agent.name}>
                    {agent.name}
                  </span>
                  {STATE[state] && <span className="workstream-row-detail">{STATE[state]}</span>}
                  {(
                    [
                      ["Chat", <Chat key="chat" />, onAssistant],
                      ["Edit", <Edit key="edit" />, onEditAssistant],
                      ["Archive", <TrashCan key="archive" />, onArchiveAssistant],
                    ] as const
                  ).map(([label, icon, run]) => (
                    <Button
                      key={label}
                      className="icon-button"
                      aria-label={label}
                      disabled={disabled}
                      onClick={() => run(agent.id)}
                    >
                      {icon}
                    </Button>
                  ))}
                </div>
              </li>
            ))}
          </Boxes>
          {retired.length > 0 && (
            <Group label="Archived" count={retired.length}>
              <Rows>
                {retired.map(({ agent }) => (
                  <li key={agent.id}>
                    <button
                      type="button"
                      className="workstream-row"
                      title="Restore"
                      disabled={disabled}
                      onClick={() => onRestoreAssistant(agent.id)}
                    >
                      <span className="workstream-row-name">{agent.name}</span>
                    </button>
                  </li>
                ))}
              </Rows>
            </Group>
          )}
        </Panel>
        <Panel id="pulls" {...panels}>
          {pulls.open.length > 0 && <Boxes>{pulls.open.map(pullBox)}</Boxes>}
          {!pulls.open.length && (
            <p className="workstream-card-empty">
              {pulls.closed.length ? "No open pull requests" : "No pull requests yet"}
            </p>
          )}
          {pulls.closed.length > 0 && (
            <Group label="Closed" count={pulls.closed.length} reveal={holds("pull", pulls.closed)}>
              <Boxes>{pulls.closed.map(pullBox)}</Boxes>
            </Group>
          )}
        </Panel>
      </Reveal>
    </article>
  );
}
