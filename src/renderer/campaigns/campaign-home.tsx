import { Bot, Branch, ChartBar, CheckboxChecked, Rule, WarningAlt } from "@carbon/icons-react";
import { Accordion, AccordionItem, ProgressBar } from "@carbon/react";
import { type ReactNode, useId, useState } from "react";
import type { CampaignPull, CampaignTaskFile } from "../../bridge/index.js";
import { activityLabel, agentActivity, spotlightAttributes } from "../agent-activity.js";
import { Button } from "../carbon/button.js";
import { conversationId } from "../chats.js";
import type { OrigamiHandle } from "../handle-icon.js";
import { Icon } from "../icons.js";
import { useTicker } from "../ticker.js";
import { CampaignChatIcon } from "./campaign-chat-icon.js";
import {
  type AgentView,
  type CampaignItem,
  type CampaignView,
  homeWaiting,
  pullStats,
  pullStatus,
  splitPulls,
  splitTasks,
  statText,
  taskBar,
  taskOwnerText,
  taskPaused,
  taskWorking,
  waitingProposals,
  workingRuns,
} from "./campaign-model.js";
import { CampaignSettings, type CampaignSettingsActions } from "./campaign-settings.js";

const STATE = { waiting: "Needs you", working: "Working", idle: undefined } as const;

function Section({
  title,
  icon,
  meta,
  children,
}: {
  title: string;
  icon: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="campaign-home-section" aria-labelledby={id}>
      <div className="campaign-home-card-header">
        {icon}
        <h3 id={id}>{title}</h3>
        {meta && <span className="campaign-home-card-meta">{meta}</span>}
      </div>
      <div className="campaign-home-card-body">{children}</div>
    </section>
  );
}

/** A row that opens what the matching row of its card opens. */
function Row({
  label,
  detail,
  working,
  monitoring = 0,
  handle,
  owner,
  onOpen,
}: {
  label: string;
  detail?: string | undefined;
  working?: boolean | undefined;
  /**
   * Agents it dispatched that are at work. Home lists every agent, so their own rows show that
   * work; this row only says in words that it waits on them.
   */
  monitoring?: number | undefined;
  /** An agent's handle: its icon before the name, and its own name on hover. */
  handle?: OrigamiHandle | undefined;
  owner?: boolean | undefined;
  onOpen(): void;
}) {
  const activity = agentActivity(working ?? false, monitoring);
  // The detail already says Working; only an activity the row does not say gets it in words, on
  // the button the keyboard already reaches.
  const unsaid = activityLabel(activity) === detail ? undefined : activityLabel(activity);
  return (
    <li className="campaign-home-row">
      <CampaignChatIcon owner={owner} handle={handle} />
      <Button
        className="small"
        title={label}
        aria-description={unsaid}
        data-tooltip={unsaid}
        onClick={onOpen}
      >
        {/* The name is cut off in its own box, so the spotlight crosses only what shows. */}
        <span
          className="campaign-home-name"
          {...spotlightAttributes(activity.kind === "working" ? "own" : undefined)}
        >
          {label}
        </span>
      </Button>
      {detail && <span className="campaign-home-detail">{detail}</span>}
    </li>
  );
}

function TaskRow({
  task,
  working,
  onOpen,
}: {
  task: CampaignTaskFile;
  /** It is being worked on (used to distinguish paused progress). */
  working: boolean;
  onOpen(): void;
}) {
  const { value, max, text } = taskBar(task);
  const paused = taskPaused(task, working, value > 0);
  const owner = taskOwnerText(task);
  const percent = `${Math.round((value / max) * 100)}%`;
  return (
    <li className="campaign-home-task" data-paused={paused ? "" : undefined}>
      <div className="campaign-home-task-head">
        <Button className="small" title={task.title} onClick={onOpen}>
          {task.title}
        </Button>
        <span className="campaign-home-task-percent" aria-hidden="true">
          {percent}
        </span>
      </div>
      <ProgressBar
        hideLabel
        size="small"
        label={`Progress of ${task.title}`}
        helperText={owner ? `${text}, owned by ${owner}` : text}
        value={value}
        max={max}
      />
    </li>
  );
}

function PullGroup({
  title,
  empty,
  pulls,
  open,
  onToggle,
  onOpen,
}: {
  title: string;
  empty: string;
  pulls: readonly CampaignPull[];
  open: boolean;
  onToggle(open: boolean): void;
  onOpen(number: number): void;
}) {
  return (
    <AccordionItem
      title={`${title} (${pulls.length})`}
      open={open}
      onHeadingClick={({ isOpen }) => onToggle(isOpen)}
    >
      {pulls.length ? (
        <ul className="campaign-home-rows">
          {pulls.map((pull) => (
            <Row
              key={`${pull.repository}#${pull.number}`}
              label={`PR ${pull.number} - ${pull.title}`}
              detail={pullStatus(pull)}
              onOpen={() => onOpen(pull.number)}
            />
          ))}
        </ul>
      ) : (
        <p className="campaign-home-empty">{empty}</p>
      )}
    </AccordionItem>
  );
}

