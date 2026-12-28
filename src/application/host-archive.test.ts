import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ARCHIVE_KIND_LABELS, type CustomAgentSummary } from "../bridge/index.js";
import type { ArchiveChats } from "./archive-chats.js";
import {
  type ArchiveEntry,
  type ArchiveSource,
  type ArchiveSourcePorts,
  archiveSources,
  deletedText,
  HostArchive,
  sortArchived,
} from "./host-archive.js";
import type { HostCampaigns } from "./plugins/index.js";

const shop = { id: randomUUID(), path: "/work/shop" };
const web = { id: randomUUID(), path: "/work/web" };
const campaignId = randomUUID();
const STALE = "The database instance changed. Reopen this view before trying again.";
/** The connected database's epoch is 1, as the controller's check would say. */
const assertDatabase = (epoch: number | undefined) => {
  if (epoch !== 1) throw new Error(STALE);
};

const entry = (over: Partial<ArchiveEntry>): ArchiveEntry => ({
  kind: "chat",
  id: randomUUID(),
  name: "Chat",
  project: shop.path,
  archivedAt: null,
  ...over,
});

function source(kind: ArchiveSource["kind"], entries: ArchiveEntry[], calls: string[]) {
  return {
    kind,
    list: vi.fn(async () => ({ entries, problems: [] })),
    restore: vi.fn(async (item: ArchiveEntry) => {
      calls.push(`restore ${item.kind} ${item.name}`);
      return { kind: "custom-agent" as const, id: item.id };
    }),
    delete: vi.fn(async (item: ArchiveEntry): Promise<string[]> => {
      calls.push(`delete ${item.kind} ${item.name}`);
      return [];
    }),
    rearchive: vi.fn(async (item: ArchiveEntry) => {
      calls.push(`rearchive ${item.kind} ${item.name}`);
    }),
  } satisfies ArchiveSource;
}

function archive(
  entries: ArchiveEntry[],
  {
    missing = [] as string[],
    campaigns = [] as { id: string; title: string; archived: boolean }[],
    epoch = { current: 1 },
  } = {},
) {
  const calls: string[] = [];
  const confirmDelete = vi.fn(async (_detail: string) => true);
  const sources = (["chat", "campaign", "assistant", "side-chat"] as const).map((kind) =>
    source(
      kind,
      entries.filter((item) => item.kind === kind),
      calls,
    ),
  );
  const host = new HostArchive(
    {
      knownProjects: () => [shop, web],
      campaigns: () => campaigns,
      folderExists: async (path) => !missing.includes(path),
      confirmDelete,
      assertDatabase: (value) => {
        if (value !== epoch.current) throw new Error(STALE);
      },
    },
    sources,
  );
  return { host, calls, sources, confirmDelete };
}

describe("the archive list", () => {
  it("orders newest archived first, and items without a time last by name", () => {
    const items = [
      { name: "b", archivedAt: null },
      { name: "old", archivedAt: "2026-12-01T00:00:00.000Z" },
      { name: "a", archivedAt: null },
      { name: "new", archivedAt: "2026-12-20T00:00:00.000Z" },
    ];
    expect(sortArchived(items).map((item) => item.name)).toEqual(["new", "old", "a", "b"]);
  });

  it("lists every kind of every known project, naming project, campaign and a missing folder", async () => {
    const { host } = archive(
      [
        entry({ name: "Shop chat", archivedAt: "2026-12-02T00:00:00.000Z", campaignId }),
        entry({ kind: "campaign", id: campaignId, name: "Orders", project: web.path }),
        entry({
          kind: "assistant",
          name: "Helper",
          project: null,
          archivedAt: "2026-12-03T00:00:00.000Z",
        }),
        entry({ name: "Forgotten", project: "/work/forgotten" }),
      ],
      { missing: [web.path], campaigns: [{ id: campaignId, title: "Orders", archived: true }] },
    );
    const { items } = await host.list();
    expect(
      items.map((item) => [item.kind, item.name, item.project?.id ?? null, item.folderMissing]),
    ).toEqual([
      ["assistant", "Helper", null, false],
      ["chat", "Shop chat", shop.id, false],
      ["campaign", "Orders", web.id, true],
    ]);
    expect(items[1]?.campaign).toEqual({ id: campaignId, name: "Orders", archived: true });
  });

  it("names what it could not read, and still lists the rest", async () => {
    const { host, sources } = archive([entry({ name: "Kept" })]);
    sources[2]?.list.mockRejectedValueOnce(new Error("broken"));
    const list = await host.list();
    expect(list.items.map((item) => item.name)).toEqual(["Kept"]);
    expect(list.problems).toEqual(["Archived assistants could not be read."]);
  });
});

