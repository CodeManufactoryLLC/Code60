import { pageCommandId } from "./command-registry.js";
import type { ItemAction } from "./item-commands.js";
import { type Keymap, shortcutLabel } from "./keymap.js";
import type { Command } from "./overlays.js";

/** What the commands added for the keyboard system act on. */
export interface ShortcutCommandContext {
  canGoBack: boolean;
  canGoForward: boolean;
  back(): void;
  forward(): void;
  toggleNavigation(): void;
  /** Why the file panel cannot open here, or undefined when it can. */
  filePanelReason: string | undefined;
  toggleFilePanel(): void;
  /** Opens the conversation after (1) or before (-1) the open one; false when there is none. */
  stepConversation(direction: 1 | -1): boolean;
  openChat(): void;
  focusComposer(): void;
  /** Stops the turn in the open chat; false when no turn is running there. */
  stopTurn(): boolean;
  showShortcuts(): void;
  /** Shows Relay's chat in the Primary Sidebar and moves focus to it. */
  showRelay(): void;
  notify(text: string): void;
}

/**
 * Commands that used to exist only as buttons or not at all. They join the palette so every
 * shortcut can also be found by name there.
 */
export function shortcutCommands(context: ShortcutCommandContext): Command[] {
  return [
    {
      id: "ask.toggle",
      label: "Show Relay",
      group: "General",
      icon: "chat",
      run: context.showRelay,
    },
    {
      id: "shortcuts.show",
      label: "Show keyboard shortcuts",
      group: "General",
      icon: "keyboard",
      run: context.showShortcuts,
    },
    {
      id: "history.back",
      label: "Go back",
      group: "Navigation",
      icon: "arrow--left",
      disabled: !context.canGoBack,
      ...(context.canGoBack ? {} : { reason: "No earlier page" }),
      run: context.back,
    },
    {
      id: "history.forward",
      label: "Go forward",
      group: "Navigation",
      icon: "arrow--right",
      disabled: !context.canGoForward,
      ...(context.canGoForward ? {} : { reason: "No later page" }),
      run: context.forward,
    },
    {
      id: "navigation.toggle",
      label: "Toggle product navigation",
      group: "Navigation",
      icon: "side-panel--open",
      run: context.toggleNavigation,
    },
    {
      id: "conversation.previous",
      label: "Previous conversation",
      group: "Navigation",
      icon: "arrow--up",
      run: () => {
        if (!context.stepConversation(-1)) context.notify("No earlier conversation.");
      },
    },
    {
      id: "conversation.next",
      label: "Next conversation",
      group: "Navigation",
      icon: "arrow--down",
      run: () => {
        if (!context.stepConversation(1)) context.notify("No later conversation.");
      },
    },
    {
      id: "files.toggle",
      label: "Switch between chat and files",
      group: "Project",
      icon: "side-panel--open",
      disabled: context.filePanelReason !== undefined,
      ...(context.filePanelReason ? { reason: context.filePanelReason } : {}),
      run: context.toggleFilePanel,
    },
    {
      id: pageCommandId("chat"),
      label: "Go to chat",
      group: "Chat",
      icon: "chat",
      run: context.openChat,
    },
    {
      id: "composer.focus",
      label: "Focus message box",
      group: "Chat",
      icon: "chat",
      run: context.focusComposer,
    },
    {
      id: "turn.stop",
      label: "Stop current turn",
      group: "Chat",
      icon: "stop",
      run: () => {
        if (!context.stopTurn()) context.notify("No turn is running in this chat.");
      },
    },
  ];
}

/** Sets each command's displayed keys from the keymap, so no shortcut text is written by hand. */
export function withShortcutLabels(commands: readonly Command[], keymap: Keymap): Command[] {
  return commands.map((command) => {
    const keys = shortcutLabel(keymap, command.id);
    const { keys: _previous, ...rest } = command;
    return keys ? { ...rest, keys } : rest;
  });
}

/** An item's actions as palette commands in one group, with their keys. */
export function itemActionCommands(
  actions: readonly ItemAction[],
  group: string,
  keymap: Keymap,
): Command[] {
  return withShortcutLabels(
    actions.map(
      (action): Command => ({
        id: action.command,
        label: action.label,
        group,
        ...(action.danger ? { danger: true } : {}),
        ...(action.disabled ? { disabled: true } : {}),
        ...(action.reason ? { reason: action.reason } : {}),
        run: action.run,
      }),
    ),
    keymap,
  );
}

/** Ends a reason with a period for a notification. */
export const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** Something that can be searched for chat controls; `document` in the app. */
export interface ChatControlsRoot {
  querySelectorAll<E extends Element = Element>(selectors: string): ArrayLike<E> & Iterable<E>;
}

const visible = (element: Element) => !element.closest("[hidden], [inert]");

/** The message box of the chat on screen, if one is shown and enabled. */
export function visibleComposerInput(root: ChatControlsRoot): HTMLTextAreaElement | undefined {
  return [...root.querySelectorAll<HTMLTextAreaElement>(".chat-composer-input")].find(
    (input) => visible(input) && !input.disabled,
  );
}

/** The Stop button of the chat on screen, shown only while its turn runs. */
export function visibleStopButton(root: ChatControlsRoot): HTMLButtonElement | undefined {
  return [
    ...root.querySelectorAll<HTMLButtonElement>('.chat-composer button[aria-label="Stop"]'),
  ].find((button) => visible(button) && !button.disabled);
}
