import {
  type Chord,
  commandChord,
  formatKeys,
  type KeyConflict,
  type KeyPlatform,
  type KeyPress,
  keysText,
  parseUserKeymap,
  pressedChord,
  resolveKeymap,
  type UserKeymap,
  withCommandKeys,
} from "../bridge/index.js";
import {
  bindingsFor,
  type CommandDefinition,
  commandGroups,
  desktopOnly,
  scopeLabel,
} from "./command-registry.js";
import { formatRecording, type Keymap } from "./keymap.js";

/** One row of the Keyboard Shortcuts table. */
export interface ShortcutRow {
  command: string;
  title: string;
  group: string;
  where: string;
  /** Canonical keys, such as `Mod+K`. */
  keys: string[];
  /** The same keys as people read them. */
  labels: string[];
  /** Keys the browser keeps for itself, which work only in the desktop app. */
  desktopOnly: string[];
  changed: boolean;
}

export function shortcutRows(keymap: Keymap): ShortcutRow[] {
  const changed = new Set(keymap.user.bindings.map((entry) => entry.command));
  return keymap.definitions.map((definition) => {
    const bindings = bindingsFor(keymap.bindings, definition.command);
    return {
      command: definition.command,
      title: definition.title,
      group: definition.group,
      where: scopeLabel(definition.scope),
      keys: bindings.map((binding) => binding.keys),
      labels: bindings.map((binding) => formatKeys(binding.sequence, keymap.platform)),
      desktopOnly: bindings
        .filter((binding) => desktopOnly(binding.keys))
        .map((binding) => binding.keys),
      changed: changed.has(definition.command),
    };
  });
}

/**
 * Rows that match a search: every word in the title, or, when keys are recorded, every row bound
 * to those keys (or to a sequence they begin).
 */
export function filterRows(
  rows: readonly ShortcutRow[],
  query: string,
  recorded: string | undefined,
): ShortcutRow[] {
  if (recorded) {
    return rows.filter((row) =>
      row.keys.some((keys) => keys === recorded || keys.startsWith(`${recorded} `)),
    );
  }
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return rows.filter((row) => words.every((word) => row.title.toLowerCase().includes(word)));
}

/** Rows grouped in the registry's group order. */
export function groupRows(rows: readonly ShortcutRow[]): { name: string; rows: ShortcutRow[] }[] {
  return commandGroups
    .map((name) => ({ name, rows: rows.filter((row) => row.group === name) }))
    .filter((group) => group.rows.length > 0);
}

/** The keys a recording field has captured so far: up to two chords. */
export interface Recording {
  chords: Chord[];
}

export type RecordingStep =
  | { type: "update"; recording: Recording }
  | { type: "save"; keys: string }
  | { type: "cancel" }
  | { type: "ignore" };

/**
 * One key press in a recording field. Enter saves what was pressed, Escape cancels, Backspace
 * clears; any other key is recorded. A third key starts over, so a mistyped sequence is easy to
 * redo. Tab is left to the browser so focus can leave the field.
 */
export function recordKey(
  recording: Recording,
  press: KeyPress,
  platform: KeyPlatform,
): RecordingStep {
  const chord = pressedChord(press, platform);
  if (!chord || chord.key === "Tab") return { type: "ignore" };
  const plain = !commandChord(chord) && !chord.shift;
  if (plain && chord.key === "Enter") {
    return recording.chords.length
      ? { type: "save", keys: keysText(recording.chords) }
      : { type: "ignore" };
  }
  if (plain && chord.key === "Escape") return { type: "cancel" };
  if (plain && chord.key === "Backspace") return { type: "update", recording: { chords: [] } };
  const chords = recording.chords.length >= 2 ? [chord] : [...recording.chords, chord];
  return { type: "update", recording: { chords } };
}

/** The conflicts a change would cause for `command` (none means it can be saved as is). */
function conflictsFor(
  definitions: readonly CommandDefinition[],
  user: UserKeymap,
  command: string,
): KeyConflict[] {
  return resolveKeymap(definitions, user).conflicts.filter((conflict) =>
    conflict.bindings.some((binding) => binding.command === command),
  );
}

