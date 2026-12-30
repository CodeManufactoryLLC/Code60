/**
 * The chat history's Carbon web components draw their rows inside shadow roots, where the
 * application's stylesheets cannot reach and only a row's `name` and `date` parts are exposed.
 * Upstream, those rows fade their fill, color and outline over 110ms, the panel's overlay fades
 * over 300ms, and the overflow menu, icon buttons and search fade too. Chat content must change
 * at once (UX-2.1.5), so every such shadow root adopts one more sheet that turns transitions off.
 *
 * The components are Lit elements. Some adopt their class styles when the root is made, others
 * replace the root's sheets in their own connectedCallback (Carbon's icon button and overflow
 * menu), so a Lit controller adds the sheet back once connecting has finished and after every
 * update. Animations (loading skeletons, the spotlight on a working row's `name` part) stay.
 */

/** Every web component the chat history renders, its own and the Carbon ones inside it. */
export const HISTORY_SHADOW_ELEMENTS = [
  "cds-aichat-history-shell",
  "cds-aichat-history-header",
  "cds-aichat-history-toolbar",
  "cds-aichat-history-content",
  "cds-aichat-history-panel",
  "cds-aichat-history-panel-items",
  "cds-aichat-history-panel-menu",
  "cds-aichat-history-panel-item",
  "cds-aichat-history-panel-item-input",
  "cds-aichat-history-search-item",
  "cds-aichat-history-delete-panel",
  "cds-aichat-button",
  "cds-button",
  "cds-icon-button",
  "cds-search",
  "cds-overflow-menu",
  "cds-overflow-menu-body",
  "cds-overflow-menu-item",
] as const;

/**
 * No transitions anywhere in these roots. An overflow menu item is filled only on :hover
 * upstream and its focus ring is transparent here, so a keyboard-focused item takes the hover
 * fill (a danger item keeps its danger fill, without the 3px inset ring).
 *
 * Contrast: the search field keeps a visible edge, the 12px group title takes the body text
 * color, and whatever the keyboard reaches gets the app's thin inset focus line (the custom
 * property comes from accessibility.css and crosses the shadow boundary). That line replaces
 * Carbon's 2px inset band on a button; on a filled button it sits inside the fill in the label's
 * color. The overflow menu's trigger carries the primary class but is not filled.
 */
export const HISTORY_SHADOW_CSS = [
  "*, *::before, *::after { transition: none !important; }",
  // The history and its search results share a private Carbon row button. Match
  // the instantaneous press on the other sidebar views without changing selection.
  "@media (forced-colors: none) { button.cds--side-nav__link:active:not(:disabled) { background-image: linear-gradient(var(--quick-shade), var(--quick-shade)); } }",
  ":host(cds-overflow-menu-item:not([danger], [disabled])) .cds--overflow-menu-options__btn:focus-visible { background-color: var(--cds-layer-hover); }",
  ":host(cds-overflow-menu-item) .cds--overflow-menu-options__btn:focus { box-shadow: none; }",
  ":host(cds-aichat-history-header), :host(cds-aichat-history-toolbar[search-off]) { border-block-end: 0; }",
  ":host(cds-aichat-history-toolbar) cds-search::part(input), :host(cds-search) .cds--search-input { border-block-end: 1px solid var(--cds-border-strong-02); }",
  ":host(cds-aichat-history-panel-menu) .cds--side-nav__submenu-title { color: var(--cds-text-primary); }",
  ":focus-visible { outline: 1px solid var(--code60-focus, currentColor) !important; outline-offset: -1px !important; }",
  ".cds--btn:focus-visible { box-shadow: none !important; }",
  ":host(:not(cds-overflow-menu)) :is(.cds--btn--primary, .cds--btn--secondary, .cds--btn--danger):focus-visible { outline-color: var(--code60-focus-on-fill, currentColor) !important; outline-offset: -3px !important; }",
].join("\n");

/** The parts of a Lit element this needs. */
interface ControllerHost {
  renderRoot?: Element | ShadowRoot;
  addController(controller: { hostConnected?(): void; hostUpdated?(): void }): void;
}

/** A Lit element class: `addInitializer` runs for each instance it constructs from now on. */
interface InitializableClass {
  addInitializer?(initializer: (instance: ControllerHost) => void): void;
}

/** Where already-connected elements are looked for: the document and every open shadow root. */
interface QueryRoot {
  querySelectorAll(selectors: string): ArrayLike<Element> & Iterable<Element>;
}

