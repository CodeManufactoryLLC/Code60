import { DEFAULT_PROMPT_TEMPLATES, renderPrompt } from "../../bridge/index.js";
import type { AutomaticMail, Frame } from "./automatic.js";
import type { ActiveTemplate } from "./senders.js";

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

/** Registers the worker frames for every conversation kind that takes worker results. */
export function registerWorkerFrames(mail: AutomaticMail, template?: ActiveTemplate): void {
  const project = projectWorkerFrame(template);
  mail.registerFrame("workers", project, "chat");
  mail.registerFrame("workers", project, "spec");
  mail.registerFrame("workers", relayWorkerFrame, "relay");
  mail.registerFrame("workers", relayWorkerFrame, "assistant");
}
