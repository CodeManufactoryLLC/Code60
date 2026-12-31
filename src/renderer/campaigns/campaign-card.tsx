import { Add, Bot, Branch, Chat, CheckboxChecked, ChevronRight, Forum } from "@carbon/icons-react";
import { Accordion } from "@carbon/react";
import { type ReactNode, useId } from "react";
import type { CampaignPull, CampaignTaskFile } from "../../bridge/index.js";
import {
  activityLabel,
  activityTooltip,
  agentActivity,
  spotlightAttributes,
} from "../agent-activity.js";
import { ErrorNotice } from "../error-notice.js";
import { handleIconUrl } from "../handle-icon.js";
import campaignIconUrl from "../handle-icons/campaign.png";
import {
  type ActivityNode,
  CAMPAIGN_MANAGER_WORKING_TEXT,
  INHERITED_ACTIVITY_TEXT,
  type ShownActivity,
  shownActivity,
} from "../inherited-activity.js";
import {
  type AgentRowModel,
  accordionModel,
  shownChildren,
  type UnreadCounts,
} from "./campaign-accordion.js";
import type { AccordionSection } from "./campaign-accordion-state.js";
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

const OPEN_HOME = "Open Campaign Home";

const named = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(", ");

/** The first column of every row, empty for a row without an icon so its label still lines up. */
const Icon = ({ children }: { children?: ReactNode }) => (
  <span className="campaign-row-icon" aria-hidden="true">
    {children}
  </span>
);

const UnreadDot = () => (
  <svg className="campaign-unread" viewBox="0 0 6 6" aria-hidden="true" focusable="false">
    <circle cx="3" cy="3" r="3" />
  </svg>
);

/**
 * A row's name, then a dot in the row's own text color while its chat has a reply the person has
 * not read. The row's accessible name says Unread. The name carries the spotlight while the row
 * works, or while something folded away inside it does.
 */
const Name = ({
  label,
  unread = false,
  shown,
}: {
  label: string;
  unread?: boolean | undefined;
  shown?: ShownActivity;
}) => (
  <>
    <span className="campaign-row-name" {...spotlightAttributes(shown)}>
      {label}
    </span>
    {unread && <UnreadDot />}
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
      <ChevronRight className="cds--accordion__arrow" aria-hidden="true" />
    </button>
  );
}

/** A row or a section whose own work is `own`, with nothing nested in it. */
const leaf = (own: boolean): ActivityNode => ({ own });

/**
 * An agent's row as the inherited rule sees it. Its subagents are hidden while it is closed,
 * except one that waits on the person. Agents it waits on count as work folded
 * away inside it; a row that lists no subagents has nothing to open, so it counts as closed.
 */
function agentNode(row: AgentRowModel, open: boolean): ActivityNode {
  const kept = shownChildren(row, false);
  const child = (each: AgentRowModel) => leaf(each.state === "working");
  return {
    own: row.state === "working",
    open: row.children.length > 0 && open,
    children: row.children.filter((each) => !kept.includes(each)).map(child),
    kept: kept.map(child),
    hidden: row.monitoring > 0,
  };
}

const agentIcon = (row: AgentRowModel) => {
  const url = row.handle && handleIconUrl(row.handle);
  return url ? <img src={url} alt="" width={16} height={16} /> : null;
};

