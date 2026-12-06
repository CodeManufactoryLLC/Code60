import { emptyUserKeymap, parseUserKeymap, type UserKeymap } from "../bridge/index.js";
import type { DesktopPreferences } from "./preferences.js";

/**
 * Settings → Keyboard Shortcuts: the user's changes to the default keymap, saved in desktop
 * preferences so the browser and the desktop app share them.
 */
export class Keybindings {
  private keymap: UserKeymap = emptyUserKeymap;

  constructor(private readonly preferences: DesktopPreferences) {}

  /** Reads the saved keymap at startup; a failed read keeps the defaults and leaves the file. */
  async load(): Promise<void> {
    this.keymap = (await this.preferences.keybindings?.()) ?? emptyUserKeymap;
  }

  current(): UserKeymap {
    return this.keymap;
  }

  async save(value: unknown): Promise<void> {
    const keymap = parseUserKeymap(value);
    if (!this.preferences.setKeybindings) throw new Error("Keyboard shortcuts cannot be saved");
    await this.preferences.setKeybindings(keymap);
    this.keymap = keymap;
  }
}
