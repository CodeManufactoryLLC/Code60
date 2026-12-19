import type { KeyScope, UserKeymap } from "../bridge/index.js";
import { ASK_DRAWER_ID } from "./ask-drawer-model.js";
import {
  type CommandDefinition,
  commandDefinitions,
  savedCommandDefinitions,
} from "./command-registry.js";
import { focusedItem, type ItemAction } from "./item-commands.js";
import type { Keymap, KeymapStore } from "./keymap.js";
import type { Command } from "./overlays.js";
import { itemActionCommands, sentence } from "./shortcut-commands.js";

/** The scopes for a key press: the focused item, the chat, the page, then everywhere. */
export function shortcutScopes(focused: Element | null, page: string): KeyScope[] {
  const item = focusedItem(focused);
  const scopes: KeyScope[] = item ? [`item:${item.kind}`] : [];
  // The Work Owner and Relay each have their own composer outside Chats.
  if (page === "chat" || focused?.closest(`#${ASK_DRAWER_ID}`) || focused?.closest(".specs-chat"))
    scopes.push("chat");
  scopes.push(`page:${page}`, "global");
  return scopes;
}

interface ItemRunner {
  run(kind: string, id: string, command: string): boolean;
}

/**
 * Runs a command a shortcut names, exactly as choosing it in the palette does. A disabled
 * command says why instead of doing nothing.
 */
export function createShortcutRunner(context: {
  commands: readonly Command[];
  scopeOf(command: string): KeyScope | undefined;
  items: ItemRunner;
  openPalette(focused: Element | null): void;
  closeMenus(): void;
  notify(text: string): void;
}): (command: string, focused: Element | null) => void {
  return (command, focused) => {
    if (command === "palette.open") {
      context.openPalette(focused);
      return;
    }
    if (command.startsWith("prompt.")) {
      if (!context.items.run("composer", "active", command))
        context.notify("Open a chat to use this command.");
      return;
    }
    if (context.scopeOf(command)?.startsWith("item:")) {
      const item = focusedItem(focused);
      if (item) context.items.run(item.kind, item.id, command);
      return;
    }
    const target = context.commands.find((entry) => entry.id === command);
    if (!target) return;
    if (target.disabled) {
      if (target.reason) context.notify(sentence(target.reason));
      return;
    }
    context.closeMenus();
    target.run();
  };
}

type ItemDetails = { title: string; actions: ItemAction[] } | undefined;

/** The palette's list: the focused item's actions first, then commands, then saved Commands. */
export function paletteCommandList(
  item: ItemDetails,
  commands: readonly Command[],
  composer: ItemDetails,
  keymap: Keymap,
): Command[] {
  return [
    ...(item ? itemActionCommands(item.actions, item.title, keymap) : []),
    ...commands,
    ...(composer ? itemActionCommands(composer.actions, "Saved commands", keymap) : []),
  ];
}

/**
 * A stable key for the saved Commands, so bindable definitions follow the Commands themselves
 * rather than each snapshot object.
 */
export const savedCommandsKey = (
  commands: readonly { id: string; name: string; title: string }[],
) => JSON.stringify(commands.map(({ id, name, title }) => [id, name, title]));

/** Every bindable command: the built-in ones and the saved Commands a key names. */
export function keymapDefinitions(key: string): CommandDefinition[] {
  const saved = (JSON.parse(key) as [string, string, string][]).map(([id, name, title]) => ({
    id,
    name,
    title,
  }));
  return [...commandDefinitions, ...savedCommandDefinitions(saved)];
}

export interface KeymapReadState {
  loaded: boolean;
  error: string | null;
}

/** A failed read reports an error only until a read has succeeded once. */
export const keymapReadFailed = (state: KeymapReadState): KeymapReadState =>
  state.loaded ? state : { loaded: false, error: "Could not load keyboard shortcuts." };

/**
 * Reads the saved keymap now and whenever the window regains focus, which picks up another
 * window's changes. Returns the cleanup.
 */
export function watchKeymap(options: {
  read(): Promise<UserKeymap>;
  target: Pick<Window, "addEventListener" | "removeEventListener">;
  loaded(keymap: UserKeymap): void;
  failed(): void;
}): () => void {
  let current = true;
  const refresh = () =>
    void options.read().then(
      (keymap) => {
        if (current) options.loaded(keymap);
      },
      () => {
        if (current) options.failed();
      },
    );
  refresh();
  options.target.addEventListener("focus", refresh);
  return () => {
    current = false;
    options.target.removeEventListener("focus", refresh);
  };
}

/** The store the Keyboard Shortcuts page saves through. */
export function createKeymapStore(
  state: KeymapReadState,
  persist: (user: UserKeymap) => Promise<void>,
  apply: (user: UserKeymap) => void,
  retry: () => void,
): KeymapStore {
  return {
    ...state,
    save: async (user) => {
      await persist(user);
      apply(user);
    },
    reload: retry,
  };
}

interface FocusDocument {
  activeElement: Element | null;
  getElementById(id: string): HTMLElement | null;
}

/**
 * Opens or closes the product navigation. Opening moves focus into it; closing returns focus to
 * the menu button when focus was inside.
 */
export function toggleNavigation(
  open: boolean,
  setOpen: (open: boolean) => void,
  page: FocusDocument,
  nextFrame: (callback: () => void) => void,
): void {
  if (open) {
    setOpen(false);
    if (page.getElementById("navigation-sidebar")?.contains(page.activeElement))
      page.getElementById("navigation-menu-button")?.focus();
    return;
  }
  setOpen(true);
  nextFrame(() =>
    page
      .getElementById("navigation-sidebar")
      ?.querySelector<HTMLElement>('[aria-selected="true"], [role="tab"], button')
      ?.focus(),
  );
}
