import { parseGlobalRules } from "../bridge/index.js";
import type { DesktopPreferences } from "./preferences.js";

/**
 * The user's global rules for agents: one application-wide text saved in desktop preferences and
 * sent at the start of each agent turn, Scheduled Jobs and Workflows included. A save applies from the next turn of every session.
 */
export class GlobalRules {
  private rules = "";

  constructor(private readonly preferences: DesktopPreferences) {}

  /** Reads the saved rules at startup; unreadable preferences leave the rules empty. */
  async load(): Promise<void> {
    this.rules = (await this.preferences.globalRules?.()) ?? "";
  }

  /** The current rules, or an empty string when none are saved. */
  text(): string {
    return this.rules;
  }

  async save(value: string): Promise<void> {
    const rules = parseGlobalRules(value);
    if (!this.preferences.setGlobalRules) throw new Error("Global rules cannot be saved");
    await this.preferences.setGlobalRules(rules);
    this.rules = rules;
  }
}
