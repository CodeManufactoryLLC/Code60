import type { PromptTemplates } from "../bridge/index.js";
import {
  type Plan,
  type PlanAction,
  type PlanRead,
  parsePlanAction,
  parsePlanRead,
  renderPrompt,
} from "../bridge/index.js";
import type { PromptSender } from "../core/index.js";
import { ACTIVE_STATUSES, personActionSender } from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";
import type { ApplicationAgents as RelayRuntime } from "./application-agents.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { ProjectOwner, Projects } from "./host-project-state.js";
import type { PlanStore } from "./plans.js";

/** What project plans read from the application host that owns them. */
export interface HostPlansPorts {
  projects: Projects;
  relay: Pick<RelayRuntime, "owns" | "readPlan" | "planAction">;
  closing(): boolean;
  /** The open project instance that owns a chat, if any. */
  chatOwner(id: string): ProjectOwner | undefined;
  openPlanStore(root: string, chatId: string): Promise<PlanStore>;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  sendTask(
    session: ChatSession,
    text: string,
    origin?: "automatic" | PromptSender,
    taskId?: string | null,
  ): Promise<{ dispatched: Promise<boolean> }>;
  activePrompts(): PromptTemplates;
  scheduleFeedback(): void;
  /** Publishes a new snapshot. */
  changed(): void;
}

/** Plan reads, human plan actions and queued plan delivery for project chats. */
export class HostPlans {
  constructor(private readonly ports: HostPlansPorts) {}

  async plans(session: ChatSession): Promise<PlanStore> {
    this.ports.projects.assertCurrent(this.ports.projects.current);
    this.ports.projects.current.state.conversations.assertCurrent(session);
    const id = session.run?.id;
    if (!id || !session.chatDirectory) throw new Error("No orchestration session is available");
    session.plans ??= await this.ports.openPlanStore(session.chatDirectory, id);
    return session.plans;
  }

  readPlan(value: PlanRead): Promise<Plan> {
    const request = parsePlanRead(value);
    if (this.ports.relay.owns(request.chatId)) return this.ports.relay.readPlan(request);
    let owner: ProjectOwner;
    try {
      owner =
        this.ports.chatOwner(request.chatId) ??
        this.ports.projects.callerScope("This plan conversation is no longer available");
    } catch (cause) {
      return Promise.reject(cause);
    }
    if (owner !== this.ports.projects.scope)
      return this.ports.projects.run(owner, () => this.readPlan(request));
    return this.ports.exclusive(async () => {
      const session = this.ports.projects.current.state.conversations.sessions.find(
        (item) => item.run?.id === request.chatId,
      );
      if (!session) throw new Error("This plan conversation is no longer available");
      return (await this.plans(session)).get(request.planId);
    });
  }

  planAction(value: PlanAction): Promise<void> {
    const request = parsePlanAction(value);
    if (this.ports.relay.owns(request.chatId)) return this.ports.relay.planAction(request);
    let owner: ProjectOwner;
    try {
      owner =
        this.ports.chatOwner(request.chatId) ??
        this.ports.projects.callerScope("This plan conversation is no longer available");
    } catch (cause) {
      return Promise.reject(cause);
    }
    if (owner !== this.ports.projects.scope)
      return this.ports.projects.run(owner, () => this.planAction(request));
    return this.ports.exclusive(async () => {
      const session = this.ports.projects.current.state.conversations.sessions.find(
        (item) => item.run?.id === request.chatId,
      );
      if (!session) throw new Error("This plan conversation is no longer available");
      const store = await this.plans(session);
      const plan = store.get(request.planId);
      if (request.type === "accept" && plan.acceptedRevision === request.revision) return;
      if (request.type !== "dismiss") {
        if (plan.project !== (this.ports.projects.current.state.workspace?.dir ?? null))
          throw new Error("Open this plan's project before continuing");
        const run = session.chat?.runs()[0];
        if (!run || !ACTIVE_STATUSES.has(run.status) || run.stopping)
          throw new Error("This plan's conversation has ended");
      }
      await store.action(request);
      if (request.type !== "dismiss") {
        session.planScope = session.workerScope;
        this.ports.projects.current.state.conversations.resume(session);
        this.schedulePlans();
      } else {
        this.ports.projects.current.state.conversations.scheduleUpdates();
        this.ports.scheduleFeedback();
      }
      this.ports.changed();
    });
  }

  assertPlanWork(session: ChatSession): void {
    const plan = session.plans?.active();
    if (!plan) return;
    if (plan.state !== "running")
      throw new Error("Accept or resume the plan before starting worker work");
    if (
      session.updatesPaused ||
      session.planScope !== session.workerScope ||
      plan.project !== (this.ports.projects.current.state.workspace?.dir ?? null)
    )
      throw new Error("Plan execution is paused or its project changed");
  }

