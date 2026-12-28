import type { CSSProperties } from "react";
import type { AgentHandle, AssistantHandle } from "../bridge/index.js";
import campaignIconUrl from "./handle-icons/campaign.png";

export type OrigamiHandle = AgentHandle | AssistantHandle;

const handleIcons = import.meta.glob<string>("./handle-icons/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

/** Resolves the bundled origami SVG URL for an agent or custom assistant handle. */
export function handleIconUrl(
  handle: Pick<AgentHandle, "animal" | "color"> | Pick<AssistantHandle, "shape" | "color">,
): string | undefined {
  const noun = "animal" in handle ? handle.animal : handle.shape;
  return handleIcons[`./handle-icons/${noun}-${handle.color}.svg`];
}

/** The mountain-and-flag icon shown on a campaign's header and its Work Owner chat. */
export const workOwnerIconUrl: string = campaignIconUrl;

/**
 * Attributes that paint an origami handle icon before a Carbon history item's `name`
 * part (see `.carbon-chat-history-shell [data-handle-icon]::part(name)::before` in
 * application.scss) and expose the handle name exclusively as a hover/focus tooltip.
 */
export function handleIconPartProps(handle: OrigamiHandle | undefined): {
  "data-handle-icon"?: string;
  "data-tooltip"?: string;
  style?: CSSProperties;
} {
  if (!handle) return {};
  const url = handleIconUrl(handle);
  if (!url) return { "data-tooltip": handle.name };
  return {
    "data-handle-icon": "",
    "data-tooltip": handle.name,
    style: { "--chat-history-agent-logo": `url("${url.replace(/"/g, "%22")}")` } as CSSProperties,
  };
}