/** An assistant or a side chat row (its subagents live in Campaign Home and the Sidecar Subagents tab). */
function AgentLine({
  row,
  selected,
  keptChats,
  disabled,
  onOpen,
}: {
  row: AgentRowModel;
  selected: CampaignRow | undefined;
  keptChats?: ReadonlySet<string> | undefined;
  disabled: boolean;
  onOpen(): void;
}) {
  const activity = agentActivity(row.state === "working", row.monitoring);
  const detail = STATE[row.state];
  // The detail already says Working; the tooltip names only what the row does not show.
  const unsaid = activityLabel(activity) === detail ? agentActivity(false, 0) : activity;
  const chosen = !!selected && !!row.row && rowKey(selected) === rowKey(row.row);
  // Subagents are not expanded in the sidebar, so inherited working activity shows on the parent row.
  const shown = shownActivity(agentNode(row, false));
  // In words: what it waits on, or failing that, that something under it is at work.
  const inside =
    shown === "inherited" && activity.kind !== "monitoring" ? INHERITED_ACTIVITY_TEXT : undefined;
  return (
    <li className="campaign-agent" data-kind={row.kind}>
      <div className="campaign-line">
        <button
          type="button"
          className="campaign-row"
          data-chat-tab-choice=""
          data-kept-tab={row.chatId && keptChats?.has(row.chatId) ? "" : undefined}
          // The state word leads the tooltip, since a narrow sidebar hides it on the row.
          data-tooltip={
            [detail, inside, activityTooltip(unsaid, row.handle?.name)]
              .filter(Boolean)
              .join(" · ") || undefined
          }
          aria-label={named(
            row.label,
            detail,
            activityLabel(unsaid),
            inside,
            row.unread && "Unread",
          )}
          aria-current={chosen || undefined}
          disabled={disabled && row.kind !== "subagent"}
          onClick={onOpen}
        >
          <Icon>{agentIcon(row)}</Icon>
          <Name label={row.label} unread={row.unread} shown={shown} />
          {detail && <span className="campaign-row-detail">{detail}</span>}
        </button>
      </div>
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
  /** It is being worked on, so its name shows the spotlight and its bar pulses. */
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
          <Icon>
            <Branch />
          </Icon>
          <Name label={name} shown={shownActivity(leaf(working))} />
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
  /** It is being worked on (used to distinguish paused progress). */
  working: boolean;
  /** An agent is at work on it now, so its name shows the spotlight. */
  running: boolean;
  selected: boolean;
  onOpen(): void;
}) {
  const { boxes, count, share, next, spoken } = stepMarks(task);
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
          <Icon />
          <Name label={task.title} shown={shownActivity(leaf(running))} />
          <span className="campaign-row-detail">{[detail, count].filter(Boolean).join(" ")}</span>
        </span>
        {/* Focus shows the words of the next step; hover names each segment. */}
        {next && <span className="campaign-step-next">{next}</span>}
        {count && (
          <span className="campaign-bar" data-paused={paused ? "" : undefined}>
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

/**
 * Use Carbon's accordion markup with a controlled heading. AccordionItem hides all content
 * when closed, but chats waiting for an answer stay visible. Add is a separate button.
 */
function Section({
  label,
  icon,
  open,
  shown,
  nested = false,
  unread = false,
  onToggle,
  add,
  children,
}: {
  label: string;
  icon: ReactNode;
  open: boolean;
  /** What its label shows: the work of rows it hides while folded. */
  shown?: ShownActivity;
  nested?: boolean;
  unread?: boolean;
  onToggle(open: boolean): void;
  add?: { label: string; disabled?: boolean; onAdd(): void } | undefined;
  /** What it lists now: all of it while open, and while closed only rows waiting on the person. */
  children: ReactNode;
}) {
  const labelId = useId();
  const bodyId = useId();
  const Heading = nested ? "h4" : "h3";
  const activity = shown === "inherited" ? INHERITED_ACTIVITY_TEXT : undefined;
  const drawn = children !== null && children !== undefined && children !== false;
  return (
    <li
      className={
        open ? "cds--accordion__item cds--accordion__item--active" : "cds--accordion__item"
      }
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields, not a list's part. */}
      <div className="campaign-section" role="group" aria-labelledby={labelId}>
        <div className="campaign-section-heading">
          <Heading className="campaign-section-title">
            <button
              type="button"
              className="campaign-section-toggle cds--accordion__heading"
              aria-expanded={open}
              aria-controls={drawn ? bodyId : undefined}
              aria-description={named(activity, unread && "Unread") || undefined}
              data-tooltip={activity}
              onClick={() => onToggle(!open)}
            >
              <span
                id={labelId}
                className="campaign-section-label cds--accordion__title"
                {...spotlightAttributes(shown)}
              >
                {label}
              </span>
              <Icon>{icon}</Icon>
              {unread && <UnreadDot />}
            </button>
          </Heading>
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
        {drawn && (
          <div className="campaign-section-body" id={bodyId}>
            {children}
          </div>
        )}
      </div>
    </li>
  );
}

export interface CampaignCardProps extends CampaignHandlers {
  view: CampaignView;
  /** What of this campaign is shown now. */
  selected: CampaignRow | undefined;
  /** Conversation IDs that currently have a permanent (kept) tab open. */
  keptChats?: ReadonlySet<string> | undefined;
  disabled: boolean;
  /** Unread replies by conversation, for the mark after a row's name. */
  unread?: UnreadCounts | undefined;
  open: boolean;
  onToggle(open: boolean): void;
  /** Whether an agent row lists its subagents, by the row's key. */
  rowOpen(key: string): boolean;
  onRow(key: string, open: boolean): void;
  /** Whether a section lists its rows; without it, every section is open. */
  sectionOpen?: ((section: AccordionSection) => boolean) | undefined;
  onSection?: ((section: AccordionSection, open: boolean) => void) | undefined;
}

/** The title opens Home, Main Chat opens the manager, and only the chevron folds the campaign. */
export function CampaignCard({
  view,
  selected,
  keptChats,
  disabled,
  unread,
  open,
  onToggle,
  sectionOpen = () => true,
  onSection = () => {},
  onOwner,
  onAssistant,
  onNewAssistant,
  onNewSideChat,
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
  // A folded section hides its rows (including the currently shown row), keeping only agent rows
  // that wait on the person, as a closed agent row still lists its waiting subagents.
  const pullRow = (pull: CampaignPull) =>
    ({ kind: "pull", campaignId, number: pull.number }) as const;
  const taskRow = (task: CampaignTaskFile) =>
    ({ kind: "task", campaignId, taskId: task.id }) as const;
  const keeps = (row: AgentRowModel) =>
    row.state === "waiting" || shownChildren(row, false).length > 0;
  const chatOpen = sectionOpen("chat");
  const assistantsOpen = sectionOpen("assistants");
  const sidesOpen = sectionOpen("sides");
  const pullsOpen = sectionOpen("pulls");
  const tasksOpen = sectionOpen("tasks");
  const assistants = assistantsOpen ? model.assistants : model.assistants.filter(keeps);
  // As Assistants: folded, it lists only the side chats that wait on the person.
  const sideChats = sidesOpen ? model.sideChats : model.sideChats.filter(keeps);
  const pulls = pullsOpen ? model.pulls : [];
  const tasks = tasksOpen ? model.tasks : [];
  const unreadable = tasksOpen ? summary.unreadable : [];
  // What each label shows of the work nested under it (inherited-activity.ts). A folded section
  // hides its rows except the ones it still lists; a closed campaign hides everything.
  const split = <Item,>(
    all: readonly Item[],
    listed: readonly Item[],
    node: (item: Item) => ActivityNode,
  ) => ({
    children: all.filter((item) => !listed.includes(item)).map(node),
    kept: all.filter((item) => listed.includes(item)).map(node),
  });
  const pullWorks = (pull: CampaignPull) => pullWorking(pull, taskFiles, atWork);
  const sections = {
    assistants: {
      own: false,
      open: assistantsOpen,
      ...split(model.assistants, assistants, (row) => agentNode(row, false)),
    },
    sides: {
      own: false,
      open: sidesOpen,
      ...split(model.sideChats, sideChats, (row) => agentNode(row, false)),
    },
    pulls: {
      own: false,
      open: pullsOpen,
      ...split(model.pulls, pulls, (pull) => leaf(pullWorks(pull))),
    },
    tasks: {
      own: false,
      open: tasksOpen,
      ...split(model.tasks, tasks, (task) => leaf(taskAgentWorking(task, atWork))),
    },
  } satisfies Record<Exclude<AccordionSection, "chat">, ActivityNode>;
  const { manager } = model;
  const chatShown = shownActivity({
    own: false,
    open: chatOpen,
    children: [agentNode(manager, false), sections.sides, sections.assistants],
  });
  const chatUnread =
    manager.unread ||
    model.sideChats.some((row) => row.unread) ||
    model.assistants.some((row) => row.unread);
  const working = manager.state === "working";
  const campaignShown = shownActivity({
    own: !open && working,
    open,
    hidden: model.active,
  });
  const activity =
    campaignShown === "own"
      ? CAMPAIGN_MANAGER_WORKING_TEXT
      : campaignShown === "inherited"
        ? INHERITED_ACTIVITY_TEXT
        : undefined;
  const states = named(detail, activity, !open && chatUnread && "Unread");
  const agentLine = (row: AgentRowModel, onRowOpen: () => void) => (
    <AgentLine
      key={row.key}
      row={row}
      selected={selected}
      keptChats={keptChats}
      disabled={disabled}
      onOpen={onRowOpen}
    />
  );

  return (
    <article className="campaign-card" aria-label={summary.title}>
      <div className="campaign-line campaign-card-header">
        <button
          type="button"
          className="campaign-row campaign-card-title"
          aria-label={`${summary.title}, ${OPEN_HOME}`}
          aria-description={states || undefined}
          aria-current={is({ kind: "home", campaignId }) || undefined}
          title={[OPEN_HOME, detail, activity].filter(Boolean).join("\n")}
          disabled={disabled}
          onClick={() => onItem({ kind: "home", campaignId })}
        >
          <Icon>
            <img src={campaignIconUrl} alt="" width={16} height={16} />
          </Icon>
          <Name label={summary.title} unread={!open && chatUnread} shown={campaignShown} />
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
          <Accordion size="sm">
            <Section
              label="Chat"
              icon={<Forum />}
              open={chatOpen}
              shown={chatShown}
              unread={!chatOpen && chatUnread}
              onToggle={(next) => onSection("chat", next)}
            >
              {chatOpen && (
                <Accordion size="sm">
                  <li className="campaign-line">
                    <button
                      type="button"
                      className="campaign-row campaign-main-chat"
                      data-chat-tab-choice=""
                      data-kept-tab={
                        manager.chatId && keptChats?.has(manager.chatId) ? "" : undefined
                      }
                      aria-label="Main Chat"
                      aria-description={
                        named(
                          working && CAMPAIGN_MANAGER_WORKING_TEXT,
                          manager.unread && "Unread",
                        ) || undefined
                      }
                      aria-current={(!!manager.row && is(manager.row)) || undefined}
                      data-tooltip={manager.handle?.name}
                      title={manager.handle ? undefined : "Open Campaign Manager"}
                      disabled={disabled}
                      onClick={() => onOwner(campaignId)}
                    >
                      <Icon>{agentIcon(manager) ?? <Chat />}</Icon>
                      <Name
                        label="Main Chat"
                        unread={manager.unread}
                        shown={shownActivity(leaf(working))}
                      />
                    </button>
                  </li>
                  {/* Always drawn with its heading and its +, also while it has no side chat. */}
                  <Section
                    nested
                    label="Side Chats"
                    icon={<Chat />}
                    open={sidesOpen}
                    shown={shownActivity(sections.sides)}
                    onToggle={(next) => onSection("sides", next)}
                    add={{
                      label: "New Side Chat",
                      disabled,
                      onAdd: () => onNewSideChat(campaignId),
                    }}
                  >
                    {sideChats.length > 0 && (
                      <ul className="campaign-rows">
                        {sideChats.map((row) =>
                          agentLine(row, () => row.id && onAssistant(row.id)),
                        )}
                      </ul>
                    )}
                  </Section>
                  <Section
                    nested
                    label="Assistants"
                    icon={<Bot />}
                    open={assistantsOpen}
                    shown={shownActivity(sections.assistants)}
                    onToggle={(next) => onSection("assistants", next)}
                    add={{
                      label: "New Assistant",
                      disabled,
                      onAdd: () => onNewAssistant(campaignId),
                    }}
                  >
                    {assistants.length > 0 && (
                      <ul className="campaign-rows">
                        {assistants.map((row) =>
                          agentLine(row, () => row.id && onAssistant(row.id)),
                        )}
                      </ul>
                    )}
                  </Section>
                </Accordion>
              )}
            </Section>
            <Section
              label="Pull Requests"
              icon={<Branch />}
              open={pullsOpen}
              shown={shownActivity(sections.pulls)}
              onToggle={(next) => onSection("pulls", next)}
            >
              {pulls.length > 0 ? (
                <ul className="campaign-rows">
                  {pulls.map((pull) => (
                    <PullLine
                      key={`${pull.repository}#${pull.number}`}
                      pull={pull}
                      working={pullWorks(pull)}
                      selected={is(pullRow(pull))}
                      onOpen={() => onItem(pullRow(pull))}
                    />
                  ))}
                </ul>
              ) : (
                pullsOpen && <p className="campaign-card-empty">No open pull requests</p>
              )}
            </Section>
            <Section
              label="Tasks"
              icon={<CheckboxChecked />}
              open={tasksOpen}
              shown={shownActivity(sections.tasks)}
              onToggle={(next) => onSection("tasks", next)}
              add={{ label: "New Task", onAdd: () => onItem({ kind: "new-task", campaignId }) }}
            >
              {tasks.length + unreadable.length > 0 ? (
                <ul className="campaign-rows">
                  {tasks.map((task) => (
                    <TaskLine
                      key={task.id}
                      task={task}
                      working={taskWorking(task, atWork)}
                      running={taskAgentWorking(task, atWork)}
                      selected={is(taskRow(task))}
                      onOpen={() => onItem(taskRow(task))}
                    />
                  ))}
                  {unreadable.map(({ id, problem }) => (
                    <li key={id} className="campaign-row campaign-box" title={problem}>
                      <span className="campaign-box-heading">
                        <Icon />
                        <Name label={id} />
                        <span className="campaign-row-detail">Unreadable</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                tasksOpen && <p className="campaign-card-empty">No open tasks</p>
              )}
            </Section>
          </Accordion>
        </div>
      </Reveal>
    </article>
  );
}
