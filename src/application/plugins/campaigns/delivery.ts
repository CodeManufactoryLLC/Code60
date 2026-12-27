import { randomUUID } from "node:crypto";
import {
  CAMPAIGN_AUTONOMY,
  type CampaignAutonomy,
  type CampaignConfirmation,
  type CampaignPull,
  type CampaignToolArgs,
  CHANGE_REVIEW_FILE,
  type ChangeReview,
  type GithubPullRemark,
  type GithubPullState,
  type GithubRepositoryDefaults,
  type GithubWrite,
  renderCampaignConfirmation,
} from "../../../bridge/index.js";
import { diagnosticMessage } from "../../../platform/index.js";
import type { PluginHostPorts } from "../ports.js";
import {
  type DeliveryAction,
  type DeliveryRequest,
  type DeliveryStore,
  deliveryStore,
  type PullRecord,
} from "./delivery-store.js";
import { type PullTold, pullNews } from "./pull-news.js";
import type { CampaignRecord } from "./store.js";

/** A pull request found by its branch in the project's own repository. */
export interface FoundPull {
  repository: string;
  number: number;
  title: string;
  branch: string;
  base: string;
  head: string;
  state: "open" | "merged" | "closed";
  /** When GitHub says it was merged. */
  mergedAt?: string | undefined;
}

/**
 * Git, GitHub and the reviewer, for the open project at `project`. A failure marked `uncertain`
 * may have reached GitHub although no answer came back.
 */
export interface CampaignDelivery {
  /**
   * The branch's tip, with whether its worktree holds uncommitted files. With `message`, those
   * are committed first.
   */
  tip(
    project: string,
    branch: string,
    message?: string,
  ): Promise<{ commit: string; uncommitted: boolean }>;
  /** Pushes the branch, which must still be at `commit`. `force` replaces GitHub's history of it. */
  push(project: string, branch: string, commit: string, force?: boolean): Promise<void>;
  /** The project's local and remote branches and the commit each is at. */
  heads(project: string): Promise<ReadonlyMap<string, string>>;
  repository(project: string): Promise<GithubRepositoryDefaults>;
  /** Pull requests from the branch, newest first. */
  find(project: string, branch: string): Promise<FoundPull[]>;
  /** Branch names of the repository's open and recently merged pull requests. */
  branches(project: string): Promise<string[]>;
  pull(project: string, number: number): Promise<GithubPullState>;
  /** Its latest comments and submitted reviews, oldest first. */
  remarks(project: string, number: number): Promise<GithubPullRemark[]>;
  open(
    project: string,
    pull: { head: string; base: string; title: string; body: string },
  ): Promise<{ repository: string; number: number }>;
  edit(
    project: string,
    number: number,
    change: { title?: string | undefined; body?: string | undefined },
  ): Promise<void>;
  /** Merges at exactly `head`, or adds to the merge queue. */
  merge(
    project: string,
    merge: { number: number; head: string; method: "merge" | "squash" | "rebase" },
  ): Promise<{ queued: boolean }>;
  write(project: string, write: GithubWrite): Promise<void>;
  /** Merges the base branch into the branch's worktree, conflicts committed with their markers. */
  update(
    project: string,
    branch: string,
    base: string,
  ): Promise<{ commit: string; merged: boolean; conflicts: string[] }>;
  review(
    project: string,
    review: {
      branch: string;
      commit: string;
      base: string;
      title: string;
      brief: string;
      /** The campaign's own reviewer prompt, when it has one. */
      instructions?: string | undefined;
      /** The campaign's rules, which lead the reviewer's prompt (A-003). */
      campaignRules?: string | undefined;
    },
    conversationId: string | undefined,
  ): Promise<ChangeReview>;
  /** Milliseconds of agent turns since `since` recorded for these conversations. */
  turnTime(conversationIds: readonly string[], since: number): number;
}

