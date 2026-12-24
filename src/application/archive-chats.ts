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

const directoryOf = (session: ChatSession): string | undefined =>
  session.saved?.directoryId ??
  (session.chatDirectory ? basename(session.chatDirectory) : undefined);

/** A campaign's chat is its Work Owner wherever Code60 lists it, whatever its own title. */
const nameOf = (title: string | undefined, campaign: unknown) =>
  campaign ? "Work Owner" : title || "Untitled chat";

const NOT_FOUND = "This chat is no longer in the archive.";

/** What a saved chat is once it is restored: open, with no archive time and no legacy origin. */
export function restoredSaved(saved: SavedChat): SavedChat {
  const { spec: _spec, workflow: _workflow, archivedAt: _at, ...rest } = saved;
  const images = rest.queue?.some((item) => item.images?.length);
  return { ...rest, archived: false, format: rest.format === 3 ? (images ? 2 : 1) : rest.format };
}

/** The workers a chat dispatched: those its record names as their owner, and those it saved. */
export function chatWorkers(saved: Pick<SavedChat, "runId" | "tasks" | "retiredWorkers">) {
  const listed = new Set([
    ...saved.tasks.flatMap((task) => task.workers.map((entry) => entry.runId)),
    ...(saved.retiredWorkers ?? []),
  ]);
  const owner = `chat:${saved.runId}`;
  return {
    runId: saved.runId,
    listed,
    // A record that names another owner is never this chat's, whatever the chat saved.
    owned: (record: RunRecord) =>
      record.ownerAddress === undefined ? listed.has(record.id) : record.ownerAddress === owner,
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
    const root = projectChatRoot(database, project);
    const loaded = this.ports.projects.find(project)?.state.chatStore;
    // A loaded project's store serializes its own writes, so changes go through it.
    return loaded?.root === root ? loaded : new ChatStore(root);
  }

  /** A not-loaded project's saved chats, read without changing anything. */
  private async saved(project: string): Promise<{ chats: SavedChat[]; errors: string[] }> {
    const store = this.store(project);
    const exists = await lstat(store.root).then(
      () => true,
      () => false,
    );
    return exists ? store.snapshot(true) : { chats: [], errors: [] };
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
    const store = this.store(project);
    const saved = (await store.snapshot(true)).chats.find(
      (chat) => chat.directoryId === directoryId,
    );
    if (!saved) throw new Error(NOT_FOUND);
    if (!savedArchived(saved)) return saved.runId;
    await store.save(restoredSaved(saved));
    this.ports.indexChanged(project);
    this.ports.changed();
    return saved.runId;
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
    const store = this.store(project);
    const saved = (await this.saved(project)).chats.filter(
      (chat) => chat.campaign?.id === campaignId,
    );
    const chat = latest(
      saved.map((entry) => ({ ...entry, archived: savedArchived(entry) })),
      (entry) => entry.selectedAt,
    );
    if (!chat) return undefined;
    if (chat.archived) {
      await store.save(restoredSaved(chat));
      this.ports.indexChanged(project);
      this.ports.changed();
    }
    return chat.runId;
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
   * chats that are not archived. Returns what could not be removed.
   */
  async delete(project: string, directoryId: string, campaign?: string): Promise<string[]> {
    const notRemoved: string[] = [];
    const deletable = (archived: boolean, chatCampaign: string | undefined) => {
      if (!archived && (campaign === undefined || chatCampaign !== campaign))
        throw new Error("Archive this chat before deleting it.");
    };
    let workers: ReturnType<typeof chatWorkers>;
    const owner = this.live(project);
    if (owner) {
      workers = await this.ports.projects.run(owner, () =>
        this.ports.exclusive(async () => {
          const session = this.session(owner, directoryId);
          deletable(session.archived, session.campaign?.id);
          const runId = session.run?.id;
          if (!runId) throw new Error(NOT_FOUND);
          const found = chatWorkers({
            runId,
            tasks: session.tasks,
            retiredWorkers: [...session.retiredWorkers],
          });
          await this.ports.stopWorkers(session).catch(() => {
            notRemoved.push("Some of the chat's workers could not be stopped.");
          });
          await this.ports.disposeChat(session).catch(() => {
            notRemoved.push("The chat's agent could not be stopped.");
          });
          owner.state.conversations.forget(session);
          // Nothing saves it again once it has no folder.
          session.chatDirectory = null;
          this.ports.changed();
          return found;
        }),
      );
    } else {
      const saved = (await this.saved(project)).chats.find(
        (chat) => chat.directoryId === directoryId,
      );
      if (!saved) throw new Error(NOT_FOUND);
      deletable(savedArchived(saved), saved.campaign?.id);
      workers = chatWorkers(saved);
    }
    if (await this.ports.folderExists(project))
      notRemoved.push(...(await this.ports.workers(project, workers.owned)));
    else if (workers.listed.size)
      notRemoved.push(
        `The worktrees of its workers in ${basename(project)} were left: the project folder is missing.`,
      );
    await this.ports.endSchedules(directoryId);
    const store = this.store(project);
    await this.ports.forgetMail(`chat:${workers.runId}`).catch(() => {
      notRemoved.push("The chat's mailbox could not be removed.");
    });
    await this.ports.forgetMemory(join(store.root, directoryId)).catch(() => {
      notRemoved.push("The memories only this chat kept could not be removed.");
    });
    // Usage records stay: they are aggregate accounting history of what was spent, not the
    // chat's own data, and totals for past days must not change when a chat is deleted.
    notRemoved.push(...(await store.remove(directoryId)));
    if (!owner) this.ports.indexChanged(project);
    this.ports.changed();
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
