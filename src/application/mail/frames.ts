import { DEFAULT_PROMPT_TEMPLATES, type OwnerAddress, renderPrompt } from "../../bridge/index.js";
import type { ActiveTemplate } from "./senders.js";

/** Joins the items of a route sent together into one turn's text. */
export type Frame = (
  items: readonly { text: string; taskId?: string }[],
  to: OwnerAddress,
) => string;

/**
 * Frames for routes sent together, so a joined turn reads exactly as today's (REQ-2.1): each
 * posted message holds one item, and the frame wraps the items of one turn.
 */

/** Worker results for a project chat or Work Owner: `worker.updates.project` around the lines. */
export function projectWorkerFrame(template?: ActiveTemplate): Frame {
  return (items) =>
    renderPrompt(
      "worker.updates.project",
      template?.("worker.updates.project") ?? DEFAULT_PROMPT_TEMPLATES["worker.updates.project"],
      { updates: items.map((item) => item.text).join("\n") },
    );
}

/** Worker results for Relay or a Custom Assistant, under their originating task, as today. */
export const relayWorkerFrame: Frame = (items) =>
  [
    `Worker results for originating task ${items[0]?.taskId ?? ""}. Target labels are authoritative provenance, not completion proof.`,
    ...items.map((item) => item.text),
  ].join("\n");
