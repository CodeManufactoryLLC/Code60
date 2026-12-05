import { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  ariaKeys,
  type Chord,
  chordMatches,
  commandChord,
  emptyUserKeymap,
  formatChord,
  formatKeys,
  type KeyConflict,
  type KeyPlatform,
  type KeyPress,
  type KeyScope,
  pressedChord,
  resolveKeymap,
  SEQUENCE_TIMEOUT_MS,
  type UserKeymap,
} from "../bridge/index.js";
import {
  bindingsFor,
  type CommandDefinition,
  commandDefinitions,
  definitionMap,
  desktopOnly,
} from "./command-registry.js";
import { type DispatchBinding, focusKind, KeyDispatcher } from "./key-dispatch.js";

/** The effective keymap: every bindable command, its keys, and where they clash. */
export interface Keymap {
  platform: KeyPlatform;
  /** True in the desktop app, which receives keys that browsers keep for themselves. */
  desktop: boolean;
  definitions: readonly CommandDefinition[];
  user: UserKeymap;
  bindings: readonly DispatchBinding[];
  conflicts: readonly KeyConflict[];
}

export function buildKeymap(
  definitions: readonly CommandDefinition[],
  user: UserKeymap,
  platform: KeyPlatform,
  desktop: boolean,
): Keymap {
  const byId = definitionMap(definitions);
  const resolved = resolveKeymap(definitions, user);
  const bindings = resolved.bindings.map((binding): DispatchBinding => {
    const definition = byId.get(binding.command);
    return {
      ...binding,
      yieldToWidgets: definition?.yieldToWidgets,
      repeat: definition?.repeat,
    };
  });
  return { platform, desktop, definitions, user, bindings, conflicts: resolved.conflicts };
}

/** The bindings of a command that work here: in a browser, not the ones it keeps for itself. */
export function usableBindings(keymap: Keymap, command: string): DispatchBinding[] {
  return bindingsFor(keymap.bindings, command).filter(
    (binding) => keymap.desktop || !desktopOnly(binding.keys),
  );
}

/** A command's first usable shortcut as people read it, such as `⌘K` or `G then C`. */
export function shortcutLabel(keymap: Keymap, command: string): string | undefined {
  const [binding] = usableBindings(keymap, command);
  return binding && formatKeys(binding.sequence, keymap.platform);
}

/** Every usable single-chord shortcut of a command, for `aria-keyshortcuts`. */
export function shortcutAria(keymap: Keymap, command: string): string | undefined {
  const values = usableBindings(keymap, command)
    .map((binding) => ariaKeys(binding.sequence, keymap.platform))
    .filter((value): value is string => value !== undefined);
  return values.length ? values.join(" ") : undefined;
}

/**
 * Whether a key is an app command chord that works while a terminal or editor has focus, so the
 * terminal lets it through instead of sending it to the shell.
 */
export function isAppShortcut(keymap: Keymap, press: KeyPress): boolean {
  const pressed = pressedChord(press, keymap.platform);
  if (!pressed || !commandChord(pressed)) return false;
  return keymap.bindings.some((binding) => {
    const [first] = binding.sequence;
    return (
      first !== undefined &&
      binding.sequence.length === 1 &&
      !binding.yieldToWidgets &&
      (keymap.desktop || !desktopOnly(binding.keys)) &&
      chordMatches(first, pressed, keymap.platform)
    );
  });
}

/** A tooltip that names its shortcut: `Commands (⌘K)`. */
export function shortcutTitle(keymap: Keymap, label: string, command: string): string {
  const shortcut = shortcutLabel(keymap, command);
  return shortcut ? `${label} (${shortcut})` : label;
}

/** Keys captured by a recording field, as people read them; empty before any key. */
export function formatRecording(recording: { chords: readonly Chord[] }, platform: KeyPlatform) {
  return recording.chords.length ? formatKeys(recording.chords, platform) : "";
}

/** Loading and saving the user's keymap, for the Keyboard Shortcuts page. */
export interface KeymapStore {
  loaded: boolean;
  /** Why the keymap could not be read, until a retry succeeds. */
  error: string | null;
  save(user: UserKeymap): Promise<void>;
  reload(): void;
}
/** The store outside the app shell, where nothing can be saved. */
export const unavailableKeymapStore: KeymapStore = {
  loaded: false,
  error: null,
  save: () => Promise.reject(new Error("Keyboard shortcuts cannot be saved here")),
  reload: () => {},
};
export const KeymapStoreContext = createContext<KeymapStore>(unavailableKeymapStore);
export const useKeymapStore = () => useContext(KeymapStoreContext);

/** The pending first key of a sequence, as the status hint shows it. */
export const pendingLabel = (chord: Chord, platform: KeyPlatform) => formatChord(chord, platform);