interface ElementRegistry {
  get(name: string): CustomElementConstructor | undefined;
  whenDefined(name: string): Promise<CustomElementConstructor>;
}

/** Adds `sheet` to the element's shadow root unless it is there already. */
export function adoptStillSheet(host: ControllerHost, sheet: CSSStyleSheet): void {
  const root = host.renderRoot;
  if (!root || !("adoptedStyleSheets" in root)) return;
  const sheets = root.adoptedStyleSheets;
  if (!sheets.includes(sheet)) root.adoptedStyleSheets = [...sheets, sheet];
}

const initialized = new WeakSet<object>();
const controlled = new WeakSet<object>();

function control(host: ControllerHost, sheet: CSSStyleSheet, later: (task: () => void) => void) {
  // A subclass can inherit its parent's initializer as well as get its own; control it once.
  if (controlled.has(host)) return;
  controlled.add(host);
  const adopt = () => adoptStillSheet(host, sheet);
  // Lit calls hostConnected from its connectedCallback, before a subclass's own connectedCallback
  // code runs, and calls hostUpdated after each render but before firstUpdated() and updated().
  // A component that replaces its sheets in those later hooks gets the rule back on its next
  // update, or from the task queued here when it connects.
  host.addController({
    hostConnected() {
      adopt();
      later(adopt);
    },
    hostUpdated: adopt,
  });
}

function still(
  element: CustomElementConstructor | undefined,
  sheet: CSSStyleSheet,
  later: (task: () => void) => void,
): boolean {
  const initializable = element as InitializableClass | undefined;
  if (!element || typeof initializable?.addInitializer !== "function") return false;
  if (initialized.has(element)) return true;
  initialized.add(element);
  initializable.addInitializer((host) => control(host, sheet, later));
  return true;
}

/** Every element matching `selector` under `root`, through open shadow roots. */
function connected(root: QueryRoot, selector: string): Element[] {
  const found: Element[] = [];
  const visit = (scope: QueryRoot) => {
    for (const element of scope.querySelectorAll("*")) {
      if (element.matches(selector)) found.push(element);
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(root);
  return found;
}

/**
 * Elements made before this module ran (a history already on screen when its chunk reloads) get
 * the same controller; Lit runs hostConnected at once for a host that is already connected.
 */
function sweep(
  root: QueryRoot | undefined,
  selector: string,
  sheet: CSSStyleSheet,
  later: (task: () => void) => void,
) {
  if (!root) return 0;
  const hosts = connected(root, selector).filter(
    (element): element is Element & ControllerHost =>
      typeof (element as Partial<ControllerHost>).addController === "function",
  );
  for (const host of hosts) control(host, sheet, later);
  return hosts.length;
}

let shared: CSSStyleSheet | undefined;

/** The one transition-off sheet, made on first use and shared by every root and every call. */
function stillSheet(makeSheet: () => CSSStyleSheet): CSSStyleSheet {
  if (!shared) {
    shared = makeSheet();
    shared.replaceSync(HISTORY_SHADOW_CSS);
  }
  return shared;
}

/**
 * Turns transitions off inside the chat history's shadow roots: in elements created from now on
 * (classes already defined at once, the rest as they are defined) and in ones already connected
 * under `root`. Returns how many classes were changed at once.
 *
 * Nothing is missed in between: for a defined class the initializer is added before the sweep,
 * synchronously, so no instance can be made between them. A class defined later upgrades the
 * elements already in the page while it is defined, before its initializer can run, so those are
 * swept when its definition is seen.
 */
export function stillHistoryShadowRoots(
  registry: ElementRegistry | undefined = globalThis.customElements,
  makeSheet: (() => CSSStyleSheet) | undefined = typeof CSSStyleSheet === "function"
    ? () => new CSSStyleSheet()
    : undefined,
  later: (task: () => void) => void = queueMicrotask,
  root: QueryRoot | undefined = globalThis.document,
): number {
  if (!registry || !makeSheet) return 0;
  const sheet = stillSheet(makeSheet);
  let now = 0;
  for (const name of HISTORY_SHADOW_ELEMENTS) {
    const element = registry.get(name);
    if (element) {
      if (still(element, sheet, later)) now += 1;
    } else {
      void registry.whenDefined(name).then((defined) => {
        still(defined, sheet, later);
        sweep(root, name, sheet, later);
      });
    }
  }
  sweep(root, HISTORY_SHADOW_ELEMENTS.join(", "), sheet, later);
  return now;
}

/** Forgets the shared sheet, so a test can start from none. */
export function resetHistoryShadowSheetForTests(): void {
  shared = undefined;
}
