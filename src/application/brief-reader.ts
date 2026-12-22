import { WORKSTREAM_BRIEF_HEADING } from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";

/** Finds a re-orientation brief in a Work Owner's events: the last message of its brief turn. */
export class BriefReader {
  private text: string | undefined;
  private readonly tools = new Set<string>();

  /** The brief, once the turn that was asked for it ends well. */
  event(event: RunEvent): string | undefined {
    if (event.type === "prompt") {
      const asked = event.origin === "automatic" && event.text.startsWith(WORKSTREAM_BRIEF_HEADING);
      this.text = asked ? "" : undefined;
      this.tools.clear();
    } else if (this.text === undefined) return undefined;
    else if (event.type === "message") this.text += event.text;
    else if (event.type === "toolCall" && !this.tools.has(event.toolCallId)) {
      // What was said before a tool call is progress, not the brief. A call's later updates pass.
      this.tools.add(event.toolCallId);
      this.text = "";
    } else if (event.type === "turnEnd") {
      const text = this.text.trim();
      this.text = undefined;
      return event.stopReason === "end_turn" && text ? text : undefined;
    }
    return undefined;
  }
}