describe("restoring", () => {
  const items = () => [
    entry({ kind: "campaign", id: campaignId, name: "Orders" }),
    entry({ name: "Work Owner", campaignId }),
  ];
  const request = (item: ArchiveEntry, withCampaign: boolean) => ({
    kind: item.kind,
    id: item.id,
    projectId: shop.id,
    databaseEpoch: 1,
    withCampaign,
  });

  it("refuses an item of an archived campaign unless both are restored, and changes nothing", async () => {
    const all = items();
    const { host, calls } = archive(all, {
      campaigns: [{ id: campaignId, title: "Orders", archived: true }],
    });
    await expect(host.restore(request(all[1] as ArchiveEntry, false))).rejects.toThrow(
      "Work Owner belongs to the archived campaign Orders. Restore both, or leave both archived.",
    );
    expect(calls).toEqual([]);
  });

  it("restores the campaign first, then the item, when both are asked for", async () => {
    const all = items();
    const { host, calls } = archive(all, {
      campaigns: [{ id: campaignId, title: "Orders", archived: true }],
    });
    const restored = await host.restore(request(all[1] as ArchiveEntry, true));
    expect(calls).toEqual(["restore campaign Orders", "restore chat Work Owner"]);
    expect(restored.name).toBe("Work Owner");
  });

  it("restores an item of a campaign that is open with no question", async () => {
    const chat = entry({ name: "Work Owner", campaignId });
    const { host, calls } = archive([chat], {
      campaigns: [{ id: campaignId, title: "Orders", archived: false }],
    });
    await host.restore(request(chat, false));
    expect(calls).toEqual(["restore chat Work Owner"]);
  });

  it("leaves an item archived when its project folder is missing", async () => {
    const chat = entry({ name: "Lost" });
    const { host, calls } = archive([chat], { missing: [shop.path] });
    await expect(host.restore(request(chat, false))).rejects.toThrow(
      "The project folder of Lost is missing, so it stays archived.",
    );
    expect(calls).toEqual([]);
  });

  it("refuses an item that is no longer archived", async () => {
    const { host } = archive([]);
    await expect(host.restore(request(entry({}), false))).rejects.toThrow(
      "This item is no longer in the archive.",
    );
  });
});

it("deletes through the item's own kind, once the person confirmed, and returns what was left", async () => {
  const chat = entry({ name: "Gone" });
  const { host, calls, sources, confirmDelete } = archive([chat]);
  sources[0]?.delete.mockResolvedValueOnce(["A worktree was left."]);
  expect(
    await host.delete({ kind: "chat", id: chat.id, projectId: shop.id, databaseEpoch: 1 }),
  ).toEqual({
    deleted: true,
    notRemoved: ["A worktree was left."],
  });
  // The backend asks through its confirmation port, naming the item (REQ-010).
  expect(confirmDelete).toHaveBeenCalledWith(
    "Gone is deleted for good. Its transcript and its workers' worktrees are deleted too. This cannot be undone. Nothing on GitHub changes.",
  );
  expect(calls).toEqual([]);
  expect(sources[0]?.delete).toHaveBeenCalledWith(expect.objectContaining({ id: chat.id }), 1);
});