/** Sets one command's keys and reports what it would clash with. */
export function proposeKeys(
  keymap: Keymap,
  command: string,
  keys: readonly string[],
): { user: UserKeymap; conflicts: KeyConflict[] } {
  const user = withCommandKeys(keymap.user, command, keys);
  return { user, conflicts: conflictsFor(keymap.definitions, user, command) };
}

/**
 * Resolves conflicts in favor of `command`: each other command loses the keys that clash, and the
 * Keyboard Shortcuts page then shows it as Changed (with None when it has no keys left).
 */
export function replaceConflicts(
  keymap: Keymap,
  user: UserKeymap,
  command: string,
  conflicts: readonly KeyConflict[],
): UserKeymap {
  const resolved = resolveKeymap(keymap.definitions, user).bindings;
  let next = user;
  for (const conflict of conflicts) {
    const other = conflict.bindings.find((binding) => binding.command !== command);
    if (!other) continue;
    // Canonical text names a sequence exactly, so comparing it is comparing the keys.
    const remaining = bindingsFor(resolved, other.command)
      .filter((binding) => binding.keys !== other.keys)
      .map((binding) => binding.keys);
    next = withCommandKeys(next, other.command, remaining);
  }
  return next;
}

/** A conflict as the page reads it: "Mod+B is used by Toggle Sidebar." */
export function conflictMessage(
  conflict: KeyConflict,
  command: string,
  titles: ReadonlyMap<string, string>,
  platform: KeyPlatform,
): string {
  const [shorter, longer] = conflict.bindings;
  const mine = shorter.command === command ? shorter : longer;
  const other = mine === shorter ? longer : shorter;
  const otherTitle = titles.get(other.command) ?? other.command;
  if (conflict.kind === "same")
    return `${formatKeys(mine.sequence, platform)} is used by ${otherTitle}.`;
  return mine === shorter
    ? `${formatKeys(mine.sequence, platform)} would hide ${formatKeys(other.sequence, platform)} for ${otherTitle}.`
    : `${otherTitle} uses ${formatKeys(other.sequence, platform)}, which starts ${formatKeys(mine.sequence, platform)}.`;
}

export const EXPORT_FILENAME = "code60-keyboard-shortcuts.json";

export const exportKeymap = (user: UserKeymap) => `${JSON.stringify(user, null, 2)}\n`;

/** Reads an exported keymap; throws a message fit to show when the file is not one. */
export function importKeymap(text: string): UserKeymap {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Could not import shortcuts. The file is not JSON.");
  }
  try {
    return parseUserKeymap(value);
  } catch {
    throw new Error("Could not import shortcuts. The file is not a Code60 shortcuts export.");
  }
}

/** What one key press in a row's recorder does. */
export type RecorderOutcome =
  | { type: "ignore" }
  | { type: "cancel" }
  | { type: "record"; recording: Recording }
  | { type: "conflict"; pending: { user: UserKeymap; conflicts: KeyConflict[] } }
  | { type: "save"; user: UserKeymap; message: string };

/** A key pressed while a row records new keys: record it, save it, or ask about a clash. */
export function recorderStep(
  keymap: Keymap,
  row: { command: string; title: string },
  recording: Recording,
  press: KeyPress,
): RecorderOutcome {
  const step = recordKey(recording, press, keymap.platform);
  if (step.type === "ignore" || step.type === "cancel") return step;
  if (step.type === "update") return { type: "record", recording: step.recording };
  const proposal = proposeKeys(keymap, row.command, [step.keys]);
  if (proposal.conflicts.length) return { type: "conflict", pending: proposal };
  return {
    type: "save",
    user: proposal.user,
    message: `${row.title} is now ${formatRecording(recording, keymap.platform)}.`,
  };
}

/** A key pressed in the Find by keys field. Enter has nothing to save there. */
export function searchStep(
  recording: Recording,
  press: KeyPress,
  platform: KeyPlatform,
): { type: "ignore" } | { type: "stop" } | { type: "record"; recording: Recording } {
  const step = recordKey(recording, press, platform);
  if (step.type === "ignore" || step.type === "save") return { type: "ignore" };
  if (step.type === "cancel") return { type: "stop" };
  return { type: "record", recording: step.recording };
}

/** An imported file's keymap, or the message to show instead. */
export function readImport(text: string): { user: UserKeymap } | { error: string } {
  try {
    return { user: importKeymap(text) };
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : "Could not import shortcuts." };
  }
}
