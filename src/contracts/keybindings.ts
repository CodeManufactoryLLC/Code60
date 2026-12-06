import { z } from "zod";

z.config({ jitless: true });

/**
 * Keyboard shortcuts as data (ad-hoc-plans/keyboard-shortcut-system-plan.md). A binding is
 * written platform neutrally, such as `Mod+Shift+F` or `G C`: `Mod` is Cmd on macOS and Ctrl
 * elsewhere, and a space separates the two keys of a sequence. Everything here is pure.
 */
export type KeyPlatform = "mac" | "other";

/** One key press: a normalized key and its modifiers. */
export interface Chord {
  /** A lowercase printable character, or a named key such as `ArrowUp` or `Escape`. */
  key: string;
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}
/** One chord, or two pressed one after the other. */
export type KeySequence = readonly Chord[];

/**
 * Where a binding applies, from most to least specific: a focused item (`item:conversation`),
 * an open chat, a page, or everywhere.
 */
export type KeyScope = "global" | "chat" | `page:${string}` | `item:${string}`;

const KEYMAP_BINDING_LIMIT = 500;
const KEYS_PER_COMMAND_LIMIT = 4;
export const SEQUENCE_TIMEOUT_MS = 1000;

const NAMED_KEYS = [
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Backspace",
  "Delete",
  "End",
  "Enter",
  "Escape",
  "Home",
  "Insert",
  "PageDown",
  "PageUp",
  "Space",
  "Tab",
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
] as const;
const namedKeys = new Map<string, string>(NAMED_KEYS.map((name) => [name.toLowerCase(), name]));
for (const [alias, name] of [
  ["esc", "Escape"],
  ["return", "Enter"],
  ["up", "ArrowUp"],
  ["down", "ArrowDown"],
  ["left", "ArrowLeft"],
  ["right", "ArrowRight"],
  ["del", "Delete"],
  ["pgup", "PageUp"],
  ["pgdn", "PageDown"],
] as const)
  namedKeys.set(alias, name);

/** Physical keys used when the typed character cannot name the key (macOS Option, non-Latin). */
const CODE_KEYS: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};
const MODIFIER_KEYS = new Set([
  "Alt",
  "AltGraph",
  "CapsLock",
  "Control",
  "Dead",
  "Fn",
  "FnLock",
  "Hyper",
  "Meta",
  "NumLock",
  "OS",
  "Process",
  "ScrollLock",
  "Shift",
  "Super",
  "Symbol",
  "SymbolLock",
  "Unidentified",
]);

const isPrintable = (key: string) => key.length === 1 && key >= "!" && key <= "~" && key !== "+";
const isLetter = (key: string) => key.length === 1 && key >= "a" && key <= "z";
/**
 * Shift is part of a letter or named key, but a printed symbol already carries it: Shift+/ types
 * `?`, so the binding is `?`, not `Shift+?`.
 */
const shiftCounts = (key: string) => key.length > 1 || isLetter(key);

function parseKey(token: string): string | undefined {
  if (token.length === 1) {
    const key = token.toLowerCase();
    return isPrintable(key) ? key : undefined;
  }
  return namedKeys.get(token.toLowerCase());
}

function parseChord(text: string): Chord | undefined {
  // A trailing "+" key is never valid, so splitting on "+" is unambiguous.
  const tokens = text.split("+");
  const keyToken = tokens.pop();
  if (keyToken === undefined || keyToken === "") return undefined;
  const key = parseKey(keyToken);
  if (!key) return undefined;
  const chord: Chord = { key, mod: false, ctrl: false, alt: false, shift: false };
  for (const token of tokens) {
    const name = token.toLowerCase();
    const modifier =
      name === "mod" || name === "cmdorctrl"
        ? "mod"
        : name === "ctrl" || name === "control"
          ? "ctrl"
          : name === "alt" || name === "option"
            ? "alt"
            : name === "shift"
              ? "shift"
              : undefined;
    if (!modifier || chord[modifier]) return undefined;
    chord[modifier] = true;
  }
  if (chord.shift && !shiftCounts(key)) return undefined;
  return chord;
}

/** Parses `Mod+K` or `G C`; undefined when the text is not a valid binding. */
export function parseKeys(text: string): KeySequence | undefined {
  if (text.length === 0 || text.length > 64 || text !== text.trim()) return undefined;
  const parts = text.split(" ");
  if (parts.length > 2) return undefined;
  const chords: Chord[] = [];
  for (const part of parts) {
    const chord = parseChord(part);
    if (!chord) return undefined;
    chords.push(chord);
  }
  return chords;
}

