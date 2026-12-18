import {
  type AutomationRequest,
  automationClient,
  automationRoot,
  subscribeService,
} from "../automation/index.js";
import type { ConfirmationId, SchedulerStatus, ServiceStatus } from "../bridge/index.js";
import { parseAutomationUiRequest } from "../bridge/index.js";

/** The page's requests to the scheduler; the backend owns the scheduler itself. */
export class DesktopAutomations {
  private unwatch: (() => void) | undefined;
  private watching = false;
  private generation = 0;
  constructor(
    private readonly env: Readonly<NodeJS.ProcessEnv>,
    private readonly dialogs: {
      confirm(presentation: ConfirmationId, detail: string): Promise<boolean>;
    },
    private readonly changed: () => void,
    private readonly integration?: {
      request: ReturnType<typeof automationClient>;
      subscribe: (listener: () => void) => () => void;
      control: () => Promise<SchedulerStatus>;
    },
  ) {}
  reset() {
    this.generation++;
    this.unwatch?.();
    this.unwatch = undefined;
    this.watching = false;
  }
  private async watch() {
    if (this.watching) return;
    this.watching = true;
    const generation = this.generation;
    try {
      const off = this.integration
        ? this.integration.subscribe(() => this.changed())
        : await subscribeService(automationRoot(this.env), (disconnected) => {
            if (disconnected) {
              this.unwatch = undefined;
              this.watching = false;
            }
            this.changed();
          });
      if (generation !== this.generation) off();
      else this.unwatch = off;
    } catch {
      this.watching = false;
    }
  }
  async request(value: unknown): Promise<unknown> {
    const request = parseAutomationUiRequest(value);
    const generation = this.generation;
    const check = () => {
      if (generation !== this.generation)
        throw new Error("Automation view was replaced. Retry the action.");
    };
    const client = this.integration?.request ?? automationClient(this.env);
    if (request.action === "scheduler") {
      check();
      // Read-only: the backend owns the scheduler, so there is nothing to install or control.
      const result: SchedulerStatus = this.integration
        ? await this.integration.control()
        : await client({ action: "status" }).then(
            (service) => ({ nativeState: "running" as const, service: service as ServiceStatus }),
            () => ({ nativeState: "stopped" as const, service: null }),
          );
      if (result.service) await this.watch();
      return result;
    }
    if (request.action === "scheduleEnd") {
      if (
        !(await this.dialogs.confirm(
          "end-schedule",
          "It runs no more. The conversation that set it is told before its next message.",
        ))
      )
        return null;
      check();
    }
    if (request.action === "delete") {
      if (
        !(await this.dialogs.confirm(
          "delete-automation",
          "Cancel active work first. Saved run evidence and worktrees will be kept.",
        ))
      )
        return null;
      check();
    }
    const result = await client(request as AutomationRequest);
    await this.watch();
    return result;
  }
}
