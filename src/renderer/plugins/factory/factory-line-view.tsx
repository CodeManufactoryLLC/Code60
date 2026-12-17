import { Tag } from "@carbon/react";
import {
  type CSSProperties,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { FactoryLineGate } from "../../../bridge/index.js";
import {
  Button as AppButton,
  ArrowRightMarker,
  CardNode,
  CardNodeColumn,
  CardNodeTitle,
  Edge,
  ErrorNotice,
  Icon,
  PullRequestStatusIcon,
  pullRequestStateLabel,
  type Rectangle,
  WorkflowStagesBar,
} from "../../kit.js";
import { type TrajectoryStage, trajectoryNumber } from "../spec-trajectory.js";
import { FactoryGateDialog } from "./factory-gate-dialog.js";
import {
  LINE_STACK_AFTER,
  type LineGroup,
  type LineRow,
  lineTitle,
  lineWaitsForInput,
} from "./factory-line.js";
import { stageActive } from "./factory-line-active.js";
import { useSecondClock } from "./factory-line-clock.js";
import { type LineBox, lineEdges, linePlace } from "./factory-line-flow.js";
import { gateLabel, gateWords, type LineGates, lineCountText } from "./factory-line-gates.js";
import { loadLineOpen, saveLineOpen, toggleLineOpen } from "./factory-line-open.js";
import { draftCount, progressTicks, progressWarns } from "./factory-line-progress-early.js";
import type { LinePull } from "./factory-line-pull.js";
import {
  lineProgressContext,
  type RowProgressContext,
  rowProgress,
} from "./factory-line-row-progress.js";
import { FactoryLineStrip } from "./factory-line-strip.js";
import { buildsWith } from "./factory-model.js";
import { FactoryStageSpecs } from "./factory-stage-specs.js";
import { hasStream } from "./factory-stream.js";
import { tokenButton } from "./factory-tokens.js";

/** What every row's progress strip reads besides the row, except the time. */
export type LineProgressContext = Omit<RowProgressContext, "now">;

/**
 * A spec's progress strip for its stage. It is drawn again each second only while it shows a
 * timed bar that moves, on the clock Queued's timer shares.
 */
function LineRowProgress({ row, context }: { row: LineRow; context: LineProgressContext }) {
  const ticking = progressTicks(rowProgress(row, { ...context, now: Date.now() }));
  // A spec that needs attention also keeps how long ago it stopped current.
  const clock = useSecondClock(ticking || !!row.stalled);
  const progress = rowProgress(row, { ...context, now: clock });
  if (!progress) return null;
  return (
    <div
      className="factory-line-row-progress"
      data-stage={row.stage}
      // Only Building's own time line is thin; a stalled row shows where it stopped at full height.
      data-time-line={row.stage === "factory-building" && !row.stalled ? "" : undefined}
      data-warn={progressWarns(progress) ? "" : undefined}
    >
      <FactoryLineStrip progress={progress} />
    </div>
  );
}

/** Opens a spec's stream in a dialog. */
export type LineWatch = (row: LineRow) => void;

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
 * that lists every spec of the stage in a dialog. Each spec is titled with the spec's title alone
 * (cut to `LINE_TITLE_LIMIT` characters). At the card's upper right is play: the spec's one next
 * step, off with the reason as its hover text while the spec cannot advance. Watch and the spec's
 * Actions, when the line offers them, sit at the end of the card's last row. A spec that needs
 * attention says so under its title. More than `LINE_STACK_AFTER` specs sit as a stack, the most
 * recent on top. Given `onToggle`, a stack has a button at the card's upper right that opens and
 * closes it; nothing else does, except that it opens while the keyboard's focus is in it. An empty
 * stage shows only its name. Given `onNew` (Intent's card), a + button beside the name adds a spec.
 * Given `approved`, it follows the count in the heading: how many of the stage's specs are approved.
 */
export function FactoryLineStage({
  group,
  onOpenSpec,
  onActions,
  onWatch,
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
  active = false,
  progress,
  approved,
}: {
  group: LineGroup;
  /** How many of the stage's specs are approved, in words, beside its name; absent, none shows. */
  approved?: string | undefined;
  /** What each spec's progress strip reads; absent, the specs show no strip. */
  progress?: LineProgressContext | undefined;
  /** The machine is at work on a step of one of the stage's specs: its number shows a pulsing light. */
  active?: boolean;
  /** The stage's gate: who moves specs into it, and its backpressure limit. */
  gate?: FactoryLineGate | undefined;
  /** Opens the gate's settings; absent, the gate shows no button. */
  onGate?: (() => void) | undefined;
  /** Play on each spec; absent, the line offers none. */
  onPlay?: LinePlay | undefined;
  /** True while an earlier play is still at work. */
  playDisabled?: boolean;
  onOpenSpec(projectId: string, specId: string): void;
  onActions?: ((row: LineRow, bounds: Rectangle) => void) | undefined;
  /** Watch on each spec that has a stream; absent, the line offers none. */
  onWatch?: LineWatch | undefined;
  onNew?: (() => void) | undefined;
  newDisabled?: boolean;
  /** What sits at the card's upper right, such as Queued's timer and Building's Pull now. */
  aside?: ReactNode;
  /** Each spec's tokens, under its title. */
  tokens?: LineTokens | undefined;
  /** Whether the stage's stack is open. */
  open?: boolean;
  /** Opens or closes the stage's stack; absent, a stack has no button for it. */
  onToggle?: (() => void) | undefined;
  /** Lists every spec of the stage in a dialog; absent, the stage's name is plain text. */
  onList?: (() => void) | undefined;
}) {
  const heading = useId();
  const list = useId();
  const stacked = group.rows.length > LINE_STACK_AFTER;
  // The light is decoration only: each spec's progress strip says what is at work.
  const number = (
    <span className="factory-line-number" data-active={active ? "" : undefined}>
      {trajectoryNumber(group.stage)}
    </span>
  );
  return (
    <section className="factory-line-stage" aria-labelledby={heading}>
      <CardNode tag="div" position="relative" className="factory-line-card factory-line-chamfer">
        <CardNodeColumn className="factory-line-card-body">
          <CardNodeTitle>
            {/* The card and its list are named by the stage's number and name; the heading also reads the count. */}
            <h2>
              {onList ? (
                <button
                  type="button"
                  id={heading}
                  className="factory-line-list"
                  aria-haspopup="dialog"
                  title={`List ${group.name} specs`}
                  onClick={onList}
                >
                  {number} {group.name}
                </button>
              ) : (
                <span id={heading}>
                  {number} {group.name}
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
            {onToggle && stacked && (
              <AppButton
                variant="quiet"
                className="small factory-line-toggle"
                aria-label={`All ${group.name} specs`}
                aria-expanded={open}
                aria-controls={list}
                title={open ? "Close" : "Open"}
                onClick={onToggle}
              >
                <Icon name={open ? "chevron--up" : "chevron--down"} />
              </AppButton>
            )}
            {/* The gate sits by the card's cut corner: a person, or the system, moves specs in. */}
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
                <Icon name={gate.control === "human" ? "user" : "bot"} />
              </AppButton>
            )}
          </CardNodeTitle>
          {group.rows.length > 0 && (
            <ul
              className={stacked ? "factory-line-specs factory-line-stacked" : "factory-line-specs"}
              id={list}
              data-open={stacked && open ? "" : undefined}
              aria-labelledby={heading}
            >
              {group.rows.map((row) => {
                // While its workflow waits for a person, the card is marked for attention; screen
                // readers hear Needs input after its title.
                const waiting = lineWaitsForInput(row);
                return (
                  <li
                    key={`${row.projectId}:${row.specId}`}
                    className="factory-line-spec"
                    data-waiting={waiting || row.stalled ? "" : undefined}
                  >
                    <div className="factory-line-spec-head">
                      {/* A long title is cut short with an ellipsis; hovering shows all of it and its project. */}
                      <button
                        type="button"
                        className="factory-line-open"
                        aria-label={row.title}
                        title={`${row.title}\nProject: ${row.project}`}
                        onClick={() => onOpenSpec(row.projectId, row.specId)}
                      >
                        {lineTitle(row.title)}
                      </button>
                      {waiting && <span className="sr-only">Needs input</span>}
                      {/* The spec its project's Factory builds next; a mark, not an action. */}
                      {row.next && (
                        <Tag size="sm" type="blue" aria-label="Next to build">
                          Next
                        </Tag>
                      )}
                      {onPlay && row.advance && (
                        <AppButton
                          variant="quiet"
                          className="small factory-line-play"
                          aria-label={`${row.advance.label}: ${row.title}`}
                          // Off, the hover text says why.
                          title={row.advance.label}
                          disabled={!row.advance.action || playDisabled}
                          onClick={() => onPlay(row)}
                        >
                          <Icon name="play--filled" />
                        </AppButton>
                      )}
                    </div>
                    {row.stalled && (
                      <p className="factory-line-stalled">
                        <Icon name="warning--alt--filled" />
                        Needs attention
                      </p>
                    )}
                    {row.byHand && <p className="factory-line-provider">Run by hand</p>}
                    {row.pull && (
                      <p
                        className="factory-line-pull"
                        title={`${pullRequestStateLabel(row.pull.state)} #${row.pull.number}`}
                      >
                        <PullRequestStatusIcon state={row.pull.state} />#{row.pull.number}
                      </p>
                    )}
                    {row.provider && (
                      <p className="factory-line-provider" title={buildsWith(row.provider)}>
                        <span className="sr-only">Builds with </span>
                        {row.provider.name}
                      </p>
                    )}
                    {/* A building or running spec shows its workflow's progress, as Mission Control does. */}
                    {row.run && <WorkflowStagesBar record={row.run} name={row.title} />}
                    {/* The spec's progress through its stage; Building's sits under the workflow's bar. */}
                    {progress && <LineRowProgress row={row} context={progress} />}
                    {/* Under the title: the spec's tokens, then Watch and Actions at the end. */}
                    {(tokens || onWatch || onActions) && (
                      <div className="factory-line-spec-foot">
                        {tokens && tokenButtonOf(row, tokens)}
                        <span className="factory-line-spec-controls">
                          {onWatch && hasStream(row.task.status, row) && (
                            <AppButton
                              variant="quiet"
                              className="small"
                              aria-label={`Watch ${row.title}`}
                              title="Watch"
                              aria-haspopup="dialog"
                              onClick={() => onWatch(row)}
                            >
                              <Icon name="maximize" />
                            </AppButton>
                          )}
                          {onActions && (
                            <AppButton
                              variant="quiet"
                              className="small"
                              aria-label={`Actions for ${row.title}`}
                              onClick={(event) =>
                                onActions(row, event.currentTarget.getBoundingClientRect())
                              }
                            >
                              <Icon name="overflow-menu--horizontal" />
                            </AppButton>
                          )}
                        </span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardNodeColumn>
      </CardNode>
    </section>
  );
}

/** The stages a spec is written in, Draft, counted together by the Draft count. Not Ready. */
const DRAFT_STAGES: ReadonlySet<TrajectoryStage> = new Set<TrajectoryStage>([
  "intent",
  "requirements",
  "design",
  "plan",
]);

/** A spec's running total of tokens; opens its tokens by stage. */
function tokenButtonOf(row: LineRow, tokens: LineTokens): ReactNode {
  const { text, label } = tokenButton(row.title, tokens.spent.get(row.specId) ?? 0);
  return (
    <button
      type="button"
      className="factory-line-tokens"
      aria-label={label}
      aria-haspopup="dialog"
      onClick={() => tokens.onOpen(row)}
    >
      {text}
    </button>
  );
}

/**
 * The line as a flowchart: a numbered card per stage of a spec's trajectory, in two rows read left
 * to right: writing the spec, from Intent to Ready, then building it, from Queued to Done. The
 * arrows follow the cards as they are laid out; a narrow page stacks the cards in order without
 * arrows.
 */
export function FactoryLineFlow({
  groups,
  onOpenSpec,
  onActions,
  onWatch,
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
  onOpenSpec(projectId: string, specId: string): void;
  onActions?: ((row: LineRow, bounds: Rectangle) => void) | undefined;
  onWatch?: LineWatch | undefined;
  onPlay?: LinePlay | undefined;
  playDisabled?: boolean;
  /** Opens New spec from Intent's + button. */
  onNew?: (() => void) | undefined;
  newDisabled?: boolean;
  /** What each stage shows at its card's upper right. */
  asides?: LineAsides | undefined;
  tokens?: LineTokens | undefined;
}) {
  const container = useRef<HTMLDivElement>(null);
  const cards = useRef(new Map<TrajectoryStage, HTMLElement>());
  const [drawn, setDrawn] = useState<{
    width: number;
    height: number;
    edges: { key: string; path: string }[];
  }>();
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
  const marker = `factory-line-arrow-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const progress = lineProgressContext(groups, {
    pulls,
    pullEveryMinutes: gates?.settings["factory-building"]?.everyMinutes,
  });
  const now = Date.now();
  // Beside the Intent card's name, the line's Draft card: how many Draft specs, Intent to Plan,
  // are approved. Ready's specs have their own card.
  const drafting = groups.filter((group) => DRAFT_STAGES.has(group.stage)).flatMap((g) => g.rows);
  const drafts = drafting.length > 0 ? draftCount(drafting) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the cards change with the groups.
  useLayoutEffect(() => {
    const root = container.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const origin = root.getBoundingClientRect();
      const boxes = new Map<TrajectoryStage, LineBox>();
      for (const [stage, card] of cards.current) {
        const box = card.getBoundingClientRect();
        boxes.set(stage, {
          left: box.left - origin.left,
          top: box.top - origin.top,
          right: box.right - origin.left,
          bottom: box.bottom - origin.top,
        });
      }
      setDrawn({ width: origin.width, height: origin.height, edges: lineEdges(boxes) });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const card of cards.current.values()) observer.observe(card);
    measure();
    return () => observer.disconnect();
  }, [groups]);
  return (
    <>
      <div className="factory-line-flow" ref={container}>
        {drawn && drawn.edges.length > 0 && (
          <svg
            className="factory-line-edges"
            aria-hidden="true"
            width={drawn.width}
            height={drawn.height}
            viewBox={`0 0 ${drawn.width} ${drawn.height}`}
          >
            <defs>
              {/* Carbon's arrowhead, drawn larger to match the thicker lines. */}
              <ArrowRightMarker id={marker} d="M0 0v12l10-6z" width={10} height={12} refX={10} />
            </defs>
            {drawn.edges.map((edge) => (
              <Edge key={edge.key} path={edge.path} markerEnd={marker} />
            ))}
          </svg>
        )}
        {groups.map((group) => {
          const place = linePlace(group.stage);
          return (
            <div
              key={group.stage}
              className="factory-line-place"
              data-stage={group.stage}
              style={{ "--line-column": place.column, "--line-row": place.row } as CSSProperties}
              ref={(element) => {
                if (element) cards.current.set(group.stage, element);
                else cards.current.delete(group.stage);
              }}
            >
              <FactoryLineStage
                group={group}
                onOpenSpec={onOpenSpec}
                onActions={onActions}
                onWatch={onWatch}
                onPlay={onPlay}
                playDisabled={playDisabled}
                onNew={group.stage === "intent" ? onNew : undefined}
                newDisabled={newDisabled}
                aside={asides?.[group.stage]}
                approved={group.stage === "intent" ? drafts : undefined}
                tokens={tokens}
                progress={progress}
                active={stageActive(group, (row) => rowProgress(row, { ...progress, now }))}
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
          onOpenSpec={onOpenSpec}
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
 * Intent's + button. A spec's title opens it on the Specs page, its Actions change it in its
 * project and its play button takes its next step.
 */
export function FactoryLine({
  read,
  onOpenSpec,
  onActions,
  onWatch,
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
  onOpenSpec(projectId: string, specId: string): void;
  onActions?: ((row: LineRow, bounds: Rectangle) => void) | undefined;
  /** Opens a spec's stream in a dialog. */
  onWatch?: LineWatch | undefined;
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
          onOpenSpec={onOpenSpec}
          onActions={onActions}
          onWatch={onWatch}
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
