import {
  type ArchiveDeleted,
  type ArchiveDeleteRequest,
  type ArchivedItem,
  type ArchiveKind,
  type ArchiveList,
  type ArchiveOpenTarget,
  type ArchiveRestored,
  type ArchiveRestoreRequest,
  archiveDeleteText,
  type CustomAgentSummary,
  isAgentArchiveKind,
  parseArchiveDelete,
  parseArchiveRestore,
} from "../bridge/index.js";
import type { ArchiveChats, CampaignScope } from "./archive-chats.js";
import type { WorkerCleanup } from "./archive-workers.js";
import type { HostCampaigns } from "./plugins/index.js";

/** One archived item as its kind's source lists it. `project` is the project's folder. */
export interface ArchiveEntry {
  kind: ArchiveKind;
  id: string;
  name: string;
  project: string | null;
  archivedAt: string | null;
  campaignId?: string;
}

/** What the Archive page can do with one kind of item. Each kind Code60 can archive has one. */
export interface ArchiveSource {
  readonly kind: ArchiveKind;
  list(): Promise<{ entries: ArchiveEntry[]; problems: string[] }>;
  restore(entry: ArchiveEntry, epoch: number | undefined): Promise<ArchiveOpenTarget>;
  /** Archives it again, as when a restore that needed it as well failed. Campaigns only. */
  rearchive?(entry: ArchiveEntry, epoch: number | undefined): Promise<void>;
  /** Removes it for good; returns what could not be removed. */
  delete(entry: ArchiveEntry, epoch: number | undefined): Promise<string[]>;
}

export interface HostArchivePorts {
  knownProjects(): readonly { id: string; path: string }[];
  /** Every campaign, archived or not, to name the campaign an item belongs to. */
  campaigns(): readonly { id: string; title: string; archived: boolean }[];
  folderExists(path: string): Promise<boolean>;
  /**
   * The backend's own confirmation of a delete, through the confirmation port: the page cannot
   * delete without the person agreeing in the dialog it shows.
   */
  confirmDelete(detail: string): Promise<boolean>;
  /** Throws unless `epoch` is the connected database's: chats and campaigns live in it. */
  assertDatabase(epoch: number | undefined): void;
}

/** Runs operations of one key one at a time, in the order they came. */
class KeyedQueue {
  private readonly tails = new Map<string, Promise<unknown>>();
  run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(key) ?? Promise.resolve()).then(operation);
    const tail = result.catch(() => {});
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }
}

/** Newest archived first; items archived before times were kept come last, by name. */
export function sortArchived<T extends Pick<ArchivedItem, "archivedAt" | "name">>(items: T[]): T[] {
  const time = (item: T) => (item.archivedAt === null ? Number.NaN : Date.parse(item.archivedAt));
  return [...items].sort((a, b) => {
    const [x, y] = [time(a), time(b)];
    if (Number.isNaN(x) !== Number.isNaN(y)) return Number.isNaN(x) ? 1 : -1;
    return (Number.isNaN(x) ? 0 : y - x) || a.name.localeCompare(b.name);
  });
}

const missing = (name: string) =>
  `The project folder of ${name} is missing, so it stays archived. Put the folder back to restore it.`;

/**
 * Settings, Archive: every archived item of every kind and project in one list, restored or
 * deleted through the source of its kind (REQ-001, REQ-002, REQ-003).
 */
export class HostArchive {
  private readonly sources: ReadonlyMap<ArchiveKind, ArchiveSource>;
  /** Restores and deletes of one campaign and its items, or of one other item, never interleave. */
  private readonly queue = new KeyedQueue();

  constructor(
    private readonly ports: HostArchivePorts,
    sources: readonly ArchiveSource[],
  ) {
    this.sources = new Map(sources.map((source) => [source.kind, source]));
  }

