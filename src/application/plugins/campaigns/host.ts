import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type AllCampaignsRequest,
  type AnswerCampaign,
  type AnswerCampaignRule,
  type ArchiveCampaign,
  type BriefCampaign,
  CAMPAIGN_ASSISTANT_FOLDER,
  CAMPAIGN_ASSISTANT_SEEDS,
  CAMPAIGN_FILE,
  CAMPAIGN_LIMITS,
  CAMPAIGN_PROMPT_FILES,
  CAMPAIGN_PROMPT_FOLDER,
  CAMPAIGN_PROMPT_SEEDS,
  CAMPAIGN_SETUP_PENDING,
  CAMPAIGN_TEMPLATE_FOLDER,
  type CampaignChanges,
  type CampaignFile,
  type CampaignFileEntry,
  type CampaignFilesRequest,
  type CampaignHtmlPreviewRequest,
  type CampaignLimits,
  type CampaignOpenWithAppsRequest,
  type CampaignOpenWithRequest,
  type CampaignPull,
  type CampaignRuleTool,
  type CampaignSummary,
  type CampaignTask,
  type CampaignTaskOwner,
  type CampaignTaskOwnerRef,
  type CampaignTool,
  type CampaignToolArgs,
  CHANGE_REVIEW_FILE,
  type ConfirmCampaignAction,
  type CreateCampaign,
  campaignTaskFileSchema,
  DECISION_LIMITS,
  type DecisionEntry,
  type DecisionRef,
  decisionAnswerSummary,
  formatAddress,
  type GithubWrite,
  type HtmlPreview,
  isFinishedTask,
  type LimitCampaign,
  type OpenWithApps,
  type OpenWithOutcome,
  parseCampaignRuleToolArgs,
  parseCampaignToolArgs,
  parseTaskOwnerAddress,
  parseValue,
  type ReadCampaignFile,
  type RefreshCampaign,
  type RenameCampaign,
  renderCampaignAnswer,
  renderCampaignBrief,
  renderCampaignEvent,
  renderCampaignFile,
  renderCampaignRules,
  type SaveCampaignRule,
  type SaveCampaignTask,
  sameTaskOwner,
  taskOwnerLabel,
  type VisitCampaign,
  type WriteCampaignFile,
} from "../../../bridge/index.js";
import {
  capabilityDirectory,
  diagnosticMessage,
  listCapabilityFiles,
  moveCapabilityFile,
  readCapabilityText,
  writeCapabilityText,
} from "../../../platform/index.js";
import type { PluginHostPorts } from "../ports.js";
import { AWAY_MS, newsSince } from "./brief.js";
import { CampaignDeliveries, type CampaignDelivery } from "./delivery.js";
import {
  addNote,
  applyChanges,
  campaignFolder,
  campaignFolderName,
  createTask,
  listTasks,
  markSteps,
  present,
  promptFile,
  readTask,
  setOwner,
  TASK_FILE,
  taskPath,
  updateTask,
} from "./files.js";
import { readable } from "./readable.js";
import { campaignRules, lfText, type RuleMessage, ruleTextProblem } from "./rules.js";
import { type CampaignRecord, campaignStore } from "./store.js";
import { CampaignWakeups, versions } from "./wakeups.js";
import { CampaignWatch, watched } from "./watch.js";

/** The Work Owner's own campaign, as its session names it. */
export interface CampaignToolScope {
  project: string;
  epoch: number;
  campaignId: string;
  /** The assistant that calls; absent for the Work Owner. */
  assistantId?: string | undefined;
}

/** The campaigns' assistants, as the application holds them. */
export interface CampaignAssistants {
  /** Those that are not archived; `side` marks a side chat, whose name is its title. */
  list(campaignId: string): { id: string; name: string; side?: true }[];
  /** The conversations their turns are recorded under, and when the running ones began. */
  turns(campaignId: string): { conversationIds: string[]; running: number[] };
  /** Mail that waited for the daily limit is looked at again. */
  limitsChanged(campaignId: string): void;
  /** Stops them when their campaign is archived; they start again with it. */
  archived(campaignId: string): Promise<void>;
  /** Whether a subagent one of them started still runs. */
  runLive?(campaignId: string, runId: string): boolean;
  /** Gives a new campaign the assistants it starts with. One that already had any keeps its own. */
  start?(campaignId: string, assistants: readonly StartingAssistant[]): Promise<void>;
  /**
   * Sends one of them an automatic message at its next free turn. False when the campaign has no
   * such assistant any more, or it cannot be reached.
   */
  notify?(campaignId: string, assistantId: string, key: string, text: string): Promise<boolean>;
}

/** An assistant a new campaign starts with. */
export interface StartingAssistant {
  name: string;
  instructions: string;
}

/** The Work Owners' chats, as the open projects hold them. */
export interface CampaignChats {
  /** Stops them when their campaign is archived. */
  archived(projectId: string, id: string): Promise<void>;
  /** The conversations a campaign's turns are recorded under, and when its running ones began. */
  turns(project: string, id: string): { conversationIds: string[]; running: number[] };
  /** Mail that waited for the daily limit is looked at again. */
  limitsChanged(project: string): void;
  /** Sends the Work Owner an automatic message at its next free turn. */
  notify(project: string, id: string, key: string, text: string): void;
  /**
   * The same for an update that may come while the project is closed: it is opened. False when the
   * campaign has no chat to wake yet.
   */
  wake(projectId: string, project: string, id: string, key: string, text: string): Promise<boolean>;
  /**
   * Asks the Work Owner for a brief, at its next free turn and past the daily limit. False when
   * its chat is not open. One that is already asked for is kept.
   */
  brief(project: string, id: string, text: string): boolean;
  /** Whether a brief is asked for and not written yet. */
  briefing(project: string, id: string): CampaignSummary["briefing"];
  /** Whether a subagent a Work Owner started still runs. */
  runLive?(runId: string): boolean;
}

/** What one campaign waits on from the person, for the Inbox. */
export interface CampaignDecisions {
  campaignId: string;
  title: string;
  /** The Work Owner's chat, when it is open: where the cards are. */
  conversationId?: string;
  entries: DecisionEntry[];
}

/** A campaign another agent can message. */
export interface ActiveCampaign {
  id: string;
  /** The path of its project, and the id a request names it by. */
  project: string;
  projectId: string;
  title: string;
  /** Whether one of its agents is in a turn now. */
  working: boolean;
  /** Its pull requests, newest first, as Code60 last read them. */
  pulls: Pick<CampaignPull, "number" | "title" | "base" | "state" | "updatedAt">[];
  /** Its assistants and, marked `side`, its side chats. */
  assistants: { id: string; name: string; side?: true }[];
}

type OwnerArgs = Extract<
  CampaignToolArgs<"code60_tasks">,
  { action: "claim" | "release" | "assign" }
>;

const FINISHED_OWNER =
  "This task is done or cancelled, so nobody owns it. Change its status first if work goes on.";

/** The agent that calls, as Code60 knows it from the session: never from a tool's arguments. */
const callerOf = ({ assistantId }: CampaignToolScope): CampaignTaskOwnerRef =>
  assistantId === undefined ? { kind: "work_owner" } : { kind: "assistant", id: assistantId };

/** Whether `child` is strictly inside `parent`. */
function inside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));
  return path !== "" && !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

/** The start of the local day `at` is in, and of the next one. */
function dayOf(at: string): { start: number; end: number } {
  const start = new Date(at).setHours(0, 0, 0, 0);
  return { start, end: new Date(start).setHours(24, 0, 0, 0) };
}

/** Pull requests are read from GitHub this often (REQ-7.1). */
const PULLS_MS = 60_000;
const NO_CHANGES: CampaignChanges = { files: [], tasks: [], removed: [] };
const SEARCH_FILES = 2_000;
const SEARCH_RESULTS = 50;

/** What an answer's text says it is about, for the queue and the transcript. */
const decisionTitle = (message: string): string =>
  (decisionAnswerSummary(message)?.subject ?? "").slice(0, DECISION_LIMITS.title);

const warnUntold = (error: unknown) =>
  process.emitWarning(`Could not send a campaign update: ${diagnosticMessage(error)}`);

