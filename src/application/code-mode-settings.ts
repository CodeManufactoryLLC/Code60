import {
  type CodeModeOff,
  type CodeModeOffAction,
  parseCodeModeOffAction,
} from "../bridge/index.js";
import type { DesktopPreferences } from "./preferences.js";

/**
 * Settings → Providers: the providers a person turned Code Mode off for, saved in desktop
 * preferences. A change applies to sessions that start after it; a session keeps what it was
 * given when it started (`KB-ARCH-018`).
 */
export class CodeModeSettings {
  private off: CodeModeOff = {};
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly preferences: DesktopPreferences) {}

  /** Reads the saved choices at startup. A failed read leaves every provider on the matrix. */
  async load(): Promise<void> {
    this.off = (await this.preferences.codeModeOff?.()) ?? {};
  }

  /** The providers turned off, for the Providers page. */
  snapshot(): CodeModeOff {
    return { ...this.off };
  }

  /** Whether the person left Code Mode on for a provider. Asked when a session starts. */
  allowed(provider: string): boolean {
    return !Object.hasOwn(this.off, provider);
  }

  /** Saves one provider's choice. Saves run one at a time so none loses another's change. */
  async set(value: CodeModeOffAction): Promise<void> {
    const action = parseCodeModeOffAction(value);
    const result = this.pending.then(async () => {
      if (!this.preferences.setCodeModeOff) throw new Error("Code Mode cannot be saved");
      const { [action.provider]: _removed, ...rest } = this.off;
      const next: CodeModeOff = action.off ? { ...rest, [action.provider]: true } : rest;
      await this.preferences.setCodeModeOff(next);
      this.off = next;
    });
    this.pending = result.catch(() => {});
    return result;
  }
}
