import {
  type DefaultBinding,
  type KeyScope,
  pages,
  parseKeys,
  type ResolvedBinding,
} from "../bridge/index.js";

/**
 * Every command a key can be bound to: its stable id, the title the palette and the Keyboard
 * Shortcuts page show, and its default keys. Palette commands use the same ids, so a binding runs
 * exactly what choosing the command runs.
 */
export interface CommandDefinition extends DefaultBinding {
  title: string;
  group: CommandGroup;
  /**
   * Leaves the keys to Monaco and the terminal while one has focus, because they mean something
   * there (Mod+/ comments a line, Mod+[ outdents).
   */
  yieldToWidgets?: boolean;
  /** Holding the keys runs the command again. */
  repeat?: boolean;
}

export const commandGroups = [
  "General",
  "Navigation",
  "Pages",
  "Project",
  "Chat",
  "Conversation",
  "Appearance",
  "Saved commands",
] as const;
type CommandGroup = (typeof commandGroups)[number];

/** The G sequences that open pages: G then the page's letter. */
const pageSequences: Partial<Record<(typeof pages)[number]["id"], string>> = {
  home: "G H",
  files: "G F",
  search: "G S",
  projects: "G P",
  "mission-control": "G M",
  workflows: "G W",
  automations: "G J",
  usage: "G U",
  settings: "Mod+,",
};

export const pageCommandId = (page: string) => `page.${page}`;

const general: CommandDefinition[] = [
  {
    command: "palette.open",
    title: "Open command palette",
    group: "General",
    scope: "global",
    // Mod+K was the palette's until Ask took it. Keymaps store only changed commands, so a
    // keymap that kept the old default follows this one.
    keys: ["Mod+Shift+P"],
  },
  {
    command: "ask.toggle",
    title: "Toggle Ask",
    group: "General",
    scope: "global",
    keys: ["Mod+K"],
  },
  {
    command: "shortcuts.show",
    title: "Show keyboard shortcuts",
    group: "General",
    scope: "global",
    keys: ["Mod+/", "?"],
    yieldToWidgets: true,
  },
  {
    command: "history.back",
    title: "Go back",
    group: "Navigation",
    scope: "global",
    keys: ["Mod+["],
    yieldToWidgets: true,
  },
  {
    command: "history.forward",
    title: "Go forward",
    group: "Navigation",
    scope: "global",
    keys: ["Mod+]"],
    yieldToWidgets: true,
  },
  {
    command: "navigation.toggle",
    title: "Toggle product navigation",
    group: "Navigation",
    scope: "global",
    keys: ["Mod+B"],
  },
  {
    command: "conversation.previous",
    title: "Previous conversation",
    group: "Navigation",
    scope: "global",
    keys: ["Mod+Alt+ArrowUp"],
    repeat: true,
  },
  {
    command: "conversation.next",
    title: "Next conversation",
    group: "Navigation",
    scope: "global",
    keys: ["Mod+Alt+ArrowDown"],
    repeat: true,
  },
];

const pageDefinitions: CommandDefinition[] = pages
  .filter((page) => !("internal" in page && page.internal))
  .map((page) => ({
    command: pageCommandId(page.id),
    title: "paletteLabel" in page && page.paletteLabel ? page.paletteLabel : page.label,
    group: "Pages",
    scope: "global",
    keys: pageSequences[page.id] ? [pageSequences[page.id] as string] : [],
  }));

const project: CommandDefinition[] = [
  {
    command: "session.new",
    title: "New agent session",
    group: "Project",
    scope: "global",
    keys: ["C", "Mod+N"],
  },
  {
    command: "project.open",
    title: "Open project",
    group: "Project",
    scope: "global",
    keys: ["Mod+O"],
  },
  {
    command: "terminal.open",
    title: "Open terminal",
    group: "Project",
    scope: "global",
    keys: ["Ctrl+`"],
  },
  {
    command: "files.toggle",
    title: "Toggle file panel",
    group: "Project",
    scope: "global",
    keys: ["Mod+Alt+B"],
  },
  {
    command: "project.poll",
    title: "Refresh projects",
    group: "Project",
    scope: "global",
    keys: [],
  },
  { command: "runs.stop-all", title: "Stop all runs", group: "Project", scope: "global", keys: [] },
  {
    command: "database.open",
    title: "Open database…",
    group: "Project",
    scope: "global",
    keys: [],
  },
  {
    command: "database.create",
    title: "New database…",
    group: "Project",
    scope: "global",
    keys: [],
  },
];

const chat: CommandDefinition[] = [
  {
    // Chat is an internal page, so it has no Pages entry; this opens it.
    command: pageCommandId("chat"),
    title: "Go to chat",
    group: "Chat",
    scope: "global",
    keys: ["G C"],
  },
  {
    command: "composer.focus",
    title: "Focus message box",
    group: "Chat",
    scope: "global",
    keys: ["/"],
  },
  {
    command: "turn.stop",
    title: "Stop current turn",
    group: "Chat",
    scope: "chat",
    keys: ["Mod+."],
  },
];

