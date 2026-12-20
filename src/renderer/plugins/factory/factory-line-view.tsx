import { Tag } from "@carbon/react";
import { type CSSProperties, type ReactNode, useId, useState } from "react";
import type { FactoryLineGate } from "../../../bridge/index.js";
import {
  AgentLogo,
  Button as AppButton,
  CardNode,
  CardNodeColumn,
  CardNodeTitle,
  ErrorNotice,
  Icon,
  type OpenWebLink,
  PullRequestStatusIcon,
  pullRequestStateLabel,
  pullRequestUrl,
  type Rectangle,
  webLink,
} from "../../kit.js";
import { type TrajectoryStage, trajectoryNumber } from "../spec-trajectory.js";
import type { SpecPull } from "../specs/spec-overview-model.js";
import { FactoryGateDialog } from "./factory-gate-dialog.js";
import { LINE_STACK_AFTER, type LineGroup, type LineRow } from "./factory-line.js";
import { stageActive } from "./factory-line-active.js";
import { useSecondClock } from "./factory-line-clock.js";
import { linePlace } from "./factory-line-flow.js";
import {
  gateAskWords,
  gateLabel,
  gateWords,
  type LineGates,
  lineCountText,
} from "./factory-line-gates.js";
import { loadLineOpen, saveLineOpen, toggleLineOpen } from "./factory-line-open.js";
import { FactoryLinePlay } from "./factory-line-play.js";
import { draftCount, progressTicks } from "./factory-line-progress-early.js";
import type { LinePull } from "./factory-line-pull.js";
import {
  lineProgressContext,
  type RowProgressContext,
  rowProgress,
} from "./factory-line-row-progress.js";
import { buildsWith } from "./factory-model.js";
import { FactoryStageSpecs } from "./factory-stage-specs.js";
import { tokenButton } from "./factory-tokens.js";

/** What every row's conditions read besides the row, except the time. */
export type LineProgressContext = Omit<RowProgressContext, "now">;

/**
 * A spec's pull request on its card: GitHub's state icon, then its number. With a valid GitHub
 * address both are one link that opens the pull request in the browser once main confirms it;
 * its click reaches nothing else on the card. Without one they are plain text.
 */
function linePullRequest(pull: SpecPull, openLink: OpenWebLink) {
  const url = pullRequestUrl(pull);
  const badge = (
    <>
      <PullRequestStatusIcon state={pull.state} />#{pull.number}
    </>
  );
  return (
    <p className="factory-line-pull" title={`${pullRequestStateLabel(pull.state)} #${pull.number}`}>
      {url
        ? webLink(url, openLink, badge, {
            label: `Pull request #${pull.number}, ${pull.state}, opens GitHub in your browser`,
            isolated: true,
          })
        : badge}
    </p>
  );
}

/**
 * A row's conditions now, drawn again each second only while they count time (a timed condition,
 * the next pull, a build's minutes, how long ago a spec stopped).
 */
function useRowProgress(row: LineRow, context: LineProgressContext | undefined) {
  const ticking = !!context && progressTicks(rowProgress(row, { ...context, now: Date.now() }));
  const clock = useSecondClock(ticking);
  return context ? rowProgress(row, { ...context, now: clock }) : undefined;
}

/**
 * A spec's play button: the donut of its stage's conditions, which becomes play once every one is
 * met. Without the line's context (no conditions read at all), it is play as before.
 */
function LineRowPlay({
  row,
  context,
  disabled,
  onPlay,
}: {
  row: LineRow;
  context: LineProgressContext | undefined;
  disabled: boolean;
  onPlay: LinePlay;
}) {
  const progress = useRowProgress(row, context);
  return (
    <>
      {progress?.blocked && (
        <span
          className="factory-line-blocked"
          role="img"
          aria-label={progress.blocked}
          title={progress.blocked}
        >
          <Icon name="error" />
        </span>
      )}
      <FactoryLinePlay
        progress={progress}
        advance={row.advance}
        stage={row.stage}
        title={row.title}
        disabled={disabled}
        unchecked={!context}
        onPlay={() => onPlay(row)}
      />
    </>
  );
}

/** Waiting badges change with the workflow or escalation, independently of the donut clock. */
function LineRowBadge({ row, context }: { row: LineRow; context: LineProgressContext }) {
  const badge = rowProgress(row, { ...context, now: Date.now() })?.badge;
  return badge ? (
    <Tag size="sm" type="warm-gray" className="factory-line-badge">
      {badge}
    </Tag>
  ) : null;
}