/** What the campaigns host does for its deliveries. */
interface DeliveryHooks {
  ports: PluginHostPorts;
  delivery(): CampaignDelivery;
  /** The record as saved now; throws when it is gone or archived. */
  current(record: CampaignRecord): CampaignRecord;
  /** Branches of the campaign's subagents. */
  branches(record: CampaignRecord): string[];
  /**
   * Adds the pull request to its task, or to the one its branch's subagent works on, inside a
   * write, and gives the task's id.
   */
  link(
    record: CampaignRecord,
    pull: { repository: string; number: number; branch: string; taskId?: string | undefined },
  ): string | undefined;
  /**
   * Sends what finished to the assistant that asked for it, at its next free turn. Without one, or
   * once it is gone, it goes to the Work Owner.
   */
  notify(record: CampaignRecord, key: string, text: string, assistant?: string): void;
  /** Sends an update to one assistant only. */
  tell(record: CampaignRecord, key: string, text: string, assistant: string): void;
  /** Saves an update for the same receiver as `notify`, inside a write. It is sent after it. */
  wake(record: CampaignRecord, text: string, assistant?: string): void;
  conversationId(record: CampaignRecord): string | undefined;
  /** The text of the campaign's REVIEWER-RULES.md, when it has one that can be read. */
  reviewInstructions(record: CampaignRecord): string | undefined;
  /** The campaign's rules as they lead its agents' turns; undefined while it has none. */
  campaignRules(record: CampaignRecord): string | undefined;
}

export interface DeliveryContext {
  record: CampaignRecord;
  epoch: number;
  /** The assistant that asks; absent for the Work Owner. */
  assistantId?: string | undefined;
  /** Aborted once the caller stopped waiting for the answer, as when its turn was cut short. */
  caller?: AbortSignal | undefined;
}

const STOPPED = "Code60 stopped before this finished.";
const UNKNOWN =
  "GitHub did not answer, so this may or may not have happened. Read it with code60_deliver status before trying again.";

const uncertain = (error: unknown) => (error as { uncertain?: unknown } | null)?.uncertain === true;
const reaches = (limit: CampaignAutonomy, needed: CampaignAutonomy) =>
  CAMPAIGN_AUTONOMY.indexOf(limit) >= CAMPAIGN_AUTONOMY.indexOf(needed);
const pullUrl = (repository: string, number: number) =>
  `https://github.com/${repository}/pull/${number}`;

/** What the person reads on the Confirm button. */
function actionTitle(request: DeliveryRequest): string {
  switch (request.kind) {
    case "push":
      return `${request.force ? "Force-push" : "Push"} ${request.branch}`;
    case "open":
      return `Open a pull request for ${request.branch}`;
    case "edit":
      return `Edit pull request ${request.number}`;
    case "comment":
      return `Comment on ${request.target === "pull" ? "pull request" : "issue"} ${request.number}`;
    case "rerun":
      return `Rerun failed checks of pull request ${request.number}`;
    case "state":
      return `${request.state === "closed" ? "Close" : "Reopen"} ${
        request.target === "pull" ? "pull request" : "issue"
      } ${request.number}`;
    case "merge":
      return `Merge pull request ${request.number}`;
    case "review":
      return `Review ${request.branch}`;
  }
}

const aboutOf = (request: DeliveryRequest): string | undefined => {
  if (request.kind === "open" || request.kind === "edit")
    return [request.title, request.body].filter(Boolean).join("\n\n");
  if (request.kind === "comment") return request.body;
  return request.kind === "merge" ? request.title : undefined;
};

/** The review as the Work Owner reads it and its record keeps: each finding with its severity. */
function reviewText(review: ChangeReview): string {
  return [
    review.summary,
    ...review.findings.map(
      ({ file, problem, severity }) => `- [${severity}] ${file ? `${file}: ` : ""}${problem}`,
    ),
  ].join("\n");
}

/**
 * Sends a campaign's changes to GitHub, keyed by branch. Each action is saved before it is sent
 * and settled after, so one that Code60 stopped in the middle of is looked up on GitHub and never
 * sent twice. An action past the person's limit is saved as waiting and sent only when they
 * confirm it, for exactly the commit it was asked for.
 */
