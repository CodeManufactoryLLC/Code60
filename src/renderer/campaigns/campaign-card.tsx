import { Add, Branch, ChevronDown, Flag, Orchestrate } from "@carbon/icons-react";
import { type ReactNode, useId } from "react";
import type { CampaignPull, CampaignTaskFile } from "../../bridge/index.js";
import {
  type AgentActivity,
  activityAttributes,
  activityLabel,
  activityTooltip,
  agentActivity,
} from "../agent-activity.js";
import { SUBAGENT_ARROW } from "../chat-history-model.js";
import { ErrorNotice } from "../error-notice.js";
import { handleIconUrl } from "../handle-icon.js";
import {
  type AgentRowModel,
  accordionModel,
  shownChildren,
  type UnreadCounts,
} from "./campaign-accordion.js";
import type { CampaignHandlers } from "./campaign-list.js";
import {
  type CampaignRow,
  type CampaignView,
  checkCounts,
  pullStatus,
  pullWorking,
  rowKey,
  stepMarks,
  taskAgentWorking,
  taskOwnerText,
  taskPaused,
  taskWorking,
  workingRuns,
} from "./campaign-model.js";
import { usePulse } from "./campaign-pulse.js";
import { Reveal } from "./campaign-reveal.js";

const STATE = { waiting: "Needs you", working: "Working", idle: undefined } as const;

const named = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(", ");

/** The first column of every row: a loader that spins while its work runs. */
const Loader = ({ activity }: { activity: AgentActivity }) => (
  <span className="agent-working-slot" {...activityAttributes(activity)} aria-hidden="true" />
);

/** The second column of every row, empty for a row without an icon so its label still lines up. */
const Icon = ({ children }: { children?: ReactNode }) => (
  <span className="campaign-row-icon" aria-hidden="true">
    {children}
  </span>
);

/** Before a subagent's icon: the arrow Chat History shows before a subagent's name. */
const Arrow = () => (
  <span className="campaign-row-arrow" aria-hidden="true">
    {SUBAGENT_ARROW}
  </span>
);

/**
 * A row's name, then a dot in the row's own text color while its chat has a reply the person has
 * not read. The row's accessible name says Unread.
 */
const Name = ({ label, unread = false }: { label: string; unread?: boolean | undefined }) => (
  <>
    <span className="campaign-row-name">{label}</span>
    {unread && <span className="campaign-unread" aria-hidden="true" />}
  </>
);

/** The chevron at a row's right edge that opens and closes what is under it. */
function Toggle({
  open,
  label,
  controls,
  onToggle,
}: {
  open: boolean;
  label: string;
  /** The list it opens, named only while that list is drawn. */
  controls?: string | undefined;
  onToggle(open: boolean): void;
}) {
  return (
    <button
      type="button"
      className="campaign-toggle"
      aria-label={`${open ? "Collapse" : "Expand"} ${label}`}
      aria-expanded={open}
      aria-controls={controls}
      onClick={() => onToggle(!open)}
    >
      <ChevronDown aria-hidden="true" />
    </button>
  );
}

const agentIcon = (row: AgentRowModel) => {
  if (row.kind === "owner") return <Flag />;
  if (row.kind === "orchestrator") return <Orchestrate />;
  const url = row.handle && handleIconUrl(row.handle);
  return url ? <img src={url} alt="" width={16} height={16} /> : null;
};

