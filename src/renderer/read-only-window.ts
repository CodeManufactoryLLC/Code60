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

/** The connection state a page was showing. */
export type ShownConnection = { connected: boolean; epoch: number };
/** A page on screen: the client it calls and the connection state it shows. */
export type WindowView<C> = { client: C; connection: ShownConnection };

/**
 * Another window took control. When `client` is the one whose page is on screen, it stops for
 * good and its page is kept, read-only, as it was; otherwise there is nothing to keep.
 */
export function freezeShownPage<C extends { freeze(): void }>(
  shown: C | undefined,
  client: C,
  connection: ShownConnection,
): WindowView<C> | null {
  if (shown !== client) return null;
  client.freeze();
  return { client, connection };
}

/**
 * What the window shows: the live page when this window controls Code60, else the page it kept
 * after losing control, read-only. Without either, the window shows its connect screen.
 */
export function shownView<C>(
  live: C | undefined,
  connection: ShownConnection,
  frozen: WindowView<C> | null,
  hasSession: boolean,
): { view: WindowView<C> | undefined; readOnly: boolean } {
  if (live) return { view: { client: live, connection }, readOnly: false };
  if (frozen && hasSession) return { view: frozen, readOnly: true };
  return { view: undefined, readOnly: false };
}

/** The Take control label, which reports a transfer still under way. */
export const takeControlLabel = (busy: boolean, controlling: boolean) =>
  busy || controlling ? readOnlyNotice.busy : readOnlyNotice.action;

/** The parts of a DOM event the read-only rules read and stop. */
export interface ReadOnlyEvent {
  target: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}
export interface ReadOnlyKeyEvent extends ReadOnlyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

const onInteractive = (target: unknown) =>
  Boolean(
    (target as { closest?: (selector: string) => unknown } | null)?.closest?.(
      READ_ONLY_INTERACTIVE,
    ),
  );

/**
 * Capture-phase handlers for a frozen page: input that could change something is stopped and
 * reported through `refused`, which points at Take control. Scrolling and reading pass.
 */
export function readOnlyInputHandlers(refused: () => void) {
  const refuse = (event: ReadOnlyEvent) => {
    event.preventDefault();
    event.stopPropagation();
    refused();
  };
  const onControl = (event: ReadOnlyEvent) => {
    if (onInteractive(event.target)) refuse(event);
  };
  return {
    onClickCapture: onControl,
    onMouseDownCapture: onControl,
    onKeyDownCapture: (event: ReadOnlyKeyEvent) => {
      if (readOnlyKeyBlocked(event.key, event)) refuse(event);
    },
    onSubmitCapture: refuse,
    onPasteCapture: refuse,
    onDropCapture: refuse,
  };
}

/** Numbers each client's page so it stays one App instance, frozen or live. */
export function clientKeys<C extends object>() {
  const keys = new WeakMap<C, number>();
  let next = 0;
  return (client: C) => {
    let key = keys.get(client);
    if (key === undefined) {
      key = ++next;
      keys.set(client, key);
    }
    return key;
  };
}

/** The class of the notice above a frozen page; input inside it is never stopped. */
export const READ_ONLY_NOTICE_CLASS = "read-only-window-notice";

/** The document, or a stand-in: where a frozen page's input is caught. */
export interface ReadOnlyRoot {
  addEventListener(type: string, listener: (event: Event) => void, capture: boolean): void;
  removeEventListener(type: string, listener: (event: Event) => void, capture: boolean): void;
  querySelector(selector: string): { focus(): void } | null;
}

/**
 * The read-only state of one browser window: which client's page is on screen, the page it
 * keeps after another window takes control, and whether the person tried to act in it.
 * `changed` asks the window to render again.
 */
export class ReadOnlyWindow<C extends { freeze(): void }> {
  private shown: C | undefined;
  private frozen: WindowView<C> | null = null;
  private connection: ShownConnection = { connected: false, epoch: 0 };
  /** The person tried to act in the frozen page, so the notice says why nothing happened. */
  attention = false;
  /** Each client's page is its own App instance; a frozen page keeps the instance it had. */
  readonly key = clientKeys<C>();

  constructor(private readonly changed: () => void) {}

  /** A client's page is on screen; a page kept from before gives way to it. */
  show(client: C) {
    this.shown = client;
    this.frozen = null;
    this.changed();
  }

  /** Another window took control from `client`; its page is kept if it is the one shown. */
  controlLost(client: C) {
    this.frozen = freezeShownPage(this.shown, client, this.connection) ?? this.frozen;
    this.changed();
  }

  /** The window has a new session, or none, in which case nothing from before is kept. */
  established(hasSession: boolean) {
    this.attention = false;
    if (!hasSession) {
      this.shown = undefined;
      this.frozen = null;
    }
    this.changed();
  }

  /** What to render now; remembers the live connection state a kept page will show. */
  view(live: C | undefined, connection: ShownConnection, hasSession: boolean) {
    if (live) this.connection = connection;
    return shownView(live, connection, this.frozen, hasSession);
  }

  /**
   * While the page is read-only, stops input on `root` that could change it (except in the
   * notice) and points at Take control. Returns the cleanup.
   */
  guard(root: ReadOnlyRoot, readOnly: boolean): () => void {
    if (!readOnly) return () => {};
    const handlers = readOnlyInputHandlers(() => {
      this.attention = true;
      this.changed();
      root.querySelector(`.${READ_ONLY_NOTICE_CLASS} button`)?.focus();
    });
    const listeners = (
      [
        ["click", handlers.onClickCapture],
        ["mousedown", handlers.onMouseDownCapture],
        ["keydown", handlers.onKeyDownCapture],
        ["submit", handlers.onSubmitCapture],
        ["paste", handlers.onPasteCapture],
        ["drop", handlers.onDropCapture],
      ] as const
    ).map(([type, handle]) => {
      const listener = (event: Event) => {
        const target = event.target as { closest?: (selector: string) => unknown } | null;
        if (!target?.closest?.(`.${READ_ONLY_NOTICE_CLASS}`))
          handle(event as unknown as ReadOnlyKeyEvent);
      };
      root.addEventListener(type, listener, true);
      return [type, listener] as const;
    });
    return () => {
      for (const [type, listener] of listeners) root.removeEventListener(type, listener, true);
    };
  }
}
