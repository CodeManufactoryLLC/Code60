import {
  type Chord,
  chordMatches,
  commandChord,
  type KeyPlatform,
  type KeyPress,
  type KeyScope,
  pressedChord,
  type ResolvedBinding,
  SEQUENCE_TIMEOUT_MS,
} from "../bridge/index.js";

/** A binding with the dispatch rules its command definition adds. */
export interface DispatchBinding extends ResolvedBinding {
  yieldToWidgets?: boolean | undefined;
  repeat?: boolean | undefined;
}

/** Where focus is when a key is pressed. */
export interface KeyContext {
  /** Active scopes, most specific first; `global` is implied when absent. */
  scopes: readonly KeyScope[];
  /**
   * `text` for a text field; `widget` for Monaco or a terminal, which own their keys more
   * strongly; `list` for a menu or list box, whose letters move by typeahead unless a focused
   * item binds them; null elsewhere.
   */
  focus: "text" | "widget" | "list" | null;
  /** A dialog is open: it owns the keyboard, so no shortcut runs. */
  modal: boolean;
}

export interface KeyEventInput extends KeyPress {
  repeat: boolean;
  isComposing: boolean;
}

export type KeyOutcome =
  /** Run the command; the event is consumed. */
  | { type: "run"; command: string }
  /** The first key of a sequence: wait for the next one. Consumed. */
  | { type: "pending"; chord: Chord }
  /** A held key repeating a command that does not repeat. Consumed so nothing else acts. */
  | { type: "held"; command: string }
  /** Escape ended a pending sequence. Consumed. */
  | { type: "cancelled" }
  /** Not a shortcut: leave the event alone. */
  | { type: "none" };

/**
 * Turns key presses into commands. It is pure apart from its pending sequence, which expires
 * after `timeout` on the injected clock; nothing here reads the DOM.
 */
export class KeyDispatcher {
  private pending: { chord: Chord; at: number } | undefined;

  constructor(
    private readonly platform: KeyPlatform,
    private readonly now: () => number = () => Date.now(),
    private readonly timeout = SEQUENCE_TIMEOUT_MS,
  ) {}

  /** The first key of the sequence in progress, if any. */
  pendingChord(): Chord | undefined {
    if (this.pending && this.now() - this.pending.at > this.timeout) this.pending = undefined;
    return this.pending?.chord;
  }

  cancel(): void {
    this.pending = undefined;
  }

  handle(
    event: KeyEventInput,
    context: KeyContext,
    bindings: readonly DispatchBinding[],
  ): KeyOutcome {
    if (event.isComposing) {
      this.pending = undefined;
      return { type: "none" };
    }
    const pressed = pressedChord(event, this.platform);
    if (!pressed) return { type: "none" };
    if (context.modal) {
      this.pending = undefined;
      return { type: "none" };
    }
    const scopes: readonly KeyScope[] = context.scopes.includes("global")
      ? context.scopes
      : [...context.scopes, "global"];
    const rank = (binding: DispatchBinding) => scopes.indexOf(binding.scope);
    const usable = bindings.filter((binding) => {
      if (rank(binding) < 0) return false;
      const [first] = binding.sequence;
      if (!first) return false;
      if (context.focus === null) return true;
      // Typing wins: a key without Mod, Ctrl or Alt is text, or typeahead in a list unless the
      // focused item binds it. Monaco and the terminal also keep the command chords that mean
      // something to them.
      if (!commandChord(first))
        return context.focus === "list" && binding.scope.startsWith("item:");
      return !(context.focus === "widget" && binding.yieldToWidgets);
    });
    // In one scope a person's own binding beats a default, so a default added later (Ask took
    // Mod+K from the palette) never takes keys someone already gave to another command.
    const order = (binding: DispatchBinding) =>
      rank(binding) * 2 + (binding.source === "user" ? 0 : 1);
    const best = (candidates: DispatchBinding[]) =>
      candidates.reduce<DispatchBinding | undefined>(
        (chosen, binding) => (!chosen || order(binding) < order(chosen) ? binding : chosen),
        undefined,
      );

    const pending = this.pendingChord();
    this.pending = undefined;
    if (pending) {
      const completed = best(
        usable.filter((binding) => {
          const [first, second] = binding.sequence;
          return (
            second !== undefined &&
            first !== undefined &&
            chordMatches(first, pending, this.platform) &&
            chordMatches(second, pressed, this.platform)
          );
        }),
      );
      if (completed) return this.run(completed, event);
      if (pressed.key === "Escape" && !commandChord(pressed)) return { type: "cancelled" };
      // Any other key ends the sequence and is then read as a fresh press, so G then Mod+K still
      // opens Ask. The G itself is not replayed.
    }

    const single = best(
      usable.filter(
        (binding) =>
          binding.sequence.length === 1 &&
          binding.sequence[0] !== undefined &&
          chordMatches(binding.sequence[0], pressed, this.platform),
      ),
    );
    const starts = best(
      usable.filter(
        (binding) =>
          binding.sequence.length === 2 &&
          binding.sequence[0] !== undefined &&
          chordMatches(binding.sequence[0], pressed, this.platform),
      ),
    );
    // A single key in the same or a more specific scope hides the sequences it begins (the
    // Keyboard Shortcuts page reports that as a conflict).
    if (single && (!starts || rank(single) <= rank(starts))) return this.run(single, event);
    if (starts && !event.repeat) {
      this.pending = { chord: pressed, at: this.now() };
      return { type: "pending", chord: pressed };
    }
    return { type: "none" };
  }

  private run(binding: DispatchBinding, event: KeyEventInput): KeyOutcome {
    if (event.repeat && !binding.repeat) return { type: "held", command: binding.command };
    return { type: "run", command: binding.command };
  }
}

/** The parts of a focused element that decide its focus kind. */
export interface FocusTarget {
  tagName: string;
  isContentEditable?: boolean;
  type?: string;
  readOnly?: boolean;
  closest(selector: string): unknown;
}

const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

// Menus and list boxes move by typeahead. Trees, grids and tab lists do not claim plain letters,
// so page sequences still work after navigation focuses one.
const LIST_ROLES = ["menu", "menubar", "listbox", "combobox"]
  .map((role) => `[role="${role}"]`)
  .join(", ");

/** How the focused element treats keys: as text, as a code editor or terminal, or neither. */
export function focusKind(target: FocusTarget | null | undefined): KeyContext["focus"] {
  if (!target) return null;
  if (target.closest(".monaco-editor, .xterm")) return "widget";
  if (target.isContentEditable) return "text";
  const tag = target.tagName.toLowerCase();
  if (tag === "textarea" || tag === "select") return "text";
  if (tag === "input")
    return NON_TEXT_INPUTS.has((target.type ?? "text").toLowerCase()) ? null : "text";
  if (target.closest(LIST_ROLES)) return "list";
  return null;
}