export class CampaignDeliveries {
  /** Actions this process is sending now, by when they started; any other `started` one was cut short. */
  private readonly running = new Map<string, number>();
  /** One delivery at a time for a campaign, so two calls never open the same pull request. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly hooks: DeliveryHooks) {}

  /** A `code60_deliver` call. */
  async deliver(
    context: DeliveryContext,
    args: CampaignToolArgs<"code60_deliver">,
  ): Promise<unknown> {
    const { project } = context.record;
    const delivery = this.hooks.delivery();
    if (args.action === "status") return this.status(context, args.branch);
    if (args.action === "update") {
      const base = args.base ?? (await delivery.repository(project)).defaultBranch;
      return this.exclusive(context.record.id, async () => ({
        base,
        ...(await delivery.update(project, args.branch, base)),
      }));
    }
    if (args.action === "edit") {
      const { number, title, body } = args;
      return this.request(context, { kind: "edit", number, title, body });
    }
    if (args.action === "merge") {
      const { number } = args;
      const pull = await delivery.pull(project, number);
      const method =
        args.method ?? (await delivery.repository(project)).mergeMethods?.[0] ?? "squash";
      return this.merge(context, { number, method }, pull);
    }
    const { commit, uncommitted } = await delivery.tip(project, args.branch, args.commit);
    if (uncommitted)
      throw new Error(
        `The worktree of ${args.branch} has uncommitted files. Pass commit with a message to commit them, or have them removed.`,
      );
    if (args.action === "push")
      return this.request(context, {
        kind: "push",
        branch: args.branch,
        commit,
        force: args.force,
      });
    return this.request(context, {
      kind: "open",
      branch: args.branch,
      commit,
      base: args.base ?? (await delivery.repository(project)).defaultBranch,
      title: args.title,
      body: args.body,
      taskId: args.task,
    });
  }

  /**
   * A change asked for with one of the general GitHub tools. Undefined when neither the limit nor
   * the campaign covers it, so the chat asks as it does everywhere else.
   */
  async write(context: DeliveryContext, write: GithubWrite): Promise<unknown | undefined> {
    const { record } = context;
    const { number } = write;
    if (write.action === "merge") {
      const pull = await this.hooks.delivery().pull(record.project, number);
      if (pull.head !== write.head)
        throw new Error("The pull request has a newer commit. Read it again before merging.");
      return this.merge(context, { number, method: write.method }, pull);
    }
    const own =
      !("target" in write && write.target === "issue") && !!this.store(record).pull(number);
    if (!own && record.limits.autonomy !== "report") return undefined;
    const request: DeliveryRequest =
      write.action === "comment"
        ? { kind: "comment", number, target: write.target, body: write.body }
        : write.action === "set-state"
          ? { kind: "state", number, target: write.target, state: write.state }
          : { kind: "rerun", number, commit: write.head };
    return this.request(context, request);
  }

  private async merge(
    context: DeliveryContext,
    { number, method }: { number: number; method: "merge" | "squash" | "rebase" },
    pull: GithubPullState,
  ): Promise<unknown> {
    if (pull.state === "closed") throw new Error("The pull request is closed.");
    const known = this.store(context.record).pull(number);
    const other = known
      ? undefined
      : await this.hooks
          .delivery()
          .find(context.record.project, pull.branch)
          .then((found) => found.find((entry) => entry.number === number))
          .catch(() => undefined);
    return this.request(context, {
      kind: "merge",
      number,
      commit: pull.head,
      method,
      title: known?.title ?? other?.title,
      ...(other
        ? { from: { repository: other.repository, branch: other.branch, base: other.base } }
        : {}),
    });
  }

  /** Starts an independent review. It runs on, and its result reaches whoever asked as mail. */
  async review(
    context: DeliveryContext,
    args: CampaignToolArgs<"code60_review">,
  ): Promise<unknown> {
    const delivery = this.hooks.delivery();
    const { record } = context;
    const { commit, uncommitted } = await delivery.tip(record.project, args.branch);
    if (uncommitted)
      throw new Error(
        `The worktree of ${args.branch} has uncommitted files, which a review would not see. Commit them first.`,
      );
    const base = args.base ?? (await delivery.repository(record.project)).defaultBranch;
    const { branch, title, brief } = args;
    const under = (action: DeliveryAction) =>
      action.request.kind === "review" &&
      action.request.branch === branch &&
      action.request.commit === commit &&
      this.running.has(action.id);
    if (this.store(record).open().some(under))
      return { status: "running", commit, note: "This commit is already being reviewed." };
    const action = await this.add(context, { kind: "review", branch, commit, base, title }, true);
    const conversation = this.hooks.conversationId(record);
    const instructions = this.hooks.reviewInstructions(record);
    const campaignRules = this.hooks.campaignRules(record);
    void (async () => {
      let text: string;
      try {
        const review = await delivery.review(
          record.project,
          { branch, commit, base, title, brief, instructions, campaignRules },
          conversation,
        );
        text = `${review.decision}\n${reviewText(review)}`;
        await this.settle(context, action, "done", reviewText(review), review.decision);
      } catch (error) {
        text = `The review could not be completed: ${diagnosticMessage(error)}`;
        await this.settle(context, action, "failed", diagnosticMessage(error));
      }
      this.hooks.notify(
        record,
        `review:${action.id}`,
        `Independent review of ${branch} at commit ${commit}: ${text}`,
        context.assistantId,
      );
    })().catch((error: unknown) => {
      process.emitWarning(`Could not record a review: ${diagnosticMessage(error)}`);
    });
    return {
      status: "started",
      commit,
      note: `The result arrives as an automatic message. Do not wait for it or ask again. The reviewer follows ${CHANGE_REVIEW_FILE} in the workspace.`,
    };
  }

