import type { AgentMessage } from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
/** One tool call of a script, by the server and tool Code60 called. */
export interface ScriptCall {
  key: string;
  server: string;
  tool: string;
  status: Extract<RunEvent, { type: "scriptCall" }>["status"];
}

export interface Block {
  type: RunEvent["type"];
  text: string;
  key: string;
  /** Expandable detail, such as the summary a handoff note refers to. */
  detail?: string;
  /** Distinguishes inline user-facing notes (such as provider handoffs) from collapsed activity notes. */
  kind?: "handoff";
  /** Set on prompts Code60 generated instead of the user. */
  automatic?: boolean;
  /** A prompt's envelope: who sent it and what was delivered. Absent on older records. */
  message?: AgentMessage;
  mcp?: Extract<RunEvent, { type: "toolCall" }>["mcp"];
  /** Structured fields for one-line step rows; `text` stays the plain-text form. */
  /** A step row's title, its state words (empty once it completed) and the tool's kind. */
  step?: { title: string; meta: string; kind?: string };
  /** The tool calls a Code Mode script made, in the order it made them. */
  calls?: ScriptCall[];
  tool?:
    | Pick<Extract<RunEvent, { type: "toolCall" }>, "diffs" | "locations" | "output">
    | undefined;
  /** How an agent's notice or compaction reads; untrusted agent text is only shown as text. */
  tone?: "info" | "warning" | "error";
  /** For agent stderr: shown as an Error or as collapsed Diagnostics. */
  level?: StderrLevel;
  /** An image the agent showed: the hash its bytes are read by, never the bytes. */
  image?: ShownImageBlock;
}

/** What a chat needs to show one image; `text` holds its caption. */
export type ShownImageBlock = Pick<
  Extract<RunEvent, { type: "image" }>,
  "sha256" | "mimeType" | "width" | "height" | "caption"
>;

type StderrLevel = NonNullable<Extract<RunEvent, { type: "stderr" }>["level"]>;

/**
 * The level of an agent's stderr output. Events written before the level was recorded take it
 * from the run's next status, given here: a failed or timed-out run makes it an error, any other
 * status a diagnostic. With no status yet it stays an error, so a real failure is never hidden.
 */
function levelAfter(later: Extract<RunEvent, { type: "status" }>): StderrLevel {
  if (later.status === "failed" || later.status === "timed_out") return "error";
  // Accepted limit: an older event from a turn that failed while a pause was pending is
  // followed by "paused" and shows as Diagnostics. Nothing recorded tells it apart (the
  // pause's turnCutShort is also true for an ordinary cancel to pause), and only runs
  // of an earlier version paused; chats never do. Newer runs record the level, so this applies to old events only.
  // A failed handoff turn ends interrupted; its output is still an error (REQ-1.3).
  return later.status === "interrupted" &&
    later.reason?.startsWith("the handoff session could not complete")
    ? "error"
    : "diagnostic";
}

type CompactionEvent = Extract<RunEvent, { type: "compaction" }>;

/** Who decided a permission request, naming a session rule when one was made or used. */
function permissionMeta(
  event: Pick<Extract<RunEvent, { type: "permission" }>, "decision" | "by" | "rule">,
): string {
  if (event.rule !== "session") return `${event.decision} by ${event.by}`;
  return event.by === "user" ? "allowed for this session by user" : "allowed for this session";
}

/** How one compaction state reads in the chat. */
function compactionBlock(event: CompactionEvent): Pick<Block, "text" | "detail" | "tone"> {
  const { text, tone } = {
    in_progress: { text: "Compacting the conversation context", tone: "info" as const },
    completed: { text: "Compacted the conversation context", tone: "info" as const },
    failed: { text: "Could not compact the conversation context", tone: "error" as const },
    cancelled: { text: "Context compaction was cancelled", tone: "warning" as const },
  }[event.status];
  const detail = event.status === "failed" ? (event.error ?? event.summary) : event.summary;
  return { text, tone, ...(detail === undefined ? {} : { detail }) };
}

/** How a tool call's state reads in a step row: nothing once it completed. */
const toolStatus = (status: string): string =>
  status === "completed" ? "" : status.replaceAll("_", " ");

/** How a script call's state reads in a step row. */
export const scriptCallStatus = (status: ScriptCall["status"]): string =>
  ({ in_progress: "running", ok: "done", error: "failed", cancelled: "cancelled" })[status];

