import { Accordion, AccordionItem, ProgressBar } from "@carbon/react";
import { type ReactNode, useId, useState } from "react";
import type { WorkstreamPull, WorkstreamTaskFile } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { conversationId } from "../chats.js";
import { useTicker } from "../ticker.js";
import {
  homeRows,
  homeWaiting,
  pullStats,
  pullStatus,
  repositoryText,
  splitPulls,
  splitTasks,
  statText,
  taskBar,
  type WorkstreamItem,
  type WorkstreamView,
} from "./workstream-model.js";

const STATE = { waiting: "Needs you", working: "Working", idle: undefined } as const;

/** The project's repository under the workstream's name; nothing until it is known. */
export function HomeRepository({ repository }: { repository: string | undefined }) {
  return repository ? (
    <p className="workstream-home-repository">{repositoryText(repository)}</p>
  ) : null;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="workstream-home-section" aria-labelledby={id}>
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
    <Button className="small workstream-home-more" aria-expanded={all} onClick={onToggle}>
      {all ? "Show Fewer" : `Show All (${total})`}
    </Button>
  );
}

/** A row that opens what the matching row of its card opens. */
function Row({
  label,
  detail,
  working,
  onOpen,
}: {
  label: string;
  detail?: string | undefined;
  working?: boolean | undefined;
  onOpen(): void;
}) {
  return (
    <li className="workstream-home-row">
      {working !== undefined && (
        <span
          className="agent-working-slot"
          data-working={working ? "" : undefined}
          aria-hidden="true"
        />
      )}
      <Button className="small" title={label} onClick={onOpen}>
        {label}
      </Button>
      {detail && <span className="workstream-home-detail">{detail}</span>}
    </li>
  );
}

function TaskRow({ task, onOpen }: { task: WorkstreamTaskFile; onOpen(): void }) {
  const { value, max, text } = taskBar(task);
  return (
    <li className="workstream-home-task">
      <Button className="small" title={task.title} onClick={onOpen}>
        {task.title}
      </Button>
      <ProgressBar
        hideLabel
        size="small"
        label={`Progress of ${task.title}`}
        helperText={text}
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
  pulls: readonly WorkstreamPull[];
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
        <ul className="workstream-home-rows">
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
        <p className="workstream-home-empty">{empty}</p>
      )}
      <More hidden={hidden} all={all} total={pulls.length} onToggle={() => setAll(!all)} />
    </AccordionItem>
  );
}

function Stats({ pulls, now }: { pulls: readonly WorkstreamPull[]; now: number | undefined }) {
  // The last 24 hours move with the clock, also while nothing else on the page changes.
  const ticked = useTicker(now === undefined, 60_000);
  const stats = pullStats(pulls, now ?? ticked);
  const rows = [
    ["PRs/hour", stats?.perHour, 2],
    ["PRs/day", stats?.perDay, 1],
  ] as const;
  return (
    <dl className="workstream-home-stats">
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

export interface WorkstreamHomeProps {
  view: WorkstreamView;
  /** Questions and confirmations that wait on the person, as the Work Owner's chat shows them. */
  questions?: ReactNode;
  /** The clock the stats are counted at; the local clock when absent. */
  now?: number | undefined;
  /** Opens the Work Owner's chat, started first when the workstream has none yet. */
  onOwner(): void;
  onAgent(runId: string): void;
  onAssistant(assistantId: string): void;
  onItem(item: WorkstreamItem): void;
}

/**
 * What a workstream holds, shown in the chat's place when its name on its card is chosen: its
 * agents, tasks with their progress, pull requests and how fast they merge.
 */
export function WorkstreamHome({
  view,
  questions,
  now,
  onOwner,
  onAgent,
  onAssistant,
  onItem,
}: WorkstreamHomeProps) {
  const { summary, held } = view;
  const workstreamId = summary.id;
  const [allAgents, setAllAgents] = useState(false);
  const [allTasks, setAllTasks] = useState(false);
  const [closed, setClosed] = useState({ open: false, closed: true });
  // A workstream whose Work Owner has no chat yet still lists it, so the chat stays in reach.
  const ownerId = view.owner && conversationId(view.owner);
  const owned = !!ownerId && view.agents.some(({ id }) => id === ownerId);
  const agents = homeRows(
    view.agents.filter((agent) => !agent.archived),
    view.agents.filter((agent) => agent.archived),
    allAgents,
  );
  const { open, finished } = splitTasks(summary);
  const tasks = homeRows(open, finished, allTasks);
  const pulls = splitPulls(summary.pullRequests);
  const waiting = homeWaiting(view);
  return (
    <section className="workstream-home" aria-label={`${summary.title} home`}>
      {(held || waiting.length > 0 || questions) && (
        <Section title="Needs You">
          {held && <p className="workstream-home-empty">Daily limit reached</p>}
          {waiting.length > 0 && (
            <ul className="workstream-home-rows">
              {waiting.map((entry) => (
                <Row
                  key={`${entry.kind}:${entry.id}`}
                  label={entry.label}
                  detail={STATE.waiting}
                  onOpen={() => (entry.kind === "agent" ? onAgent : onAssistant)(entry.id)}
                />
              ))}
            </ul>
          )}
          {questions}
        </Section>
      )}
      <div className="workstream-home-columns">
        <div className="workstream-home-column">
          <Section title="Agents">
            <ul className="workstream-home-rows">
              {!owned && <Row label="Work Owner" working={false} onOpen={onOwner} />}
              {agents.rows.map((agent) => (
                <Row
                  key={agent.id}
                  label={agent.label}
                  working={agent.state === "working"}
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
              <ul className="workstream-home-rows">
                {tasks.rows.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    onOpen={() => onItem({ kind: "task", workstreamId, taskId: task.id })}
                  />
                ))}
              </ul>
            ) : (
              <p className="workstream-home-empty">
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
        <div className="workstream-home-column">
          <Section title="Pull Requests">
            {summary.pullRequests.length ? (
              <Accordion size="sm">
                <PullGroup
                  title="Open"
                  empty="No open pull requests"
                  pulls={pulls.open}
                  open={!closed.open}
                  onToggle={(isOpen) => setClosed((now) => ({ ...now, open: !isOpen }))}
                  onOpen={(number) => onItem({ kind: "pull", workstreamId, number })}
                />
                <PullGroup
                  title="Closed"
                  empty="No closed pull requests"
                  pulls={pulls.closed}
                  open={!closed.closed}
                  onToggle={(isOpen) => setClosed((now) => ({ ...now, closed: !isOpen }))}
                  onOpen={(number) => onItem({ kind: "pull", workstreamId, number })}
                />
              </Accordion>
            ) : (
              <p className="workstream-home-empty">No pull requests yet</p>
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
