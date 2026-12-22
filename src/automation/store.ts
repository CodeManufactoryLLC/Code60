import { join } from "node:path";
import {
  AUTOMATION_STATE_FORMAT,
  type AutomationState,
  automationStateSchema,
  parseAutomationState,
} from "../contracts/index.js";
import {
  fileCode,
  lockPrivateState,
  readPrivateJson,
  writePrivateJson,
} from "../platform/index.js";

const STATE_LIMIT = 16 * 1024 * 1024;
export const emptyState = (): AutomationState => ({
  format: AUTOMATION_STATE_FORMAT,
  revision: 0,
  sequence: 0,
  pausedAll: false,
  block: null,
  automations: [],
  executions: [],
  schedules: [],
  held: [],
  notices: [],
  removedJobs: [],
});

export interface StateWriter {
  readonly state: AutomationState;
  save(next: AutomationState): Promise<void>;
}

export class AutomationStore implements StateWriter {
  private constructor(
    private readonly path: string,
    public state: AutomationState,
    private diskState: unknown,
    readonly close: () => Promise<void>,
  ) {}

  static async open(root: string): Promise<AutomationStore> {
    const release = await lockPrivateState(root);
    const path = join(root, "state.json");
    try {
      let state: AutomationState;
      let diskState: unknown;
      try {
        const raw = await readPrivateJson(path, STATE_LIMIT);
        state = parseAutomationState(raw);
        diskState = raw;
        const format = (raw as { format?: unknown }).format;
        // An older Code60 cannot read the migrated file; keep the file as it was (VER-4.2.3).
        if (typeof format === "number" && format < AUTOMATION_STATE_FORMAT)
          await writePrivateJson(
            join(root, `state.format-${format}.json`),
            raw,
            undefined,
            STATE_LIMIT,
          ).catch(() => {
            /* A copy kept from an earlier start stays; a failed copy never blocks the scheduler. */
          });
      } catch (error) {
        if (fileCode(error) !== "ENOENT") throw error;
        state = emptyState();
        await writePrivateJson(path, state, undefined, STATE_LIMIT);
        diskState = structuredClone(state);
      }
      return new AutomationStore(path, state, diskState, release);
    } catch (error) {
      await release();
      throw error;
    }
  }

  async save(next: AutomationState): Promise<void> {
    const parsed = automationStateSchema.parse(next);
    await writePrivateJson(this.path, parsed, this.diskState, STATE_LIMIT);
    this.state = parsed;
    this.diskState = structuredClone(parsed);
  }
}
