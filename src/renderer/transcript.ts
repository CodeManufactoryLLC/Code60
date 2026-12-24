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
 * from the run's next status: a failed or timed-out run makes it an error, any other status a
 * diagnostic, and no status yet keeps it an error so a real failure is never hidden.
 */
function stderrLevel(events: readonly RunEvent[], index: number): StderrLevel {
  const event = events[index];
  if (event?.type === "stderr" && event.level) return event.level;
  for (let next = index + 1; next < events.length; next++) {
    const later = events[next];
    if (later?.type !== "status") continue;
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
  return "error";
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

/** Chat blocks: the text of each event, without speaker, turn, or status labels. */
export function transcript(events: readonly RunEvent[]): Block[] {
  const blocks: Block[] = [];
  const tools = new Map<string, Block>();
  const loose = new Map<string, Block>();
  const compactions = new Map<string, Block>();
  let open: Block | undefined;
  for (const [index, event] of events.entries()) {
    // Raw protocol records must not split the corresponding streamed text message.
    if (event.type === "acp" || event.type === "sessionState") continue;
    if (event.type === "message" || event.type === "thought") {
      if (open?.type === event.type) open.text += event.text;
      else {
        open = { key: String(index), type: event.type, text: event.text };
        blocks.push(open);
      }
      continue;
    }
    open = undefined;
    let text: string;
    switch (event.type) {
      case "status":
      case "turnEnd":
      // Steps of the workflows an earlier version ran.
      case "workflow":
      // Code60's own record of a tool call is read on the Events page; the transcript shows the
      // agent's report of the same call.
      case "code60Tool":
        continue;
      case "prompt":
        blocks.push({
          key: String(index),
          type: event.type,
          text: event.text,
          ...(event.origin === "automatic" ? { automatic: true } : {}),
          ...(event.message ? { message: event.message } : {}),
        });
        continue;
      case "stderr":
        blocks.push({
          key: String(index),
          type: event.type,
          text: event.text,
          level: stderrLevel(events, index),
        });
        continue;
      case "toolCall": {
        const existing = tools.get(event.toolCallId);
        text = `${event.title}\n${event.kind} / ${event.status}`;
        // The row's icon shows the kind; its state shows only while it is not simply done.
        const step = { title: event.title, meta: toolStatus(event.status), kind: event.kind };
        if (existing) {
          existing.text = text;
          existing.step = step;
          existing.mcp = event.mcp;
          continue;
        }
        const block: Block = {
          key: String(index),
          type: event.type,
          text,
          step,
          ...(event.mcp === undefined ? {} : { mcp: event.mcp }),
        };
        tools.set(event.toolCallId, block);
        blocks.push(block);
        continue;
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
        const parent = event.toolCallId === undefined ? undefined : tools.get(event.toolCallId);
        if (parent) {
          parent.calls ??= [];
          const at = parent.calls.findIndex((entry) => entry.key === key);
          if (at < 0) parent.calls.push(call);
          else parent.calls[at] = call;
          continue;
        }
        // A call whose script could not be tied to a tool call still shows, as a step of its own.
        text = `${event.tool}\n${event.status}`;
        const step = { title: event.tool, meta: scriptCallStatus(event.status) };
        const existing = loose.get(key);
        if (existing) {
          existing.text = text;
          existing.step = step;
          continue;
        }
        const block: Block = {
          key: String(index),
          type: event.type,
          text,
          step,
          mcp: { server: event.server },
        };
        loose.set(key, block);
        blocks.push(block);
        continue;
      }
      case "permission": {
        const meta = permissionMeta(event);
        text = `${meta} / ${event.title}`;
        blocks.push({
          key: String(index),
          type: event.type,
          text,
          step: { title: event.title, meta },
        });
        continue;
      }
      case "notice":
        blocks.push({
          key: String(index),
          type: event.type,
          text: event.title,
          tone: event.severity,
          ...(event.description === undefined ? {} : { detail: event.description }),
        });
        continue;
      case "compaction": {
        // Each change is written again; the newest state replaces the row in place.
        const existing = compactions.get(event.compactionId);
        const shown = compactionBlock(event);
        if (existing) {
          delete existing.detail;
          Object.assign(existing, shown);
          continue;
        }
        const block: Block = { key: String(index), type: event.type, ...shown };
        compactions.set(event.compactionId, block);
        blocks.push(block);
        continue;
      }
      case "image":
        // The caption is untrusted agent text, shown only as text.
        blocks.push({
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
        continue;
      case "note":
        blocks.push({
          key: String(index),
          type: event.type,
          // An earlier version noted the workflow a chat's tool acted on, by its name.
          text: event.kind === "workflow" ? `Workflow: ${event.text}` : event.text,
          ...(event.detail === undefined ? {} : { detail: event.detail }),
          ...(event.kind === "handoff" ? { kind: event.kind } : {}),
          ...(event.tone === undefined ? {} : { tone: event.tone }),
        });
        continue;
    }
  }
  return blocks;
}
