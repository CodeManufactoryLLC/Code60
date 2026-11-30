/** Structural view of a Carbon suggestion list element (`cds-aichat-autocomplete`). */
interface SuggestionList {
  localName: string;
  isConnected: boolean;
  items?: readonly { id: string }[];
  hasNavigated?: () => boolean;
  shadowRoot?: Searchable | null;
}
interface Searchable {
  querySelectorAll(selector: string): Iterable<unknown>;
}
interface Option {
  matches(selector: string): boolean;
  click(): void;
}
/** The subset of a keydown event this handler reads, so it does not depend on DOM globals. */
export interface PickerKeyEvent {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
  currentTarget: unknown;
  composedPath(): unknown[];
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

const SHADOW_ROOT_NODE = 11;
const searchable = (node: unknown): node is Searchable =>
  typeof (node as Searchable | null)?.querySelectorAll === "function";

/** Finds the open Carbon suggestion list showing our commands, searching only shadow roots. */
function openCommandList(event: PickerKeyEvent, ids: ReadonlySet<string>) {
  const isCommandList = (node: unknown): node is SuggestionList => {
    const list = node as SuggestionList;
    return (
      typeof list.localName === "string" &&
      list.localName.endsWith("aichat-autocomplete") &&
      list.isConnected &&
      typeof list.hasNavigated === "function" &&
      Boolean(list.items?.some((item) => ids.has(item.id)))
    );
  };
  const search = (root: Searchable, depth: number): SuggestionList | undefined => {
    for (const node of root.querySelectorAll("*")) {
      if (isCommandList(node)) return node;
      const shadow = (node as { shadowRoot?: unknown }).shadowRoot;
      if (searchable(shadow) && depth < 8) {
        const found = search(shadow, depth + 1);
        if (found) return found;
      }
    }
    return undefined;
  };
  for (const node of event.composedPath())
    if ((node as { nodeType?: number }).nodeType === SHADOW_ROOT_NODE && searchable(node)) {
      const found = search(node, 6);
      if (found) return found;
    }
  return searchable(event.currentTarget) ? search(event.currentTarget, 0) : undefined;
}

/**
 * Carbon sends the typed text when Enter is pressed while the command list is open but no item
 * was reached with the arrow keys (hovering with the mouse does not count). Picking a command
 * should complete it instead, so Enter and Tab insert the hovered command, or the first one,
 * and leave the composer open for arguments (#359).
 */
export function completeCommandOnKey(ids: ReadonlySet<string>) {
  return (event: PickerKeyEvent) => {
    if (event.key !== "Enter" && event.key !== "Tab") return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing)
      return;
    // Only a composer holding a trigger character can have the command list open.
    const editor = event.composedPath()[0] as { textContent?: string | null } | undefined;
    if (!/[/$]/.test(editor?.textContent ?? "")) return;
    const list = openCommandList(event, ids);
    if (!list || list.hasNavigated?.()) return;
    const options = [
      ...(list.shadowRoot?.querySelectorAll('li[role="option"]:not([aria-disabled="true"])') ?? []),
    ] as Option[];
    const pick = options.find((option) => option.matches(":hover")) ?? options[0];
    if (!pick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    pick.click();
  };
}
