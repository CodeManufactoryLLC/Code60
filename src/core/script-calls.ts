import type { AgentUpdate } from "../agents/index.js";
import type { ScriptCallReport } from "./kernel/index.js";
import type { RunEventBody } from "./types.js";

type ToolCallUpdate = Extract<AgentUpdate, { type: "toolCall" }>;

/** Script runs remembered after their `code60_execute` call closed, for a report that trails it. */
const REMEMBERED = 64;

/**
 * Ties each tool call a Code Mode script makes to the `code60_execute` call that ran the script.
 * The script server knows the script but not the provider's tool call ID, and
 * the provider's update knows the ID. Both carry a key derived from the script, so a script is
 * matched to the oldest open call with its key that no other script has taken. A provider that
 * does not send the script leaves its call without a key; such a call is matched only when it is
 * the one open call left, so a script is never shown under a call that did not run it.
 */
export class ScriptCalls {
  /** Open `code60_execute` calls in the order the provider announced them. */
  private readonly open = new Map<string, { key: string | undefined; script?: string }>();
  /** The call each script run was matched to. */
  private readonly parents = new Map<string, string | undefined>();

  /**
   * Notes a provider's tool call update and returns it as it is saved, without the mark that
   * only this matching needs.
   */
  observe(update: ToolCallUpdate): Omit<ToolCallUpdate, "codeMode"> {
    const { codeMode, ...saved } = update;
    if (codeMode === undefined) return saved;
    if (update.status === "pending" || update.status === "in_progress") {
      const known = this.open.get(update.toolCallId);
      this.open.set(update.toolCallId, { ...known, key: codeMode.key ?? known?.key });
    } else this.open.delete(update.toolCallId);
    return saved;
  }

  /**
   * Forgets every open call. A turn that ends or is cancelled leaves calls the provider never
   * closed, and none of them can still run a script; the ties already made are kept.
   */
  endTurn(): void {
    this.open.clear();
  }

  /** The run event for one report, under the call that ran its script when that is known. */
  event(report: ScriptCallReport): Extract<RunEventBody, { type: "scriptCall" }> {
    const toolCallId = this.parent(report);
    return {
      type: "scriptCall",
      script: report.script,
      index: report.index,
      ...(toolCallId === undefined ? {} : { toolCallId }),
      server: report.server,
      tool: report.tool,
      status: report.status,
      ...(report.durationMs === undefined ? {} : { durationMs: report.durationMs }),
    };
  }

  private parent(report: ScriptCallReport): string | undefined {
    if (this.parents.has(report.script)) return this.parents.get(report.script);
    const free = [...this.open].filter(([, call]) => call.script === undefined);
    const match =
      free.find(([, call]) => call.key === report.key) ??
      // A call whose script the provider never sent: only when nothing else could have run it.
      (free.length === 1 && free[0]?.[1].key === undefined ? free[0] : undefined);
    if (match) match[1].script = report.script;
    this.parents.set(report.script, match?.[0]);
    if (this.parents.size > REMEMBERED) {
      const [oldest] = this.parents.keys();
      if (oldest !== undefined) this.parents.delete(oldest);
    }
    return match?.[0];
  }
}