function Stats({ pulls, now }: { pulls: readonly CampaignPull[]; now: number | undefined }) {
  // The last 24 hours move with the clock, also while nothing else on the page changes.
  const ticked = useTicker(now === undefined, 60_000);
  const stats = pullStats(pulls, now ?? ticked);
  const rows = [
    ["PRs/hour", stats?.perHour, 2],
    ["PRs/day", stats?.perDay, 1],
  ] as const;
  return (
    <dl className="campaign-home-stats">
      {rows.map(([name, value, digits]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>
            <span aria-hidden={value === undefined || undefined}>{statText(value, digits)}</span>
            {value === undefined && <span className="cds--visually-hidden">Unknown</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export interface CampaignHomeProps {
  /** Only the standalone page has a banner and campaign settings. */
  settings?: CampaignSettingsActions | undefined;
  view: CampaignView;
  /** Questions and confirmations that wait on the person, as the Work Owner's chat shows them. */
  questions?: ReactNode;
  /** The campaign's Rules card, at the top of the right column (A-011). */
  rules?: ReactNode;
  /** The clock the stats are counted at; the local clock when absent. */
  now?: number | undefined;
  /** Opens the Work Owner's chat, started first when the campaign has none yet. */
  onOwner(): void;
  onAgent(runId: string): void;
  onAssistant(assistantId: string): void;
  onItem(item: CampaignItem): void;
}

/**
 * What a campaign holds, shown in the chat's place when its name on its card is chosen: its
 * agents, tasks with their progress, pull requests and how fast they merge.
 */
export function CampaignHome({
  settings,
  view,
  questions,
  rules,
  now,
  onOwner,
  onAgent,
  onAssistant,
  onItem,
}: CampaignHomeProps) {
  const { summary, held } = view;
  const [editing, setEditing] = useState(false);
  const campaignId = summary.id;
  const [closed, setClosed] = useState({ open: false, closed: true });
  // A campaign whose Work Owner has no chat yet still lists it, so the chat stays in reach.
  const ownerId = view.owner && conversationId(view.owner);
  const owned = !!ownerId && view.agents.some(({ id }) => id === ownerId);
  const isOwner = (agent: Pick<AgentView, "id" | "label" | "handle">) =>
    agent.id === ownerId || (!ownerId && !agent.handle && agent.label === "Work Owner");
  const activeAgentList = view.agents.filter((agent) => !agent.archived);
  const archivedAgentList = view.agents.filter((agent) => agent.archived);
  const agentRows = [...activeAgentList, ...archivedAgentList];
  const { open, finished } = splitTasks(summary);
  const taskRows = [...open, ...finished];
  const atWork = workingRuns(view.agents);
  const pulls = splitPulls(summary.pullRequests);
  const waiting = homeWaiting(view);
  /** An assistant's shape handle, or a side chat's animal handle. */
  const memberHandle = (id: string) => {
    const assistant = view.assistants.find(({ agent }) => agent.id === id)?.agent;
    if (assistant) return assistant.handle;
    return view.sideChats?.find(({ agent }) => agent.id === id)?.agent.agentHandle;
  };
  const proposals = waitingProposals(summary);
  const waitingIcon = (entry: (typeof waiting)[number]) => {
    if (entry.kind === "assistant") return { handle: memberHandle(entry.id), owner: false };
    const agent = view.agents.find(({ id }) => id === entry.id);
    return {
      handle: agent?.handle,
      owner: agent && isOwner(agent),
    };
  };
  // Side chats are agents the person talks with, so they count with the rest.
  const sideChats = view.sideChats ?? [];
  const activeAgents = activeAgentList.length + (owned ? 0 : 1) + sideChats.length;
  const workingAgents =
    activeAgentList.filter((agent) => agent.state === "working").length +
    sideChats.filter(({ state }) => state === "working").length;
  const agentRatio = `${workingAgents}/${activeAgents}`;
  return (
    <section
      className={settings ? "campaign-document campaign-home" : "campaign-home"}
      aria-label={`${summary.title} home`}
    >
      {settings && (
        <header className="campaign-home-banner">
          <h2>
            <span aria-hidden="true">CAMPAIGN</span>
            {summary.title}
          </h2>
          <Button
            className="icon-button campaign-settings-button"
            aria-label="Campaign Settings"
            title="Campaign Settings"
            aria-haspopup="dialog"
            onClick={() => setEditing(true)}
          >
            <Icon name="settings" />
          </Button>
          {editing && (
            <CampaignSettings
              {...settings}
              title={summary.title}
              limits={summary.limits}
              onClose={() => setEditing(false)}
            />
          )}
        </header>
      )}
      {(held || waiting.length > 0 || questions || proposals.length > 0) && (
        <Section title="Needs You" icon={<WarningAlt size={16} aria-hidden="true" />}>
          {held && <p className="campaign-home-empty">Daily limit reached</p>}
          {waiting.length > 0 && (
            <ul className="campaign-home-rows">
              {waiting.map((entry) => {
                const { handle, owner } = waitingIcon(entry);
                return (
                  <Row
                    key={`${entry.kind}:${entry.id}`}
                    label={entry.label}
                    handle={handle}
                    owner={owner}
                    detail={STATE.waiting}
                    onOpen={() => (entry.kind === "agent" ? onAgent : onAssistant)(entry.id)}
                  />
                );
              })}
            </ul>
          )}
          {proposals.length > 0 && (
            <ul className="campaign-home-rows">
              {proposals.map((proposal) => {
                // A-007: each proposal waiting on the person, linked to the chat with its card.
                const { chat } = proposal;
                return (
                  <Row
                    key={`rule:${proposal.id}`}
                    label={`Rule proposal from ${proposal.agent}`}
                    handle={chat.kind === "assistant" ? memberHandle(chat.id) : view.owner?.handle}
                    owner={chat.kind === "owner"}
                    detail={proposal.state === "stale" ? "Out of date" : STATE.waiting}
                    onOpen={() => (chat.kind === "owner" ? onOwner() : onAssistant(chat.id))}
                  />
                );
              })}
            </ul>
          )}
          {questions}
        </Section>
      )}
      <div className="campaign-home-columns">
        <div className="campaign-home-column">
          <Section
            title="Agents"
            icon={<Bot size={16} aria-hidden="true" />}
            meta={
              <span
                className="campaign-home-agent-count"
                role="img"
                title="Working agents / active agents"
                aria-label={`Working agents / active agents: ${agentRatio}`}
              >
                <Icon name="ai-agent" />
                {agentRatio}
              </span>
            }
          >
            <ul className="campaign-home-rows">
              {!owned && <Row label="Work Owner" owner working={false} onOpen={onOwner} />}
              {agentRows.map((agent) => (
                <Row
                  key={agent.id}
                  label={agent.label}
                  handle={agent.handle}
                  owner={isOwner(agent)}
                  working={agent.state === "working"}
                  monitoring={agent.monitoring}
                  detail={STATE[agent.state]}
                  onOpen={() => onAgent(agent.id)}
                />
              ))}
              {sideChats.map(({ agent, state, monitoring }) => (
                <Row
                  key={`side:${agent.id}`}
                  label={agent.name}
                  handle={agent.agentHandle}
                  working={state === "working"}
                  monitoring={monitoring}
                  detail={STATE[state]}
                  onOpen={() => onAssistant(agent.id)}
                />
              ))}
            </ul>
          </Section>
          <Section title="Tasks" icon={<CheckboxChecked size={16} aria-hidden="true" />}>
            {taskRows.length > 0 ? (
              <ul className="campaign-home-rows">
                {taskRows.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    working={taskWorking(task, atWork)}
                    onOpen={() => onItem({ kind: "task", campaignId, taskId: task.id })}
                  />
                ))}
              </ul>
            ) : (
              <p className="campaign-home-empty">No tasks yet</p>
            )}
          </Section>
        </div>
        <div className="campaign-home-column">
          {rules && (
            <Section title="Rules" icon={<Rule size={16} aria-hidden="true" />}>
              {rules}
            </Section>
          )}
          <Section title="Pull Requests" icon={<Branch size={16} aria-hidden="true" />}>
            {summary.pullRequests.length ? (
              <div className="campaign-home-pulls">
                <Accordion size="sm">
                  <PullGroup
                    title="Open"
                    empty="No open pull requests"
                    pulls={pulls.open}
                    open={!closed.open}
                    onToggle={(isOpen) => setClosed((now) => ({ ...now, open: !isOpen }))}
                    onOpen={(number) => onItem({ kind: "pull", campaignId, number })}
                  />
                  <PullGroup
                    title="Closed"
                    empty="No closed pull requests"
                    pulls={pulls.closed}
                    open={!closed.closed}
                    onToggle={(isOpen) => setClosed((now) => ({ ...now, closed: !isOpen }))}
                    onOpen={(number) => onItem({ kind: "pull", campaignId, number })}
                  />
                </Accordion>
              </div>
            ) : (
              <p className="campaign-home-empty">No pull requests yet</p>
            )}
          </Section>
          <Section title="Stats" icon={<ChartBar size={16} aria-hidden="true" />}>
            <Stats pulls={summary.pullRequests} now={now} />
          </Section>
        </div>
      </div>
    </section>
  );
}