  /** The person's answer to one waiting action, and the message their Work Owner gets. */
  async confirm(context: DeliveryContext, id: string, confirmed: boolean): Promise<string> {
    return this.exclusive(context.record.id, async () => {
      const waiting = await this.hooks.ports.write(context.epoch, async () => {
        this.hooks.current(context.record);
        const store = this.store(context.record);
        const action = store.action(id);
        const next = confirmed ? "started" : "declined";
        if (!action || !store.settle(id, "waiting", next, this.hooks.ports.now()))
          throw new Error(
            "This was already answered, or the Work Owner asked for something newer.",
          );
        if (confirmed) this.start(id);
        this.hooks.ports.changed();
        return action;
      });
      const title = actionTitle(waiting.request);
      const answered = (text: string) => {
        if (waiting.askedBy)
          this.hooks.tell(context.record, `confirm:${id}`, text, waiting.askedBy);
      };
      if (!confirmed) {
        answered(`The person declined "${title}", which you asked for. Nothing was sent.`);
        return renderCampaignConfirmation(id, title, false, "");
      }
      const { status, detail } = await this.send(context, { ...waiting, status: "started" });
      const result =
        status === "done" ? (detail ?? "Done.") : `Not done: ${detail ?? "It failed."}`;
      answered(`The person confirmed "${title}", which you asked for. ${result}`);
      return renderCampaignConfirmation(id, title, true, result);
    });
  }

  /** Reads the campaign's pull requests again and settles what was cut short. */
  refresh(context: DeliveryContext): Promise<ReadonlyMap<number, GithubPullState>> {
    return this.exclusive(context.record.id, async () => {
      const { record } = context;
      const { project } = record;
      const delivery = this.hooks.delivery();
      const store = this.store(record);
      await this.reconcileAll(context);
      const branches = new Set(this.hooks.branches(record));
      for (const { request, status } of store.recent(200))
        if ("branch" in request && status !== "waiting") branches.add(request.branch);
      const known = new Set(store.pulls().map(({ branch, number }) => `${branch}#${number}`));
      if (branches.size)
        for (const branch of new Set(await delivery.branches(project))) {
          if (!branches.has(branch)) continue;
          for (const found of await delivery.find(project, branch))
            if (!known.has(`${branch}#${found.number}`))
              await this.save(context, { ...found, outside: true });
        }
      const states = new Map<number, GithubPullState>();
      for (const pull of store.pulls()) {
        if (pull.state === "merged" || pull.state === "closed") continue;
        states.set(pull.number, await this.read(context, pull.number));
      }
      return states;
    });
  }

  /**
   * Reads the pull requests that are not finished, and saves an update on each where something
   * happened: a comment, a review, checks that failed or passed, a merge or a close (REQ-7.1). It
   * is for the assistant that opened the pull request, and otherwise for the Work Owner. What
   * they did themselves is not news.
   */
  watch(context: DeliveryContext): Promise<void> {
    return this.exclusive(context.record.id, async () => {
      const store = this.store(context.record);
      await this.reconcileAll(context);
      for (const { number, state } of store.pulls()) {
        const finished = state === "merged" || state === "closed";
        if (finished) {
          const told = this.toldOf(context, number);
          if (!told || told.state === state) continue;
        }
        try {
          await this.watchPull(context, number, finished);
        } catch {
          // Offline, signed out or refused: it is read again, and what happened is told then.
        }
      }
    });
  }

