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
import { ACTIVE_STATUSES } from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";
import type { ApplicationAgents as RelayRuntime } from "./application-agents.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { ProjectOwner, Projects } from "./host-project-state.js";
import type { PortMailRecord } from "./mail/automatic.js";
import { InterimMail, sessionOwner } from "./mail/interim-plans.js";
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

const UNAVAILABLE = "The plan conversation is unavailable";
const PROJECT_CHANGED = "Project changed. Inspect previous work before resuming.";

/** The plan a `plan.accepted` message is for, saved with it as JSON. */
interface PlanRef {
  [key: string]: string | number | null;
  chatId: string;
  planId: string;
  revision: number | null;
}

/** Plan reads, human plan actions and accepted plans posted to the creating chat's mailbox. */
export class HostPlans {
  private readonly delivery: InterimMail;

  constructor(private readonly ports: HostPlansPorts) {
    this.delivery = InterimMail.for(ports);
    const mail = this.delivery.mail;
    mail.registerRecheck("plan-accepted", (args) => this.planAccepted(args));
    mail.registerBeforeTurn("plan.running", (args) => this.planRunning(args));
    mail.registerEffect("plan.running", (args) => this.planRunning(args));
    mail.registerEffect("plan.failed", (args, { mail: row }) => this.planFailed(args, row));
  }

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
        // REQ-1.5: the acceptance goes to the mailbox of the chat that created the plan.
        await this.postQueued(session);
        this.delivery.deliver();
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

  /**
   * Posts the accepted plan to the mailbox of the chat that created it (REQ-1.5); false when the
   * chat has no address. Posting the same accepted revision again while its message is still
   * open gives that message back, so each pass posts every queued plan.
   */
  private async postPlan(session: ChatSession, plan: Plan): Promise<boolean> {
    const to = sessionOwner(session);
    const chatId = session.run?.id;
    if (!to || !chatId) return false;
    const ref: PlanRef = { chatId, planId: plan.id, revision: plan.acceptedRevision ?? null };
    const template = this.ports.activePrompts()["plan.accepted.project"];
    const taskId = session.tasks.find((task) => task.planIds.includes(plan.id))?.id;
    await this.delivery.mail.postAutomatic("plan.accepted", to, {
      text: renderPrompt("plan.accepted.project", template, { planId: plan.id }),
      ...(taskId === undefined ? {} : { taskId }),
      key: `plan:${plan.id}:${ref.revision ?? ""}`,
      recheck: { name: "plan-accepted", args: { ...ref } },
      // Persist before dispatch. A crash cannot replay this message on reopening.
      before: [{ name: "plan.running", args: { ...ref } }],
      delivered: [{ name: "plan.running", args: { ...ref } }],
      failed: [{ name: "plan.failed", args: { ...ref } }],
    });
    return true;
  }

  /** The session and plan a saved ref names, while the plan is still the chat's active one. */
  private planOf(
    args: unknown,
  ): { session: ChatSession; store: PlanStore; plan: Plan } | undefined {
    const ref = args as PlanRef;
    const session = this.ports.projects.current.state.conversations.sessions.find(
      (item) => item.run?.id === ref.chatId,
    );
    const store = session?.plans;
    const plan = store?.active();
    if (!session || !store || plan?.id !== ref.planId) return undefined;
    return { session, store, plan };
  }

  /**
   * The `plan-accepted` re-check: the plan is still queued at the revision the person accepted,
   * for the chat's current worker scope and project. When the project changed, the plan pauses
   * instead, as it always has.
   */
  private async planAccepted(args: unknown): Promise<boolean> {
    const found = this.planOf(args);
    if (
      found?.plan.state !== "queued" ||
      (found.plan.acceptedRevision ?? null) !== (args as PlanRef).revision
    )
      return false;
    if (this.projectChanged(found.session, found.plan)) {
      await this.pausePlan(found.session, PROJECT_CHANGED);
      return false;
    }
    return true;
  }

  private projectChanged(session: ChatSession, plan: Plan): boolean {
    return (
      session.planScope !== session.workerScope ||
      plan.project !== (this.ports.projects.current.state.workspace?.dir ?? null)
    );
  }

  /** The `plan.running` hook and effect: a queued plan is running once its turn starts. */
  private async planRunning(args: unknown): Promise<void> {
    const found = this.planOf(args);
    if (found?.plan.state !== "queued") return;
    await found.store.mutate(found.plan.id, (current) => {
      if (current.state !== "queued") return;
      current.state = "running";
      delete current.error;
    });
  }

  /** The `plan.failed` effect: the chat pauses and the plan fails with the turn's reason. */
  private async planFailed(args: unknown, mail: PortMailRecord): Promise<void> {
    const found = this.planOf(args);
    if (!found) return;
    const failure = this.delivery.box.failure(mail);
    await this.failPlan(
      found,
      failure.kind === "unavailable"
        ? UNAVAILABLE
        : failure.kind === "not-sent"
          ? "The plan was not sent because memory preparation or a context handoff failed. Resolve the memory warning, then resume."
          : failure.kind === "send-failed"
            ? `Delivery may have completed. Inspect the conversation before resuming. ${failure.message}`
            : failure.message,
    );
  }

  private async failPlan(
    found: { session: ChatSession; store: PlanStore; plan: Plan },
    reason: string,
  ): Promise<void> {
    this.ports.projects.current.state.conversations.pause(found.session);
    found.session.planScope = undefined;
    await found.store.mutate(found.plan.id, (current) => {
      if (current.state !== "running" && current.state !== "queued") return;
      current.state = "failed";
      current.error = reason.slice(0, 2_000);
    });
  }

  /**
   * Posts a chat's queued plan, unless its project changed (the plan pauses instead) or it cannot
   * be posted (the plan fails). Posting again gives the open message back.
   */
  private async postQueued(session: ChatSession): Promise<void> {
    const store = session.plans;
    const plan = store?.active();
    if (!store || !plan || plan.state !== "queued" || session.revoked) return;
    if (this.projectChanged(session, plan)) {
      await this.pausePlan(session, PROJECT_CHANGED);
      return;
    }
    try {
      if (!(await this.postPlan(session, plan))) throw new Error(UNAVAILABLE);
    } catch (cause) {
      await this.failPlan({ session, store, plan }, diagnosticMessage(cause));
    }
  }

  /** Posts every chat's queued plan and asks the mailbox to deliver free chats' mail. */
  schedulePlans(): void {
    if (this.ports.closing()) return;
    void this.ports
      .exclusive(async () => {
        for (const session of this.ports.projects.current.state.conversations.sessions)
          await this.postQueued(session);
      })
      .catch((cause: unknown) => {
        this.ports.projects.current.state.warnings.push(
          `Could not deliver plan: ${diagnosticMessage(cause)}`,
        );
      })
      .finally(() => this.delivery.deliver());
  }
}