const isKeysText = (text: string) => parseKeys(text) !== undefined;

const keyText = (key: string) => (isLetter(key) ? key.toUpperCase() : key);
function chordText(chord: Chord): string {
  return [
    ...(chord.mod ? ["Mod"] : []),
    ...(chord.ctrl ? ["Ctrl"] : []),
    ...(chord.alt ? ["Alt"] : []),
    ...(chord.shift ? ["Shift"] : []),
    keyText(chord.key),
  ].join("+");
}

/** The canonical text of a sequence, as stored: `Mod+Shift+F`, `G C`. */
export const keysText = (sequence: KeySequence) => sequence.map(chordText).join(" ");

/** Rewrites binding text in canonical form; undefined when it is invalid. */
export function canonicalKeys(text: string): string | undefined {
  const sequence = parseKeys(text);
  return sequence ? keysText(sequence) : undefined;
}

const MAC_KEY_LABELS: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
  PageUp: "Page Up",
  PageDown: "Page Down",
};
const OTHER_KEY_LABELS: Record<string, string> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Escape: "Esc",
  PageUp: "Page Up",
  PageDown: "Page Down",
};

/** One chord as people read it: `⌘⇧F` on macOS, `Ctrl+Shift+F` elsewhere. */
export function formatChord(chord: Chord, platform: KeyPlatform): string {
  if (platform === "mac") {
    const key = MAC_KEY_LABELS[chord.key] ?? keyText(chord.key);
    const glyphs = `${chord.ctrl ? "⌃" : ""}${chord.alt ? "⌥" : ""}${chord.shift ? "⇧" : ""}${chord.mod ? "⌘" : ""}`;
    return `${glyphs}${key}`;
  }
  return [
    ...(chord.mod || chord.ctrl ? ["Ctrl"] : []),
    ...(chord.alt ? ["Alt"] : []),
    ...(chord.shift ? ["Shift"] : []),
    OTHER_KEY_LABELS[chord.key] ?? keyText(chord.key),
  ].join("+");
}

/** A sequence as people read it: `⌘K`, or `G then C`. */
export function formatKeys(sequence: KeySequence, platform: KeyPlatform): string {
  return sequence.map((chord) => formatChord(chord, platform)).join(" then ");
}

/**
 * The `aria-keyshortcuts` value for one chord, such as `Meta+K`; undefined for a sequence, which
 * the attribute cannot express.
 */
export function ariaKeys(sequence: KeySequence, platform: KeyPlatform): string | undefined {
  const [chord] = sequence;
  if (!chord || sequence.length !== 1) return undefined;
  const mac = platform === "mac";
  return [
    ...(chord.ctrl || (chord.mod && !mac) ? ["Control"] : []),
    ...(chord.alt ? ["Alt"] : []),
    ...(chord.shift ? ["Shift"] : []),
    ...(chord.mod && mac ? ["Meta"] : []),
    chord.key === "Space" ? "Space" : keyText(chord.key),
  ].join("+");
}

/** The fields of a keyboard event that matching reads. */
export interface KeyPress {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * The chord a key press makes, or undefined for a lone modifier. `mod` and `ctrl` are both set
 * for Ctrl on Windows and Linux, where they are one key; matching treats them alike there.
 */
export function pressedChord(event: KeyPress, platform: KeyPlatform): Chord | undefined {
  if (MODIFIER_KEYS.has(event.key)) return undefined;
  // The Windows (Super) key belongs to the operating system; no binding uses it.
  if (platform !== "mac" && event.metaKey) return undefined;
  let key: string | undefined;
  if (event.key === " ") key = "Space";
  else if (event.key.length > 1) key = namedKeys.get(event.key.toLowerCase());
  else {
    const typed = event.key.toLowerCase();
    // Option changes the character on macOS (Option+B types "∫"), and non-Latin layouts type
    // letters that no binding names; the physical key names them instead.
    if ((platform === "mac" && event.altKey) || !isPrintable(typed)) {
      if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3).toLowerCase();
      else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
      else key = CODE_KEYS[event.code] ?? (isPrintable(typed) ? typed : undefined);
    } else key = typed;
  }
  if (!key) return undefined;
  const mac = platform === "mac";
  return {
    key,
    mod: mac ? event.metaKey : event.ctrlKey,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey && shiftCounts(key),
  };
}

/** Whether a pressed chord (from `pressedChord`) is the bound chord. */
export function chordMatches(bound: Chord, pressed: Chord, platform: KeyPlatform): boolean {
  if (bound.key !== pressed.key || bound.alt !== pressed.alt || bound.shift !== pressed.shift)
    return false;
  if (platform === "mac") return bound.mod === pressed.mod && bound.ctrl === pressed.ctrl;
  // Windows and Linux: Mod and Ctrl are the same key.
  return (bound.mod || bound.ctrl) === pressed.ctrl;
}