  private async watchPull(
    context: DeliveryContext,
    number: number,
    finished: boolean,
  ): Promise<void> {
    const { record } = context;
    const delivery = this.hooks.delivery();
    const store = this.store(record);
    if (!finished) await this.read(context, number);
    const remarks = await delivery.remarks(record.project, number).catch(() => undefined);
    const { ports } = this.hooks;
    await ports.write(context.epoch, async () => {
      this.hooks.current(record);
      const pull = store.pull(number);
      if (!pull) return;
      const before = store.told(pull);
      // What was written before Code60 kept this is not news, so it is noted first.
      if (!before && !remarks) return;
      const { events, told } = pullNews(before ?? {}, pull, remarks, store.comments(number));
      if (JSON.stringify(told) === JSON.stringify(before)) return;
      ports.storage().transaction(() => {
        store.tell(pull, told);
        if (before && events.length)
          this.hooks.wake(
            record,
            `Pull request ${number} on GitHub: ${JSON.stringify({
              title: pull.title,
              url: pullUrl(pull.repository, number),
              branch: pull.branch,
              events,
            })}`,
            store.opener(pull.branch),
          );
      });
    });
  }

  private toldOf(context: DeliveryContext, number: number): PullTold | undefined {
    const store = this.store(context.record);
    const pull = store.pull(number);
    return pull && store.told(pull);
  }

  /** An agent of the campaign did this and gets its result, so nobody is told of it again. */
  private knows(context: DeliveryContext, number: number, change: PullTold): Promise<void> {
    return this.hooks.ports.write(context.epoch, async () => {
      const store = this.store(context.record);
      const pull = store.pull(number);
      const told = pull && store.told(pull);
      if (told) store.tell(pull, { ...told, ...change });
    });
  }

  private async reconcileAll(context: DeliveryContext): Promise<void> {
    for (const action of this.store(context.record).open())
      if (!this.running.has(action.id)) await this.reconcile(context, action);
  }

  confirmations(record: CampaignRecord): CampaignConfirmation[] {
    const store = this.store(record);
    return store.waiting().map(({ id, request, createdAt }) => {
      const about = aboutOf(request);
      const pull = "number" in request ? store.pull(request.number) : undefined;
      return {
        id,
        kind: request.kind,
        title: actionTitle(request),
        ...(about ? { about } : {}),
        ...("branch" in request ? { branch: request.branch } : {}),
        ...("commit" in request ? { commit: request.commit } : {}),
        ...(pull ? { url: pullUrl(pull.repository, pull.number) } : {}),
        ...(request.kind === "merge" && request.from
          ? { url: pullUrl(request.from.repository, request.number) }
          : {}),
        askedAt: createdAt,
      };
    });
  }

  pulls(record: CampaignRecord): CampaignPull[] {
    const store = this.store(record);
    return store.pulls().map(({ createdAt: _created, checks, taskId, ...pull }) => ({
      ...pull,
      ...(checks ? { checks } : {}),
      ...(taskId ? { taskId } : {}),
      review: reviewed(store, pull),
    }));
  }

  /** Whether this process runs an independent review for the campaign now. */
  underReview(record: CampaignRecord): boolean {
    return this.store(record)
      .open()
      .some(({ id, request }) => request.kind === "review" && this.running.has(id));
  }

  /** Milliseconds this process has spent on reviews that still run. */
  reviewing(record: CampaignRecord, since: number, now: number): number {
    let time = 0;
    for (const action of this.store(record).open()) {
      const running = action.request.kind === "review" && this.running.get(action.id);
      if (running) time += now - Math.max(since, running);
    }
    return time;
  }

  /** Its latest actions with how each ended, newest first. */
  recent(record: CampaignRecord, limit: number) {
    return this.store(record)
      .recent(limit)
      .filter(({ status }) => status !== "waiting" && status !== "replaced")
      .map(({ request, status, detail, updatedAt }) => ({
        action: actionTitle(request),
        ...("commit" in request ? { commit: request.commit } : {}),
        status: status === "started" ? "running" : status,
        ...(detail ? { detail } : {}),
        at: updatedAt,
      }));
  }

  private async status(context: DeliveryContext, branch?: string): Promise<unknown> {
    const states = await this.refresh(context);
    const { record } = context;
    return {
      limit: this.hooks.current(record).limits.autonomy,
      pullRequests: this.pulls(record)
        .filter((pull) => !branch || pull.branch === branch)
        .map((pull) => {
          const state = states.get(pull.number);
          return {
            ...pull,
            url: pullUrl(pull.repository, pull.number),
            ...(state ? { mergeable: state.mergeable, requiredChecks: state.required } : {}),
          };
        }),
      waitingForPerson: this.confirmations(record).map(({ title }) => title),
      recent: this.recent(record, 20),
    };
  }