interface NavigatorLike {
  platform?: string;
  userAgent?: string;
  userAgentData?: { platform?: string };
}
const currentNavigator = (): NavigatorLike | undefined =>
  typeof navigator === "undefined" ? undefined : (navigator as NavigatorLike);

/** macOS reads Mod as Cmd; every other system reads it as Ctrl. */
export function shortcutPlatform(source = currentNavigator()): KeyPlatform {
  const name = source?.userAgentData?.platform ?? source?.platform ?? "";
  return /^(mac|iphone|ipad)/i.test(name) ? "mac" : "other";
}

/** The Electron shell keeps Electron's token in the user agent; browsers never send it. */
export function desktopApp(source = currentNavigator()): boolean {
  return /\bElectron\//.test(source?.userAgent ?? "");
}

export const KeymapContext = createContext<Keymap>(
  buildKeymap(commandDefinitions, emptyUserKeymap, shortcutPlatform(), desktopApp()),
);
export const useKeymap = () => useContext(KeymapContext);

/** The deepest focused element, through web component shadow roots. */
export function deepActiveElement(root: Document = document): Element | null {
  let element: Element | null = root.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

/** What the shortcut listener reads from the page; the hook passes the real document. */
export interface ShortcutEnvironment {
  focused(): Element | null;
  modalOpen(): boolean;
}

/** The latest values the listener acts on; the hook refreshes them on every render. */
export interface ShortcutHandlers {
  keymap: Keymap;
  /** The active scopes for the focused element, most specific first. */
  scopes(focused: Element | null): KeyScope[];
  run(command: string, focused: Element | null): void;
}

/**
 * The one keyboard listener for app shortcuts, apart from the window it is attached to. It
 * consumes only the keys it uses, and shows the first key of a sequence until the next key, a
 * cancel or the timeout.
 */
export class ShortcutListener {
  private readonly dispatcher: KeyDispatcher;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    platform: KeyPlatform,
    private readonly handlers: () => ShortcutHandlers,
    private readonly environment: ShortcutEnvironment,
    private readonly setPending: (chord: Chord | undefined) => void,
  ) {
    this.dispatcher = new KeyDispatcher(platform);
  }

  readonly keydown = (event: KeyboardEvent) => {
    const focused = this.environment.focused();
    // A field recording a new shortcut receives every key itself.
    if (focused?.closest("[data-key-recorder]")) return;
    const handlers = this.handlers();
    const outcome = this.dispatcher.handle(
      event,
      {
        scopes: handlers.scopes(focused),
        focus: focusKind(focused as HTMLInputElement | null),
        modal: this.environment.modalOpen(),
      },
      handlers.keymap.bindings,
    );
    if (outcome.type === "none") {
      if (!this.dispatcher.pendingChord()) this.clearPending();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (outcome.type === "pending") {
      if (this.timer !== undefined) clearTimeout(this.timer);
      this.setPending(outcome.chord);
      this.timer = setTimeout(() => {
        this.dispatcher.cancel();
        this.clearPending();
      }, SEQUENCE_TIMEOUT_MS);
      return;
    }
    this.clearPending();
    if (outcome.type === "run") handlers.run(outcome.command, focused);
  };

  dispose(): void {
    this.clearPending();
  }

  private clearPending(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.setPending(undefined);
  }
}

/**
 * Installs the one keyboard listener for app shortcuts. It listens in the capture phase so it
 * sees a key before Monaco or the terminal can swallow it.
 */
export function useKeyboardShortcuts({
  enabled,
  ...handlers
}: ShortcutHandlers & { enabled: boolean }): Chord | undefined {
  const [pending, setPending] = useState<Chord>();
  const latest = useRef(handlers);
  latest.current = handlers;
  const platform = handlers.keymap.platform;
  useEffect(() => {
    if (!enabled) return;
    const listener = new ShortcutListener(
      platform,
      () => latest.current,
      {
        focused: () => deepActiveElement(),
        modalOpen: () => document.querySelector("dialog[open]") !== null,
      },
      setPending,
    );
    window.addEventListener("keydown", listener.keydown, true);
    return () => {
      window.removeEventListener("keydown", listener.keydown, true);
      listener.dispose();
    };
  }, [enabled, platform]);
  return enabled ? pending : undefined;
}

/**
 * The status hint while a sequence waits for its second key. A polite live region announces it,
 * and it disappears when the sequence completes, is cancelled or times out.
 */
export function PendingShortcut({
  chord,
  platform,
}: {
  chord: Chord | undefined;
  platform: KeyPlatform;
}) {
  return (
    <div className="pending-shortcut" role="status" aria-live="polite">
      {chord && (
        <kbd
          className="pending-shortcut-key"
          aria-label={`${pendingLabel(chord, platform)} pressed, waiting for the next key`}
        >
          {pendingLabel(chord, platform)}
        </kbd>
      )}
    </div>
  );
}