const chordsEqual = (a: Chord, b: Chord) =>
  a.key === b.key && a.mod === b.mod && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift;

/** True for a chord that holds Mod, Ctrl or Alt, so it can never be typing. */
export const commandChord = (chord: Chord) => chord.mod || chord.ctrl || chord.alt;

export const commandIdSchema = z
  .string()
  .max(128)
  .regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/, "Use a dotted command id such as page.chat");

const keysTextSchema = z
  .string()
  .max(64)
  .refine(isKeysText, "Use keys such as Mod+K or G C")
  .transform((text) => canonicalKeys(text) ?? text);

const userKeymapSchema = z
  .strictObject({
    version: z.literal(1),
    bindings: z
      .array(
        z.strictObject({
          command: commandIdSchema,
          /** The command's keys, replacing its defaults; empty removes them. */
          keys: z.array(keysTextSchema).max(KEYS_PER_COMMAND_LIMIT),
        }),
      )
      .max(KEYMAP_BINDING_LIMIT),
  })
  .refine(
    (keymap) =>
      new Set(keymap.bindings.map((entry) => entry.command)).size === keymap.bindings.length,
    "List each command once",
  );
/** The user's changes to the default keymap; commands it does not list keep their defaults. */
export type UserKeymap = z.output<typeof userKeymapSchema>;
export const emptyUserKeymap: UserKeymap = { version: 1, bindings: [] };
export const parseUserKeymap = (value: unknown): UserKeymap => userKeymapSchema.parse(value);

/** A bindable command's default keys and where they apply. */
export interface DefaultBinding {
  command: string;
  scope: KeyScope;
  keys: readonly string[];
}
export interface ResolvedBinding {
  command: string;
  scope: KeyScope;
  /** Canonical text, such as `Mod+K`. */
  keys: string;
  sequence: KeySequence;
  source: "default" | "user";
}
export interface KeyConflict {
  scope: KeyScope;
  /** The shorter binding first: for a prefix conflict, the one that hides the other. */
  bindings: [ResolvedBinding, ResolvedBinding];
  kind: "same" | "prefix";
}

/**
 * Applies the user's changes to the defaults. User entries for commands that no definition
 * names are ignored here but kept in the saved keymap, so a newer version's bindings survive.
 */
export function resolveKeymap(
  definitions: readonly DefaultBinding[],
  user: UserKeymap,
): { bindings: ResolvedBinding[]; conflicts: KeyConflict[] } {
  const overrides = new Map(user.bindings.map((entry) => [entry.command, entry.keys]));
  const bindings: ResolvedBinding[] = [];
  for (const definition of definitions) {
    const override = overrides.get(definition.command);
    const source = override ? "user" : "default";
    for (const text of override ?? definition.keys) {
      const sequence = parseKeys(text);
      if (!sequence) continue;
      bindings.push({
        command: definition.command,
        scope: definition.scope,
        keys: keysText(sequence),
        sequence,
        source,
      });
    }
  }
  return { bindings, conflicts: findConflicts(bindings) };
}

/** Bindings in one scope that share keys, or where one is the first key of the other. */
function findConflicts(bindings: readonly ResolvedBinding[]): KeyConflict[] {
  const conflicts: KeyConflict[] = [];
  bindings.forEach((a, index) => {
    for (const b of bindings.slice(index + 1)) {
      if (a.scope !== b.scope || a.command === b.command) continue;
      const [short, long] = a.sequence.length <= b.sequence.length ? [a, b] : [b, a];
      const prefix = short.sequence.every((chord, at) => {
        const other = long.sequence[at];
        return other !== undefined && chordsEqual(chord, other);
      });
      if (!prefix) continue;
      conflicts.push({
        scope: a.scope,
        bindings: [short, long],
        kind: short.sequence.length === long.sequence.length ? "same" : "prefix",
      });
    }
  });
  return conflicts;
}

/**
 * Returns the keymap with one command's keys set: to its defaults when `keys` is undefined,
 * otherwise to `keys` (empty removes them).
 */
export function withCommandKeys(
  keymap: UserKeymap,
  command: string,
  keys: readonly string[] | undefined,
): UserKeymap {
  const bindings = keymap.bindings.filter((entry) => entry.command !== command);
  if (keys) bindings.push({ command, keys: keys.map((text) => canonicalKeys(text) ?? text) });
  return { version: 1, bindings };
}