/**
 * Each spec's running total of tokens, by spec id, and what opens its breakdown by stage. A spec
 * missing from `spent` has spent none; absent, the line shows no totals.
 */
export interface LineTokens {
  spent: ReadonlyMap<string, number>;
  onOpen(row: LineRow): void;
}

/** What stages show at their card's upper right, by stage. */
export type LineAsides = Partial<Record<TrajectoryStage, ReactNode>>;

/** Play on a spec's card: takes the spec's one next step. */
export type LinePlay = (row: LineRow) => void;

export type LineRead =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; groups: readonly LineGroup[] };

/**
 * One stage of the line as a card of the flowchart: its number and name and, in parentheses, how
 * many specs it holds, then each spec as a card of its own. Given `onList`, the name is a button
 * that lists every spec of the stage in a dialog. The title fills the space left by the controls.
 * At the card's lower right is the donut of the spec's
 * conditions for leaving its stage around its stage's icon, which becomes play once every one is
 * met; hovering lists them, or says why play is off. A step to write or a stopped spec to continue
 * sits on the donut as a badge and may be pressed at any time. The spec's Actions
 * sit beside its title. A spec that needs
 * attention says so under its title. More than `LINE_STACK_AFTER` specs sit as a stack, the most
 * recent on top. The rightmost chevron opens and closes the stack and stays disabled when
 * there is no stack. Keyboard focus inside a stack also opens it.
 * Given `onNew` (Intent's card), a + button beside the name adds a spec.
 * Given `approved`, it follows the count in the heading: how many of the stage's specs are approved.
 */