  /** Sends an action, or has the person asked when it goes past their limit (REQ-9.2). */
  private request(context: DeliveryContext, request: DeliveryRequest): Promise<unknown> {
    return this.exclusive(context.record.id, async () => {
      const action = await this.add(context, request);
      if (action.status === "waiting")
        return {
          status: "waiting",
          note: `Waiting for the person. Nothing was sent. Code60 shows them "${actionTitle(request)}" to confirm, and their answer arrives as ${context.assistantId ? "an automatic message" : "their next message"}.`,
        };
      const { status, detail, number } = await this.send(context, action);
      const pull = number === undefined ? undefined : this.store(context.record).pull(number);
      // The turn that asked was cut short, so its answer reaches nobody: say how it ended.
      if (context.caller?.aborted)
        this.hooks.notify(
          context.record,
          `delivery:${action.id}`,
          `"${actionTitle(request)}" was still running when the turn that asked for it ended. ${
            status === "done"
              ? `It is done${pull ? `: pull request ${pull.number}, ${pullUrl(pull.repository, pull.number)}` : ""}.`
              : `It was not done: ${detail ?? "it failed."}`
          }`,
          context.assistantId,
        );
      if (status !== "done") throw new Error(detail ?? "This could not be done.");
      return {
        status: "done",
        ...("commit" in request ? { commit: request.commit } : {}),
        ...(pull ? { pullRequest: pull.number, url: pullUrl(pull.repository, pull.number) } : {}),
        ...(detail ? { note: detail } : {}),
      };
    });
  }

  private allowed(record: CampaignRecord, request: DeliveryRequest): boolean {
    const { autonomy } = record.limits;
    if (request.kind === "review") return true;
    return reaches(autonomy, request.kind === "merge" ? "merge" : "pull_request");
  }

  /** Saves an action before anything is sent, against the limit as it is now. */
  private add(
    context: DeliveryContext,
    request: DeliveryRequest,
    unlimited = false,
  ): Promise<DeliveryAction> {
    const { ports } = this.hooks;
    return ports.write(context.epoch, async () => {
      const record = this.hooks.current(context.record);
      const store = this.store(record);
      const at = ports.now();
      const action: DeliveryAction = {
        id: randomUUID(),
        request,
        status: unlimited || this.allowed(record, request) ? "started" : "waiting",
        ...(context.assistantId ? { askedBy: context.assistantId } : {}),
        createdAt: at,
        updatedAt: at,
      };
      ports.storage().transaction(() => {
        store.replace(request, at);
        store.add(action);
      });
      if (action.status === "started") this.start(action.id);
      ports.changed();
      return action;
    });
  }

  private start(id: string): void {
    this.running.set(id, Date.parse(this.hooks.ports.now()));
  }

  private async send(
    context: DeliveryContext,
    action: DeliveryAction,
  ): Promise<{ status: "done" | "failed" | "unknown"; detail?: string; number?: number }> {
    try {
      const { detail, number } = await this.perform(context, action);
      await this.settle(context, action, "done", detail);
      return {
        status: "done",
        ...(detail ? { detail } : {}),
        ...(number === undefined ? {} : { number }),
      };
    } catch (error) {
      const status = uncertain(error) ? "unknown" : "failed";
      const detail = status === "unknown" ? UNKNOWN : diagnosticMessage(error);
      await this.settle(context, action, status, detail);
      return { status, detail };
    }
  }

  private async settle(
    context: DeliveryContext,
    action: DeliveryAction,
    status: "done" | "failed" | "unknown",
    detail?: string,
    decision?: DeliveryAction["decision"],
  ): Promise<void> {
    const { ports } = this.hooks;
    try {
      await ports.write(context.epoch, async () => {
        const store = this.store(context.record);
        store.settle(action.id, "started", status, ports.now(), detail, decision);
        ports.changed();
      });
    } finally {
      this.running.delete(action.id);
    }
  }

