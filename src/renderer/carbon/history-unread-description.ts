/**
 * A chat history row with an unread dot says so to a screen reader (spec unread-agent-dot,
 * REQ-009). Carbon's history item draws its focusable button inside its shadow root and takes no
 * ARIA attributes from its host, so the row's `data-unread` attribute is copied onto that button
 * as `aria-description`. A Lit controller syncs it after every render (renaming swaps the
 * button), and a MutationObserver on the host syncs it when only the attribute changes, which
 * does not render the element again.
 */

/** The history rows that can show the dot. */
export const UNREAD_ROW_ELEMENTS = [
  "cds-aichat-history-panel-item",
  "cds-aichat-history-search-item",
] as const;

/** What a screen reader hears after the row's name while the dot shows. */
export const UNREAD_DESCRIPTION = "Unread messages";

interface RowHost extends Element {
  renderRoot?: Element | ShadowRoot;
  addController(controller: {
    hostConnected?(): void;
    hostUpdated?(): void;
    hostDisconnected?(): void;
  }): void;
}

interface InitializableClass {
  addInitializer?(initializer: (instance: RowHost) => void): void;
}

interface Registry {
  get(name: string): CustomElementConstructor | undefined;
  whenDefined(name: string): Promise<CustomElementConstructor>;
}

type Observe = (host: Element, sync: () => void) => (() => void) | undefined;

/** Copies the host's unread state onto its shadow button. */
export function syncUnreadDescription(host: RowHost): void {
  const button = host.renderRoot?.querySelector("button");
  if (!button) return;
  if (host.hasAttribute("data-unread")) {
    if (button.getAttribute("aria-description") !== UNREAD_DESCRIPTION)
      button.setAttribute("aria-description", UNREAD_DESCRIPTION);
  } else button.removeAttribute("aria-description");
}

const controlled = new WeakSet<object>();

function control(host: RowHost, observe: Observe) {
  if (controlled.has(host)) return;
  controlled.add(host);
  let stop: (() => void) | undefined;
  const sync = () => syncUnreadDescription(host);
  host.addController({
    hostConnected() {
      stop?.();
      stop = observe(host, sync);
      sync();
    },
    hostUpdated: sync,
    hostDisconnected() {
      stop?.();
      stop = undefined;
    },
  });
}

const watchAttribute: Observe = (host, sync) => {
  if (typeof MutationObserver !== "function") return undefined;
  const observer = new MutationObserver(sync);
  observer.observe(host, { attributes: true, attributeFilter: ["data-unread"] });
  return () => observer.disconnect();
};

const initialized = new WeakSet<object>();

function initialize(element: CustomElementConstructor | undefined, observe: Observe): boolean {
  const initializable = element as InitializableClass | undefined;
  if (!element || typeof initializable?.addInitializer !== "function") return false;
  if (!initialized.has(element)) {
    initialized.add(element);
    initializable.addInitializer((host) => control(host, observe));
  }
  return true;
}

/**
 * Describes unread rows from now on: in rows made after this runs, and in rows already under
 * `root`. Returns how many row classes were ready at once.
 */
export function describeUnreadRows(
  registry: Registry | undefined = globalThis.customElements,
  root: Pick<Document, "querySelectorAll"> | undefined = globalThis.document,
  observe: Observe = watchAttribute,
): number {
  if (!registry) return 0;
  const sweep = (name: string) => {
    for (const host of root?.querySelectorAll(name) ?? []) {
      const row = host as Partial<RowHost>;
      if (typeof row.addController === "function") control(host as RowHost, observe);
    }
  };
  let ready = 0;
  for (const name of UNREAD_ROW_ELEMENTS) {
    if (initialize(registry.get(name), observe)) {
      ready += 1;
      sweep(name);
    } else {
      void registry.whenDefined(name).then((defined) => {
        initialize(defined, observe);
        sweep(name);
      });
    }
  }
  return ready;
}
