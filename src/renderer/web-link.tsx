import { Link } from "@carbon/react";
import type { MouseEvent, ReactNode } from "react";
import { type ApplicationClient, parseWebLink } from "../bridge/index.js";

/** Asks main to confirm an HTTP(S) destination and open it in the person's browser. */
export type OpenWebLink = ApplicationClient["openWebLink"];

/** How a link sits among other controls. */
export interface WebLinkOptions {
  /** Its accessible name, when the text alone does not say where it goes. */
  label?: string | undefined;
  /** Keeps its click from reaching the controls around it, such as a card that opens on click. */
  isolated?: boolean | undefined;
}

/**
 * Opens `url` in the person's browser, as every link on the Specs page does: main confirms the
 * address natively first, and opens nothing when the person cancels.
 */
export function webLink(
  url: string,
  openLink: OpenWebLink,
  text: ReactNode,
  { label, isolated = false }: WebLinkOptions = {},
) {
  return (
    <Link
      inline
      href={url}
      aria-label={label}
      onClick={(event: MouseEvent) => {
        event.preventDefault();
        if (isolated) event.stopPropagation();
        void openLink({ url });
      }}
    >
      {text}
    </Link>
  );
}

/** What `pullRequestUrl` reads of a pull request: its number and the address given for it. */
export interface PullRequestAddress {
  number: number;
  url?: string | undefined;
}

/**
 * The pull request's page on GitHub, only when `pull.url` is a valid web link (no credentials),
 * uses https on github.com and names this pull request's number; otherwise undefined, so the
 * caller shows plain text rather than a link.
 */
export function pullRequestUrl(pull: PullRequestAddress | undefined): string | undefined {
  if (!pull?.url) return undefined;
  let url: URL;
  try {
    url = new URL(parseWebLink({ url: pull.url }).url);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port) return undefined;
  if (url.search || url.hash) return undefined;
  const match = /^\/[^/]+\/[^/]+\/pull\/(\d+)$/.exec(url.pathname);
  if (!match || Number(match[1]) !== pull.number) return undefined;
  return pull.url;
}
