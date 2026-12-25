import { lstat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { SavedChat } from "../bridge/index.js";
import type { RunRecord } from "../core/index.js";
import type { WorkerCleanup } from "./archive-workers.js";
import { savedArchived, setArchived } from "./chat-saved.js";
import { ChatStore } from "./chat-store.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { ProjectOwner, Projects } from "./host-project-state.js";
import { projectChatRoot } from "./project-search-reader.js";

/** An archived project chat, from a loaded project's sessions or from its saved files. */
export interface ArchivedChat {
  /** The project's folder. */
  project: string;
  directoryId: string;
  runId: string;
  name: string;
  /** Milliseconds since the epoch; absent for chats archived before times were kept. */
  archivedAt?: number;
  campaignId?: string;
}

export interface ArchiveChatPorts {
  /** The connected database's path. */
  database(): string | undefined;
  projects: Pick<Projects, "find" | "run">;
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  saveChat(session: ChatSession): Promise<void>;
  disposeChat(session: ChatSession): Promise<void>;
  stopWorkers(session: ChatSession): Promise<void>;
  /** The chat's schedules end with it. */
  endSchedules(directoryId: string): Promise<unknown>;
  /** Its mailbox (`chat:<runId>`) goes: waiting mail is passed on first, then its rows go. */
  forgetMail(address: `chat:${string}`): Promise<unknown>;
  /** The memories only this chat kept go; project-scoped and shared ones stay. */
  forgetMemory(directory: string): Promise<unknown>;
  workers: WorkerCleanup;
  folderExists(path: string): Promise<boolean>;
  /** A project that is not loaded had its saved chats changed on disk. */
  indexChanged(project: string): void;
  changed(): void;
}

/** A campaign's delete taking its own children: allowed only while the campaign is archived. */
export interface CampaignScope {
  id: string;
  /** Read at the moment a child is about to go; throws when the database changed. */
  archived(): boolean;
}

const directoryOf = (session: ChatSession): string | undefined =>
  session.saved?.directoryId ??
  (session.chatDirectory ? basename(session.chatDirectory) : undefined);

/** A campaign's chat is its Work Owner wherever Code60 lists it, whatever its own title. */
const nameOf = (title: string | undefined, campaign: unknown) =>
  campaign ? "Work Owner" : title || "Untitled chat";

const NOT_FOUND = "This chat is no longer in the archive.";

/** `cause`, saying what of the chat already went for good before it stopped the delete. */
function withRemoved(cause: unknown, removed: readonly string[]): unknown {
  if (!removed.length) return cause;
  const reason = cause instanceof Error ? cause.message : String(cause);
  const list =
    removed.length === 1
      ? removed[0]
      : `${removed.slice(0, -1).join(", ")} and ${removed[removed.length - 1]}`;
  return new Error(`${reason.replace(/\.?$/, ".")} Already removed from this chat: ${list}.`);
}

/** What a saved chat is once it is restored: open, with no archive time and no legacy origin. */
export function restoredSaved(saved: SavedChat): SavedChat {
  const { spec: _spec, workflow: _workflow, archivedAt: _at, ...rest } = saved;
  const images = rest.queue?.some((item) => item.images?.length);
  return { ...rest, archived: false, format: rest.format === 3 ? (images ? 2 : 1) : rest.format };
}

/** The worker ids a chat saved in its tasks or as retired. */
function listedBy(chat: {
  tasks: readonly { workers: readonly { runId: string }[] }[];
  retiredWorkers?: Iterable<string> | undefined;
}): Set<string> {
  return new Set([
    ...chat.tasks.flatMap((task) => task.workers.map((entry) => entry.runId)),
    ...(chat.retiredWorkers ?? []),
  ]);
}

/** The worker ids every other saved chat lists. */
function listedByOthers(chats: readonly SavedChat[], directoryId: string): Set<string> {
  return new Set(
    chats.filter((chat) => chat.directoryId !== directoryId).flatMap((chat) => [...listedBy(chat)]),
  );
}

/** The workers a chat dispatched: those its record names as their owner, and those it saved. */
export function chatWorkers(
  saved: Pick<SavedChat, "runId" | "tasks" | "retiredWorkers">,
  /** Ids other chats of the project also list: a record naming no owner is then not this one's. */
  others: ReadonlySet<string> = new Set(),
) {
  const listed = listedBy(saved);
  const owner = `chat:${saved.runId}`;
  return {
    runId: saved.runId,
    listed,
    // A record that names another owner is never this chat's, whatever the chat saved.
    owned: (record: RunRecord) =>
      record.ownerAddress === undefined
        ? listed.has(record.id) && !others.has(record.id)
        : record.ownerAddress === owner,
  };
}

/** Archived project chats of every known project: listing, restoring and deleting them. */
export class ArchiveChats {
  constructor(private readonly ports: ArchiveChatPorts) {}

  /** A loaded project whose chats are in memory: those are the ones to change. */
  private live(project: string): ProjectOwner | undefined {
    const owner = this.ports.projects.find(project);
    return owner && !owner.closed && owner.state.chatRegistryLoaded ? owner : undefined;
  }

  private store(project: string): ChatStore {
    const database = this.ports.database();
    if (!database) throw new Error("Connect to a database first.");
    // One store per chat root, shared with the project when it loads, so every restore, delete
    // and load of this root takes turns in the same queue.
    return ChatStore.at(projectChatRoot(database, project));
  }

  /** Whether the project has saved chats at all. */
  private exists(project: string): Promise<boolean> {
    return lstat(this.store(project).root).then(
      () => true,
      () => false,
    );
  }

  /** A not-loaded project's saved chats, read without changing anything. */
  private async saved(project: string): Promise<{ chats: SavedChat[]; errors: string[] }> {
    return (await this.exists(project))
      ? this.store(project).snapshot(true)
      : { chats: [], errors: [] };
  }

  async list(projects: readonly string[]): Promise<{ chats: ArchivedChat[]; problems: string[] }> {
    const chats: ArchivedChat[] = [];
    const problems: string[] = [];
    for (const project of projects) {
      const owner = this.live(project);
      if (owner) {
        for (const session of owner.state.conversations.sessions) {
          const directoryId = directoryOf(session);
          const runId = session.run?.id;
          if (!session.archived || !directoryId || !runId) continue;
          chats.push({
            project,
            directoryId,
            runId,
            name: nameOf(session.title, session.campaign),
            ...(session.archivedAt ? { archivedAt: session.archivedAt } : {}),
            ...(session.campaign ? { campaignId: session.campaign.id } : {}),
          });
        }
        continue;
      }
      try {
        const { chats: saved, errors } = await this.saved(project);
        if (errors.length)
          problems.push(`Some saved chats of ${basename(project)} could not be read.`);
        for (const chat of saved.filter(savedArchived))
          chats.push({
            project,
            directoryId: chat.directoryId,
            runId: chat.runId,
            name: nameOf(chat.title, chat.campaign),
            ...(chat.archivedAt ? { archivedAt: chat.archivedAt } : {}),
            ...(chat.campaign ? { campaignId: chat.campaign.id } : {}),
          });
      } catch {
        problems.push(`The saved chats of ${basename(project)} could not be read.`);
      }
    }
    return { chats, problems };
  }

  /**
   * Restores an archived chat and returns its run ID, the id the window opens it by. A chat that
   * is open already, as its campaign's restore may have left it, is only found.
   */
  async restore(project: string, directoryId: string): Promise<string> {
    const owner = this.live(project);
    if (owner)
      return this.ports.projects.run(owner, () =>
        this.ports.exclusive(async () => {
          const session = this.session(owner, directoryId);
          if (!session.run) throw new Error(NOT_FOUND);
          if (session.archived) {
            setArchived(session, false);
            await this.ports.saveChat(session);
            this.ports.changed();
          }
          return session.run.id;
        }),
      );
    // Held across the read and the write, so no other save of this store comes in between.
    const { runId, changed } = await this.store(project).exclusive(async (held) => {
      const saved = (await held.load()).chats.find((chat) => chat.directoryId === directoryId);
      if (!saved) throw new Error(NOT_FOUND);
      if (!savedArchived(saved)) return { runId: saved.runId, changed: false };
      await held.save(restoredSaved(saved));
      return { runId: saved.runId, changed: true };
    });
    if (changed) {
      this.ports.indexChanged(project);
      this.ports.changed();
    }
    return runId;
  }

  /**
   * Opens a restored campaign's Work Owner again: the one that is open, else the one archived
   * last. Returns its run ID; undefined when the campaign has no chat yet.
   */
  async reopenOwner(project: string, campaignId: string): Promise<string | undefined> {
    const latest = <T extends { archived: boolean; archivedAt?: number | undefined }>(
      chats: T[],
      selected: (chat: T) => number,
    ) =>
      chats.find((chat) => !chat.archived) ??
      [...chats].sort(
        (a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0) || selected(b) - selected(a),
      )[0];
    const owner = this.live(project);
    if (owner)
      return this.ports.projects.run(owner, () =>
        this.ports.exclusive(async () => {
          const sessions = owner.state.conversations.sessions.filter(
            (session) => session.campaign?.id === campaignId,
          );
          const session = latest(sessions, (entry) => entry.selectedAt);
          if (!session) return undefined;
          if (session.archived) {
            setArchived(session, false);
            await this.ports.saveChat(session);
            this.ports.changed();
          }
          return session.run?.id;
        }),
      );
    if (!(await this.exists(project))) return undefined;
    const found = await this.store(project).exclusive(async (held) => {
      const saved = (await held.load()).chats.filter((chat) => chat.campaign?.id === campaignId);
      const chat = latest(
        saved.map((entry) => ({ ...entry, archived: savedArchived(entry) })),
        (entry) => entry.selectedAt,
      );
      if (chat?.archived) await held.save(restoredSaved(chat));
      return chat && { runId: chat.runId, changed: chat.archived };
    });
    if (found?.changed) {
      this.ports.indexChanged(project);
      this.ports.changed();
    }
    return found?.runId;
  }

  /**
   * Whether a chat's saved record is gone, so it is deleted for good. Only a record known to be
   * missing is gone: one that cannot be checked, even with no database connected, is not.
   */
  async gone(project: string, directoryId: string): Promise<boolean> {
    try {
      return !(await this.store(project).holds(directoryId));
    } catch {
      return false;
    }
  }

  /** The archived chats of a campaign, to delete with it. */
  async ofCampaign(project: string, campaignId: string): Promise<string[]> {
    const owner = this.live(project);
    if (owner)
      return owner.state.conversations.sessions.flatMap((session) => {
        const id = directoryOf(session);
        return session.campaign?.id === campaignId && id ? [id] : [];
      });
    return (await this.saved(project)).chats
      .filter((chat) => chat.campaign?.id === campaignId)
      .map((chat) => chat.directoryId);
  }

  /**
   * Deletes a chat for good: its saved record and folder (transcript and run data), the
   * worktrees and local `code60/` branches of the workers it dispatched, and those workers' run
   * records. Live workers are stopped first. `campaign` lets a campaign's delete take its own
   * chats that are not archived, only while that campaign is still archived: it is asked at the
   * moment the chat goes. Returns what could not be removed.
   */
  async delete(project: string, directoryId: string, campaign?: CampaignScope): Promise<string[]> {
    const notRemoved: string[] = [];
    const deletable = (archived: boolean, chatCampaign: string | undefined) => {
      if (campaign && !campaign.archived())
        throw new Error("Its campaign was restored, so this chat stays.");
      if (!archived && (campaign === undefined || chatCampaign !== campaign.id))
        throw new Error("Archive this chat before deleting it.");
    };
    const store = this.store(project);
    /**
     * Everything but the chat's record and folder, then those; their removal is returned.
     * `stillDeletable` asks again, right before the first removal and right before the record
     * goes, whether the chat (or its campaign, for a campaign's delete) is still archived: a
     * restore outside the archive's own queue may have come in during the awaits. No order
     * closes that gap, so a delete stopped there says what of the chat already went.
     */
    const removeData = async (
      workers: ReturnType<typeof chatWorkers>,
      remove: (id: string) => Promise<string[]>,
      stillDeletable: () => void,
    ) => {
      stillDeletable();
      const removed: string[] = [];
      if (await this.ports.folderExists(project)) {
        // The cleanup reports each picked worker it could not remove once; the rest went.
        let picked = 0;
        const left = await this.ports.workers(project, (record) => {
          const owned = workers.owned(record);
          if (owned) picked++;
          return owned;
        });
        notRemoved.push(...left);
        const gone = picked - left.length;
        if (gone > 0)
          removed.push(`the worktrees of ${gone === 1 ? "1 worker" : `${gone} workers`}`);
      } else if (workers.listed.size)
        notRemoved.push(
          `The worktrees of its workers in ${basename(project)} were left: the project folder is missing.`,
        );
      const step = async (work: () => Promise<unknown>, what: string, failed: string) => {
        try {
          await work();
          removed.push(what);
        } catch {
          notRemoved.push(failed);
        }
      };
      await step(
        () => this.ports.endSchedules(directoryId),
        "its schedules",
        "The chat's schedules could not be ended.",
      );
      await step(
        () => this.ports.forgetMail(`chat:${workers.runId}`),
        "its mailbox",
        "The chat's mailbox could not be removed.",
      );
      await step(
        () => this.ports.forgetMemory(join(store.root, directoryId)),
        "its memories",
        "The memories only this chat kept could not be removed.",
      );
      // Usage records stay: they are aggregate accounting history of what was spent, not the
      // chat's own data, and totals for past days must not change when a chat is deleted.
      try {
        stillDeletable();
      } catch (cause) {
        throw withRemoved(cause, removed);
      }
      notRemoved.push(...(await remove(directoryId)));
    };
    const owner = this.live(project);
    if (!owner) {
      // Held across the read and the removal, so no save of this store comes in between.
      await store.exclusive(async (held) => {
        const { chats } = await held.load();
        const saved = chats.find((chat) => chat.directoryId === directoryId);
        if (!saved) throw new Error(NOT_FOUND);
        // The store is held, so only its campaign can change while this runs.
        const check = () => deletable(savedArchived(saved), saved.campaign?.id);
        check();
        await removeData(
          chatWorkers(saved, listedByOthers(chats, directoryId)),
          held.remove,
          check,
        );
      });
      this.ports.indexChanged(project);
      this.ports.changed();
      return notRemoved;
    }
    const inScope = <T>(operation: () => Promise<T>) =>
      this.ports.projects.run(owner, () => this.ports.exclusive(operation));
    const { session, workers, directory } = await inScope(async () => {
      const session = this.session(owner, directoryId);
      deletable(session.archived, session.campaign?.id);
      const runId = session.run?.id;
      if (!runId) throw new Error(NOT_FOUND);
      const others = owner.state.conversations.sessions.filter((entry) => entry !== session);
      const workers = chatWorkers(
        { runId, tasks: session.tasks, retiredWorkers: [...session.retiredWorkers] },
        new Set(others.flatMap((entry) => [...listedBy(entry)])),
      );
      await this.ports.stopWorkers(session).catch(() => {
        notRemoved.push("Some of the chat's workers could not be stopped.");
      });
      await this.ports.disposeChat(session).catch(() => {
        notRemoved.push("The chat's agent could not be stopped.");
      });
      // The disk removal and the holds() check below run outside the project's exclusive scope.
      // Only this null keeps the session from being saved again in that window: saveChat skips a
      // session without a folder. It is put back if the record stays.
      const directory = session.chatDirectory;
      session.chatDirectory = null;
      return { session, workers, directory };
    });
    try {
      // Outside the project's scope from here: the chat itself may be restored meanwhile too.
      await removeData(
        workers,
        (id) => store.remove(id),
        () => deletable(session.archived, session.campaign?.id),
      );
    } finally {
      // The session goes only once its record is gone; else it stays, as the disk still has it.
      const gone = !(await store.holds(directoryId).catch(() => true));
      await inScope(async () => {
        if (gone) owner.state.conversations.forget(session);
        else session.chatDirectory = directory;
        this.ports.changed();
      });
    }
    return notRemoved;
  }

  private session(owner: ProjectOwner, directoryId: string): ChatSession {
    const session = owner.state.conversations.sessions.find(
      (entry) => directoryOf(entry) === directoryId,
    );
    if (!session) throw new Error(NOT_FOUND);
    return session;
  }
}