export function FactoryLineStage({
  group,
  openLink,
  onOpenSpec,
  onActions,
  onPlay,
  playDisabled = false,
  onNew,
  newDisabled = false,
  aside,
  tokens,
  open = false,
  onToggle,
  onList,
  gate,
  onGate,
  progress,
  approved,
}: {
  group: LineGroup;
  /** How many of the stage's specs are approved, in words, beside its name; absent, none shows. */
  approved?: string | undefined;
  /** What each spec's conditions read; absent, the specs show no donut and play works as before. */
  progress?: LineProgressContext | undefined;
  /** The stage's gate: who moves specs into it, and its backpressure limit. */
  gate?: FactoryLineGate | undefined;
  /** Opens the gate's settings; absent, the gate shows no button. */
  onGate?: (() => void) | undefined;
  /** Play on each spec; absent, the line offers none. */
  onPlay?: LinePlay | undefined;
  /** True while an earlier play is still at work. */
  playDisabled?: boolean;
  /** Opens a spec's pull request on GitHub, once main confirms the address. */
  openLink: OpenWebLink;
  onOpenSpec(projectId: string, specId: string, trigger: HTMLButtonElement): void;
  onActions?: ((row: LineRow, bounds: Rectangle) => void) | undefined;
  onNew?: (() => void) | undefined;
  newDisabled?: boolean;
  /** What sits at the card's upper right, such as Queued's timer and Building's Pull now. */
  aside?: ReactNode;
  /** Each spec's tokens, under its title. */
  tokens?: LineTokens | undefined;
  /** Whether the stage's stack is open. */
  open?: boolean;
  /** Opens or closes the stage's stack; absent, the chevron stays disabled. */
  onToggle?: (() => void) | undefined;
  /** Lists every spec of the stage in a dialog; absent, the stage's name is plain text. */
  onList?: (() => void) | undefined;
}) {
  const numberId = useId();
  const nameId = useId();
  const heading = `${numberId} ${nameId}`;
  const list = useId();
  const stacked = group.rows.length > LINE_STACK_AFTER;
  const expanded = stacked && open;
  const now = Date.now();
  const active = progress && stageActive(group, (row) => rowProgress(row, { ...progress, now }));
  return (
    <section className="factory-line-stage" aria-labelledby={heading}>
      <CardNode tag="div" position="relative" className="factory-line-card">
        <CardNodeColumn className="factory-line-card-body">
          <CardNodeTitle>
            {/* The card and its list are named by the stage's number and name; the heading also reads the count. */}
            <h2>
              <span
                id={numberId}
                className="factory-line-number"
                data-active={active ? "" : undefined}
              >
                {trajectoryNumber(group.stage)}
              </span>{" "}
              {onList ? (
                <button
                  type="button"
                  id={nameId}
                  className="factory-line-list"
                  aria-haspopup="dialog"
                  title={`List ${group.name} specs`}
                  onClick={onList}
                >
                  {group.name}
                </button>
              ) : (
                <span className="factory-line-name" id={nameId}>
                  {group.name}
                </span>
              )}{" "}
              <span
                className="factory-line-count"
                data-over={gate?.backpressure && group.rows.length > gate.limit ? "" : undefined}
              >
                {lineCountText(group.rows.length, gate)}
              </span>
              {approved && (
                <>
                  {" "}
                  <span className="factory-line-draft-count">{approved}</span>
                </>
              )}
            </h2>
            {onNew && (
              <AppButton
                variant="quiet"
                className="small factory-line-add"
                aria-label="Add spec"
                title="Add spec"
                disabled={newDisabled}
                onClick={onNew}
              >
                <Icon name="add" />
              </AppButton>
            )}
            {aside}
            {gate && onGate && (
              <AppButton
                variant="quiet"
                className="small factory-line-gate"
                aria-label={gateLabel(group.stage, gate)}
                aria-haspopup="dialog"
                title={gateWords(gate)}
                data-control={gate.control}
                onClick={onGate}
              >
                <Icon name={gate.control === "human" ? "user" : "workflow-automation"} />
              </AppButton>
            )}
            <AppButton
              variant="quiet"
              className="small factory-line-toggle"
              aria-label={`All ${group.name} specs`}
              aria-expanded={expanded}
              aria-controls={stacked ? list : undefined}
              title={expanded ? "Close" : "Open"}
              disabled={!stacked || !onToggle}
              onClick={stacked ? onToggle : undefined}
            >
              <Icon name={expanded ? "chevron--up" : "chevron--down"} />
            </AppButton>
          </CardNodeTitle>
          {group.rows.length > 0 && (
            <ul
              className={stacked ? "factory-line-specs factory-line-stacked" : "factory-line-specs"}
              id={list}
              data-open={expanded ? "" : undefined}
              aria-labelledby={heading}
            >
              {group.rows.map((row) => (
                <li
                  key={`${row.projectId}:${row.specId}`}
                  className="factory-line-spec"
                  data-spec-id={row.specId}
                  data-waiting={row.stalled ? "" : undefined}
                >
                  <div className="factory-line-spec-head">
                    {/* A long title is cut short with an ellipsis; hovering shows all of it and its project. */}
                    <button
                      type="button"
                      className="factory-line-open"
                      aria-label={row.title}
                      title={`${row.title}\nProject: ${row.project}`}
                      onClick={(event) =>
                        onOpenSpec(row.projectId, row.specId, event.currentTarget)
                      }
                    >
                      {row.title}
                    </button>
                    {/* The spec its project's Factory builds next; a mark, not an action. */}
                    {row.next && (
                      <Tag size="sm" type="blue" aria-label="Next to build">
                        Next
                      </Tag>
                    )}
                    {onActions && (
                      <span className="factory-line-spec-controls">
                        <AppButton
                          variant="quiet"
                          className="small icon-button"
                          aria-label={`Actions for ${row.title}`}
                          onClick={(event) =>
                            onActions(row, event.currentTarget.getBoundingClientRect())
                          }
                        >
                          <Icon name="overflow-menu--horizontal" />
                        </AppButton>
                      </span>
                    )}
                  </div>
                  {row.stalled && (
                    <p className="factory-line-stalled">
                      <Icon name="warning--alt--filled" />
                      Needs attention
                    </p>
                  )}
                  {row.byHand && <p className="factory-line-provider">Run by hand</p>}
                  {row.asked && (
                    <p className="factory-line-provider" title={gateAskWords(row.asked).title}>
                      {gateAskWords(row.asked).text}
                    </p>
                  )}
                  {row.pull && linePullRequest(row.pull, openLink)}
                  {row.provider && (
                    <p className="factory-line-provider" title={buildsWith(row.provider)}>
                      <span className="sr-only">Builds with </span>
                      {row.provider.name}
                    </p>
                  )}
                  {progress && <LineRowBadge row={row} context={progress} />}
                  {(tokens ||
                    (onPlay && row.advance) ||
                    row.workingAgents !== undefined ||
                    row.providerLogo) && (
                    <div className="factory-line-spec-foot">
                      {/* No count until a spec has spent some: "0 tokens" on every draft says nothing. */}
                      {tokens &&
                        (tokens.spent.get(row.specId) ?? 0) > 0 &&
                        tokenButtonOf(row, tokens)}
                      {row.workingAgents !== undefined && agentCount(row.workingAgents)}
                      {row.providerLogo && (
                        <span
                          className="factory-line-provider-logo"
                          role="img"
                          aria-label={row.providerLogo.name}
                          title={row.providerLogo.name}
                        >
                          <AgentLogo id={row.providerLogo.logo} size={16} />
                        </span>
                      )}
                      {onPlay && row.advance && (
                        <LineRowPlay
                          row={row}
                          context={progress}
                          disabled={playDisabled}
                          onPlay={onPlay}
                        />
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardNodeColumn>
      </CardNode>
    </section>
  );
}

/** The stages a spec is written in, Draft, counted together by the Draft count. Not Ready. */
const DRAFT_STAGES: ReadonlySet<TrajectoryStage> = new Set<TrajectoryStage>(["intent"]);

function agentCount(count: number) {
  const label = `${count} ${count === 1 ? "agent" : "agents"} currently working`;
  return (
    <span className="factory-line-agents" role="img" aria-label={label} title={label}>
      <Icon name="ai-agent" />
      {count}
    </span>
  );
}

/** A spec's running total of tokens; opens its tokens by stage. */
function tokenButtonOf(row: LineRow, tokens: LineTokens): ReactNode {
  const { text, label } = tokenButton(row.title, tokens.spent.get(row.specId) ?? 0);
  return (
    <button
      type="button"
      className="factory-line-tokens"
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      onClick={() => tokens.onOpen(row)}
    >
      <Icon name="business-metrics" />
      {text}
    </button>
  );
}

/**
 * The line as a board: a numbered card per stage of a spec's trajectory, in two rows read left
 * to right: writing the spec, from Intent to Ready, then building it, from Queued to Done. The
 * cards fill the page up to a widest column, centred past it; a narrow page stacks them in order
 * in one column no wider.
 */
export function FactoryLineFlow({
  groups,
  openLink,
  onOpenSpec,
  onActions,
  onPlay,
  playDisabled = false,
  onNew,
  newDisabled = false,
  asides,
  tokens,
  gates,
  onSaveGate,
  pulls,
}: {
  groups: readonly LineGroup[];
  /** Each project's queue and next pull, once the Factories are read; the strips read them. */
  pulls?: readonly LinePull[] | undefined;
  /** The line's gates, once read. */
  gates?: LineGates | undefined;
  /** Saves one stage's gate; absent, the gates show but do not open. */
  onSaveGate?: ((stage: TrajectoryStage, gate: FactoryLineGate) => Promise<unknown>) | undefined;
  /** Opens a spec's pull request on GitHub, once main confirms the address. */
  openLink: OpenWebLink;
  onOpenSpec(
    projectId: string,
    specId: string,
    trigger: HTMLButtonElement,
    closeList?: () => void,
  ): void;
  onActions?: ((row: LineRow, bounds: Rectangle) => void) | undefined;
  onPlay?: LinePlay | undefined;
  playDisabled?: boolean;
  /** Opens New spec from Intent's + button. */
  onNew?: (() => void) | undefined;
  newDisabled?: boolean;
  /** What each stage shows at its card's upper right. */
  asides?: LineAsides | undefined;
  tokens?: LineTokens | undefined;
}) {
  // Which stages' stacks are open, remembered in this browser.
  const [opened, setOpened] = useState(loadLineOpen);
  const toggle = (stage: TrajectoryStage) => {
    const next = toggleLineOpen(opened, stage);
    setOpened(next);
    saveLineOpen(next);
  };
  // The stage whose specs are listed in a dialog.
  const [listed, setListed] = useState<TrajectoryStage>();
  // The stage whose gate's settings are open.
  const [gating, setGating] = useState<TrajectoryStage>();
  const gated = gating && gates?.settings[gating];
  const listing = groups.find((group) => group.stage === listed);
  const progress = lineProgressContext(groups, { pulls });
  // Beside the Intent card's name, the line's Draft card: how many Draft specs, Intent to Plan,
  // are approved. Ready's specs have their own card.
  const drafting = groups.filter((group) => DRAFT_STAGES.has(group.stage)).flatMap((g) => g.rows);
  const drafts = drafting.length > 0 ? draftCount(drafting) : undefined;
  return (
    <>
      <div className="factory-line-flow">
        {groups.map((group) => {
          const place = linePlace(group.stage);
          return (
            <div
              key={group.stage}
              className="factory-line-place"
              data-stage={group.stage}
              style={{ "--line-column": place.column, "--line-row": place.row } as CSSProperties}
            >
              <FactoryLineStage
                group={group}
                openLink={openLink}
                onOpenSpec={onOpenSpec}
                onActions={onActions}
                onPlay={onPlay}
                playDisabled={playDisabled}
                onNew={group.stage === "intent" ? onNew : undefined}
                newDisabled={newDisabled}
                aside={asides?.[group.stage]}
                approved={group.stage === "intent" ? drafts : undefined}
                tokens={tokens}
                progress={progress}
                open={opened.has(group.stage)}
                onToggle={() => toggle(group.stage)}
                onList={() => setListed(group.stage)}
                gate={gates?.settings[group.stage]}
                onGate={onSaveGate ? () => setGating(group.stage) : undefined}
              />
            </div>
          );
        })}
      </div>
      {listing && (
        <FactoryStageSpecs
          group={listing}
          onOpenSpec={(project, spec, trigger) =>
            onOpenSpec(project, spec, trigger, () => setListed(undefined))
          }
          onClose={() => setListed(undefined)}
        />
      )}
      {gating && gated && onSaveGate && (
        <FactoryGateDialog
          stage={gating}
          gate={gated}
          onSave={(gate) => onSaveGate(gating, gate)}
          onClose={() => setGating(undefined)}
        />
      )}
    </>
  );
}

/**
 * The line: every stage as a flowchart of cards with its specs from every project, and New spec on
 * Intent's + button. A spec's title opens it in a dialog, its Actions change it in its
 * project and its play button takes its next step.
 */
export function FactoryLine({
  read,
  openLink,
  onOpenSpec,
  onActions,
  onPlay,
  playDisabled = false,
  onNew,
  newDisabled = false,
  omitted = 0,
  asides,
  tokens,
  gates,
  onSaveGate,
  pulls,
}: {
  /** Each project's queue and next pull, once the Factories are read. */
  pulls?: readonly LinePull[] | undefined;
  /** The line's gates, once read. */
  gates?: LineGates | undefined;
  /** Saves one stage's gate. */
  onSaveGate?: ((stage: TrajectoryStage, gate: FactoryLineGate) => Promise<unknown>) | undefined;
  /** Play on each spec's card; absent, the line offers none. */
  onPlay?: LinePlay | undefined;
  playDisabled?: boolean;
  read: LineRead;
  /** What each stage shows at its card's upper right. */
  asides?: LineAsides | undefined;
  /** Opens a spec's pull request on GitHub, once main confirms the address. */
  openLink: OpenWebLink;
  onOpenSpec(
    projectId: string,
    specId: string,
    trigger: HTMLButtonElement,
    closeList?: () => void,
  ): void;
  onActions?: ((row: LineRow, bounds: Rectangle) => void) | undefined;
  /** New spec; absent, the line offers none. */
  onNew?: (() => void) | undefined;
  newDisabled?: boolean;
  /** Projects whose specs the read left out, past its limit. */
  omitted?: number;
  /** Each spec's tokens; absent, the line shows none. */
  tokens?: LineTokens | undefined;
}) {
  return (
    <div className="factory-line">
      {read.state === "loading" && <p className="empty">Reading every project's specs…</p>}
      {read.state === "failed" && <ErrorNotice message={read.error} />}
      {omitted > 0 && (
        <p className="factory-line-omitted">
          {omitted === 1 ? "1 project" : `${omitted} projects`} not shown
        </p>
      )}
      {read.state === "ready" && (
        <FactoryLineFlow
          groups={read.groups}
          openLink={openLink}
          onOpenSpec={onOpenSpec}
          onActions={onActions}
          onPlay={onPlay}
          playDisabled={playDisabled}
          onNew={onNew}
          newDisabled={newDisabled}
          asides={asides}
          tokens={tokens}
          gates={gates}
          onSaveGate={onSaveGate}
          pulls={pulls}
        />
      )}
    </div>
  );
}