  private async perform(
    context: DeliveryContext,
    { id, request }: DeliveryAction,
  ): Promise<{ detail?: string; number?: number }> {
    const delivery = this.hooks.delivery();
    const { project } = context.record;
    const store = this.store(context.record);
    switch (request.kind) {
      case "push": {
        await delivery.push(project, request.branch, request.commit, request.force);
        const pull = store
          .pulls()
          .find(({ branch, state }) => branch === request.branch && state === "open");
        // The branch is pushed whatever comes of this read.
        if (pull) await this.read(context, pull.number).catch(() => undefined);
        return { detail: "Pushed.", ...(pull ? { number: pull.number } : {}) };
      }
      case "open": {
        const { branch, base, title, body, taskId } = request;
        await delivery.push(project, branch, request.commit);
        const openNow = async () =>
          (await delivery.find(project, branch)).find(({ state }) => state === "open");
        const existing = await openNow();
        if (existing) {
          const own =
            !!store.pull(existing.number) ||
            store.open().some((other) => other.id !== id && opens(other, branch));
          await this.save(context, { ...existing, taskId, outside: !own });
          return {
            number: existing.number,
            detail: `Pull request ${existing.number} was already open for this branch. Its commits are up to date.`,
          };
        }
        let opened: { repository: string; number: number } | undefined;
        try {
          opened = await delivery.open(project, { head: branch, base, title, body });
        } catch (error) {
          if (!uncertain(error)) throw error;
          opened = await openNow().catch(() => undefined);
          if (!opened) throw error;
        }
        const { repository, number } = opened;
        await this.save(context, {
          repository,
          number,
          title,
          branch,
          base,
          head: request.commit,
          state: "open",
          taskId,
          outside: false,
        });
        return { number, detail: `Opened pull request ${number}.` };
      }
      case "merge": {
        const { number, commit, method } = request;
        const now = await delivery.pull(project, number);
        if (now.state !== "merged") {
          if (now.state === "closed") throw new Error("The pull request is closed.");
          if (now.head !== commit)
            throw new Error("The pull request changed after this merge was asked for.");
          if (!now.inQueue)
            try {
              await delivery.merge(project, { number, head: commit, method });
            } catch (error) {
              if (!uncertain(error)) throw error;
              const after = await delivery.pull(project, number).catch(() => undefined);
              if (after?.state !== "merged" && !after?.inQueue) throw error;
            }
        }
        await this.adopt(context, request);
        if (!store.pull(number)) return { detail: "Merged." };
        const { state } = await this.read(context, number, true).catch(() => ({
          state: "open" as const,
        }));
        if (state === "merged") await this.knows(context, number, { state });
        const pull = store.pull(number);
        const unreviewed = pull && ["none", "earlier"].includes(reviewed(store, pull));
        return {
          number,
          detail: `${state === "merged" ? "Merged" : "GitHub accepted the merge"}${
            unreviewed ? " without an independent review of this commit" : ""
          }.`,
        };
      }
      case "edit": {
        const { number, title, body } = request;
        await delivery.edit(project, number, { title, body });
        const pull = store.pull(number);
        if (pull && title) await this.record(context, { ...pull, title });
        return { number, detail: "Edited." };
      }
      case "comment":
        await delivery.write(project, {
          action: "comment",
          target: request.target,
          number: request.number,
          body: request.body,
        });
        return { number: request.number, detail: "Commented." };
      case "state": {
        const { number, target, state } = request;
        await delivery.write(project, { action: "set-state", target, number, state });
        if (target === "pull" && store.pull(number)) {
          await this.read(context, number).catch(() => undefined);
          await this.knows(context, number, { state });
        }
        return { number, detail: state === "closed" ? "Closed." : "Reopened." };
      }
      case "rerun":
        await delivery.write(project, {
          action: "rerun-failed",
          number: request.number,
          head: request.commit,
        });
        // The same checks failing again is news.
        await this.knows(context, request.number, { failed: undefined });
        return { number: request.number, detail: "Failed checks started again." };
      case "review":
        throw new Error("A review is not sent to GitHub.");
    }
  }

