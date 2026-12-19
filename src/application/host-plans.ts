import type { PromptTemplates } from "../bridge/index.js";
import {
  type Plan,
  type PlanAction,
  type PlanRead,
  parsePlanAction,
  parsePlanRead,
  renderPrompt,
} from "../bridge/index.js";
import { ACTIVE_STATUSES } from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";
import type { ApplicationAgents as RelayRuntime } from "./application-agents.js";
import type { ChatMail, ChatSession } from "./conversation-coordinator.js";
import type { ProjectOwner, Projects } from "./host-project-state.js";
import { postAutomatic } from "./mail/post.js";
import {
  chatOwnerAddress,
  type MailUpgrade,
  migratedKey,
  refusedForGood,
  routeRow,
  turnTask,
  waitingRows,
} from "./mail/upgrade.js";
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
  /** The project chats' lasting mailboxes, once the mailbox is built. */
  mail(): Pick<ChatMail, "post" | "list" | "settle"> | undefined;
  /** The record of stores whose saved waiting work was upgraded (REQ-4.2). */
  upgrade: MailUpgrade;
  activePrompts(): PromptTemplates;
  scheduleFeedback(): void;
  /** Publishes a new snapshot. */
  changed(): void;
}

const UNAVAILABLE = "The plan conversation is unavailable";
const PROJECT_CHANGED = "Project changed. Inspect previous work before resuming.";
const UNDELIVERED =
  "The accepted plan could not be delivered to this conversation; it was passed on. Inspect the conversation, then resume.";

