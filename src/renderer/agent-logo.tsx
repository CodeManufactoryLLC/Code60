import type { CSSProperties } from "react";
import { Icon } from "./icons.js";

const logos = import.meta.glob<string>("./agent-logos/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

/** Carbon `terminal` geometry (Apache-2.0), the fallback mark for providers without artwork. */
const terminalLogo = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
    '<path d="M26,4H6A2,2,0,0,0,4,6V26a2,2,0,0,0,2,2H26a2,2,0,0,0,2-2V6A2,2,0,0,0,26,4Zm0,2v4H6V6ZM6,26V12H26V26Z"/>' +
    '<path d="M10.76 16.18 13.58 19.01 10.76 21.84 12.17 23.25 16.41 19.01 12.17 14.77 10.76 16.18z"/>' +
    "</svg>",
)}`;

function logoUrl(key: string): string | undefined {
  return logos[`./agent-logos/${key}.svg`];
}

/**
 * The provider mark as a URL, for surfaces that cannot host an <img>, such as a
 * web component's shadow part. `key` matches the `agent-logo-<key>` class names
 * so theme filters apply alike; unknown providers get the terminal mark.
 */
export function agentLogoSource(id: string): { key: string; url: string } {
  const key = id.toLowerCase();
  const url = logoUrl(key);
  return url ? { key, url } : { key: "terminal", url: terminalLogo };
}

/**
 * Attributes that paint a provider mark before a Carbon history item's `name`
 * part (see `.carbon-app [data-agent]::part(name)` in application.scss).
 */
export function agentLogoPartProps(agent: string | undefined): {
  "data-agent"?: string;
  style?: CSSProperties;
} {
  if (!agent) return {};
  const { key, url } = agentLogoSource(agent);
  return {
    "data-agent": key,
    style: { "--chat-history-agent-logo": `url("${url.replace(/"/g, "%22")}")` } as CSSProperties,
  };
}

export function AgentLogo({ id, size = 28 }: { id: string; size?: number }) {
  const key = id.toLowerCase();
  const src = logoUrl(key);
  return src ? (
    <img className={`agent-logo agent-logo-${key}`} src={src} alt="" width={size} height={size} />
  ) : (
    <Icon name="terminal" />
  );
}
