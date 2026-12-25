import type { RelayHistoryMessage } from "../bridge/index.js";
import type { PendingPermission, RunEvent, RunStatus, SessionApproval } from "../core/index.js";
import type { ShownPlan } from "./chat-plan.js";
import { type LiveStatus, type TurnTiming, turnTimings } from "./chat-presentation.js";
import { type Block, transcript } from "./transcript.js";

/** A persistent condition of the session, shown above the live status with its actions. */
export interface SessionNotice {
  id: string;
  tone: "info" | "warning" | "error";
  text: string;
}

/** A locally echoed prompt awaiting its recorded event. */
export interface PendingPrompt {
  text: string;
  /** The newest user turn recorded when the prompt was sent. */
  afterTurn: number;
}

export type TimelineItem =
  | {
      kind: "prompt";
      id: string;
      /** Index of the recorded event; absent while the prompt is only a local echo. */
      index?: number;
      turn?: number;
      at?: string | undefined;
      block: Block;
      pending?: true;
    }
  | {
      kind: "steps";
      id: string;
      steps: Block[];
      timing?: TurnTiming | undefined;
      live: boolean;
    }
  | { kind: "reply"; id: string; index: number; at: string | undefined; block: Block }
  /** A message saved before the live conversation, read back while scrolling up. */
  | { kind: "saved"; id: string; message: RelayHistoryMessage }
  | { kind: "note"; id: string; index: number; block: Block }
  /** An image the agent showed in its turn, read in place after the reply it follows. */
  | { kind: "image"; id: string; index: number; at: string | undefined; block: Block }
  | { kind: "revision"; id: string }
  | {
      kind: "approvals";
      id: "approvals";
      requests: readonly PendingPermission[];
      /** Requests allowed for this session; absent when there are none. */
      sessionApprovals?: readonly SessionApproval[];
    }
  | { kind: "notice"; id: string; notice: SessionNotice }
  /** The agent's current plan; open while the turn is live. */
  | { kind: "plan"; id: "plan"; plan: ShownPlan; live: boolean }
  | { kind: "status"; id: "status"; status: LiveStatus };

export interface TimelineInput {
  events: readonly RunEvent[];
  status: RunStatus;
  /** How many of the newest blocks to show. */
  visible?: number;
  live?: LiveStatus | null;
  pendingPrompt?: PendingPrompt | undefined;
  approvals?: readonly PendingPermission[];
  sessionApprovals?: readonly SessionApproval[] | undefined;
  notices?: readonly SessionNotice[];
  /** The agent's current plan, from `planTracker`. */
  plan?: ShownPlan | undefined;
  /** Cards placed before the first later message; unknown times go last. */
  revisions?: readonly { id: string; at: string; here: boolean }[];
}

/** Steps are collapsed into their turn's summary; everything else is read in place. */
function isStep(block: Block): boolean {
  // A note with a tone, such as a message not sent, is read where it happened.
  if (block.type === "note") return block.kind !== "handoff" && block.tone === undefined;
  return (
    block.automatic === true ||
    ["thought", "toolCall", "scriptCall", "permission"].includes(block.type)
  );
}

/** The newest user-written turn in the record. */
export function lastUserTurn(events: readonly RunEvent[]): number {
  let turn = 0;
  for (const event of events)
    if (event.type === "prompt" && event.origin !== "automatic") turn = Math.max(turn, event.turn);
  return turn;
}

interface Turn {
  key: string;
  prompt?: Block;
  promptIndex?: number;
  turn?: number;
  steps: Block[];
  /** Replies and inline notes in event order, with their ordinal within the whole turn. */
  body: { block: Block; ordinal: number }[];
}

/**
 * The recorded conversation in reading order: each turn is its prompt, one step
 * summary, then its replies. It depends only on the record, so callers can keep it
 * while the session's current state changes around it.
 */
