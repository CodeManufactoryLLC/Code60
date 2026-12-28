/**
 * Inherited activity: a closed container shows, on its own label, that something nested inside
 * it is working, and stops showing it once it is open, when the working element (or a closed
 * container around it) shows it instead. Own activity always shows.
 */

/** One element as this rule sees it: a label that can show activity, and what is nested in it. */
export interface ActivityNode {
  /** The element itself is working. */
  own: boolean;
  /** Whether a container is open; absent for an element that holds nothing. */
  open?: boolean | undefined;
  /** Nested elements that are hidden while it is closed. */
  children?: readonly ActivityNode[] | undefined;
  /** Nested elements it still draws while closed (a waiting or selected row); they show their own. */
  kept?: readonly ActivityNode[] | undefined;
  /** Work is under way inside it that no listed child stands for (agents a row waits on). */
  hidden?: boolean | undefined;
}

/** Whose activity a label shows: the element's own, or that of something nested in it. */
export type ShownActivity = "own" | "inherited" | undefined;

/** What a closed container says, to a pointer and to assistive technology, for inherited activity. */
export const INHERITED_ACTIVITY_TEXT = "An agent inside is working";

/** What a campaign's header says while its Campaign Manager's own turn runs. */
export const CAMPAIGN_MANAGER_WORKING_TEXT = "Campaign Manager working";

/** Whether the element, or anything nested in it at any depth, is working. */
export function worksInside(node: ActivityNode): boolean {
  return (
    node.own ||
    node.hidden === true ||
    (node.children ?? []).some(worksInside) ||
    (node.kept ?? []).some(worksInside)
  );
}

/** What one element's label shows. Each element asks for itself, so nesting needs no walk down. */
export function shownActivity(node: ActivityNode): ShownActivity {
  if (node.own) return "own";
  if (node.open !== false) return undefined;
  return node.hidden === true || (node.children ?? []).some(worksInside) ? "inherited" : undefined;
}