  /** Learns from GitHub what became of an action nothing is known about. Sends nothing. */
  private async reconcile(context: DeliveryContext, action: DeliveryAction): Promise<void> {
    const { request } = action;
    const delivery = this.hooks.delivery();
    const { project } = context.record;
    const store = this.store(context.record);
    let status: "done" | "failed" | "unknown" = "failed";
    let detail = STOPPED;
    if (request.kind === "open") {
      const found = (await delivery.find(project, request.branch)).find(
        ({ number, state }) => state === "open" || !store.pull(number),
      );
      if (found) {
        await this.save(context, { ...found, taskId: request.taskId, outside: false });
        status = "done";
        detail = `Opened pull request ${found.number}.`;
      } else detail = "The pull request was not opened.";
    } else if (request.kind === "merge") {
      const pull = await delivery.pull(project, request.number);
      if (pull.state === "merged" || pull.inQueue) {
        await this.adopt(context, request);
        status = "done";
        detail = pull.state === "merged" ? "Merged." : "Waiting in the merge queue.";
      } else detail = "The pull request was not merged.";
    } else if (request.kind === "push") detail = `${STOPPED} Push the branch again.`;
    else if (request.kind === "review") detail = `${STOPPED} Ask for the review again.`;
    else {
      // GitHub does not say whether these happened, and doing them again could repeat them.
      status = "unknown";
      detail = UNKNOWN;
    }
    if (action.status === status) return;
    await this.hooks.ports.write(context.epoch, async () => {
      store.settle(action.id, action.status, status, this.hooks.ports.now(), detail);
      this.hooks.ports.changed();
    });
  }

  /** Puts a merged pull request on record that the campaign did not make. */
  private async adopt(
    context: DeliveryContext,
    { number, commit, title, from }: Extract<DeliveryRequest, { kind: "merge" }>,
  ): Promise<void> {
    if (!from || this.store(context.record).pull(number)) return;
    await this.save(context, {
      ...from,
      ...{ number, head: commit, title: title ?? `Pull request ${number}` },
      ...{ state: "open", outside: true },
    });
  }

  /** Reads one of the campaign's pull requests and saves where it stands. */
  private async read(
    context: DeliveryContext,
    number: number,
    merging = false,
  ): Promise<GithubPullState> {
    const state = await this.hooks.delivery().pull(context.record.project, number);
    const store = this.store(context.record);
    const saved = store.pull(number);
    if (!saved) return state;
    const { total, failed, pending } = state.checks;
    const own =
      merging ||
      store
        .recent(500)
        .some(
          ({ request, status }) =>
            request.kind === "merge" &&
            request.number === number &&
            (status === "done" || status === "started" || status === "unknown"),
        );
    await this.record(context, {
      ...saved,
      base: state.base,
      head: state.head,
      state: state.state === "open" && state.inQueue ? "queued" : state.state,
      checks: { state: state.checks.state, total, failed, pending },
      mergedOutside: state.state === "merged" && !own,
      ...(state.state === "merged" && state.mergedAt ? { mergedAt: state.mergedAt } : {}),
    });
    return state;
  }

  private async save(
    context: DeliveryContext,
    found: FoundPull & { taskId?: string | undefined; outside: boolean },
  ): Promise<void> {
    const at = this.hooks.ports.now();
    const { outside, ...pull } = found;
    await this.record(context, {
      ...pull,
      openedOutside: outside,
      mergedOutside: outside && found.state === "merged",
      createdAt: at,
      updatedAt: at,
    });
  }

  /** Saves a pull request, and links it to its task (REQ-5.5). Nothing changes when it is the same. */
  private record(context: DeliveryContext, pull: PullRecord): Promise<void> {
    const { ports } = this.hooks;
    return ports.write(context.epoch, async () => {
      const store = this.store(context.record);
      const before = store.pull(pull.number);
      if (before && JSON.stringify(before) === JSON.stringify(pull)) return;
      const taskId = this.hooks.link(context.record, pull) ?? pull.taskId;
      store.savePull({ ...pull, taskId, updatedAt: ports.now() });
      ports.changed();
    });
  }

  private store(record: CampaignRecord): DeliveryStore {
    return deliveryStore(this.hooks.ports.storage(), record.id);
  }

  private exclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(id) ?? Promise.resolve()).then(operation, operation);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(id, settled);
    void settled.then(() => {
      if (this.queues.get(id) === settled) this.queues.delete(id);
    });
    return result;
  }
}

const opens = ({ request }: DeliveryAction, branch: string) =>
  request.kind === "open" && request.branch === branch;

/** Whether the pull request's head commit had an independent review, and what it said. */
function reviewed(
  store: DeliveryStore,
  pull: Pick<PullRecord, "branch" | "head">,
): CampaignPull["review"] {
  const reviews = store.reviews(pull.branch).filter(({ decision }) => decision !== "blocked");
  const current = reviews.find(
    ({ request }) => request.kind === "review" && request.commit === pull.head,
  );
  if (current) return current.decision === "approve" ? "approved" : "changes";
  return reviews.length ? "earlier" : "none";
}