  private async collect(): Promise<{
    items: (ArchivedItem & { entry: ArchiveEntry })[];
    problems: string[];
  }> {
    const known = new Map(this.ports.knownProjects().map(({ id, path }) => [path, id]));
    let campaigns: ReturnType<HostArchivePorts["campaigns"]> = [];
    try {
      campaigns = this.ports.campaigns();
    } catch {
      // Without a database there are no campaigns to name.
    }
    const listed = await Promise.all(
      [...this.sources.values()].map((source) =>
        source.list().catch(() => ({
          entries: [],
          problems: [`Archived ${source.kind}s could not be read.`],
        })),
      ),
    );
    const folders = new Map<string, Promise<boolean>>();
    const exists = (path: string) => {
      let found = folders.get(path);
      if (!found) {
        found = this.ports.folderExists(path).catch(() => false);
        folders.set(path, found);
      }
      return found;
    };
    const items = await Promise.all(
      listed
        .flatMap(({ entries }) => entries)
        .flatMap((entry) => {
          // An item of a project the database no longer knows is not listed.
          const projectId = entry.project === null ? null : known.get(entry.project);
          if (projectId === undefined) return [];
          return [{ entry, projectId }];
        })
        .map(async ({ entry, projectId }) => {
          const campaign = entry.campaignId
            ? campaigns.find(({ id }) => id === entry.campaignId)
            : undefined;
          const item: ArchivedItem & { entry: ArchiveEntry } = {
            kind: entry.kind,
            id: entry.id,
            name: entry.name,
            project:
              entry.project === null || projectId === null
                ? null
                : { id: projectId, path: entry.project },
            archivedAt: entry.archivedAt,
            ...(campaign
              ? { campaign: { id: campaign.id, name: campaign.title, archived: campaign.archived } }
              : {}),
            folderMissing: entry.project !== null && !(await exists(entry.project)),
            entry,
          };
          return item;
        }),
    );
    return { items: sortArchived(items), problems: listed.flatMap(({ problems }) => problems) };
  }

  async list(): Promise<ArchiveList> {
    const { items, problems } = await this.collect();
    return { items: items.map(({ entry: _, ...item }) => item), problems };
  }

  private async find(request: { kind: ArchiveKind; id: string; projectId: string | null }) {
    const { items } = await this.collect();
    const item = items.find(
      (entry) =>
        entry.kind === request.kind &&
        entry.id === request.id &&
        (entry.project?.id ?? null) === request.projectId,
    );
    if (!item) throw new Error("This item is no longer in the archive.");
    return { item, items };
  }

  /**
   * Checks the request's database epoch before anything changes. Chats and campaigns always live
   * in the database; an assistant or a side chat needs it only when its campaign is restored
   * with it.
   */
  private checkEpoch(kind: ArchiveKind, epoch: number | undefined, campaign = false) {
    if (!isAgentArchiveKind(kind) || campaign) this.ports.assertDatabase(epoch);
  }

  /** Finds the item, then runs `operation` in turn with anything else of its campaign. */
  private async locked<T>(
    request: { kind: ArchiveKind; id: string; projectId: string | null },
    operation: () => Promise<T>,
  ): Promise<T> {
    // This find only picks the queue key; `operation` reads the item again inside its turn, as
    // it may have changed while earlier ones of the same key ran.
    const { item } = await this.find(request);
    const campaign = item.kind === "campaign" ? item.id : item.campaign?.id;
    const key = campaign ? `campaign:${campaign}` : `${item.kind}:${item.id}`;
    return this.queue.run(key, operation);
  }

  private source(kind: ArchiveKind): ArchiveSource {
    const source = this.sources.get(kind);
    if (!source) throw new Error("This kind of item cannot be archived.");
    return source;
  }

  /**
   * Restores an item (REQ-006). One whose project folder is missing stays archived (REQ-020). One
   * of an archived campaign is restored only when the person agreed to restore both, and then the
   * campaign goes first (REQ-017 to REQ-019).
   */
  async restore(value: ArchiveRestoreRequest): Promise<ArchiveRestored> {
    const request = parseArchiveRestore(value);
    this.checkEpoch(request.kind, request.databaseEpoch);
    return this.locked(request, () => this.restoreNow(request));
  }

  private async restoreNow(request: ArchiveRestoreRequest): Promise<ArchiveRestored> {
    // Found again in turn: a delete or restore before this one may have changed it.
    const { item, items } = await this.find(request);
    if (item.folderMissing) throw new Error(missing(item.name));
    let restored: ArchivedItem & { entry: ArchiveEntry } = item;
    const both = item.kind !== "campaign" && item.campaign?.archived;
    if (both && item.campaign) {
      if (!request.withCampaign)
        throw new Error(
          `${item.name} belongs to the archived campaign ${item.campaign.name}. Restore both, or leave both archived.`,
        );
      const { id } = item.campaign;
      const campaign = items.find((entry) => entry.kind === "campaign" && entry.id === id);
      if (!campaign) throw new Error("Its campaign is no longer in the archive.");
      this.checkEpoch(item.kind, request.databaseEpoch, true);
      await this.source("campaign").restore(campaign.entry, request.databaseEpoch);
      restored = campaign;
    }
    try {
      const open = await this.source(item.kind).restore(item.entry, request.databaseEpoch);
      return { name: item.name, open };
    } catch (cause) {
      if (restored === item) throw cause;
      // Both or neither: the campaign restored for this item is archived again.
      const reason = cause instanceof Error ? cause.message : String(cause);
      const failed = `Could not restore ${item.name}. ${reason.replace(/\.?$/, ".")}`;
      const rearchive = this.source("campaign").rearchive;
      const again = rearchive
        ? await rearchive(restored.entry, request.databaseEpoch).then(
            () => true,
            () => false,
          )
        : false;
      throw new Error(
        again
          ? `${failed} Its campaign ${restored.name} stays archived.`
          : `${failed} Its campaign ${restored.name} was restored and is open now. Archive it again from its header if you want both archived.`,
      );
    }
  }