/** Single letters on a focused conversation row (plan section 4.4). */
const conversation: CommandDefinition[] = [
  {
    command: "conversation.rename",
    title: "Rename conversation",
    group: "Conversation",
    scope: "item:conversation",
    keys: ["R"],
  },
  {
    command: "conversation.archive",
    title: "Archive conversation",
    group: "Conversation",
    scope: "item:conversation",
    keys: ["E"],
  },
];

const appearance: CommandDefinition[] = [
  ...(
    [
      ["light", "Light"],
      ["dark", "Dark"],
      ["system", "System"],
    ] as const
  ).map(
    ([id, label]): CommandDefinition => ({
      command: `theme.${id}`,
      title: `Theme: ${label}`,
      group: "Appearance",
      scope: "global",
      keys: [],
    }),
  ),
  {
    command: "appearance.signals",
    title: "Signal colors",
    group: "Appearance",
    scope: "global",
    keys: [],
  },
  {
    command: "appearance.charts",
    title: "Show charts",
    group: "Appearance",
    scope: "global",
    keys: [],
  },
];

/** The built-in bindable commands, in the order the Keyboard Shortcuts page lists them. */
export const commandDefinitions: readonly CommandDefinition[] = [
  ...general,
  ...pageDefinitions,
  ...project,
  ...chat,
  ...conversation,
  ...appearance,
];

/** A saved prompt Command, bindable but unbound by default (plan section 4.7). */
export const savedCommandId = (id: string) => `prompt.${id.toLowerCase()}`;
export function savedCommandDefinitions(
  saved: readonly { id: string; name: string; title: string }[],
): CommandDefinition[] {
  return saved.map((command) => ({
    command: savedCommandId(command.id),
    title: `$${command.name}: ${command.title}`,
    group: "Saved commands",
    scope: "chat",
    keys: [],
  }));
}

/**
 * Keys that browsers keep for themselves: a page never receives them, so a binding to one works
 * only in the desktop app.
 */
const BROWSER_RESERVED = new Set([
  "Mod+N",
  "Mod+Shift+N",
  "Mod+T",
  "Mod+Shift+T",
  "Mod+W",
  "Mod+Shift+W",
  "Mod+Q",
  "Ctrl+Tab",
  "Ctrl+Shift+Tab",
  "Ctrl+PageUp",
  "Ctrl+PageDown",
  ...Array.from({ length: 9 }, (_, index) => `Mod+${index + 1}`),
]);
export function desktopOnly(keys: string): boolean {
  const [first] = parseKeys(keys) ?? [];
  if (!first) return false;
  // On Windows and Linux Mod is Ctrl, so a reserved Ctrl+ binding is reserved as Mod+ too.
  const text = keys.split(" ")[0] ?? "";
  return BROWSER_RESERVED.has(text) || BROWSER_RESERVED.has(text.replace(/^Ctrl\+/, "Mod+"));
}

/**
 * Widget keys: interaction conventions that are part of each control, listed so the reference is
 * complete but not rebindable (plan principle 7).
 */
export const widgetKeys: readonly { keys: string; action: string }[] = [
  { keys: "Enter", action: "Send a message (queue it while a turn runs), or open the focused row" },
  {
    keys: "Cmd+Enter or Ctrl+Enter",
    action: "While a turn runs, stop it and send the message now",
  },
  { keys: "Shift+Enter", action: "Start a new line in the message box" },
  { keys: "Escape", action: "Close a dialog, menu or pending shortcut" },
  { keys: "Arrow keys", action: "Move through lists, menus and tabs" },
  { keys: "Home, End", action: "Jump to the first or last item in a list" },
  { keys: "Alt+Left, Alt+Right", action: "Reorder file tabs and Mission Control panels" },
  { keys: "Alt+Arrow keys", action: "Move a task card on the board" },
  { keys: "Shift+F10", action: "Open the focused row's context menu" },
  { keys: "1 to 9", action: "Choose an option in an open picker" },
  { keys: "J, K", action: "Inbox: next or previous item" },
  { keys: "A, D", action: "Inbox: allow once or deny" },
  { keys: "E", action: "Inbox: done" },
  { keys: "U", action: "Inbox: read or unread" },
];

/** Definitions by command id. */
export function definitionMap(
  definitions: readonly CommandDefinition[],
): Map<string, CommandDefinition> {
  return new Map(definitions.map((definition) => [definition.command, definition]));
}

/** The bindings of one command, in the order they were defined. */
export const bindingsFor = (bindings: readonly ResolvedBinding[], command: string) =>
  bindings.filter((binding) => binding.command === command);

/** A scope as the Keyboard Shortcuts page names it. */
export function scopeLabel(scope: KeyScope): string {
  if (scope === "global") return "Everywhere";
  if (scope === "chat") return "In a chat";
  if (scope.startsWith("item:")) return `On a focused ${scope.slice(5)}`;
  const page = pages.find((entry) => `page:${entry.id}` === scope);
  return `On ${page?.label ?? scope.slice(5)}`;
}
