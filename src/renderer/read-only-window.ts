/**
 * A window that lost control of Code60 to another window keeps showing what it last saw, read
 * only, with an inline Take control action (SEC-1.2.2, SEC-1.2.3). These pure rules decide
 * which input the frozen page lets through; `browser-app.tsx` applies them.
 */

/** Why a frozen window refused an action; also the text of a call made from it. */
export const readOnlyMessage =
  "Another window is controlling Code60. Take control to make changes here.";

/** The inline notice above a frozen window's content. */
export const readOnlyNotice = {
  title: "This window is read-only.",
  subtitle: "Another window is controlling Code60. This window shows what it last saw.",
  attention: readOnlyMessage,
  action: "Take control",
  busy: "Taking control…",
} as const;

/** Elements whose click or press could change something, so a frozen window stops it there. */
export const READ_ONLY_INTERACTIVE = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "summary",
  "label",
  "[contenteditable='true']",
  ...[
    "button",
    "link",
    "tab",
    "menuitem",
    "checkbox",
    "radio",
    "switch",
    "option",
    "combobox",
    "slider",
    "treeitem",
  ].map((role) => `[role='${role}']`),
].join(", ");

/** Keys that only move focus, scroll or select, which a frozen window lets through. */
const PASSING_KEYS = new Set([
  "Tab",
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "CapsLock",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
]);

/** Copy and select-all read the page; every other shortcut may act on it. */
const PASSING_SHORTCUTS = new Set(["c", "a"]);

/** Whether a key press in a frozen window could change something and must be stopped. */
export function readOnlyKeyBlocked(
  key: string,
  modifiers: { ctrlKey: boolean; metaKey: boolean; altKey: boolean },
): boolean {
  if (PASSING_KEYS.has(key)) return false;
  if (
    (modifiers.ctrlKey || modifiers.metaKey) &&
    !modifiers.altKey &&
    PASSING_SHORTCUTS.has(key.toLowerCase())
  )
    return false;
  return true;
}
