/**
 * What the person was looking at when they sent a message from the Ask drawer (context.page),
 * added after their message. The folder comes from Code60's own state, never from text a person or
 * an agent wrote.
 *
 * This file must not construct Zod schemas; `index.ts` enables jitless mode before it builds them.
 */
export const PAGE_CONTEXT_TEMPLATE = [
  "--- Page ---",
  "The person sent this while looking at the project at {{project}}. When they say this, it or here, they mean that project. Use that folder as the project argument of GitHub and table tools.",
].join("\n");

/** A page as `renderPageContext` takes it: the same fields as a send request's `page`. */
export interface PageContext {
  kind: "project";
  project: string;
}

/** The page block for a message. Starts with a blank line. */
export const renderPageContext = (page: PageContext): string =>
  `\n\n${PAGE_CONTEXT_TEMPLATE.replace("{{project}}", () => page.project)}`;