it("deletes nothing when the person cancels the backend's confirmation (REQ-012)", async () => {
  const chat = entry({ name: "Kept" });
  const { host, sources, confirmDelete } = archive([chat]);
  confirmDelete.mockResolvedValueOnce(false);
  expect(
    await host.delete({ kind: "chat", id: chat.id, projectId: shop.id, databaseEpoch: 1 }),
  ).toEqual({
    deleted: false,
    notRemoved: [],
  });
  expect(sources[0]?.delete).not.toHaveBeenCalled();
});

describe("the database epoch and turns (#1112)", () => {
  /** `null` leaves the epoch out, as a page without a database would. */
  const request = (item: ArchiveEntry, databaseEpoch: number | null = 1) => ({
    kind: item.kind,
    id: item.id,
    projectId: shop.id,
    ...(databaseEpoch === null ? {} : { databaseEpoch }),
  });

  it("refuses a stale epoch before asking, for chats and campaigns", async () => {
    const chat = entry({ name: "Chat" });
    const campaign = entry({ kind: "campaign", id: campaignId, name: "Orders" });
    const { host, sources, confirmDelete } = archive([chat, campaign]);
    for (const item of [chat, campaign]) {
      await expect(host.delete(request(item, 2))).rejects.toThrow(STALE);
      await expect(host.delete(request(item, null))).rejects.toThrow(STALE);
      await expect(host.restore({ ...request(item, 2), withCampaign: false })).rejects.toThrow(
        STALE,
      );
    }
    expect(confirmDelete).not.toHaveBeenCalled();
    for (const made of sources) {
      expect(made.delete).not.toHaveBeenCalled();
      expect(made.restore).not.toHaveBeenCalled();
    }
  });

  it("refuses a delete whose database changed while the dialog was open", async () => {
    const campaign = entry({ kind: "campaign", id: campaignId, name: "Orders" });
    const epoch = { current: 1 };
    const { host, sources, confirmDelete } = archive([campaign], { epoch });
    confirmDelete.mockImplementationOnce(async () => {
      epoch.current = 2;
      return true;
    });
    await expect(host.delete(request(campaign))).rejects.toThrow(STALE);
    expect(sources[1]?.delete).not.toHaveBeenCalled();
  });

  it("still deletes an assistant with no database", async () => {
    const helper = entry({ kind: "assistant", name: "Helper", project: null });
    const { host, sources } = archive([helper]);
    const deleted = await host.delete({ kind: "assistant", id: helper.id, projectId: null });
    expect(deleted.deleted).toBe(true);
    expect(sources[2]?.delete).toHaveBeenCalled();
  });

  it("lists, restores and deletes a side chat as its own kind, named for the person", async () => {
    const side = entry({ kind: "side-chat", name: "Flaky test", project: shop.path, campaignId });
    const { host, sources, calls, confirmDelete } = archive([side], {
      campaigns: [{ id: campaignId, title: "Orders", archived: false }],
    });
    const { items } = await host.list();
    expect(items).toMatchObject([
      {
        kind: "side-chat",
        name: "Flaky test",
        campaign: { id: campaignId, name: "Orders", archived: false },
      },
    ]);
    expect(ARCHIVE_KIND_LABELS["side-chat"]).toBe("Side chat");
    const identity = { kind: "side-chat" as const, id: side.id, projectId: shop.id };
    // Like an assistant, it needs no database epoch of its own.
    const restored = await host.restore({ ...identity, withCampaign: false });
    expect(restored).toMatchObject({ name: "Flaky test", open: { kind: "custom-agent" } });
    expect((await host.delete(identity)).deleted).toBe(true);
    expect(confirmDelete).toHaveBeenCalledWith(
      "Flaky test is deleted for good. Its chat history and its subagents' worktrees are deleted too. This cannot be undone. Nothing on GitHub changes.",
    );
    expect(calls).toEqual(["restore side-chat Flaky test", "delete side-chat Flaky test"]);
    expect(sources[2]?.delete).not.toHaveBeenCalled();
  });

  it("checks the epoch when an assistant's campaign is restored with it", async () => {
    const helper = entry({ kind: "assistant", name: "Helper", project: null, campaignId });
    const campaign = entry({ kind: "campaign", id: campaignId, name: "Orders" });
    const { host, calls } = archive([helper, campaign], {
      campaigns: [{ id: campaignId, title: "Orders", archived: true }],
    });
    await expect(
      host.restore({ kind: "assistant", id: helper.id, projectId: null, withCampaign: true }),
    ).rejects.toThrow(STALE);
    expect(calls).toEqual([]);
  });

  it("never lets a restore of the campaign or its chat run during its delete", async () => {
    const campaign = entry({ kind: "campaign", id: campaignId, name: "Orders" });
    const chat = entry({ name: "Work Owner", campaignId });
    const campaigns = [{ id: campaignId, title: "Orders", archived: true }];
    const { host, calls, sources } = archive([campaign, chat], { campaigns });
    let finish: () => void = () => {};
    sources[1]?.delete.mockImplementationOnce(async (item: ArchiveEntry) => {
      calls.push(`delete started ${item.name}`);
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      calls.push(`delete finished ${item.name}`);
      // The campaign and its chat are gone once its delete is done.
      sources[1]?.list.mockResolvedValue({ entries: [], problems: [] });
      sources[0]?.list.mockResolvedValue({ entries: [], problems: [] });
      return [];
    });
    const deleting = host.delete(request(campaign));
    await vi.waitFor(() => expect(calls).toEqual(["delete started Orders"]));
    const restoring = host.restore({ ...request(campaign), withCampaign: false });
    const restoringChat = host.restore({ ...request(chat), withCampaign: true });
    // Both wait their turn behind the delete.
    await expect(
      Promise.race([restoring.then(() => "ran"), Promise.resolve("waiting")]),
    ).resolves.toBe("waiting");
    expect(calls).toEqual(["delete started Orders"]);
    finish();
    expect((await deleting).deleted).toBe(true);
    await expect(restoring).rejects.toThrow("This item is no longer in the archive.");
    await expect(restoringChat).rejects.toThrow("This item is no longer in the archive.");
    expect(calls).toEqual(["delete started Orders", "delete finished Orders"]);
  });

  it("lets items of different campaigns go at once", async () => {
    const one = entry({ name: "One" });
    const two = entry({ name: "Two" });
    const { host, calls, sources } = archive([one, two]);
    let finish: () => void = () => {};
    sources[0]?.delete.mockImplementationOnce(async () => {
      calls.push("delete One started");
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return [];
    });
    const first = host.delete(request(one));
    await vi.waitFor(() => expect(calls).toEqual(["delete One started"]));
    expect((await host.delete(request(two))).deleted).toBe(true);
    finish();
    expect((await first).deleted).toBe(true);
  });
});