/** What a transcript keeps between calls, so a longer event array only reads its new events. */
interface TranscriptState {
  /** The array the blocks were last built from. */
  events: readonly RunEvent[];
  blocks: Block[];
  /** Positions in `blocks`, by the id later events update them with. */
  tools: Map<string, number>;
  loose: Map<string, number>;
  compactions: Map<string, number>;
  /** The message or thought block streamed text still joins. */
  open: number | undefined;
  /** Positions of older stderr blocks whose level the run's next status decides; see `levelAfter`. */
  unresolved: number[];
  /** Whether `blocks` changed since the array last handed out. */
  changed: boolean;
  /** How many blocks the last handed-out array holds; only blocks after them may change in place. */
  shared: number;
}

const emptyState = (): TranscriptState => ({
  events: [],
  blocks: [],
  tools: new Map(),
  loose: new Map(),
  compactions: new Map(),
  open: undefined,
  unresolved: [],
  changed: true,
  shared: 0,
});

/** Blocks handed out are never changed: an update replaces the block, so unchanged rows keep theirs. */
function replace(state: TranscriptState, position: number, block: Block): void {
  state.blocks[position] = block;
  state.changed = true;
}

/** Changes fields of a block, in place while no caller holds it, so a rebuild does not copy. */
function update(state: TranscriptState, position: number, fields: Partial<Block>): void {
  const block = state.blocks[position];
  if (!block) return;
  if (position >= state.shared) {
    Object.assign(block, fields);
    state.changed = true;
  } else replace(state, position, { ...block, ...fields });
}

function add(state: TranscriptState, block: Block): number {
  state.changed = true;
  return state.blocks.push(block) - 1;
}

/** Reads the event at `index` into the blocks built from the events before it. */
function apply(state: TranscriptState, events: readonly RunEvent[], index: number): void {
  const event = events[index];
  if (!event) return;
  // Raw protocol records must not split the corresponding streamed text message. The agent's plan
  // is current state, shown beside the live status rather than as a row (see chat-plan.tsx).
  if (event.type === "acp" || event.type === "sessionState" || event.type === "plan") return;
  if (event.type === "message" || event.type === "thought") {
    const open = state.open === undefined ? undefined : state.blocks[state.open];
    if (state.open !== undefined && open?.type === event.type) {
      // The hot path while a reply streams: join in place unless a caller already holds the block.
      if (state.open >= state.shared) {
        open.text += event.text;
        state.changed = true;
      } else update(state, state.open, { text: open.text + event.text });
    } else state.open = add(state, { key: String(index), type: event.type, text: event.text });
    return;
  }
  state.open = undefined;
  let text: string;
  switch (event.type) {
    case "status":
      // The first status after an older stderr event decides how that output reads.
      for (const position of state.unresolved)
        if (state.blocks[position]?.level !== levelAfter(event))
          update(state, position, { level: levelAfter(event) });
      state.unresolved = [];
      return;
    case "turnEnd":
    // Steps of the workflows an earlier version ran.
    case "workflow":
    // Code60's own record of a tool call is read on the Events page; the transcript shows the
    // agent's report of the same call.
    case "code60Tool":
      return;
    case "prompt":
      add(state, {
        key: String(index),
        type: event.type,
        text: event.text,
        ...(event.origin === "automatic" ? { automatic: true } : {}),
        ...(event.message ? { message: event.message } : {}),
      });
      return;
    case "stderr": {
      const position = add(state, {
        key: String(index),
        type: event.type,
        text: event.text,
        level: event.level ?? "error",
      });
      if (!event.level) state.unresolved.push(position);
      return;
    }
    case "toolCall": {
      const existing = state.tools.get(event.toolCallId);
      const { diffs, locations, output } = event;
      const tool =
        diffs?.length || locations?.length || output ? { diffs, locations, output } : undefined;
      text = `${event.title}\n${event.kind} / ${event.status}`;
      // The row's icon shows the kind; its state shows only while it is not simply done.
      const step = { title: event.title, meta: toolStatus(event.status), kind: event.kind };
      if (existing !== undefined) {
        update(state, existing, { text, step, tool, mcp: event.mcp });
        return;
      }
      const position = add(state, {
        key: String(index),
        type: event.type,
        text,
        step,
        ...(tool ? { tool } : {}),
        ...(event.mcp === undefined ? {} : { mcp: event.mcp }),
      });
      state.tools.set(event.toolCallId, position);
      return;
    }
    case "scriptCall": {
      // A call is written when it starts and when it ends; the later event replaces the earlier.
      const key = `${event.script}:${event.index}`;
      const call: ScriptCall = {
        key,
        server: event.server,
        tool: event.tool,
        status: event.status,
      };
      const at = event.toolCallId === undefined ? undefined : state.tools.get(event.toolCallId);
      const parent = at === undefined ? undefined : state.blocks[at];
      if (at !== undefined && parent) {
        const calls = [...(parent.calls ?? [])];
        const found = calls.findIndex((entry) => entry.key === key);
        if (found < 0) calls.push(call);
        else calls[found] = call;
        update(state, at, { calls });
        return;
      }
      // A call whose script could not be tied to a tool call still shows, as a step of its own.
      text = `${event.tool}\n${event.status}`;
      const step = { title: event.tool, meta: scriptCallStatus(event.status) };
      const existing = state.loose.get(key);
      if (existing !== undefined) {
        update(state, existing, { text, step });
        return;
      }
      const position = add(state, {
        key: String(index),
        type: event.type,
        text,
        step,
        mcp: { server: event.server },
      });
      state.loose.set(key, position);
      return;
    }
    case "permission": {
      const meta = permissionMeta(event);
      text = `${meta} / ${event.title}`;
      add(state, {
        key: String(index),
        type: event.type,
        text,
        step: { title: event.title, meta },
      });
      return;
    }
    case "notice":
      add(state, {
        key: String(index),
        type: event.type,
        text: event.title,
        tone: event.severity,
        ...(event.description === undefined ? {} : { detail: event.description }),
      });
      return;
    case "compaction": {
      // Each change is written again; the newest state replaces the row in place.
      const existing = state.compactions.get(event.compactionId);
      const shown = compactionBlock(event);
      const block = existing === undefined ? undefined : state.blocks[existing];
      if (existing !== undefined && block) {
        replace(state, existing, { key: block.key, type: block.type, ...shown });
        return;
      }
      const position = add(state, { key: String(index), type: event.type, ...shown });
      state.compactions.set(event.compactionId, position);
      return;
    }
    case "image":
      // The caption is untrusted agent text, shown only as text.
      add(state, {
        key: String(index),
        type: event.type,
        text: event.caption ?? "",
        image: {
          sha256: event.sha256,
          mimeType: event.mimeType,
          width: event.width,
          height: event.height,
          ...(event.caption === undefined ? {} : { caption: event.caption }),
        },
      });
      return;
    case "note":
      add(state, {
        key: String(index),
        type: event.type,
        // An earlier version noted the workflow a chat's tool acted on, by its name.
        text: event.kind === "workflow" ? `Workflow: ${event.text}` : event.text,
        ...(event.detail === undefined ? {} : { detail: event.detail }),
        ...(event.kind === "handoff" ? { kind: event.kind } : {}),
        ...(event.tone === undefined ? {} : { tone: event.tone }),
      });
      return;
  }
}

