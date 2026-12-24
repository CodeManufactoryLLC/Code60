import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { CustomAgentSummary } from "../bridge/index.js";
import type { ArchiveChats } from "./archive-chats.js";
import {
  type ArchiveEntry,
  type ArchiveSource,
  type ArchiveSourcePorts,
  archiveSources,
  HostArchive,
  sortArchived,
} from "./host-archive.js";
import type { HostCampaigns } from "./plugins/index.js";

const shop = { id: randomUUID(), path: "/work/shop" };
const web = { id: randomUUID(), path: "/work/web" };
const campaignId = randomUUID();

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
  } = {},
) {
  const calls: string[] = [];
  const confirmDelete = vi.fn(async (_detail: string) => true);
  const sources = (["chat", "campaign", "assistant"] as const).map((kind) =>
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
  expect(await host.delete({ kind: "chat", id: chat.id, projectId: shop.id })).toEqual({
    deleted: true,
    notRemoved: ["A worktree was left."],
  });
  // The backend asks through its confirmation port, naming the item (REQ-010).
  expect(confirmDelete).toHaveBeenCalledWith(
    "Gone is deleted for good. Its transcript and its workers' worktrees are deleted too. This cannot be undone. Nothing on GitHub changes.",
  );
  expect(calls).toEqual([]);
  expect(sources[0]?.delete).toHaveBeenCalledWith(
    expect.objectContaining({ id: chat.id }),
    undefined,
  );
});

it("deletes nothing when the person cancels the backend's confirmation (REQ-012)", async () => {
  const chat = entry({ name: "Kept" });
  const { host, sources, confirmDelete } = archive([chat]);
  confirmDelete.mockResolvedValueOnce(false);
  expect(await host.delete({ kind: "chat", id: chat.id, projectId: shop.id })).toEqual({
    deleted: false,
    notRemoved: [],
  });
  expect(sources[0]?.delete).not.toHaveBeenCalled();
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
      host.restore({ kind: "chat", id: chat.id, projectId: shop.id, withCampaign: false }),
    ).rejects.toThrow("broken");
    expect(calls).toEqual([]);
  });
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
      delete: vi.fn(async (_project: string, id: string) => [`chat ${id} left`]),
    };
    const own = agent({ campaign: campaignId, archived: false, name: "Own" });
    const archived = agent({ name: "Retired" });
    const assistants = {
      allSummaries: vi.fn(async () => [own, archived, agent({ archived: false, name: "Live" })]),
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
      ...over,
    };
    const [chat, campaign, assistant] = archiveSources(ports) as [
      ArchiveSource,
      ArchiveSource,
      ArchiveSource,
    ];
    return { chat, campaign, assistant, campaigns, chats, assistants, workers, own, archived };
  }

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

  it("deletes a campaign with its chats and its own assistants, then its rows", async () => {
    const { campaign, chats, assistants, campaigns, workers, own } = sources();
    const left = await campaign.delete(entry({ kind: "campaign", id: campaignId }), 1);
    expect(chats.delete.mock.calls).toEqual([
      [shop.path, "d1", campaignId],
      [shop.path, "d2", campaignId],
    ]);
    // Only the campaign's own assistant goes, and the workers it dispatched with it.
    expect(assistants.remove.mock.calls).toEqual([[own.id, campaignId]]);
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
});