/**
 * The assistants a new campaign starts with: one for each Markdown file in the project's
 * `templates/assistants/`, named after the file, and the file's text as its instructions. A project
 * without that folder gets the built-in ones, unless it keeps Work Owner rules of its own: the
 * built-in rules are what tell a Work Owner to work with them.
 */
function startingAssistants(campaigns: string): StartingAssistant[] {
  const folder = `${CAMPAIGN_TEMPLATE_FOLDER}/${CAMPAIGN_ASSISTANT_FOLDER}`;
  let files: ReturnType<typeof listCapabilityFiles>;
  try {
    files = listCapabilityFiles(campaigns, folder);
  } catch {
    const rules = `${CAMPAIGN_TEMPLATE_FOLDER}/${CAMPAIGN_PROMPT_FILES.owner}`;
    if (promptFile(campaigns, rules)?.trim()) return [];
    return Object.entries(CAMPAIGN_ASSISTANT_SEEDS).map(([name, instructions]) => ({
      name,
      instructions,
    }));
  }
  return files
    .filter(({ path, directory }) => !directory && /(?:^|\/)[^./][^/]*\.md$/i.test(path))
    .map(({ path }) => ({
      name: path.slice(path.lastIndexOf("/") + 1, -3).trim(),
      instructions: promptFile(campaigns, path)?.trim() ?? "",
    }))
    .filter(({ name, instructions }) => name && instructions)
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Campaigns of every known project: records in the database, everything else in files. */
export class HostCampaigns {
  /** Answers given on a card and not yet sent on by the browser. */
  /** Answers given on cards and not sent yet, by their text, with the decision each answers. */
  private readonly answers = new Map<string, DecisionRef>();
  #chats: CampaignChats | undefined;
  #assistants: CampaignAssistants | undefined;
  private readonly watch = new CampaignWatch();
  #delivery: CampaignDelivery | undefined;
  private readonly deliveries: CampaignDeliveries;
  private readonly wakeups: CampaignWakeups;
  /** Campaigns whose trouble was reported, so that it is reported once until it is over. */
  private readonly unreachable = new Set<string>();
  private pullsReadAt = Number.NEGATIVE_INFINITY;
  /** The database epoch whose subagent owners were last looked at by `check`. */
  private sweptEpoch: number | undefined;

  constructor(private readonly ports: PluginHostPorts) {
    this.wakeups = new CampaignWakeups({
      ports,
      root: (record) => this.root(record),
      wake: async (projectId, record, key, text, assistant) =>
        (await this.tell(record, key, text, assistant)) ||
        ((await this.#chats?.wake(projectId, record.project, record.id, key, text)) ?? false),
    });
    this.deliveries = new CampaignDeliveries({
      ports,
      delivery: () => {
        if (!this.#delivery) throw new Error("This build of Code60 cannot reach GitHub.");
        return this.#delivery;
      },
      current: ({ project, id }) => {
        const record = this.record(project, id);
        if (record.archived) throw new Error("This campaign is archived.");
        return record;
      },
      branches: (record) =>
        this.tasks(record).flatMap(({ task }) =>
          (task.agents ?? []).map((agent) => `code60/${agent.id}`),
        ),
      link: (record, pull) => this.linkPull(record, pull),
      notify: (record, key, text, assistant) => {
        const event = this.event(record, text);
        const owner = () => this.#chats?.notify(record.project, record.id, key, event);
        if (assistant === undefined) owner();
        else
          void this.tell(record, key, event, assistant)
            .then((told) => told || owner())
            .catch(warnUntold);
      },
      tell: (record, key, text, assistant) =>
        void this.tell(record, key, this.event(record, text), assistant).catch(warnUntold),
      wake: (record, text, assistant) => this.wakeups.add(record, text, assistant),
      conversationId: ({ project, id }) => this.#chats?.turns(project, id).conversationIds[0],
      reviewInstructions: (record) => this.ownPrompt(record, CHANGE_REVIEW_FILE),
      campaignRules: (record) => this.rulesText(record.id),
    });
  }

  /** An update as its receiver reads it, by the campaign's own rules when it has any. */
  private event(record: CampaignRecord, text: string): string {
    return renderCampaignEvent(text, this.ownPrompt(record, CAMPAIGN_PROMPT_FILES.update));
  }

  /** Sends an update to the assistant it is for; false when there is none to take it. */
  private async tell(
    { id }: CampaignRecord,
    key: string,
    text: string,
    assistant: string | undefined,
  ): Promise<boolean> {
    if (assistant === undefined) return false;
    return (await this.#assistants?.notify?.(id, assistant, key, text)) ?? false;
  }

  /** The gateway provides Git, GitHub, the reviewer and the usage records once they exist. */
  attachDelivery(delivery: CampaignDelivery): void {
    this.#delivery = delivery;
  }

  /**
   * A new Work Owner replaced one whose first turn failed (its provider refused it, say), so the
   * person's request never got an answer. The new one is told, so the campaign is still set up.
   */
  resumeSetup(project: string, id: string): void {
    const record = this.store().get(id);
    if (!record || record.project !== project || record.archived) return;
    this.#chats?.notify(
      project,
      id,
      `setup:${randomUUID()}`,
      renderCampaignEvent(
        CAMPAIGN_SETUP_PENDING,
        this.ownPrompt(record, CAMPAIGN_PROMPT_FILES.update),
      ),
    );
  }

  attachChats(chats: CampaignChats): void {
    this.#chats = chats;
  }

  attachAssistants(assistants: CampaignAssistants): void {
    this.#assistants = assistants;
  }

  /** The assistants a Work Owner is told of, with the address of each. */
  assistants(id: string | undefined): { name: string; address: string }[] {
    const list = id === undefined ? undefined : this.#assistants?.list(id);
    return (list ?? [])
      .filter(({ side }) => !side)
      .map((assistant) => ({
        name: assistant.name,
        address: formatAddress({ type: "assistant", id: assistant.id }),
      }));
  }

  /** The open side chats a Work Owner is told of, with the address of each. */
  sideChats(id: string | undefined): { title: string; address: string }[] {
    const list = id === undefined ? undefined : this.#assistants?.list(id);
    return (list ?? [])
      .filter(({ side }) => side)
      .map((chat) => ({ title: chat.name, address: `side:${chat.id}` }));
  }

  /**
   * The campaign's own text for one of its agents' prompts, as its file is now; undefined
   * while the file, the folder or the database is missing, which leaves the built-in text in use.
   */
  ownPromptText(
    id: string | undefined,
    file: keyof typeof CAMPAIGN_PROMPT_FILES,
  ): string | undefined {
    if (id === undefined) return undefined;
    try {
      const record = this.store().get(id);
      return record && this.ownPrompt(record, CAMPAIGN_PROMPT_FILES[file]);
    } catch {
      return undefined;
    }
  }

  private ownPrompt(record: CampaignRecord, path: string): string | undefined {
    return promptFile(() => this.root(record), path);
  }

  /** What an assistant can see that changed since this schedule's last check-in (REQ-8.2). */
  async watched(
    scope: CampaignToolScope & { assistantId: string },
    scheduleId: string,
  ): Promise<string[]> {
    const record = this.scoped(scope);
    const heads = (await this.#delivery?.heads(record.project)) ?? new Map<string, string>();
    const own = new Set(
      this.tasks(record).flatMap(({ task }) => (task.agents ?? []).map(({ id }) => id)),
    );
    // Other campaigns' subagents work in the same project, on branches of their own.
    const branches = new Map(
      [...heads].filter(([name]) => {
        const agent = /(?:^|\/)code60\/(.+)$/.exec(name)?.[1];
        return agent === undefined || own.has(agent);
      }),
    );
    this.ports.assertDatabase(scope.epoch);
    return this.watch.look(
      scope.assistantId,
      scheduleId,
      watched(versions(this.root(record)), this.deliveries.pulls(record), branches),
    );
  }

  /**
   * What each open campaign waits on from the person: its questions, its confirmations and its
   * rule proposals, with when each was asked. It reads the stores only, so the Inbox can ask on
   * every change. A campaign whose records cannot be read is left out.
   */
  waitingDecisions(): CampaignDecisions[] {
    let records: CampaignRecord[];
    try {
      records = this.store().all();
    } catch {
      // No database is connected.
      return [];
    }
    return records.flatMap((record) => {
      if (record.archived) return [];
      try {
        const entries: DecisionEntry[] = [
          ...this.deliveries.confirmations(record).map((action) => ({
            id: action.id,
            kind: "delivery" as const,
            title: action.title,
            askedAt: action.askedAt,
            asker: "Work Owner",
          })),
          ...this.store()
            .waiting(record.id)
            .map((question) => ({
              id: question.id,
              kind: "question" as const,
              // The words of the question, never its file's path: an alert stores no paths.
              title: question.question,
              askedAt: question.askedAt,
              asker: "Work Owner",
            })),
          ...this.rules(record.id)
            .proposals()
            .filter(({ state }) => state === "pending")
            .map((proposal) => ({
              id: proposal.id,
              kind: "rule" as const,
              title: proposal.text ?? proposal.current ?? "Campaign rule",
              askedAt: proposal.createdAt,
              asker: proposal.agent,
            })),
        ];
        if (!entries.length) return [];
        const conversationId = this.#chats?.turns(record.project, record.id).conversationIds[0];
        return [
          {
            campaignId: record.id,
            title: record.title,
            ...(conversationId ? { conversationId } : {}),
            entries,
          },
        ];
      } catch {
        return [];
      }
    });
  }

  listAll(request: AllCampaignsRequest): CampaignSummary[] {
    this.ports.assertDatabase(request.databaseEpoch);
    const known = new Map(this.ports.knownProjects().map(({ id, path }) => [path, id]));
    return this.store()
      .all()
      .flatMap((record) => {
        const projectId = known.get(record.project);
        return projectId ? [this.summary(record, projectId)] : [];
      });
  }

  /**
   * Looks for what wakes a Work Owner: new inbox files at every look, and its pull requests about
   * once a minute. One campaign's trouble never keeps the others waiting.
   */
  async check(epoch: number): Promise<void> {
    this.ports.assertDatabase(epoch);
    const now = Date.parse(this.ports.now());
    const pulls = !!this.#delivery && now - this.pullsReadAt >= PULLS_MS;
    if (pulls) this.pullsReadAt = now;
    if (this.sweptEpoch !== epoch) {
      // The first look at a database runs after its chats, assistants and runs are back, so a
      // run that is not live now ended where its end could not be written: in a crash, say.
      // A refused write is tried again at the next look.
      try {
        await this.ports.write(epoch, async () =>
          this.endedWorkers("its run ended before Code60 started"),
        );
        this.sweptEpoch = epoch;
      } catch (error) {
        process.emitWarning(`Could not clear tasks' owners: ${diagnosticMessage(error)}`);
      }
    }
    const known = new Map(this.ports.knownProjects().map(({ id, path }) => [path, id]));
    for (const record of this.store().all()) {
      const projectId = known.get(record.project);
      if (record.archived || !projectId) continue;
      const steps = [
        () => this.wakeups.checkInbox(record, epoch),
        ...(pulls ? [() => this.deliveries.watch({ record, epoch })] : []),
        () => this.wakeups.send(projectId, record, epoch),
      ];
      let failed = false;
      for (const step of steps)
        try {
          this.ports.assertDatabase(epoch);
          await step();
        } catch (error) {
          this.ports.assertDatabase(epoch);
          // A missing folder is shown as the campaign's problem; the rest is tried again.
          if (!this.unreachable.has(record.id))
            process.emitWarning(`Could not check a campaign: ${diagnosticMessage(error)}`);
          this.unreachable.add(record.id);
          failed = true;
        }
      if (!failed) this.unreachable.delete(record.id);
    }
  }

  /** What others changed in the workspace, for the Work Owner's turn number `turn` (REQ-7.4). */
  changes(id: string | undefined, turn: number): CampaignChanges {
    if (id === undefined) return NO_CHANGES;
    try {
      const record = this.store().get(id);
      return record ? this.wakeups.changes(record, turn) : NO_CHANGES;
    } catch {
      // Without its folder or database there is nothing to compare, and its tools say why.
      return NO_CHANGES;
    }
  }

  /** The campaigns that are not archived, in the projects this database knows. */
  active(): ActiveCampaign[] {
    const known = new Map(this.ports.knownProjects().map(({ id, path }) => [path, id]));
    return this.store()
      .all()
      .flatMap((record) => {
        const { id, project, title, archived } = record;
        const projectId = known.get(project);
        if (archived || !projectId) return [];
        const working = this.turns(record).running.length > 0;
        const assistants = this.#assistants?.list(id) ?? [];
        const pulls = this.deliveries.pulls(record);
        return [{ id, project, projectId, title, working, pulls, assistants }];
      });
  }

  async create(request: CreateCampaign): Promise<CampaignSummary> {
    const summary = await this.insert(request);
    // After the write, and also when a create is repeated: the first may have stopped before this.
    if (!summary.archived)
      try {
        const root = this.root(this.record(this.ports.project(request), request.id));
        await this.#assistants?.start?.(request.id, startingAssistants(dirname(root)));
      } catch (error) {
        // The campaign works without them: its Work Owner then runs the work itself.
        process.emitWarning(
          `A new campaign's assistants could not be added: ${diagnosticMessage(error)}`,
        );
      }
    return summary;
  }

  private insert(request: CreateCampaign): Promise<CampaignSummary> {
    return this.write(request, (project, at) => {
      const store = this.store();
      const existing = store.get(request.id);
      if (existing) {
        if (existing.project !== project) throw new Error("This campaign is in another project.");
        return this.summary(existing, request.projectId);
      }
      const record: CampaignRecord = {
        id: request.id,
        project,
        title: request.title,
        folder: campaignFolderName(request.title, request.id),
        archived: false,
        limits: request.limits ?? store.defaults(),
        createdAt: at,
        updatedAt: at,
      };
      const storage = this.ports.storage();
      storage.transaction(() => {
        const root = campaignFolder(storage, record, true);
        for (const folder of ["inbox", "inbox/handled", "tasks", CAMPAIGN_PROMPT_FOLDER])
          capabilityDirectory(root, folder, true, storage.onRollback);
        // The project's own starting files, when it keeps any beside its campaign folders.
        const template = (path: string) =>
          promptFile(dirname(root), `${CAMPAIGN_TEMPLATE_FOLDER}/${path}`)?.trim();
        const seed = (path: string, text: string) =>
          writeCapabilityText(root, path, `${text.trimEnd()}\n`, null, storage.onRollback);
        seed(
          CAMPAIGN_FILE,
          renderCampaignFile(request.title, template(CAMPAIGN_FILE), request.request),
        );
        for (const [path, builtIn] of Object.entries(CAMPAIGN_PROMPT_SEEDS))
          seed(path, template(path) || builtIn);
        // Only a project that keeps its own contract starts a campaign with one.
        const contract = template(CAMPAIGN_PROMPT_FILES.contract);
        if (contract) seed(CAMPAIGN_PROMPT_FILES.contract, contract);
        store.insert(record);
        this.wakeups.record(record);
      });
      return this.summary(record, request.projectId);
    });
  }

  rename(request: RenameCampaign): Promise<CampaignSummary> {
    return this.write(request, (project, at) => {
      this.record(project, request.id);
      this.store().rename(request.id, request.title, at);
      return this.summary(this.record(project, request.id), request.projectId);
    });
  }

  async archive(request: ArchiveCampaign): Promise<CampaignSummary> {
    const summary = await this.write(request, (project, at) => {
      const record = this.record(project, request.id);
      // Its Work Owner and assistants stop, so none of them is responsible for a task any more.
      if (request.archived) this.clearOwners(record, () => true, "the campaign was archived");
      this.store().archive(request.id, request.archived, at);
      return this.summary(this.record(project, request.id), request.projectId);
    });
    // After the write: closing the chat takes the queue the write held.
    if (request.archived) {
      const stopped = await Promise.allSettled([
        this.#chats?.archived(request.projectId, request.id),
        this.#assistants?.archived(request.id),
      ]);
      for (const result of stopped) if (result.status === "rejected") throw result.reason;
    }
    return summary;
  }

  /** Every campaign of a known project, archived or not, for the Archive page. */
  records(): (Pick<CampaignRecord, "id" | "project" | "title" | "archived" | "archivedAt"> & {
    projectId: string;
  })[] {
    const known = new Map(this.ports.knownProjects().map(({ id, path }) => [path, id]));
    return this.store()
      .all()
      .flatMap(({ id, project, title, archived, archivedAt }) => {
        const projectId = known.get(project);
        return projectId
          ? [{ id, project, projectId, title, archived, ...(archivedAt ? { archivedAt } : {}) }]
          : [];
      });
  }

  /**
   * Deletes an archived campaign for good: its rows and its workspace folder (tasks, specs, notes,
   * inbox). Nothing on GitHub is touched. Returns what could not be removed.
   */
  remove(request: { projectId: string; databaseEpoch: number; id: string }): Promise<string[]> {
    return this.write(request, (project) => {
      const record = this.record(project, request.id);
      if (!record.archived) throw new Error("Archive this campaign before deleting it.");
      let folder: string | undefined;
      try {
        folder = this.root(record);
      } catch {
        // Its folder is gone already, or the database moved: there is no folder to remove.
      }
      const storage = this.ports.storage();
      storage.transaction(() => this.store().remove(record.id));
      this.unreachable.delete(record.id);
      if (!folder) return [];
      // Only the campaign's own folder, inside the Campaigns folder and never the project.
      const campaigns =
        storage.capabilityRoot && join(dirname(storage.capabilityRoot), "Campaigns");
      if (
        !campaigns ||
        !inside(campaigns, folder) ||
        inside(folder, project) ||
        inside(project, folder)
      )
        return [
          `The folder of ${record.title} was left in place: it is not where Code60 keeps campaigns.`,
        ];
      try {
        rmSync(folder, { recursive: true, force: true });
        return [];
      } catch {
        return [`The folder of ${record.title} could not be removed: ${folder}`];
      }
    });
  }

  /** The limits a new campaign starts with. */
  defaults(request: AllCampaignsRequest): CampaignLimits {
    this.ports.assertDatabase(request.databaseEpoch);
    return this.store().defaults();
  }

  /** Only the page reaches this: no agent tool changes a limit (REQ-9.4). */
  async setLimits(request: LimitCampaign): Promise<CampaignSummary> {
    const summary = await this.write(request, (project, at) => {
      this.record(project, request.id);
      const store = this.store();
      this.ports.storage().transaction(() => {
        store.setLimits(request.id, request.limits, at);
        if (request.asDefault) store.setDefaults(request.limits);
      });
      return this.summary(this.record(project, request.id), request.projectId);
    });
    this.#chats?.limitsChanged(this.ports.project(request));
    this.#assistants?.limitsChanged(request.id);
    return summary;
  }

  /** Reads the campaign's pull requests from GitHub again. */
  async refresh(request: RefreshCampaign): Promise<null> {
    const record = this.read(request);
    if (!record.archived) await this.deliveries.refresh({ record, epoch: request.databaseEpoch });
    return null;
  }

  /**
   * The person is in the campaign now. After hours away, when something changed meanwhile, its
   * Work Owner is asked for a brief (REQ-6.1); with nothing new no turn starts (REQ-6.4).
   */
  async visit(request: VisitCampaign): Promise<null> {
    const record = this.read(request);
    const at = this.ports.now();
    const { visitedAt, brief, archived } = record;
    if (visitedAt && !archived && Date.parse(at) - Date.parse(visitedAt) >= AWAY_MS) {
      // What the last brief told is not new, also when it was written after the person left.
      const since = brief && brief.at > visitedAt ? brief.at : visitedAt;
      const { changed, data } = await this.news(record, request.databaseEpoch, since);
      // Without an open chat nobody was asked, so the next visit still finds the person back.
      if (changed && !this.askBrief(record, { trigger: "opened", ...data })) return null;
    }
    await this.ports.write(request.databaseEpoch, async () => {
      this.store().visited(request.id, at);
    });
    return null;
  }

  /** Catch Me Up: a new brief on what changed since the last one (REQ-6.3). */
  async brief(request: BriefCampaign): Promise<null> {
    const record = this.read(request);
    if (record.archived) throw new Error("This campaign is archived.");
    const since = record.brief?.at ?? record.createdAt;
    const { data } = await this.news(record, request.databaseEpoch, since);
    if (!this.askBrief(record, { trigger: "catch-me-up", ...data }))
      throw new Error("The Work Owner's chat is not open. Open the campaign and try again.");
    return null;
  }

  /** The Work Owner wrote the brief it was asked for. */
  briefed(id: string, epoch: number, text: string): Promise<void> {
    return this.ports.write(epoch, async () => {
      this.store().saveBrief(id, text.slice(0, CAMPAIGN_LIMITS.brief), this.ports.now());
      this.ports.changed();
    });
  }

  private askBrief({ project, id }: CampaignRecord, data: unknown): boolean {
    const own = this.ownPromptText(id, "brief");
    const asked = this.#chats?.brief(project, id, renderCampaignBrief(data, own)) ?? false;
    if (asked) this.ports.changed();
    return asked;
  }

  private async news(record: CampaignRecord, epoch: number, since: string) {
    try {
      await this.deliveries.refresh({ record, epoch });
    } catch {
      // Offline or signed out: the brief goes by what was read last.
    }
    const now = this.ports.now();
    const files: CampaignFileEntry[] = [];
    try {
      for (const file of this.walk(this.root(record))) {
        if (files.length >= SEARCH_FILES) break;
        if (!file.path.startsWith("tasks/")) files.push(file);
      }
    } catch {
      // A missing workspace is shown as the campaign's problem.
    }
    return newsSince(
      {
        files,
        tasks: this.tasks(record),
        pulls: this.deliveries.pulls(record),
        actions: this.deliveries.recent(record, 200),
        questions: this.store().waiting(record.id),
        confirmations: this.deliveries.confirmations(record),
        agentMs: this.spent(record, Date.parse(since)),
      },
      since,
      now,
    );
  }

  async confirm(request: ConfirmCampaignAction): Promise<{ message: string }> {
    const record = this.read(request);
    const message = await this.deliveries.confirm(
      { record, epoch: request.databaseEpoch },
      request.actionId,
      request.confirmed,
    );
    this.answers.set(message, {
      id: request.actionId,
      kind: "delivery",
      title: decisionTitle(message),
      outcome: request.confirmed ? "approved" : "declined",
    });
    return { message };
  }

  files(request: CampaignFilesRequest): CampaignFileEntry[] {
    return this.entries(this.root(this.read(request)), request.path);
  }

  private opener() {
    const opener = this.ports.openWith;
    if (!opener) throw new Error("Open with is not available on this computer.");
    return opener;
  }

  /** The apps that can open every named item of the campaign's workspace. */
  openWithApps(request: CampaignOpenWithAppsRequest): Promise<OpenWithApps> {
    return this.opener().apps(this.root(this.read(request)), request.paths);
  }

  /** Opens items of the campaign's workspace in an app, or each in its default app. */
  openWithItems(request: CampaignOpenWithRequest): Promise<OpenWithOutcome> {
    const root = this.root(this.read(request));
    return this.opener().open(root, request.paths, request.choice, request.confirmed === true);
  }

  /** Serves an HTML file of the campaign's workspace, and the files beside it, as a page. */
  htmlPreview(request: CampaignHtmlPreviewRequest): Promise<HtmlPreview> {
    return this.opener().preview(this.root(this.read(request)), request.path);
  }

  readFile(request: ReadCampaignFile): CampaignFile {
    return this.file(this.root(this.read(request)), request.path);
  }

  writeFile(request: WriteCampaignFile): Promise<CampaignFile> {
    return this.write(request, (project, at) => {
      const record = this.record(project, request.id);
      const saved = this.saveFile(record, request.path, request.text, request.expected, at);
      // After the file is written: the person's own change is not news to them.
      this.store().visited(record.id, this.ports.now());
      return saved;
    });
  }

  saveTask(request: SaveCampaignTask): Promise<CampaignTask> {
    return this.write(request, (project, at) => {
      const record = this.record(project, request.id);
      const root = this.root(record);
      const { taskId, expected, changes } = request;
      const saved =
        taskId !== undefined && expected !== undefined
          ? updateTask(root, taskId, expected, applyChanges(changes))
          : createTask(root, { ...changes, title: changes.title ?? "" }, project);
      this.store().touch(record.id, at);
      this.store().visited(record.id, this.ports.now());
      return saved;
    });
  }

  answer(request: AnswerCampaign): Promise<{ message: string }> {
    return this.write(request, (project, at) => {
      const record = this.record(project, request.id);
      const store = this.store();
      const question = store.waiting(record.id).find((entry) => entry.id === request.questionId);
      // A file is approved or not; a question without one is answered in words.
      if (question && (request.answer === "reply") !== (question.path === undefined))
        throw new Error(
          question.path === undefined
            ? "Write your answer to this question on its card."
            : "Approve this file, ask for changes or disagree.",
        );
      if (question && request.answer === "reply" && !request.note?.trim())
        throw new Error("Enter an answer.");
      if (!question || !store.answer(record.id, question.id, request.answer, at))
        throw new Error("This question was already answered or withdrawn.");
      store.touch(record.id, at);
      const changed =
        !!question.path &&
        !!question.digest &&
        request.answer === "approve" &&
        this.digest(this.root(record), question.path) !== question.digest;
      const message = renderCampaignAnswer(request.answer, question, request.note ?? "", changed);
      this.answers.set(message, {
        id: question.id,
        kind: "question",
        title: (question.path ?? question.question).slice(0, DECISION_LIMITS.title),
        outcome:
          request.answer === "approve"
            ? "approved"
            : request.answer === "reply"
              ? "answered"
              : "declined",
      });
      return { message };
    });
  }

  /**
   * The decision a message to a Work Owner answers, when its text is an answer Code60 wrote from
   * a card a moment ago. The text is the proof: a page cannot claim a decision for other words.
   */
  answerRef(text: string): DecisionRef | undefined {
    const ref = this.answers.get(text);
    this.answers.delete(text);
    return ref;
  }

  /** That answer could not be sent or queued: Send Again must still send it as the answer. */
  answerUnsent(text: string, ref: DecisionRef): void {
    this.answers.set(text, ref);
  }

  /**
   * The person wrote to a Work Owner. That is a visit. It answers no question: each one is
   * answered on its own card, by its id, so a message about something else closes nothing.
   */
  messaged(id: string): void {
    this.store().visited(id, this.ports.now());
  }

  /**
   * The campaign's rules as they lead each turn of its agents, after the global rules (A-004);
   * undefined outside a campaign and while it has none. Read at each turn, so a change applies
   * from the next one (A-014). A pending proposal's text is never in it (INV-003).
   */
  rulesText(id: string | undefined): string | undefined {
    if (id === undefined) return undefined;
    let record: CampaignRecord | undefined;
    let texts: { number: number; text: string }[];
    try {
      record = this.store().get(id);
      // A rule stored before a check it now fails is left out and keeps its number, so the
      // others keep theirs; its campaign and its row on the Rules card show why.
      texts = record
        ? this.rules(id)
            .texts()
            .map((text, index) => ({ number: index + 1, text }))
            .filter(({ text }) => !ruleTextProblem(text))
        : [];
    } catch (error) {
      process.emitWarning(`Could not read a campaign's rules: ${diagnosticMessage(error)}`);
      return undefined;
    }
    return record && texts.length ? renderCampaignRules(texts) : undefined;
  }

  /**
   * The campaign of `project` one of whose tasks lists this run as its agent; undefined when
   * none does. A campaign that cannot be read is warned of, as rulesText does.
   */
  campaignOfAgent(project: string, runId: string): string | undefined {
    const warn = (error: unknown) =>
      process.emitWarning(`Could not read a campaign's rules: ${diagnosticMessage(error)}`);
    let records: CampaignRecord[];
    try {
      records = this.store()
        .all()
        .filter((record) => record.project === project);
    } catch (error) {
      warn(error);
      return undefined;
    }
    for (const record of records)
      try {
        const { tasks } = listTasks(this.root(record));
        if (tasks.some(({ task }) => task.agents?.some(({ id }) => id === runId))) return record.id;
      } catch (error) {
        warn(error);
      }
    return undefined;
  }

  /** The rule tools of a campaign's Work Owner and assistants (REQ-014, A-006). */
  async ruleTool(
    name: CampaignRuleTool,
    args: unknown,
    scope: CampaignToolScope,
  ): Promise<unknown> {
    const parsed = parseCampaignRuleToolArgs(name, args);
    const mine = (proposal: { chat: { kind: string; id?: string } }) =>
      scope.assistantId === undefined
        ? proposal.chat.kind === "owner"
        : proposal.chat.kind === "assistant" && proposal.chat.id === scope.assistantId;
    if (parsed.action === "list") {
      const record = this.scoped(scope);
      const rules = this.rules(record.id);
      return {
        campaign: record.title,
        rules: rules.rules().map(({ id, text }, index) => ({ id, number: index + 1, text })),
        // Only ids and actions: a proposal's text is not the campaign's rule (INV-003).
        waiting: rules
          .proposals()
          .filter(mine)
          .map(({ id, action, ruleId, state }) => ({
            proposal: id,
            action,
            ...(ruleId ? { rule: ruleId } : {}),
            state: state === "stale" ? "out of date" : "waiting",
          })),
      };
    }
    return this.toolWrite(scope, (record, at) => {
      const rules = this.rules(record.id);
      if (parsed.action === "withdraw") {
        rules.withdraw(parsed.proposal, scope.assistantId);
        return { status: "withdrawn", proposal: parsed.proposal };
      }
      const agent =
        scope.assistantId === undefined
          ? "Work Owner"
          : (this.#assistants?.list(record.id).find(({ id }) => id === scope.assistantId)?.name ??
            "Campaign assistant");
      const proposal = rules.propose(parsed, { agent, assistantId: scope.assistantId }, at);
      return {
        status: "waiting",
        proposal: proposal.id,
        note: "The person sees a card in this chat. Nothing changes until they approve it. Their answer arrives as an automatic message: do not repeat the proposal or ask about it again before then.",
      };
    });
  }

  /** The person's own add, edit or delete on the Rules card: applied with no card (A-001). */
  saveRule(request: SaveCampaignRule): Promise<CampaignSummary> {
    return this.write(request, (project, at) => {
      const record = this.record(project, request.id);
      const rules = this.rules(record.id);
      if (request.action !== "create") {
        const now = rules.rules().find(({ id }) => id === request.ruleId);
        if (now?.text !== lfText(request.expected))
          throw new Error("This rule changed since you opened it. Look at it again first.");
      }
      // The change and the messages it causes commit together, or neither does (A-008).
      this.ports.storage().transaction(() => {
        const { messages } = rules.save(
          request.action === "create"
            ? { action: "create", text: request.text }
            : request.action === "update"
              ? { action: "update", ruleId: request.ruleId, text: request.text }
              : { action: "delete", ruleId: request.ruleId },
          at,
        );
        this.sendRuleMessages(record, messages);
      });
      this.store().touch(record.id, at);
      return this.summary(this.record(project, record.id), request.projectId);
    });
  }

  /**
   * The person's answer to a rule card. The proposing agent is told the outcome, the rule's
   * final text and the note (A-008); agents whose proposals went out of date are told so (A-009).
   */
  answerRule(request: AnswerCampaignRule): Promise<CampaignSummary> {
    return this.write(request, (project, at) => {
      const record = this.record(project, request.id);
      // The answer, its change and the agents' messages commit together, or none does (A-008).
      this.ports.storage().transaction(() => {
        const messages = this.rules(record.id).answer(
          request.proposalId,
          {
            outcome: request.outcome,
            ...(request.text === undefined ? {} : { text: request.text }),
            ...(request.note === undefined ? {} : { note: request.note }),
          },
          at,
        );
        this.sendRuleMessages(record, messages);
      });
      this.store().touch(record.id, at);
      return this.summary(this.record(project, record.id), request.projectId);
    });
  }

  /** Each agent's message waits in the campaign's updates until it is delivered. */
  private sendRuleMessages(record: CampaignRecord, messages: readonly RuleMessage[]): void {
    for (const { text, assistantId } of messages) this.wakeups.add(record, text, assistantId);
  }

  private rules(id: string) {
    return campaignRules(this.ports.storage(), id);
  }

  /**
   * The rules part of a campaign's summary. Rules that cannot be read are a campaign problem the
   * person sees on its card, since its agents' turns then go without them.
   */
  private ruleSummary(id: string) {
    try {
      const rules = this.rules(id);
      const listed = rules.rules().map((rule) => {
        const problem = ruleTextProblem(rule.text);
        return problem ? { ...rule, problem } : rule;
      });
      const unsent = listed.flatMap((rule, index) =>
        "problem" in rule
          ? [
              `Campaign rule ${index + 1} is not sent to the campaign's agents: ${rule.problem} Edit or delete it on the Rules card.`,
            ]
          : [],
      );
      return {
        rules: listed,
        ruleHistory: rules.history(),
        ruleProposals: rules.proposals(),
        ...(unsent.length ? { problem: unsent.join(" ") } : {}),
      };
    } catch (error) {
      return {
        rules: [],
        ruleHistory: [],
        ruleProposals: [],
        problem: `The campaign rules could not be read, so its agents' turns go without them: ${diagnosticMessage(error)}`,
      };
    }
  }

  /** Whether a chat may be started or kept as this campaign's Work Owner. */
  owns(project: string, id: string): boolean {
    const record = this.store().get(id);
    return record?.project === project && !record.archived;
  }

  /** Adds a subagent to the task it was started for. The link is Code60's, not the agent's. */
  async linkAgent(
    scope: CampaignToolScope,
    taskId: string,
    agent: { id: string; label?: string | undefined },
  ): Promise<void> {
    await this.toolWrite(scope, (record) => {
      const root = this.root(record);
      const { digest } = readTask(root, taskId);
      this.wakeups.keep(record, taskPath(taskId), () =>
        updateTask(root, taskId, digest, (task) =>
          parseValue(campaignTaskFileSchema, {
            ...task,
            agents: [
              ...(task.agents ?? []).filter((entry) => entry.id !== agent.id),
              { id: agent.id, ...(agent.label ? { label: agent.label } : {}) },
            ],
          }),
        ),
      );
      if (scope.assistantId !== undefined) this.own(record, scope, taskPath(taskId));
    });
  }

  /**
   * When the campaign's next automatic turn may start: undefined for now, else the time its
   * daily limit starts again (REQ-9.3).
   */
  heldUntil(id: string | undefined): number | undefined {
    if (id === undefined) return undefined;
    let record: CampaignRecord | undefined;
    try {
      record = this.store().get(id);
    } catch {
      // Without its database the campaign has no limit to read, and its tools refuse anyway.
      return undefined;
    }
    const limit = record?.limits.dailyMinutes;
    if (!record || limit === null || limit === undefined) return undefined;
    return this.spent(record) >= limit * 60_000 ? dayOf(this.ports.now()).end : undefined;
  }

  /** Throws when the campaign may start no further agent turns today. */
  requireTime(scope: CampaignToolScope): void {
    if (this.heldUntil(this.scoped(scope).id) !== undefined)
      throw new Error(
        "This campaign has used its agent time for today. Code60 starts no further turns until tomorrow, unless the person raises the limit. Tell them if work is waiting.",
      );
  }

  /** A change asked for with a general GitHub tool; undefined when the chat should ask itself. */
  github(write: GithubWrite, scope: CampaignToolScope): Promise<unknown | undefined> {
    return this.deliveries.write(this.deliveryScope(scope), write);
  }

  /** Throws when a dispatch names a task this campaign does not have. */
  requireTask(scope: CampaignToolScope, taskId: string): void {
    this.ports.assertDatabase(scope.epoch);
    readTask(this.root(this.record(scope.project, scope.campaignId)), taskId);
  }

  async tool(
    name: CampaignTool,
    args: unknown,
    scope: CampaignToolScope,
    caller?: AbortSignal,
  ): Promise<unknown> {
    if (name === "code60_tasks") return this.taskTool(args, scope);
    if (name === "code60_workspace") return this.workspaceTool(args, scope);
    if (name === "code60_deliver") {
      const parsed = parseCampaignToolArgs("code60_deliver", args);
      if (parsed.action === "open" && parsed.task) this.requireTask(scope, parsed.task);
      return this.deliveries.deliver({ ...this.deliveryScope(scope), caller }, parsed);
    }
    if (name === "code60_review") {
      const parsed = parseCampaignToolArgs("code60_review", args);
      this.requireTime(scope);
      return this.deliveries.review(this.deliveryScope(scope), parsed);
    }
    const asked = parseCampaignToolArgs("code60_ask_person", args);
    if ("withdraw" in asked)
      return this.toolWrite(scope, (record) => {
        if (!this.store().withdrawQuestion(record.id, asked.withdraw))
          throw new Error("This question is not waiting: it was answered or withdrawn already.");
        return { withdrawn: asked.withdraw };
      });
    const { question, path } = asked;
    return this.toolWrite(scope, (record, at) => {
      const file = path === undefined ? undefined : this.file(this.root(record), path);
      const store = this.store();
      const id = randomUUID();
      this.ports.storage().transaction(() => {
        if (path !== undefined) store.withdraw(record.id, path);
        store.ask(record.id, {
          id,
          question,
          ...(file ? { path: file.path, digest: file.digest, text: file.text } : {}),
          askedAt: at,
        });
      });
      return {
        shown: true,
        questionId: id,
        note: "The person sees this card in the chat. Their answer arrives as a message that names this questionId.",
      };
    });
  }

  private async taskTool(value: unknown, scope: CampaignToolScope): Promise<unknown> {
    const args = parseCampaignToolArgs("code60_tasks", value);
    if (args.action === "list" || args.action === "read") {
      const root = this.root(this.scoped(scope));
      if (args.action === "read") return readTask(root, args.id);
      const all = listTasks(root);
      if (args.owner === undefined) return all;
      const wanted =
        args.owner === "none"
          ? undefined
          : args.owner === "me"
            ? callerOf(scope)
            : parseTaskOwnerAddress(args.owner);
      return {
        ...all,
        tasks: all.tasks.filter(({ task }) =>
          wanted ? sameTaskOwner(task.owner, wanted) : !task.owner,
        ),
      };
    }
    return this.toolWrite(scope, (record, at) => {
      const root = this.root(record);
      if (args.action === "claim" || args.action === "release" || args.action === "assign")
        return this.ownerTool(record, scope, args, at);
      if (args.action === "create") {
        const saved = createTask(root, args.task, record.project);
        this.own(record, scope, taskPath(saved.task.id));
        return saved;
      }
      // Neither note nor mark needs a read first: each changes one part of the task as it is now.
      const before = readTask(root, args.id);
      const change = () =>
        updateTask(
          root,
          args.id,
          args.action === "update" ? args.expected : before.digest,
          args.action === "update"
            ? applyChanges(args.changes)
            : args.action === "mark"
              ? markSteps(args.steps, args.done ?? true)
              : addNote(args.note),
        );
      const saved = this.ownChange(record, scope, args.id, change, args.action !== "update");
      const owner = before.task.owner;
      // Another agent's task is never locked: the change is saved, and the caller is told whose.
      return args.action !== "note" && owner && !sameTaskOwner(owner, callerOf(scope))
        ? {
            ...saved,
            warning: `${taskOwnerLabel(owner)} owns this task. Your change was saved; tell them when it affects their work.`,
          }
        : saved;
    });
  }

  /**
   * Saves a change the caller made to one task. The Work Owner's note and mark are kept as its
   * own, as their version is read just before; everything else is told the Work Owner.
   */
  private ownChange(
    record: CampaignRecord,
    scope: CampaignToolScope,
    id: string,
    change: () => CampaignTask,
    keep = true,
  ): CampaignTask {
    if (keep && scope.assistantId === undefined)
      return this.wakeups.keep(record, taskPath(id), change);
    const saved = change();
    this.own(record, scope, taskPath(id));
    return saved;
  }

  /** The caller's own name, as Code60 knows it. */
  private caller(record: CampaignRecord, scope: CampaignToolScope): CampaignTaskOwner {
    const ref = callerOf(scope);
    const name = this.#assistants?.list(record.id).find(({ id }) => id === ref.id)?.name;
    return { ...ref, ...(name ? { label: name.slice(0, 200) } : {}) };
  }

  /** The owner an address names, when this campaign has such an agent. */
  private ownerOf(record: CampaignRecord, address: string): CampaignTaskOwner {
    const ref = parseTaskOwnerAddress(address);
    if (ref.kind === "work_owner") return ref;
    if (ref.kind === "assistant") {
      const name = this.#assistants?.list(record.id).find(({ id }) => id === ref.id)?.name;
      if (name === undefined) throw new Error(`This campaign has no assistant ${ref.id}.`);
      return { ...ref, label: name.slice(0, 200) };
    }
    const runId = ref.id ?? "";
    const link = this.tasks(record)
      .flatMap(({ task }) => task.agents ?? [])
      .find(({ id }) => id === runId);
    if (!link)
      throw new Error(
        `No task of this campaign has subagent ${ref.id}. Assign a subagent started with campaignTask.`,
      );
    // A claim is cleared when its run ends, so a run that already ended could never let it go.
    // This check and the write run in one synchronous callback, and a run's view shows its final
    // status before the coordinator or Relay is given that status event (test/core-status-order).
    // So a run seen live here still has its end on the way, and that end clears this claim.
    if (!this.runLive(record.id, runId))
      throw new Error(
        `Subagent ${ref.id} is not running, so it cannot own a task. Resume it first, or assign the task to an agent that runs.`,
      );
    return { ...ref, ...(link.label ? { label: link.label } : {}) };
  }

  /** claim, release and assign (REQ-002 to REQ-005). Claiming never changes the status. */
  private ownerTool(record: CampaignRecord, scope: CampaignToolScope, args: OwnerArgs, at: string) {
    const root = this.root(record);
    const saved = readTask(root, args.id);
    const current = saved.task.owner;
    const caller = callerOf(scope);
    const save = (owner: CampaignTaskOwner | undefined, note?: string) =>
      this.ownChange(record, scope, args.id, () =>
        updateTask(root, args.id, saved.digest, setOwner(owner, note)),
      );
    const finished = isFinishedTask(saved.task.status);
    if (args.action === "claim") {
      if (current && !sameTaskOwner(current, caller))
        return {
          claimed: false,
          owner: current,
          note: `${taskOwnerLabel(current)} owns this task, so it was not claimed. Ask them, or the Work Owner, before you work on it.`,
        };
      if (current) return { claimed: true, ...saved };
      if (finished) throw new Error(FINISHED_OWNER);
      return { claimed: true, ...save({ ...this.caller(record, scope), since: at }) };
    }
    const work = scope.assistantId === undefined;
    if (args.action === "release") {
      if (!current) return { released: true, ...saved };
      if (sameTaskOwner(current, caller)) return { released: true, ...save(undefined) };
      if (!work)
        return {
          released: false,
          owner: current,
          note: `${taskOwnerLabel(current)} owns this task. Only its owner or the Work Owner can release it.`,
        };
      return {
        released: true,
        ...save(undefined, `The Work Owner released ${taskOwnerLabel(current)} from this task.`),
      };
    }
    if (!work)
      throw new Error(
        "Only the Work Owner can assign a task. Claim or release a task for yourself instead.",
      );
    const next = args.owner === "none" ? undefined : this.ownerOf(record, args.owner);
    if (next && finished) throw new Error(FINISHED_OWNER);
    if (sameTaskOwner(current, next) || (!current && !next)) return saved;
    const name = (owner: CampaignTaskOwner | undefined) =>
      owner ? taskOwnerLabel(owner) : "nobody";
    return save(
      next && { ...next, since: at },
      `The Work Owner changed this task's owner from ${name(current)} to ${name(next)}.`,
    );
  }

  /**
   * The agent that owned tasks ended or was removed: each of its claims is cleared at once, with
   * a note on the task (REQ-006). Returns how many were cleared.
   */
  async ownerEnded(
    campaignId: string,
    owner: CampaignTaskOwnerRef,
    reason: string,
    epoch: number,
  ): Promise<number> {
    let record: CampaignRecord | undefined;
    try {
      this.ports.assertDatabase(epoch);
      record = this.store().get(campaignId);
    } catch {
      // Without its database there are no tasks to clear now.
      return 0;
    }
    if (!record || !this.tasks(record).some(({ task }) => sameTaskOwner(task.owner, owner)))
      return 0;
    return this.ports.write(epoch, async () => {
      const now = this.store().get(campaignId);
      const count = now ? this.clearOwners(now, (task) => sameTaskOwner(task, owner), reason) : 0;
      if (count) this.ports.changed();
      return count;
    });
  }

  /**
   * Clears every subagent's claim whose run is not live, with a note (REQ-006). It is for where a
   * run's end may never be written: once Code60 stopped its runs and before it closes or replaces
   * the database, and at the first look at a database (`check`). The caller serializes it with
   * every other write. Returns how many were cleared.
   */
  endedWorkers(reason: string): number {
    let records: CampaignRecord[];
    try {
      records = this.store().all();
    } catch {
      // Without its database there are no tasks to clear.
      return 0;
    }
    let count = 0;
    for (const record of records)
      try {
        count += this.clearOwners(
          record,
          (owner) => owner.kind === "worker" && !this.runLive(record.id, owner.id ?? ""),
          reason,
        );
      } catch (error) {
        process.emitWarning(`Could not clear a task's owner: ${diagnosticMessage(error)}`);
      }
    if (count) this.ports.changed();
    return count;
  }

  /** Whether a subagent of the campaign's Work Owner or of one of its assistants still runs. */
  private runLive(campaignId: string, runId: string): boolean {
    return !!this.#chats?.runLive?.(runId) || !!this.#assistants?.runLive?.(campaignId, runId);
  }

  /** Clears the owners that match, each with a note saying why. One task's trouble skips it. */
  private clearOwners(
    record: CampaignRecord,
    match: (owner: CampaignTaskOwner) => boolean,
    reason: string,
  ): number {
    const owned = this.tasks(record).filter(({ task }) => task.owner && match(task.owner));
    if (!owned.length) return 0;
    const root = this.root(record);
    let count = 0;
    for (const { task, digest } of owned)
      try {
        const label = task.owner ? taskOwnerLabel(task.owner) : "Its owner";
        updateTask(
          root,
          task.id,
          digest,
          setOwner(undefined, `${label} no longer owns this task: ${reason}.`),
        );
        count++;
      } catch (error) {
        process.emitWarning(`Could not clear a task's owner: ${diagnosticMessage(error)}`);
      }
    return count;
  }

  private async workspaceTool(value: unknown, scope: CampaignToolScope): Promise<unknown> {
    const args = parseCampaignToolArgs("code60_workspace", value);
    if (args.action === "list")
      return { entries: this.entries(this.root(this.scoped(scope)), args.path ?? "") };
    if (args.action === "search") return this.search(this.root(this.scoped(scope)), args.query);
    if (args.action === "read") {
      const record = this.scoped(scope);
      const file = this.file(this.root(record), args.path);
      const approved = this.store().approved(record.id, args.path);
      return {
        ...file,
        ...(approved
          ? approved.digest === file.digest
            ? { approved: true }
            : { approved: false, approvedVersion: approved.text }
          : {}),
      };
    }
    return this.toolWrite(scope, (record, at) => {
      if (args.action === "name") {
        this.store().rename(record.id, args.title, at);
        return { title: args.title };
      }
      if (args.action === "handled") return this.wakeups.handled(record, args.paths);
      if (args.action === "write") {
        const saved = this.saveFile(record, args.path, args.text, args.expected, at);
        this.own(record, scope, args.path);
        return saved;
      }
      for (const path of [args.path, args.to]) this.assertNotTask(path);
      const root = this.root(record);
      const parent = args.to.split("/").slice(0, -1).join("/");
      if (parent) capabilityDirectory(root, parent, true);
      moveCapabilityFile(root, args.path, root, args.to, args.expected);
      this.own(record, scope, args.path, args.to);
      return { path: args.to };
    });
  }

  private search(root: string, query: string) {
    const needle = query.toLowerCase();
    const results: { path: string; excerpt?: string }[] = [];
    let read = 0;
    let more = false;
    for (const { path } of this.walk(root)) {
      if (results.length >= SEARCH_RESULTS || read >= SEARCH_FILES) {
        more = true;
        break;
      }
      read++;
      let excerpt: string | undefined;
      try {
        const text = readCapabilityText(root, path)?.text ?? "";
        const at = text.toLowerCase().indexOf(needle);
        if (at >= 0) excerpt = text.slice(Math.max(0, at - 80), at + needle.length + 120);
      } catch {
        // Large and binary files can still be found by name.
      }
      if (excerpt !== undefined) results.push({ path, excerpt });
      else if (path.toLowerCase().includes(needle)) results.push({ path });
    }
    return { results, more };
  }

  /** Every file in the workspace, folder by folder. */
  private *walk(root: string, folder = ""): Generator<CampaignFileEntry> {
    for (const entry of this.entries(root, folder))
      if (entry.directory) yield* this.walk(root, entry.path);
      else yield entry;
  }

  private saveFile(
    record: CampaignRecord,
    path: string,
    text: string,
    expected: string | null,
    at: string,
  ): CampaignFile {
    this.assertNotTask(path);
    readable(text);
    const root = this.root(record);
    const parent = path.split("/").slice(0, -1).join("/");
    if (parent) capabilityDirectory(root, parent, true);
    writeCapabilityText(root, path, text, expected);
    this.store().touch(record.id, at);
    return this.file(root, path);
  }

  private assertNotTask(path: string) {
    if (TASK_FILE.test(path)) throw new Error("Change a task as a task, not as a file.");
  }

  private entries(root: string, folder: string): CampaignFileEntry[] {
    return present("The folder was moved or deleted.", () => listCapabilityFiles(root, folder))
      .map(({ path, directory, modified }) => ({ path, directory, modified }))
      .sort((a, b) =>
        a.directory === b.directory ? (a.path < b.path ? -1 : 1) : a.directory ? -1 : 1,
      );
  }

  private file(root: string, path: string): CampaignFile {
    const missing = "The file was moved or deleted.";
    const file = present(missing, () => readCapabilityText(root, path));
    if (!file) throw new Error(missing);
    return { path, ...file };
  }

  private digest(root: string, path: string): string | undefined {
    try {
      return readCapabilityText(root, path)?.digest;
    } catch {
      return undefined;
    }
  }

  private summary(record: CampaignRecord, projectId: string): CampaignSummary {
    const { id, title, archived, limits, createdAt, updatedAt, brief } = record;
    const base = {
      ...{ id, projectId, title, archived, createdAt, updatedAt, limits },
      ...(brief ? { brief } : {}),
      briefing: archived ? null : (this.#chats?.briefing(record.project, id) ?? null),
      reviewing: this.deliveries.underReview(record),
      ...(limits.dailyMinutes === null
        ? {}
        : { minutesToday: Math.floor(this.spent(record) / 60_000) }),
      confirmations: this.deliveries.confirmations(record),
      pullRequests: this.deliveries.pulls(record),
      ...this.ruleSummary(id),
    };
    const questions = this.store()
      .waiting(id)
      .map(({ text: _text, ...question }) => question);
    try {
      return { ...base, ...listTasks(this.root(record)), questions };
    } catch (error) {
      const problem = [diagnosticMessage(error), base.problem].filter(Boolean).join(" ");
      return { ...base, tasks: [], unreadable: [], questions, problem };
    }
  }

  /** Milliseconds of agent turns since `start`, today's if absent: ended, running, and reviews. */
  private spent(record: CampaignRecord, since?: number): number {
    const at = this.ports.now();
    const now = Date.parse(at);
    const start = since ?? dayOf(at).start;
    const turns = this.turns(record);
    const running = turns.running.reduce((sum, from) => sum + now - Math.max(start, from), 0);
    return (
      (this.#delivery?.turnTime(turns.conversationIds, start) ?? 0) +
      running +
      this.deliveries.reviewing(record, start, now)
    );
  }

  /** The turns of everyone in it: the Work Owner, its assistants and their subagents (REQ-9.4). */
  private turns({ project, id }: CampaignRecord) {
    const all = [this.#chats?.turns(project, id), this.#assistants?.turns(id)];
    return {
      conversationIds: all.flatMap((turns) => turns?.conversationIds ?? []),
      running: all.flatMap((turns) => turns?.running ?? []),
    };
  }

  /**
   * An agent changed these files with its tools. The Work Owner is told of what an assistant
   * changed, as of any change that is not its own.
   */
  private own(record: CampaignRecord, scope: CampaignToolScope, ...paths: string[]): void {
    const { assistantId } = scope;
    if (assistantId === undefined) this.wakeups.own(record, ...paths);
    else
      for (const path of paths)
        this.watch.own(assistantId, path, this.wakeups.version(record, path));
  }

  private tasks(record: CampaignRecord): CampaignTask[] {
    try {
      return listTasks(this.root(record)).tasks;
    } catch {
      return [];
    }
  }

  private linkPull(
    record: CampaignRecord,
    pull: { repository: string; number: number; branch: string; taskId?: string | undefined },
  ): string | undefined {
    const tasks = this.tasks(record);
    const saved =
      tasks.find(({ task }) => task.id === pull.taskId) ??
      tasks.find(({ task }) => task.agents?.some(({ id }) => `code60/${id}` === pull.branch));
    if (!saved) return undefined;
    const { task, digest } = saved;
    const { repository, number } = pull;
    const links = task.pullRequests ?? [];
    if (!links.some((link) => link.repository === repository && link.number === number))
      this.wakeups.keep(record, taskPath(task.id), () =>
        updateTask(this.root(record), task.id, digest, (current) =>
          parseValue(campaignTaskFileSchema, {
            ...current,
            pullRequests: [...links, { repository, number }],
          }),
        ),
      );
    return task.id;
  }

  private store() {
    return campaignStore(this.ports.storage());
  }

  private root(record: CampaignRecord): string {
    return campaignFolder(this.ports.storage(), record);
  }

  private record(project: string, id: string): CampaignRecord {
    const record = this.store().get(id);
    if (record?.project !== project)
      throw new Error("This campaign is unavailable in this project.");
    return record;
  }

  private read(request: { projectId: string; databaseEpoch: number; id: string }) {
    this.ports.assertDatabase(request.databaseEpoch);
    return this.record(this.ports.project(request), request.id);
  }

  private scoped(scope: CampaignToolScope): CampaignRecord {
    this.ports.assertDatabase(scope.epoch);
    return this.record(scope.project, scope.campaignId);
  }

  private deliveryScope(scope: CampaignToolScope) {
    const record = this.scoped(scope);
    if (record.archived) throw new Error("This campaign is archived.");
    return { record, epoch: scope.epoch, assistantId: scope.assistantId };
  }

  private write<T>(
    request: { projectId: string; databaseEpoch: number },
    operation: (project: string, at: string) => T,
  ): Promise<T> {
    return this.ports.write(request.databaseEpoch, async () => {
      const result = operation(this.ports.project(request), this.ports.now());
      this.ports.changed();
      return result;
    });
  }

  private toolWrite<T>(
    scope: CampaignToolScope,
    operation: (record: CampaignRecord, at: string) => T,
  ): Promise<T> {
    return this.ports.write(scope.epoch, async () => {
      const record = this.scoped(scope);
      if (record.archived) throw new Error("This campaign is archived.");
      const at = this.ports.now();
      const result = operation(record, at);
      this.store().touch(record.id, at);
      this.ports.changed();
      return result;
    });
  }
}