  /**
   * Deletes an item and its saved data for good (REQ-011), only once the person confirmed it in
   * the backend's own confirmation (REQ-010). A cancelled one changes nothing (REQ-012).
   */
  async delete(value: ArchiveDeleteRequest): Promise<ArchiveDeleted> {
    const request = parseArchiveDelete(value);
    this.checkEpoch(request.kind, request.databaseEpoch);
    const { item } = await this.find(request);
    if (!(await this.ports.confirmDelete(archiveDeleteText(item))))
      return { deleted: false, notRemoved: [] };
    return this.locked(request, async () => {
      // Checked and found again in turn: the database or the item may have changed while the
      // dialog was open, or a restore before this one took it out of the archive.
      this.checkEpoch(request.kind, request.databaseEpoch);
      const { item: current } = await this.find(request);
      return {
        deleted: true,
        notRemoved: await this.source(current.kind).delete(current.entry, request.databaseEpoch),
      };
    });
  }
}

export interface ArchiveSourcePorts {
  /** Whether a database is connected: chats and campaigns live in one. */
  connected(): boolean;
  chats: ArchiveChats;
  campaigns(): HostCampaigns;
  assistants: {
    allSummaries(): Promise<CustomAgentSummary[]>;
    manage(request: { type: "restore"; id: string; revision: number }): Promise<unknown>;
    remove(id: string, campaign?: CampaignScope): Promise<string[]>;
  };
  /** Throws unless `epoch` is the connected database's. */
  assertDatabase(epoch: number | undefined): void;
  knownProjects(): readonly { id: string; path: string }[];
  workers: WorkerCleanup;
  folderExists(path: string): Promise<boolean>;
}

/** What a campaign's delete stopped partway had already deleted for good, or "" for nothing. */
export function deletedText(chats: number, assistants: readonly string[]): string {
  const parts = [
    ...(chats ? [chats === 1 ? "1 chat" : `${chats} chats`] : []),
    ...(assistants.length
      ? [`${assistants.length === 1 ? "the assistant" : "the assistants"} ${assistants.join(", ")}`]
      : []),
  ];
  return parts.length ? `Already deleted for good: ${parts.join(" and ")}.` : "";
}

const iso = (ms: number | undefined) => (ms ? new Date(ms).toISOString() : null);

/** Removes the workers an assistant dispatched, in every known project whose folder is there. */
export function assistantWorkerCleanup(
  ports: Pick<ArchiveSourcePorts, "knownProjects" | "folderExists" | "workers">,
): (id: string) => Promise<string[]> {
  return async (id) => {
    const notRemoved: string[] = [];
    for (const { path } of ports.knownProjects())
      if (await ports.folderExists(path))
        notRemoved.push(
          ...(await ports.workers(path, (record) => record.ownerAddress === `assistant:${id}`)),
        );
    return notRemoved;
  };
}