describe("restoring both when the item fails", () => {
  const setup = () => {
    const all = [
      entry({ kind: "campaign", id: campaignId, name: "Orders" }),
      entry({ name: "Work Owner", campaignId }),
    ];
    const made = archive(all, { campaigns: [{ id: campaignId, title: "Orders", archived: true }] });
    made.sources[0]?.restore.mockRejectedValueOnce(new Error("The chat is unreadable"));
    const request = {
      kind: "chat" as const,
      id: (all[1] as ArchiveEntry).id,
      projectId: shop.id,
      databaseEpoch: 1,
      withCampaign: true,
    };
    return { ...made, request };
  };

  it("archives the campaign again, so neither is restored", async () => {
    const { host, calls, request } = setup();
    await expect(host.restore(request)).rejects.toThrow(
      "Could not restore Work Owner. The chat is unreadable. Its campaign Orders stays archived.",
    );
    expect(calls).toEqual(["restore campaign Orders", "rearchive campaign Orders"]);
  });

  it("says plainly that the campaign was restored when archiving it again fails too", async () => {
    const { host, sources, request } = setup();
    sources[1]?.rearchive.mockRejectedValueOnce(new Error("database closed"));
    await expect(host.restore(request)).rejects.toThrow(
      "Could not restore Work Owner. The chat is unreadable. Its campaign Orders was restored and is open now.",
    );
  });

  it("leaves a lone item's failure as it was", async () => {
    const chat = entry({ name: "Alone" });
    const { host, sources, calls } = archive([chat]);
    sources[0]?.restore.mockRejectedValueOnce(new Error("broken"));
    await expect(
      host.restore({
        kind: "chat",
        id: chat.id,
        projectId: shop.id,
        databaseEpoch: 1,
        withCampaign: false,
      }),
    ).rejects.toThrow("broken");
    expect(calls).toEqual([]);
  });
});

