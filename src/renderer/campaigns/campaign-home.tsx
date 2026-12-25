import { Accordion, AccordionItem, ProgressBar } from "@carbon/react";
import { type ReactNode, useId, useState } from "react";
import type { CampaignPull, CampaignTaskFile } from "../../bridge/index.js";
import { activityAttributes, activityLabel, agentActivity } from "../agent-activity.js";
import { Button } from "../carbon/button.js";
import { conversationId } from "../chats.js";
import { handleIconUrl, type OrigamiHandle, workOwnerIconUrl } from "../handle-icon.js";
import { useTicker } from "../ticker.js";
import {
  type AgentView,
  type CampaignItem,
  type CampaignView,
  homeRows,
  homeWaiting,
  pullStats,
  pullStatus,
  repositoryText,
  splitPulls,
  splitTasks,
  statText,
  taskBar,
  taskOwnerText,
  taskPaused,
  taskWorking,
  workingRuns,
} from "./campaign-model.js";
import { usePulse } from "./campaign-pulse.js";

const STATE = { waiting: "Needs you", working: "Working", idle: undefined } as const;

/** The project's repository under the campaign's name; nothing until it is known. */
export function HomeRepository({ repository }: { repository: string | undefined }) {
  return repository ? (
    <p className="campaign-home-repository">{repositoryText(repository)}</p>
  ) : null;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="campaign-home-section" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  );
}

/** Shows the rest of a list that was cut off, and cuts it off again. */
function More({
  hidden,
  all,
  total,
  onToggle,
}: {
  hidden: number;
  all: boolean;
  total: number;
  onToggle(): void;
}) {
  if (!hidden && !all) return null;
  return (
    <Button className="small campaign-home-more" aria-expanded={all} onClick={onToggle}>
      {all ? "Show Fewer" : `Show All (${total})`}
    </Button>
  );
}