/** The Campaign Manager, an assistant or a subagent, with the subagents it started under it. */
function AgentLine({
  row,
  selected,
  disabled,
  open,
  onToggle,
  onOpen,
  onChild,
  nested = false,
}: {
  row: AgentRowModel;
  selected: CampaignRow | undefined;
  disabled: boolean;
  open: boolean;
  onToggle(open: boolean): void;
  onOpen(): void;
  onChild(runId: string): void;
  nested?: boolean;
}) {
  const listId = useId();
  const activity = agentActivity(row.state === "working", row.monitoring);
  const detail = STATE[row.state];
  // The detail already says Working; the tooltip names only what the row does not show.
  const unsaid = activityLabel(activity) === detail ? agentActivity(false, 0) : activity;
  const chosen = !!selected && !!row.row && rowKey(selected) === rowKey(row.row);
  const children = shownChildren(row, open, selected);
  return (
    <li className="campaign-agent" data-kind={row.kind} data-nested={nested || undefined}>
      <div className="campaign-line">
        <button
          type="button"
          className="campaign-row"
          data-tooltip={activityTooltip(unsaid, row.handle?.name)}
          aria-label={named(row.label, detail, activityLabel(unsaid), row.unread && "Unread")}
          aria-current={chosen || undefined}
          disabled={disabled && row.kind !== "subagent"}
          onClick={onOpen}
        >
          <Loader activity={activity} />
          {nested && <Arrow />}
          <Icon>{agentIcon(row)}</Icon>
          <Name label={row.label} unread={row.unread} />
          {detail && <span className="campaign-row-detail">{detail}</span>}
        </button>
        {row.children.length > 0 && (
          <Toggle
            open={open}
            label={row.label}
            controls={children.length > 0 ? listId : undefined}
            onToggle={onToggle}
          />
        )}
      </div>
      {children.length > 0 && (
        <ul className="campaign-rows" id={listId} aria-label={`Subagents of ${row.label}`}>
          {children.map((child) => (
            <AgentLine
              key={child.key}
              row={child}
              selected={selected}
              disabled={disabled}
              open={false}
              onToggle={() => {}}
              onOpen={() => child.id && onChild(child.id)}
              onChild={onChild}
              nested
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** A pull request: its number and title, checks passed of all, and a bar of them under it. */
function PullLine({
  pull,
  working,
  selected,
  onOpen,
}: {
  pull: CampaignPull;
  /** It is being worked on, so its loader spins and its bar pulses. */
  working: boolean;
  selected: boolean;
  onOpen(): void;
}) {
  const checks = checkCounts(pull);
  const pulse = usePulse(working, !checks?.passed);
  const status = pullStatus(pull);
  // The bar says that checks run; anything else is said in words.
  const shown = status === "Open" || (checks && status === "Checks running") ? undefined : status;
  const name = `#${pull.number} ${pull.title}`;
  return (
    <li>
      <button
        type="button"
        className="campaign-row campaign-box"
        aria-label={named(
          name,
          status,
          checks && `${checks.passed} of ${checks.total} checks passed`,
        )}
        aria-current={selected || undefined}
        title={pull.title}
        onClick={onOpen}
      >
        <span className="campaign-box-heading">
          <Loader activity={agentActivity(working, 0)} />
          <Icon>
            <Branch />
          </Icon>
          <Name label={name} />
          <span className="campaign-row-detail">
            {[shown, checks && `${checks.passed}/${checks.total}`].filter(Boolean).join(" ")}
          </span>
        </span>
        {checks && (
          <span className="campaign-bar" {...pulse}>
            <span
              className="campaign-bar-fill"
              style={{ inlineSize: `${(checks.passed / checks.total) * 100}%` }}
            />
          </span>
        )}
      </button>
    </li>
  );
}

/** A task: its title, status and steps done of all, and a segment for each step under it. */
function TaskLine({
  task,
  working,
  running,
  selected,
  onOpen,
}: {
  task: CampaignTaskFile;
  /** It is being worked on, so its bar pulses. */
  working: boolean;
  /** An agent is at work on it now, so its loader spins. */
  running: boolean;
  selected: boolean;
  onOpen(): void;
}) {
  const { boxes, count, share, next, spoken } = stepMarks(task);
  const pulse = usePulse(working, share === 0);
  const paused = taskPaused(task, working, share > 0);
  const detail = task.status === "blocked" ? "Blocked" : undefined;
  const owner = taskOwnerText(task);
  return (
    <li>
      <button
        type="button"
        className="campaign-row campaign-box"
        aria-label={named(task.title, owner && `owned by ${owner}`, detail, spoken)}
        aria-current={selected || undefined}
        title={owner ? `${task.title}\nOwner: ${owner}` : task.title}
        onClick={onOpen}
      >
        <span className="campaign-box-heading">
          <Loader activity={agentActivity(running, 0)} />
          <Icon />
          <Name label={task.title} />
          <span className="campaign-row-detail">{[detail, count].filter(Boolean).join(" ")}</span>
        </span>
        {/* Focus shows the words of the next step; hover names each segment. */}
        {next && <span className="campaign-step-next">{next}</span>}
        {count && (
          <span className="campaign-bar" data-paused={paused ? "" : undefined} {...pulse}>
            {boxes.length ? (
              boxes.map((step, index) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: steps have no id and may repeat.
                  key={index}
                  className="campaign-step"
                  data-done={step.done === true ? "" : undefined}
                  title={step.text}
                />
              ))
            ) : (
              <span className="campaign-bar-fill" style={{ inlineSize: `${share * 100}%` }} />
            )}
          </span>
        )}
      </button>
    </li>
  );
}

/** A fixed label over a part of the campaign, with an Add action at its right when it has one. */
function Section({
  label,
  add,
  children,
}: {
  label: string;
  add?: { label: string; disabled?: boolean; onAdd(): void } | undefined;
  children: ReactNode;
}) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields, not a list's part.
    <div className="campaign-section" role="group" aria-labelledby={id}>
      <div className="campaign-section-heading">
        <h3 id={id} className="campaign-section-label">
          {label}
        </h3>
        {add && (
          <button
            type="button"
            className="campaign-section-add"
            aria-label={add.label}
            data-tooltip={add.label}
            disabled={add.disabled}
            onClick={add.onAdd}
          >
            <Add aria-hidden="true" />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

export interface CampaignCardProps extends Omit<CampaignHandlers, "onOpen"> {
  view: CampaignView;
  /** What of this campaign is shown now. */
  selected: CampaignRow | undefined;
  disabled: boolean;
  /** Unread replies by conversation, for the mark after a row's name. */
  unread?: UnreadCounts | undefined;
  open: boolean;
  onToggle(open: boolean): void;
  /** Whether an agent row lists its subagents, by the row's key. */
  rowOpen(key: string): boolean;
  onRow(key: string, open: boolean): void;
  onOpen(): void;
}

/**
 * One campaign as an accordion: a header row that shows its Home, over its Campaign Manager, its
 * assistants with the subagents they started, its open pull requests and its unfinished tasks.
 */
export function CampaignCard({
  view,
  selected,
  disabled,
  unread,
  open,
  onToggle,
  rowOpen,
  onRow,
  onOpen,
  onOwner,
  onAgent,
  onAssistant,
  onNewAssistant,
  onItem,
}: CampaignCardProps) {
  const bodyId = useId();
  const { summary, agents, waiting, held } = view;
  const campaignId = summary.id;
  const chosen = selected && rowKey(selected);
  const is = (row: CampaignRow) => chosen === rowKey(row);
  const detail = waiting ? STATE.waiting : held ? "Daily limit reached" : undefined;
  // Seen also while the campaign is folded; the name says it in full.
  const attention = waiting ? STATE.waiting : held ? "Limit" : undefined;
  const model = accordionModel(view, unread, selected);
  const atWork = workingRuns(agents);
  const taskFiles = summary.tasks.map(({ task }) => task);
  const agentLine = (row: AgentRowModel, onRowOpen: () => void) => (
    <AgentLine
      key={row.key}
      row={row}
      selected={selected}
      disabled={disabled}
      open={rowOpen(row.key)}
      onToggle={(next) => onRow(row.key, next)}
      onOpen={onRowOpen}
      onChild={onAgent}
    />
  );

  return (
    <article className="campaign-card" aria-label={summary.title}>
      <div className="campaign-line campaign-card-header">
        <button
          type="button"
          className="campaign-row campaign-card-title"
          aria-label={named(summary.title, detail)}
          aria-current={is({ kind: "campaign", campaignId }) || undefined}
          title={detail ? `${summary.title}\n${detail}` : summary.title}
          disabled={disabled}
          onClick={onOpen}
        >
          <Loader activity={agentActivity(model.active, 0)} />
          <Icon>
            <Flag />
          </Icon>
          <Name label={summary.title} />
          {attention && (
            <span className="campaign-attention" aria-hidden="true">
              {attention}
            </span>
          )}
        </button>
        <Toggle
          open={open}
          label={summary.title}
          controls={open ? bodyId : undefined}
          onToggle={onToggle}
        />
      </div>
      <Reveal open={open}>
        <div className="campaign-card-body" id={bodyId}>
          {summary.problem && <ErrorNotice message={summary.problem} />}
          <ul className="campaign-rows">{agentLine(model.manager, () => onOwner(campaignId))}</ul>
          <Section
            label="Assistants"
            add={{ label: "New Assistant", disabled, onAdd: () => onNewAssistant(campaignId) }}
          >
            {model.assistants.length > 0 && (
              <ul className="campaign-rows">
                {model.assistants.map((row) => agentLine(row, () => row.id && onAssistant(row.id)))}
              </ul>
            )}
          </Section>
          <Section label="Pull Requests">
            {model.pulls.length > 0 ? (
              <ul className="campaign-rows">
                {model.pulls.map((pull) => (
                  <PullLine
                    key={`${pull.repository}#${pull.number}`}
                    pull={pull}
                    working={pullWorking(pull, taskFiles, atWork)}
                    selected={is({ kind: "pull", campaignId, number: pull.number })}
                    onOpen={() => onItem({ kind: "pull", campaignId, number: pull.number })}
                  />
                ))}
              </ul>
            ) : (
              <p className="campaign-card-empty">No open pull requests</p>
            )}
          </Section>
          <Section
            label="Tasks"
            add={{ label: "New Task", onAdd: () => onItem({ kind: "new-task", campaignId }) }}
          >
            {model.tasks.length + summary.unreadable.length > 0 ? (
              <ul className="campaign-rows">
                {model.tasks.map((task) => (
                  <TaskLine
                    key={task.id}
                    task={task}
                    working={taskWorking(task, atWork)}
                    running={taskAgentWorking(task, atWork)}
                    selected={is({ kind: "task", campaignId, taskId: task.id })}
                    onOpen={() => onItem({ kind: "task", campaignId, taskId: task.id })}
                  />
                ))}
                {summary.unreadable.map(({ id, problem }) => (
                  <li key={id} className="campaign-row campaign-box" title={problem}>
                    <span className="campaign-box-heading">
                      <Loader activity={agentActivity(false, 0)} />
                      <Icon />
                      <Name label={id} />
                      <span className="campaign-row-detail">Unreadable</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="campaign-card-empty">No open tasks</p>
            )}
          </Section>
        </div>
      </Reveal>
    </article>
  );
}