  planTask(session: ChatSession, requested?: string, workerId?: string) {
    this.assertPlanWork(session);
    const plan = session.plans?.active();
    if (!plan) {
      if (requested) throw new Error("No accepted plan is active");
      return undefined;
    }
    const worker = workerId
      ? this.ports.projects.current.state.conversations.worker(workerId)
      : undefined;
    const id = requested ?? (worker?.planId === plan.id ? worker.planTaskId : undefined);
    const task = plan.tasks.find((task) => task.id === id && task.state !== "completed");
    if (!task) throw new Error("Supply planTaskId for an unfinished task in the accepted plan");
    return { planId: plan.id, planTaskId: task.id };
  }

  async associatePlanWorker(
    session: ChatSession,
    runId: string,
    assignment: { planId: string; planTaskId: string } | undefined,
  ) {
    if (!assignment) return;
    const worker = this.ports.projects.current.state.conversations.workers.get(runId);
    if (worker) Object.assign(worker, assignment);
    try {
      await session.plans?.mutate(assignment.planId, (plan) => {
        const task = plan.tasks.find((task) => task.id === assignment.planTaskId);
        if (task && !task.workerIds.includes(runId)) task.workerIds.push(runId);
      });
    } catch (cause) {
      this.ports.projects.current.state.warnings.push(
        `Worker started but plan association could not be saved: ${diagnosticMessage(cause)}. Inspect the worker before retrying.`,
      );
    }
    this.ports.changed();
  }

  async pausePlan(session: ChatSession, reason: string): Promise<void> {
    const plan = session.plans?.active();
    if (!plan || !["queued", "running"].includes(plan.state)) return;
    await session.plans?.mutate(plan.id, (current) => {
      current.state = "paused";
      current.error = reason;
    });
  }

  schedulePlans(): void {
    if (this.ports.closing()) return;
    if (this.ports.projects.current.state.planDeliveryScheduled) {
      this.ports.projects.current.state.planDeliveryChanged = true;
      return;
    }
    this.ports.projects.current.state.planDeliveryScheduled = true;
    void this.ports
      .exclusive(async () => {
        for (const session of this.ports.projects.current.state.conversations.sessions) {
          const store = session.plans;
          const plan = store?.active();
          if (
            !store ||
            !plan ||
            plan.state !== "queued" ||
            session.revoked ||
            session.updatesPaused
          )
            continue;
          if (
            session.planScope !== session.workerScope ||
            plan.project !== (this.ports.projects.current.state.workspace?.dir ?? null)
          ) {
            await this.pausePlan(
              session,
              "Project changed. Inspect previous work before resuming.",
            );
            continue;
          }
          const run = session.chat?.runs()[0];
          if (
            run &&
            (["queued", "running", "waiting"].includes(run.status) ||
              run.stopping ||
              run.modeChanging)
          )
            continue;
          let deliveryAttempted = false;
          try {
            if (run?.status !== "idle") throw new Error("The plan conversation is unavailable");
            // Persist before dispatch. A crash cannot replay this message on reopening.
            await store.mutate(plan.id, (current) => {
              current.state = "running";
              delete current.error;
            });
            deliveryAttempted = true;
            const { dispatched } = await this.ports.sendTask(
              session,
              renderPrompt(
                "plan.accepted.project",
                this.ports.activePrompts()["plan.accepted.project"],
                {
                  planId: plan.id,
                },
              ),
              personActionSender(
                "plan.accepted.project",
                this.ports.activePrompts()["plan.accepted.project"],
              ),
              session.tasks.find((task) => task.planIds.includes(plan.id))?.id ?? null,
            );
            void dispatched
              .then(async (sent) => {
                if (sent) return;
                await this.ports.exclusive(async () => {
                  this.ports.projects.current.state.conversations.pause(session);
                  session.planScope = undefined;
                  await store.mutate(plan.id, (current) => {
                    if (current.state !== "running") return;
                    current.state = "failed";
                    current.error =
                      "The plan was not sent because memory preparation or a context handoff failed. Resolve the memory warning, then resume.";
                  });
                });
              })
              .catch((cause) => {
                this.ports.projects.current.state.warnings.push(
                  `Could not save plan delivery failure: ${diagnosticMessage(cause)}`,
                );
              })
              .finally(() => this.ports.changed());
          } catch (cause) {
            this.ports.projects.current.state.conversations.pause(session);
            session.planScope = undefined;
            await store.mutate(plan.id, (current) => {
              current.state = "failed";
              current.error =
                `${deliveryAttempted ? "Delivery may have completed. Inspect the conversation before resuming. " : ""}${diagnosticMessage(cause)}`.slice(
                  0,
                  2_000,
                );
            });
          }
        }
        this.ports.changed();
      })
      .catch((cause: unknown) => {
        this.ports.projects.current.state.warnings.push(
          `Could not deliver plan: ${diagnosticMessage(cause)}`,
        );
        this.ports.changed();
      })
      .finally(() => {
        this.ports.projects.current.state.planDeliveryScheduled = false;
        if (this.ports.projects.current.state.planDeliveryChanged) {
          this.ports.projects.current.state.planDeliveryChanged = false;
          this.schedulePlans();
        }
      });
  }
}
