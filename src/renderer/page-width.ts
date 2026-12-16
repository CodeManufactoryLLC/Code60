import type { RenderedPageId } from "./navigation.js";

/**
 * Pages whose body is a dense table, a board or a workbench, and so spans the whole workspace.
 * Every other page keeps the standard content width (`--page-content-max`): full width is the
 * exception, not the default.
 */
const fullWidthPages: ReadonlySet<RenderedPageId> = new Set<RenderedPageId>([
  "chat",
  "mission-control",
  "factory",
  "projects",
  "debugger",
  "health-check",
  "heartbeat",
  "usage",
  "configurations",
  "events",
  "logs",
  "memories",
  "messages",
  "polling",
  "sessions",
  "worktrees",
]);

/** The `data-page-width` a page panel carries: "full" for the pages above, none otherwise. */
export function pageWidth(id: RenderedPageId): "full" | undefined {
  return fullWidthPages.has(id) ? "full" : undefined;
}

/** Pages whose body is the whole panel, with no heading of the shell's above it. */
const headerlessPages: ReadonlySet<RenderedPageId> = new Set<RenderedPageId>([
  "chat",
  "mission-control",
  "factory",
]);

/** Whether the shell puts a heading above the page's body. */
export function hasPageHeader(id: RenderedPageId): boolean {
  return !headerlessPages.has(id);
}