/** Plan reads, human plan actions and accepted plans posted to the creating chat's mailbox. */
export class HostPlans {
  /** Projects with a pass waiting for the lifecycle lock. */
  private readonly waiting = new WeakSet<object>();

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
        // REQ-1.5: the acceptance goes to the mailbox of the chat that created the plan.
        if (!(await this.reconcile(session, false)))
          this.ports.projects.current.state.warnings.push(
            "The accepted plan waits until messages between conversations are available again.",
          );
      } else {
        // A dismissed plan's acceptance still waiting is withdrawn.
        await this.reconcile(session, false);
        this.ports.projects.current.state.conversations.scheduleUpdates();
        this.ports.scheduleFeedback();
      }
      this.ports.changed();
    });
  }

  assertPlanWork(session: ChatSession): void {
    const plan = session.plans?.active();
    if (!plan) return;
    if (plan.state !== "running" && !this.inTurn(session, plan))
      throw new Error("Accept or resume the plan before starting worker work");
    if (
      session.updatesPaused ||
      session.planScope !== session.workerScope ||
      plan.project !== (this.ports.projects.current.state.workspace?.dir ?? null)
    )
      throw new Error("Plan execution is paused or its project changed");
  }

  /**
   * A queued plan whose acceptance the mailbox is carrying in this turn counts as running: a saved
   * chat taken up for that turn loads its plans only then, so its pass comes later. The pass is
   * asked for now and records the plan as running.
   */
  private inTurn(session: ChatSession, plan: Plan): boolean {
    const mail = this.ports.mail();
    if (plan.state !== "queued" || !mail) return false;
    const keys = HostPlans.keys(plan);
    let row: ReturnType<typeof routeRow>;
    try {
      row = routeRow(mail, session, [keys.own, keys.migrated]);
    } catch {
      return false;
    }
    if (row?.state !== "in_turn" && row?.state !== "delivered") return false;
    this.adoptScope(session, plan);
    this.schedulePlans();
    return true;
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
   * The keys a queued plan's acceptance is posted under: the route's own, and the upgrade's. The
   * plan's revision changes with every save and stays put while it is queued, so each acceptance
   * or resume is a message of its own and a repeated pass finds the one it posted.
   */
  private static keys(plan: Plan) {
    const recordId = `${plan.id}:${plan.revision}`;
    return { own: `plan:${recordId}`, migrated: migratedKey("plan.accepted", recordId) };
  }

  /**
   * Brings one chat's active plan and its acceptance message in line (REQ-1.5). A queued plan
   * with no open message is posted to the mailbox of the chat that created it, unless its project
   * changed (it pauses instead); once the mailbox takes it into a turn, or delivered it, the plan
   * runs; when the mailbox passed it on instead, its tries spent or the chat gone, the plan fails.
   * A message still waiting for a plan that is no longer queued at that revision is withdrawn.
   * False when a post was refused (the mailbox is not started, is off or is full): the plan stays
   * queued and is posted at a later pass.
   */
  private async reconcile(session: ChatSession, migrate: boolean): Promise<boolean> {
    const mail = this.ports.mail();
    const store = session.plans;
    if (!mail || !store) return false;
    const found = store.active();
    const plan =
      found && (found.state === "queued" || found.state === "running") && !session.revoked
        ? found
        : undefined;
    const current = plan?.state === "queued" ? HostPlans.keys(plan) : undefined;
    const mine = plan ? HostPlans.prefixes(plan) : [];
    // A running plan keeps its acceptance: a turn that did not go returns it to the mailbox.
    for (const row of waitingRows(mail, session, HostPlans.prefixes()))
      if (
        row.key !== current?.own &&
        row.key !== current?.migrated &&
        !(plan?.state === "running" && mine.some((prefix) => row.key?.startsWith(prefix)))
      )
        mail.settle(row.id);
    if (!plan) return true;
    const row = current
      ? routeRow(mail, session, [current.own, current.migrated])
      : routeRow(mail, session, [], mine);
    if (row?.state === "escalated") {
      await this.failPlan({ session, store, plan }, UNDELIVERED);
      // The plan's own failure stands for it now; the notices that passed it on are closed.
      mail.settle(row.id);
      return true;
    }
    if (!current) return true;
    if (row?.state === "waiting") {
      if (this.adoptScope(session, plan)) {
        await this.pausePlan(session, PROJECT_CHANGED);
        mail.settle(row.id);
      }
      return true;
    }
    if (row?.state === "in_turn" || row?.state === "delivered") {
      if (row.state === "in_turn") turnTask(session, (task) => task.planIds.includes(plan.id));
      await this.planRunning(session, store, plan);
      return true;
    }
    if (this.adoptScope(session, plan)) {
      await this.pausePlan(session, PROJECT_CHANGED);
      return true;
    }
    const to = chatOwnerAddress(session);
    if (!to) {
      await this.failPlan({ session, store, plan }, UNAVAILABLE);
      return true;
    }
    const template = this.ports.activePrompts()["plan.accepted.project"];
    try {
      postAutomatic(
        "plan.accepted",
        to,
        {
          text: renderPrompt("plan.accepted.project", template, { planId: plan.id }),
          key: migrate ? current.migrated : current.own,
        },
        mail,
      );
      return true;
    } catch (cause) {
      if (refusedForGood(cause)) {
        await this.failPlan({ session, store, plan }, diagnosticMessage(cause));
        return true;
      }
      process.emitWarning(`Could not post an accepted plan yet: ${diagnosticMessage(cause)}`, {
        code: "CODE60_MAILBOX",
      });
      return false;
    }
  }

  /** The key prefixes of one plan's acceptances, or of every plan's. */
  private static prefixes(plan?: Plan): string[] {
    const id = plan ? `${plan.id}:` : "";
    return [`plan:${id}`, migratedKey("plan.accepted", id)];
  }

  /**
   * True when the plan's project changed. A chat taken up again after a restart has no plan scope
   * yet; a plan for the open project takes the chat's current one.
   */
  private adoptScope(session: ChatSession, plan: Plan): boolean {
    const project = this.ports.projects.current.state.workspace?.dir ?? null;
    if (session.planScope === undefined && plan.project === project)
      session.planScope = session.workerScope;
    return this.projectChanged(session, plan);
  }

  private projectChanged(session: ChatSession, plan: Plan): boolean {
    return (
      session.planScope !== session.workerScope ||
      plan.project !== (this.ports.projects.current.state.workspace?.dir ?? null)
    );
  }

  /** The acceptance reached a turn: the queued plan runs, unless its project changed meanwhile. */
  private async planRunning(session: ChatSession, store: PlanStore, plan: Plan): Promise<void> {
    if (this.adoptScope(session, plan)) {
      await this.pausePlan(session, PROJECT_CHANGED);
      return;
    }
    await store.mutate(plan.id, (current) => {
      if (current.state !== "queued") return;
      current.state = "running";
      delete current.error;
    });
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
   * One pass over the open project's chats: on a chat's first pass under this version the plan it
   * saved as accepted is upgraded (REQ-4.2), then each queued or running plan is brought in line
   * with its message. Passes asked for while one waits are folded into it.
   */
  schedulePlans(): void {
    if (this.ports.closing()) return;
    const state = this.ports.projects.current.state;
    if (this.waiting.has(state)) return;
    this.waiting.add(state);
    void this.ports
      .exclusive(async () => {
        this.waiting.delete(state);
        if (this.ports.closing()) return;
        for (const session of [...this.ports.projects.current.state.conversations.sessions])
          await this.pass(session);
      })
      .catch((cause: unknown) => {
        this.waiting.delete(state);
        state.warnings.push(`Could not deliver plan: ${diagnosticMessage(cause)}`);
      })
      .finally(() => this.ports.changed());
  }

  private async pass(session: ChatSession): Promise<void> {
    const chatId = session.run?.id;
    const mail = this.ports.mail();
    if (!chatId || !mail || session.revoked) return;
    const plans = `plans:${chatId}`;
    const migrate = !(await this.ports.upgrade.done(plans));
    if (session.plans) {
      if ((await this.reconcile(session, migrate)) && migrate)
        await this.ports.upgrade.record(plans);
      return;
    }
    // A saved chat loads its plans only with its history, when it is taken up again. Its plan
    // saved as accepted is upgraded through a store opened for this pass alone, which only posts:
    // what the plan becomes is decided once the history's own store is loaded.
    if (!migrate || !session.restored || !session.chatDirectory) return;
    let store: PlanStore;
    try {
      store = await this.ports.openPlanStore(session.chatDirectory, chatId);
    } catch (cause) {
      // Its history load reports the same failure to the person.
      process.emitWarning(`Could not read a chat's plans: ${diagnosticMessage(cause)}`, {
        code: "CODE60_MAILBOX",
      });
      return;
    }
    const plan = store.active();
    try {
      if (plan?.state !== "queued") {
        await this.ports.upgrade.record(plans);
        return;
      }
      if (await this.postUpgrade(session, plan)) await this.ports.upgrade.record(plans);
    } finally {
      store.stopTiming();
    }
  }

  /** Posts a saved chat's accepted plan under its upgrade key; false when the post was refused. */
  private async postUpgrade(session: ChatSession, plan: Plan): Promise<boolean> {
    const mail = this.ports.mail();
    const to = chatOwnerAddress(session);
    if (!mail || !to) return false;
    const keys = HostPlans.keys(plan);
    if (routeRow(mail, session, [keys.own, keys.migrated])) return true;
    try {
      postAutomatic(
        "plan.accepted",
        to,
        {
          text: renderPrompt(
            "plan.accepted.project",
            this.ports.activePrompts()["plan.accepted.project"],
            { planId: plan.id },
          ),
          key: keys.migrated,
        },
        mail,
      );
      return true;
    } catch (cause) {
      process.emitWarning(`Could not post an accepted plan yet: ${diagnosticMessage(cause)}`, {
        code: "CODE60_MAILBOX",
      });
      return false;
    }
  }

  /** What waits in some mailbox changed: every open project's plans are looked at again. */
  mailChanged(): void {
    for (const owner of this.ports.projects.all())
      if (!owner.closed) this.ports.projects.run(owner, () => this.schedulePlans());
  }
}
