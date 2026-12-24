import type { ApplicationHost } from "../application/index.js";
import { diagnosticMessage } from "../platform/index.js";

/** Inboxes are looked at this often; pull requests less often (`HostCampaigns.check`). */
const CHECK_MS = 10_000;

/** Looks for what wakes Work Owners while Code60 runs, one look at a time. */
export function campaignChecks(
  application: Pick<ApplicationHost, "checkCampaigns">,
  timers: Pick<typeof globalThis, "setTimeout" | "clearTimeout"> = globalThis,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let stopped = true;
  const look = () => {
    running = application
      .checkCampaigns()
      .catch((error: unknown) => {
        // Stopping closes the database under a look that is still running.
        if (!stopped)
          process.emitWarning(`Could not check the campaigns: ${diagnosticMessage(error)}`);
      })
      .finally(() => {
        running = undefined;
        if (!stopped) timer = timers.setTimeout(look, CHECK_MS);
      });
  };
  return {
    start(): void {
      if (!stopped) return;
      stopped = false;
      // After a stop that was taken back, a look may still be running; it goes on by itself.
      if (!running) look();
    },
    stop(): void {
      stopped = true;
      timers.clearTimeout(timer);
    },
  };
}