export function chatHistory(
  input: Pick<TimelineInput, "events" | "status" | "visible" | "revisions"> & {
    /** Precomputed transcript blocks for `events`, so callers do not scan twice. */
    blocks?: readonly Block[] | undefined;
  },
): { items: TimelineItem[]; earlier: number } {
  const { events, visible = Number.POSITIVE_INFINITY } = input;
  const blocks = input.blocks ?? transcript(events);
  const earlier = Math.max(0, blocks.length - visible);
  const turns: Turn[] = [];
  const used = new Map<string, number>();
  let current: Turn = { key: "session", steps: [], body: [] };
  let ordinal = 0;
  let any = false;
  for (const [position, block] of blocks.entries()) {
    const shown = position >= earlier;
    if (block.type === "prompt") {
      if (any) turns.push(current);
      const event = events[Number(block.key)];
      const turn = event?.type === "prompt" ? event.turn : 0;
      // Turn numbers restart after a provider handoff; later reuse gets its own key.
      const repeat = used.get(`t${turn}`) ?? 0;
      used.set(`t${turn}`, repeat + 1);
      current = { key: repeat ? `t${turn}~${repeat}` : `t${turn}`, turn, steps: [], body: [] };
      ordinal = 0;
      any = false;
      current.promptIndex = Number(block.key);
      if (!shown) continue;
      any = true;
      if (block.automatic) current.steps.push(block);
      else current.prompt = block;
      continue;
    }
    const place = ordinal++;
    if (!shown) continue;
    any = true;
    if (isStep(block)) current.steps.push(block);
    else current.body.push({ block, ordinal: place });
  }
  if (any) turns.push(current);
  // Only shown turns are timed, so a long conversation's older turns cost nothing per event.
  const timings = turnTimings(events, input.status, turns[0]?.promptIndex ?? 0);

  const items: TimelineItem[] = [];
  const at = (block: Block) => events[Number(block.key)]?.at;
  const dated = (input.revisions ?? []).filter(
    (revision) => revision.here && Number.isFinite(Date.parse(revision.at)),
  );
  const placed = new Set<string>();
  const placeRevisions = (before: string | undefined) => {
    if (before === undefined) return;
    for (const revision of dated) {
      if (placed.has(revision.id) || !(Date.parse(before) > Date.parse(revision.at))) continue;
      placed.add(revision.id);
      items.push({ kind: "revision", id: `revision:${revision.id}` });
    }
  };
  for (const turn of turns) {
    const timing =
      turn.promptIndex === undefined ? undefined : timings.get(String(turn.promptIndex));
    if (turn.prompt) {
      placeRevisions(at(turn.prompt));
      items.push({
        kind: "prompt",
        id: `${turn.key}:p`,
        index: Number(turn.prompt.key),
        ...(turn.turn === undefined ? {} : { turn: turn.turn }),
        at: at(turn.prompt),
        block: turn.prompt,
      });
    }
    // A turn that recorded neither steps nor an outcome has nothing to summarize.
    const settled = timing && !timing.active && (timing.end !== undefined || !!timing.outcome);
    if (turn.steps.length || settled)
      items.push({
        kind: "steps",
        id: `${turn.key}:s`,
        steps: turn.steps,
        timing,
        live: timing?.active === true,
      });
    for (const { block, ordinal } of turn.body) {
      placeRevisions(at(block));
      const index = Number(block.key);
      const id = `${turn.key}:m${ordinal}`;
      items.push(
        block.type === "message"
          ? { kind: "reply", id, index, at: at(block), block }
          : block.type === "image"
            ? { kind: "image", id, index, at: at(block), block }
            : { kind: "note", id, index, block },
      );
    }
  }
  for (const revision of input.revisions ?? [])
    if (!placed.has(revision.id)) items.push({ kind: "revision", id: `revision:${revision.id}` });

  return { items, earlier };
}

/**
 * The session's current state, always after the history and always in this order:
 * the local echo of a sent prompt, pending approvals, notices, the agent's plan, then the live
 * status.
 */
export function chatTail(
  input: Pick<
    TimelineInput,
    "events" | "live" | "pendingPrompt" | "approvals" | "sessionApprovals" | "notices" | "plan"
  >,
): TimelineItem[] {
  const items: TimelineItem[] = [];
  const pending = input.pendingPrompt;
  if (pending && lastUserTurn(input.events) <= pending.afterTurn)
    items.push({
      kind: "prompt",
      id: "pending",
      block: { key: "pending", type: "prompt", text: pending.text },
      pending: true,
    });
  if (input.approvals?.length || input.sessionApprovals?.length)
    items.push({
      kind: "approvals",
      id: "approvals",
      requests: input.approvals ?? [],
      ...(input.sessionApprovals?.length ? { sessionApprovals: input.sessionApprovals } : {}),
    });
  for (const notice of input.notices ?? [])
    items.push({ kind: "notice", id: `notice:${notice.id}`, notice });
  if (input.plan) items.push({ kind: "plan", id: "plan", plan: input.plan, live: !!input.live });
  if (input.live) items.push({ kind: "status", id: "status", status: input.live });
  return items;
}

/**
 * One ordered list for every chat surface. Nothing can appear above, below or out
 * of order with what it follows, because every row comes from here.
 */
export function chatTimeline(input: TimelineInput): { items: TimelineItem[]; earlier: number } {
  const history = chatHistory(input);
  return { items: [...history.items, ...chatTail(input)], earlier: history.earlier };
}

/** The summary that holds a step, so a search result inside it can be revealed. */
export function stepsContaining(items: readonly TimelineItem[], eventIndex: number) {
  return items.find(
    (item) => item.kind === "steps" && item.steps.some((step) => Number(step.key) === eventIndex),
  )?.id;
}