it("says what a stopped campaign delete already took", () => {
  expect(deletedText(0, [])).toBe("");
  expect(deletedText(1, [])).toBe("Already deleted for good: 1 chat.");
  expect(deletedText(3, ["A", "B"])).toBe(
    "Already deleted for good: 3 chats and the assistants A, B.",
  );
  expect(deletedText(0, ["A"])).toBe("Already deleted for good: the assistant A.");
});

describe("the three kinds' sources", () => {
  const agent = (over: Partial<CustomAgentSummary>): CustomAgentSummary => ({
    id: randomUUID(),
    revision: 2,
    name: "Helper",
    archived: true,
    ...over,
  });
  function sources(over: Partial<ArchiveSourcePorts> = {}) {
    const record = {
      id: campaignId,
      project: shop.path,
      projectId: shop.id,
      title: "Orders",
      archived: true,
      archivedAt: "2026-12-24T00:00:00.000Z",
    };
    const campaigns = {
      records: vi.fn(() => [record, { ...record, id: randomUUID(), archived: false }]),
      archive: vi.fn(async () => ({})),
      remove: vi.fn(async () => ["campaign left"]),
    };
    const chats = {
      list: vi.fn(async () => ({
        chats: [
          { project: shop.path, directoryId: "d1", runId: "chat-1", name: "A", archivedAt: 3 },
        ],
        problems: [],
      })),
      restore: vi.fn(async () => "chat-1"),
      reopenOwner: vi.fn(async () => "owner-1"),
      ofCampaign: vi.fn(async () => ["d1", "d2"]),
      gone: vi.fn(async (_project: string, _id: string) => true),
      delete: vi.fn(async (_project: string, id: string, _scope?: unknown) => [`chat ${id} left`]),
    };
    const own = agent({ campaign: campaignId, archived: false, name: "Own" });
    const archived = agent({ name: "Retired" });
    const sideChat = agent({
      ...{ kind: "side", campaign: campaignId, name: "Flaky test" },
      agentHandle: { name: "humble-fox", animal: "fox", color: "blue" },
      archivedAt: "2026-12-26T00:00:00.000Z",
    });
    const openSide = agent({ ...sideChat, id: randomUUID(), archived: false, name: "Open" });
    const assistants = {
      allSummaries: vi.fn(async () => [
        ...[own, archived, agent({ archived: false, name: "Live" })],
        ...[sideChat, openSide],
      ]),
      manage: vi.fn(async () => ({})),
      remove: vi.fn(async (id: string) => [`assistant ${id} left`]),
    };
    const workers = vi.fn<ArchiveSourcePorts["workers"]>(async () => []);
    const ports: ArchiveSourcePorts = {
      connected: () => true,
      chats: chats as unknown as ArchiveChats,
      campaigns: () => campaigns as unknown as HostCampaigns,
      assistants,
      knownProjects: () => [shop],
      workers,
      folderExists: async () => true,
      assertDatabase,
      ...over,
    };
    const [chat, campaign, assistant, side] = archiveSources(ports) as [
      ArchiveSource,
      ArchiveSource,
      ArchiveSource,
      ArchiveSource,
    ];
    return {
      ...{ chat, campaign, assistant, side, campaigns, chats, assistants, workers, own, archived },
      ...{ record, sideChat },
    };
  }

  it("lists archived side chats apart from assistants, with their campaign's project", async () => {
    const { assistant, side, sideChat, assistants, workers } = sources();
    expect((await side.list()).entries).toEqual([
      {
        kind: "side-chat",
        id: sideChat.id,
        name: "Flaky test",
        project: shop.path,
        archivedAt: "2026-12-26T00:00:00.000Z",
        campaignId,
      },
    ]);
    // An archived side chat is never listed as an assistant, nor an open one at all.
    expect((await assistant.list()).entries.map(({ name }) => name)).toEqual(["Retired"]);
    const item = entry({ kind: "side-chat", id: sideChat.id, name: "Flaky test" });
    expect(await side.restore(item, undefined)).toEqual({ kind: "custom-agent", id: sideChat.id });
    expect(assistants.manage).toHaveBeenCalledWith({
      type: "restore",
      id: sideChat.id,
      revision: 2,
    });
    // Deleting removes its history and its subagents' worktrees, as for an assistant.
    workers.mockResolvedValue(["a worktree left"]);
    expect(await side.delete(item, undefined)).toEqual([
      `assistant ${sideChat.id} left`,
      "a worktree left",
    ]);
    await expect(
      side.restore(entry({ kind: "side-chat", id: randomUUID() }), undefined),
    ).rejects.toThrow("This side chat is no longer in the archive.");
  });

  it("lists each kind with its archive time and campaign", async () => {
    const { chat, campaign, assistant, archived } = sources();
    expect((await chat.list()).entries).toEqual([
      {
        kind: "chat",
        id: "d1",
        name: "A",
        project: shop.path,
        archivedAt: "1970-01-01T00:00:00.003Z",
      },
    ]);
    expect((await campaign.list()).entries).toEqual([
      {
        kind: "campaign",
        id: campaignId,
        name: "Orders",
        project: shop.path,
        archivedAt: "2026-12-24T00:00:00.000Z",
      },
    ]);
    expect((await assistant.list()).entries).toEqual([
      { kind: "assistant", id: archived.id, name: "Retired", project: null, archivedAt: null },
    ]);
  });

  it("lists no chats or campaigns without a database, and still lists assistants", async () => {
    const { chat, campaign, assistant } = sources({ connected: () => false });
    expect((await chat.list()).entries).toEqual([]);
    expect((await campaign.list()).entries).toEqual([]);
    expect((await assistant.list()).entries).toHaveLength(1);
  });

  it("restores each kind and says where to open it", async () => {
    const { chat, campaign, assistant, campaigns, chats, assistants, archived } = sources();
    const chatEntry = entry({ id: "d1" });
    expect(await chat.restore(chatEntry, 1)).toEqual({
      kind: "conversation",
      projectId: shop.id,
      id: "chat-1",
    });
    const campaignEntry = entry({ kind: "campaign", id: campaignId });
    expect(await campaign.restore(campaignEntry, 1)).toEqual({
      kind: "campaign",
      projectId: shop.id,
      campaignId,
    });
    expect(campaigns.archive).toHaveBeenCalledWith({
      projectId: shop.id,
      databaseEpoch: 1,
      id: campaignId,
      archived: false,
    });
    expect(chats.reopenOwner).toHaveBeenCalledWith(shop.path, campaignId);
    await expect(campaign.restore(campaignEntry, undefined)).rejects.toThrow(
      "Connect to a database first.",
    );
    await campaign.rearchive?.(campaignEntry, 1);
    expect(campaigns.archive).toHaveBeenLastCalledWith({
      projectId: shop.id,
      databaseEpoch: 1,
      id: campaignId,
      archived: true,
    });
    const assistantEntry = entry({ kind: "assistant", id: archived.id, project: null });
    expect(await assistant.restore(assistantEntry, undefined)).toEqual({
      kind: "custom-agent",
      id: archived.id,
    });
    expect(assistants.manage).toHaveBeenCalledWith({
      type: "restore",
      id: archived.id,
      revision: 2,
    });
  });

  it("deletes a campaign with its chats, its own assistants and its side chats, then its rows", async () => {
    const { campaign, chats, assistants, campaigns, workers, own, sideChat } = sources();
    const left = await campaign.delete(entry({ kind: "campaign", id: campaignId }), 1);
    const scope = expect.objectContaining({ id: campaignId });
    expect(chats.delete.mock.calls).toEqual([
      [shop.path, "d1", scope],
      [shop.path, "d2", scope],
    ]);
    // Only the campaign's own assistant and side chats go, archived or open, and the workers
    // they dispatched with them.
    expect(assistants.remove.mock.calls).toEqual([
      [own.id, scope],
      [sideChat.id, scope],
      [expect.any(String), scope],
    ]);
    expect(workers).toHaveBeenCalledWith(shop.path, expect.any(Function));
    const owned = (
      workers.mock.calls[0] as unknown as [string, (record: { ownerAddress?: string }) => boolean]
    )[1];
    expect(owned({ ownerAddress: `assistant:${own.id}` })).toBe(true);
    expect(owned({ ownerAddress: "assistant:someone-else" })).toBe(false);
    expect(owned({})).toBe(false);
    expect(campaigns.remove).toHaveBeenCalledWith({
      projectId: shop.id,
      databaseEpoch: 1,
      id: campaignId,
    });
    expect(left).toEqual([
      "chat d1 left",
      "chat d2 left",
      `assistant ${own.id} left`,
      `assistant ${sideChat.id} left`,
      expect.stringMatching(/^assistant .+ left$/),
      "campaign left",
    ]);
  });

  it("deletes an assistant's workers only in projects whose folder is there", async () => {
    const { assistant, workers, assistants, archived } = sources({
      knownProjects: () => [shop, web],
      folderExists: async (path) => path === shop.path,
    });
    await assistant.delete(entry({ kind: "assistant", id: archived.id, project: null }), undefined);
    expect(assistants.remove).toHaveBeenCalledWith(archived.id, undefined);
    expect(workers.mock.calls.map(([path]) => path)).toEqual([shop.path]);
  });
  describe("refusing a stale or restored campaign before any child goes (#1112)", () => {
    const campaignEntry = () => entry({ kind: "campaign", id: campaignId });
    const nothingDeleted = (made: ReturnType<typeof sources>) => {
      expect(made.chats.delete).not.toHaveBeenCalled();
      expect(made.assistants.remove).not.toHaveBeenCalled();
      expect(made.workers).not.toHaveBeenCalled();
      expect(made.campaigns.remove).not.toHaveBeenCalled();
    };

    it("refuses a stale database epoch", async () => {
      const made = sources();
      await expect(made.campaign.delete(campaignEntry(), 2)).rejects.toThrow(STALE);
      nothingDeleted(made);
    });

    it("refuses a campaign that is no longer archived", async () => {
      const made = sources();
      made.record.archived = false;
      await expect(made.campaign.delete(campaignEntry(), 1)).rejects.toThrow(
        "This campaign was restored, so it and its chats and assistants stay.",
      );
      nothingDeleted(made);
    });

    it("stops when the campaign is restored partway, keeping the rest", async () => {
      const made = sources();
      made.chats.delete.mockImplementationOnce(async () => {
        made.record.archived = false;
        return [];
      });
      await expect(made.campaign.delete(campaignEntry(), 1)).rejects.toThrow(
        "This campaign was restored, so it and its chats and assistants stay. Already deleted for good: 1 chat.",
      );
      expect(made.chats.delete).toHaveBeenCalledTimes(1);
      expect(made.assistants.remove).not.toHaveBeenCalled();
      expect(made.campaigns.remove).not.toHaveBeenCalled();
    });

    it("counts only the chats whose record went (#1123)", async () => {
      const made = sources();
      // d1's record could not be removed, so it is still there; d2 went.
      made.chats.gone.mockImplementation(async (_project, id) => id === "d2");
      made.assistants.remove.mockRejectedValueOnce(
        new Error("Its campaign was restored, so this assistant stays."),
      );
      await expect(made.campaign.delete(campaignEntry(), 1)).rejects.toThrow(
        /^Its campaign was restored, so this assistant stays\. Already deleted for good: 1 chat\.$/,
      );
      expect(made.chats.gone.mock.calls).toEqual([
        [shop.path, "d1"],
        [shop.path, "d2"],
      ]);
    });

    it("names the chats and assistants it took when a child refuses partway", async () => {
      const made = sources();
      const other = agent({ campaign: campaignId, archived: false, name: "Second" });
      made.assistants.allSummaries.mockResolvedValue([made.own, other]);
      made.assistants.remove.mockImplementation(async (id: string) => {
        if (id === other.id) throw new Error("Its campaign was restored, so this assistant stays");
        return [];
      });
      await expect(made.campaign.delete(campaignEntry(), 1)).rejects.toThrow(
        "Its campaign was restored, so this assistant stays. Already deleted for good: 2 chats and the assistant Own.",
      );
      expect(made.campaigns.remove).not.toHaveBeenCalled();
    });

    it("passes a failure through as it was when nothing went yet", async () => {
      const made = sources();
      made.chats.delete.mockRejectedValueOnce(
        new Error("Its campaign was restored, so this chat stays."),
      );
      await expect(made.campaign.delete(campaignEntry(), 1)).rejects.toThrow(
        /^Its campaign was restored, so this chat stays\.$/,
      );
    });

    it("hands its children a scope that turns false once restored, and throws when stale", async () => {
      let current = 1;
      const made = sources({
        assertDatabase: (epoch) => {
          if (epoch !== current) throw new Error(STALE);
        },
      });
      await made.campaign.delete(campaignEntry(), 1);
      const scope = made.chats.delete.mock.calls[0]?.[2] as { archived(): boolean };
      expect(scope.archived()).toBe(true);
      made.record.archived = false;
      expect(scope.archived()).toBe(false);
      current = 2;
      expect(() => scope.archived()).toThrow(STALE);
    });

    it("refuses to restore or archive a campaign again with a stale epoch", async () => {
      const made = sources();
      await expect(made.campaign.restore(campaignEntry(), 2)).rejects.toThrow(STALE);
      await expect(made.campaign.rearchive?.(campaignEntry(), 2)).rejects.toThrow(STALE);
      expect(made.campaigns.archive).not.toHaveBeenCalled();
    });
  });

  it("refuses to restore or delete a chat with a stale or missing epoch", async () => {
    const { chat, chats } = sources();
    await expect(chat.restore(entry({ id: "d1" }), 2)).rejects.toThrow(STALE);
    await expect(chat.delete(entry({ id: "d1" }), 2)).rejects.toThrow(STALE);
    await expect(chat.delete(entry({ id: "d1" }), undefined)).rejects.toThrow(
      "Connect to a database first.",
    );
    expect(chats.restore).not.toHaveBeenCalled();
    expect(chats.delete).not.toHaveBeenCalled();
    expect(await chat.delete(entry({ id: "d1" }), 1)).toEqual(["chat d1 left"]);
  });
});