/** A row that opens what the matching row of its card opens. */
function Row({
  label,
  detail,
  working,
  monitoring = 0,
  handle,
  iconUrl,
  onOpen,
}: {
  label: string;
  detail?: string | undefined;
  working?: boolean | undefined;
  /** Agents it dispatched that are at work: the diamond shows while it waits on them. */
  monitoring?: number | undefined;
  /** A subagent's or assistant's handle: its icon before the name, and its own name on hover. */
  handle?: OrigamiHandle | undefined;
  /** An icon before the name for a row without a handle. */
  iconUrl?: string | undefined;
  onOpen(): void;
}) {
  const icon = (handle && handleIconUrl(handle)) || iconUrl;
  const activity = agentActivity(working ?? false, monitoring);
  // The detail already says Working; only an activity the row does not show gets a tooltip.
  const unsaid = activityLabel(activity) === detail ? undefined : activityLabel(activity);
  return (
    <li className="campaign-home-row">
      {working !== undefined &&
        (unsaid ? (
          <span
            className="agent-working-slot"
            {...activityAttributes(activity)}
            role="img"
            aria-label={unsaid}
            data-tooltip={unsaid}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard access exposes the activity tooltip.
            tabIndex={0}
          />
        ) : (
          <span
            className="agent-working-slot"
            {...activityAttributes(activity)}
            aria-hidden="true"
          />
        ))}
      {icon && (
        <img
          className="campaign-row-icon"
          src={icon}
          alt=""
          width={16}
          height={16}
          data-tooltip={handle?.name}
        />
      )}
      <Button className="small" title={label} onClick={onOpen}>
        {label}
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
  /** It is being worked on, so its bar pulses. */
  working: boolean;
  onOpen(): void;
}) {
  const { value, max, text } = taskBar(task);
  const pulse = usePulse(working, value === 0);
  const paused = taskPaused(task, working, value > 0);
  const owner = taskOwnerText(task);
  return (
    <li className="campaign-home-task" data-paused={paused ? "" : undefined} {...pulse}>
      <Button className="small" title={task.title} onClick={onOpen}>
        {task.title}
      </Button>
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
  const [all, setAll] = useState(false);
  const { rows, hidden } = homeRows(pulls, [], all);
  return (
    <AccordionItem
      title={`${title} (${pulls.length})`}
      open={open}
      onHeadingClick={({ isOpen }) => onToggle(isOpen)}
    >
      {pulls.length ? (
        <ul className="campaign-home-rows">
          {rows.map((pull) => (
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
      <More hidden={hidden} all={all} total={pulls.length} onToggle={() => setAll(!all)} />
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
  view: CampaignView;
  /** Questions and confirmations that wait on the person, as the Work Owner's chat shows them. */
  questions?: ReactNode;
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
  view,
  questions,
  now,
  onOwner,
  onAgent,
  onAssistant,
  onItem,
}: CampaignHomeProps) {
  const { summary, held } = view;
  const campaignId = summary.id;
  const [allAgents, setAllAgents] = useState(false);
  const [allTasks, setAllTasks] = useState(false);
  const [closed, setClosed] = useState({ open: false, closed: true });
  // A campaign whose Work Owner has no chat yet still lists it, so the chat stays in reach.
  const ownerId = view.owner && conversationId(view.owner);
  const owned = !!ownerId && view.agents.some(({ id }) => id === ownerId);
  const isOwner = (agent: Pick<AgentView, "id" | "label" | "handle">) =>
    agent.id === ownerId || (!ownerId && !agent.handle && agent.label === "Work Owner");
  const agents = homeRows(
    view.agents.filter((agent) => !agent.archived),
    view.agents.filter((agent) => agent.archived),
    allAgents,
  );
  const { open, finished } = splitTasks(summary);
  const tasks = homeRows(open, finished, allTasks);
  const atWork = workingRuns(view.agents);
  const pulls = splitPulls(summary.pullRequests);
  const waiting = homeWaiting(view);
  const waitingIcon = (entry: (typeof waiting)[number]) => {
    if (entry.kind === "assistant") {
      const assistant = view.assistants.find(({ agent }) => agent.id === entry.id)?.agent;
      return { handle: assistant?.handle, iconUrl: undefined };
    }
    const agent = view.agents.find(({ id }) => id === entry.id);
    return {
      handle: agent?.handle,
      iconUrl: agent && isOwner(agent) ? workOwnerIconUrl : undefined,
    };
  };
  return (
    <section className="campaign-home" aria-label={`${summary.title} home`}>
      {(held || waiting.length > 0 || questions) && (
        <Section title="Needs You">
          {held && <p className="campaign-home-empty">Daily limit reached</p>}
          {waiting.length > 0 && (
            <ul className="campaign-home-rows">
              {waiting.map((entry) => {
                const { handle, iconUrl } = waitingIcon(entry);
                return (
                  <Row
                    key={`${entry.kind}:${entry.id}`}
                    label={entry.label}
                    handle={handle}
                    iconUrl={iconUrl}
                    detail={STATE.waiting}
                    onOpen={() => (entry.kind === "agent" ? onAgent : onAssistant)(entry.id)}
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
          <Section title="Agents">
            <ul className="campaign-home-rows">
              {!owned && (
                <Row
                  label="Work Owner"
                  iconUrl={workOwnerIconUrl}
                  working={false}
                  onOpen={onOwner}
                />
              )}
              {agents.rows.map((agent) => (
                <Row
                  key={agent.id}
                  label={agent.label}
                  handle={agent.handle}
                  iconUrl={isOwner(agent) ? workOwnerIconUrl : undefined}
                  working={agent.state === "working"}
                  monitoring={agent.monitoring}
                  detail={STATE[agent.state]}
                  onOpen={() => onAgent(agent.id)}
                />
              ))}
            </ul>
            <More
              hidden={agents.hidden}
              all={allAgents}
              total={view.agents.length}
              onToggle={() => setAllAgents(!allAgents)}
            />
          </Section>
          <Section title="Tasks">
            {tasks.rows.length > 0 ? (
              <ul className="campaign-home-rows">
                {tasks.rows.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    working={taskWorking(task, atWork)}
                    onOpen={() => onItem({ kind: "task", campaignId, taskId: task.id })}
                  />
                ))}
              </ul>
            ) : (
              <p className="campaign-home-empty">
                {finished.length ? "No open tasks" : "No tasks yet"}
              </p>
            )}
            <More
              hidden={tasks.hidden}
              all={allTasks}
              total={open.length + finished.length}
              onToggle={() => setAllTasks(!allTasks)}
            />
          </Section>
        </div>
        <div className="campaign-home-column">
          <Section title="Pull Requests">
            {summary.pullRequests.length ? (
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
            ) : (
              <p className="campaign-home-empty">No pull requests yet</p>
            )}
          </Section>
          <Section title="Stats">
            <Stats pulls={summary.pullRequests} now={now} />
          </Section>
        </div>
      </div>
    </section>
  );
}