/**
 * Whether two events are the same record. Arrays rebuilt from a new snapshot hold new objects
 * for the same events, so a reference check alone would rebuild every time.
 */
const sameEvent = (a: RunEvent | undefined, b: RunEvent | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

/**
 * Whether `next` is `previous` with events added after it. Events are records appended in order;
 * a rewind, a sliding window or older history loaded above changes the first event, the last one
 * read or the length, and those rebuild.
 */
export function extendsEvents(previous: readonly RunEvent[], next: readonly RunEvent[]): boolean {
  if (next.length < previous.length) return false;
  if (previous.length === 0) return true;
  const last = previous.length - 1;
  return sameEvent(previous[0], next[0]) && sameEvent(previous[last], next[last]);
}

/**
 * A transcript kept across calls: each call is handed the conversation's whole event array and
 * reads only the events added since the last call, so a streamed event costs the same in a long
 * conversation as in a short one. Any other change rebuilds from the first event. A call that
 * changes nothing returns the array it returned before.
 */
export function transcriptBuilder(): (events: readonly RunEvent[]) => Block[] {
  let state = emptyState();
  let output: Block[] = [];
  return (events) => {
    if (events === state.events && !state.changed) return output;
    if (!extendsEvents(state.events, events)) state = emptyState();
    for (let index = state.events.length; index < events.length; index++)
      apply(state, events, index);
    state.events = events;
    if (state.changed) output = [...state.blocks];
    state.changed = false;
    state.shared = output.length;
    return output;
  };
}

/** Chat blocks: the text of each event, without speaker, turn, or status labels. */
export function transcript(events: readonly RunEvent[]): Block[] {
  return transcriptBuilder()(events);
}
