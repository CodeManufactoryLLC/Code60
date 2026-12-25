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
 * update. Animations (loading skeletons, the working diamond on a row's `name` part) stay.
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

export const HISTORY_SHADOW_CSS = "*, *::before, *::after { transition: none !important; }";

/** The parts of a Lit element this needs. */
interface ControllerHost {
  renderRoot?: Element | ShadowRoot;
  addController(controller: { hostConnected?(): void; hostUpdated?(): void }): void;
}

/** A Lit element class: `addInitializer` runs for each instance it constructs from now on. */
interface InitializableClass {
  addInitializer?(initializer: (instance: ControllerHost) => void): void;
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

function still(
  element: CustomElementConstructor | undefined,
  sheet: CSSStyleSheet,
  later: (task: () => void) => void,
): boolean {
  const initializable = element as InitializableClass | undefined;
  if (!element || typeof initializable?.addInitializer !== "function") return false;
  if (initialized.has(element)) return true;
  initialized.add(element);
  initializable.addInitializer((host) => {
    // A subclass can inherit its parent's initializer as well as get its own; control it once.
    if (controlled.has(host)) return;
    controlled.add(host);
    const adopt = () => adoptStillSheet(host, sheet);
    host.addController({
      hostConnected() {
        adopt();
        // Some components replace the sheets after Lit's connectedCallback; add it back after.
        later(adopt);
      },
      hostUpdated: adopt,
    });
  });
  return true;
}

/**
 * Turns transitions off inside the chat history's shadow roots, for elements created from now
 * on. Elements already defined are changed at once, the rest as they are defined. Returns how
 * many were changed at once.
 */
export function stillHistoryShadowRoots(
  registry: ElementRegistry | undefined = globalThis.customElements,
  makeSheet: (() => CSSStyleSheet) | undefined = typeof CSSStyleSheet === "function"
    ? () => new CSSStyleSheet()
    : undefined,
  later: (task: () => void) => void = queueMicrotask,
): number {
  if (!registry || !makeSheet) return 0;
  const sheet = makeSheet();
  sheet.replaceSync(HISTORY_SHADOW_CSS);
  let now = 0;
  for (const name of HISTORY_SHADOW_ELEMENTS) {
    const element = registry.get(name);
    if (element) {
      if (still(element, sheet, later)) now += 1;
    } else {
      void registry.whenDefined(name).then((defined) => still(defined, sheet, later));
    }
  }
  return now;
}