/** The sources of the kinds Code60 archives today: chats, campaigns, assistants and side chats. */
export function archiveSources(ports: ArchiveSourcePorts): ArchiveSource[] {
  const storedId = (project: string | null) => {
    const id = ports.knownProjects().find(({ path }) => path === project)?.id;
    if (!id) throw new Error("This project is no longer known.");
    return id;
  };
  const requireProject = (entry: ArchiveEntry) => {
    if (entry.project === null) throw new Error("This item has no project.");
    return entry.project;
  };
  const databaseEpoch = (epoch: number | undefined) => {
    if (epoch === undefined) throw new Error("Connect to a database first.");
    ports.assertDatabase(epoch);
    return epoch;
  };
  const campaignIdentity = (entry: ArchiveEntry, epoch: number | undefined) => ({
    projectId: storedId(entry.project),
    databaseEpoch: databaseEpoch(epoch),
    id: entry.id,
  });
  const assistantWorkers = assistantWorkerCleanup(ports);
  const removeAssistant = async (id: string, campaign?: CampaignScope) => [
    ...(await ports.assistants.remove(id, campaign)),
    ...(await assistantWorkers(id)),
  ];

  const chats: ArchiveSource = {
    kind: "chat",
    list: async () => {
      if (!ports.connected()) return { entries: [], problems: [] };
      const { chats, problems } = await ports.chats.list(
        ports.knownProjects().map(({ path }) => path),
      );
      return {
        entries: chats.map((chat) => ({
          kind: "chat" as const,
          id: chat.directoryId,
          name: chat.name,
          project: chat.project,
          archivedAt: iso(chat.archivedAt),
          ...(chat.campaignId ? { campaignId: chat.campaignId } : {}),
        })),
        problems,
      };
    },
    restore: async (entry, epoch) => {
      databaseEpoch(epoch);
      const project = requireProject(entry);
      const id = await ports.chats.restore(project, entry.id);
      return { kind: "conversation", projectId: storedId(project), id };
    },
    delete: async (entry, epoch) => {
      databaseEpoch(epoch);
      return ports.chats.delete(requireProject(entry), entry.id);
    },
  };

  const campaigns: ArchiveSource = {
    kind: "campaign",
    list: async () => ({
      entries: ports.connected()
        ? ports
            .campaigns()
            .records()
            .filter((record) => record.archived)
            .map((record) => ({
              kind: "campaign" as const,
              id: record.id,
              name: record.title,
              project: record.project,
              archivedAt: record.archivedAt ?? null,
            }))
        : [],
      problems: [],
    }),
    rearchive: async (entry, epoch) => {
      await ports.campaigns().archive({ ...campaignIdentity(entry, epoch), archived: true });
    },
    restore: async (entry, epoch) => {
      const identity = campaignIdentity(entry, epoch);
      await ports.campaigns().archive({ ...identity, archived: false });
      // Its Work Owner opens again with it.
      await ports.chats.reopenOwner(requireProject(entry), entry.id);
      return { kind: "campaign", projectId: identity.projectId, campaignId: entry.id };
    },
    // Its chats and assistants belong to it, so they go first; the campaign's rows go last. Each
    // child goes only while the database is the one asked about and the campaign is still
    // archived: a reconnect or a restore stops the delete before it takes anything live.
    delete: async (entry, epoch) => {
      const identity = campaignIdentity(entry, epoch);
      const project = requireProject(entry);
      const scope: CampaignScope = {
        id: entry.id,
        archived: () => {
          ports.assertDatabase(epoch);
          return ports
            .campaigns()
            .records()
            .some((record) => record.id === entry.id && record.archived);
        },
      };
      const stillArchived = () => {
        if (!scope.archived())
          throw new Error("This campaign was restored, so it and its chats and assistants stay.");
      };
      stillArchived();
      const notRemoved: string[] = [];
      // What already went, so a delete stopped partway says so: it cannot be undone.
      let chatsDeleted = 0;
      const assistantsDeleted: string[] = [];
      try {
        for (const chat of await ports.chats.ofCampaign(project, entry.id)) {
          stillArchived();
          notRemoved.push(...(await ports.chats.delete(project, chat, scope)));
          // Only a chat whose record went is deleted; one whose record stayed is still listed.
          if (await ports.chats.gone(project, chat)) chatsDeleted++;
        }
        for (const agent of await ports.assistants.allSummaries())
          if (agent.campaign === entry.id) {
            stillArchived();
            notRemoved.push(...(await removeAssistant(agent.id, scope)));
            assistantsDeleted.push(agent.name);
          }
        notRemoved.push(...(await ports.campaigns().remove(identity)));
      } catch (cause) {
        const gone = deletedText(chatsDeleted, assistantsDeleted);
        if (!gone) throw cause;
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new Error(`${reason.replace(/\.?$/, ".")} ${gone}`);
      }
      return notRemoved;
    },
  };

  /** Assistants, or with `side` the campaigns' side chats: both are kept in one catalog. */
  const agents = (side: boolean): ArchiveSource => {
    const kind = side ? ("side-chat" as const) : ("assistant" as const);
    const mine = async () =>
      (await ports.assistants.allSummaries()).filter((agent) => (agent.kind === "side") === side);
    return {
      kind,
      list: async () => {
        let records: ReturnType<HostCampaigns["records"]> = [];
        try {
          if (ports.connected()) records = ports.campaigns().records();
        } catch {
          // The campaigns cannot be read: these are listed without a project.
        }
        const entries = (await mine())
          .filter((agent) => agent.archived)
          .map((agent) => ({
            kind,
            id: agent.id,
            name: agent.name,
            // A campaign's assistant or side chat belongs to its project; others to none.
            project: records.find(({ id }) => id === agent.campaign)?.project ?? null,
            archivedAt: agent.archivedAt ?? null,
            ...(agent.campaign ? { campaignId: agent.campaign } : {}),
          }));
        return { entries, problems: [] };
      },
      restore: async (entry) => {
        const agent = (await mine()).find(({ id }) => id === entry.id);
        if (!agent)
          throw new Error(`This ${side ? "side chat" : "assistant"} is no longer in the archive.`);
        await ports.assistants.manage({ type: "restore", id: agent.id, revision: agent.revision });
        return { kind: "custom-agent", id: agent.id };
      },
      delete: (entry) => removeAssistant(entry.id),
    };
  };

  return [chats, campaigns, agents(false), agents(true)];
}
