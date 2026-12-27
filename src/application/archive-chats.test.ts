import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedChat } from "../bridge/index.js";
import type { RunRecord } from "../core/index.js";
import { privateDirectory } from "../platform/index.js";
import {
  type ArchiveChatPorts,
  ArchiveChats,
  chatWorkers,
  restoredSaved,
} from "./archive-chats.js";
import { ChatStore } from "./chat-store.js";
import { ChatSession } from "./conversation-coordinator.js";
import { projectChatRoot } from "./project-search-reader.js";

/** Ample time for a restore that is not held back to read and write one saved chat. */
const RESTORE_WAIT_MS = 500;

let home: string;
let database: string;
let project: string;
let other: string;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "code60-archive-chats-")));
  database = join(home, "data", "code60.sqlite");
  project = join(home, "shop");
  other = join(home, "web");
  await mkdir(project);
  await mkdir(other);
  await mkdir(join(home, "data"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

const saved = (over: Partial<SavedChat> = {}): SavedChat => ({
  format: 1,
  directoryId: randomUUID(),
  runId: `chat-${randomUUID().slice(0, 8)}`,
  provider: "claude",
  commandHash: "a".repeat(64),
  archived: true,
  selectedAt: 1,
  tasks: [],
  ...over,
});

/** Saves chats of a project that is not loaded, each with a transcript folder. */
async function onDisk(folder: string, ...chats: SavedChat[]) {
  const root = projectChatRoot(database, folder);
  await privateDirectory(root);
  const store = new ChatStore(root);
  for (const chat of chats) {
    await store.save(chat);
    await mkdir(join(root, chat.directoryId, ".code60"), { recursive: true });
    await writeFile(join(root, chat.directoryId, ".code60", "transcript"), "said");
  }
  return { root, store };
}

function ports(over: Partial<ArchiveChatPorts> = {}) {
  const workers = vi.fn<ArchiveChatPorts["workers"]>(async () => []);
  const value: ArchiveChatPorts = {
    database: () => database,
    projects: { find: () => undefined, run: (_owner, operation) => operation() },
    exclusive: (operation) => operation(),
    saveChat: vi.fn(async () => {}),
    disposeChat: vi.fn(async () => {}),
    stopWorkers: vi.fn(async () => {}),
    endSchedules: vi.fn(async () => {}),
    forgetMail: vi.fn(async () => 0),
    forgetMemory: vi.fn(async () => 0),
    workers,
    folderExists: async () => true,
    indexChanged: vi.fn(),
    changed: vi.fn(),
    ...over,
  };
  return { ports: value, workers };
}

describe("archived chats of a project that is not loaded", () => {
  it("lists only archived chats, with their campaign and archive time", async () => {
    const campaign = randomUUID();
    const owner = saved({ title: undefined, campaign: { id: campaign }, archivedAt: 5, format: 3 });
    const open = saved({ archived: false, title: "Open" });
    const plain = saved({ title: "Plain" });
    await onDisk(project, owner, open, plain);
    const { chats, problems } = await new ArchiveChats(ports().ports).list([project, other]);
    expect(problems).toEqual([]);
    expect(chats.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { project, directoryId: plain.directoryId, runId: plain.runId, name: "Plain" },
      {
        project,
        directoryId: owner.directoryId,
        runId: owner.runId,
        name: "Work Owner",
        archivedAt: 5,
        campaignId: campaign,
      },
    ]);
  });

  it("restores a chat on disk: open, without its archive time, at the lowest format", async () => {
    const chat = saved({ title: "Old", format: 3, archivedAt: 9 });
    const { store } = await onDisk(project, chat);
    const { ports: p } = ports();
    expect(await new ArchiveChats(p).restore(project, chat.directoryId)).toBe(chat.runId);
    const [after] = (await store.load(true)).chats;
    expect(after).toMatchObject({ archived: false, format: 1 });
    expect(after?.archivedAt).toBeUndefined();
    expect(p.indexChanged).toHaveBeenCalledWith(project);
  });

  it("deletes only its own record, folder and workers", async () => {
    const chat = saved({ title: "Gone" });
    const kept = saved({ title: "Kept" });
    const { root } = await onDisk(project, chat, kept);
    const { ports: p, workers } = ports();
    expect(await new ArchiveChats(p).delete(project, chat.directoryId)).toEqual([]);
    expect((await readdir(join(root, "chats"))).sort()).toEqual([`${kept.directoryId}.json`]);
    expect(await readdir(root)).not.toContain(chat.directoryId);
    expect(await readdir(root)).toContain(kept.directoryId);
    expect(workers).toHaveBeenCalledWith(project, expect.any(Function), expect.any(Function));
    expect(p.endSchedules).toHaveBeenCalledWith(chat.directoryId);
    // Its mailbox and the memories only it kept go; the memory key is its own folder.
    expect(p.forgetMail).toHaveBeenCalledWith(`chat:${chat.runId}`);
    expect(p.forgetMemory).toHaveBeenCalledWith(join(root, chat.directoryId));
    // The project folder is never touched.
    expect(await readdir(project)).toEqual([]);
  });

  it("still deletes the chat when its mailbox or memories cannot be removed, and says so", async () => {
    const chat = saved({ title: "Gone" });
    const { root } = await onDisk(project, chat);
    const { ports: p } = ports({
      forgetMail: async () => Promise.reject(new Error("mailbox closed")),
      forgetMemory: async () => Promise.reject(new Error("memory off")),
    });
    expect(await new ArchiveChats(p).delete(project, chat.directoryId)).toEqual([
      "The chat's mailbox could not be removed.",
      "The memories only this chat kept could not be removed.",
    ]);
    expect(await readdir(join(root, "chats"))).toEqual([]);
  });

  it("leaves a worker that names no owner when another saved chat lists it too", async () => {
    const shared = {
      id: randomUUID(),
      title: "t",
      turn: 1,
      project,
      planIds: [],
      workers: [
        { runId: "shared", turn: 1 },
        { runId: "own", turn: 1 },
      ],
    } as unknown as SavedChat["tasks"][number];
    const chat = saved({ tasks: [shared] });
    const other = saved({
      archived: false,
      tasks: [{ ...shared, id: randomUUID(), workers: [{ runId: "shared", turn: 1 }] }],
    });
    await onDisk(project, chat, other);
    const { ports: p, workers } = ports();
    await new ArchiveChats(p).delete(project, chat.directoryId);
    const owned = workers.mock.calls[0]?.[1];
    if (!owned) throw new Error("No worker cleanup");
    expect(owned({ id: "own" } as RunRecord)).toBe(true);
    expect(owned({ id: "shared" } as RunRecord)).toBe(false);
    // A record that names this chat is its own, whoever else listed the id.
    expect(owned({ id: "shared", ownerAddress: `chat:${chat.runId}` } as RunRecord)).toBe(true);
  });

  it("takes turns: a restore that comes while a delete holds the same chat waits, then finds it gone", async () => {
    const chat = saved({ title: "Contested" });
    const { root } = await onDisk(project, chat);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = false;
    const { ports: p } = ports({
      workers: async () => {
        entered = true;
        await gate;
        return [];
      },
    });
    const chats = new ArchiveChats(p);
    const deleting = chats.delete(project, chat.directoryId);
    await vi.waitFor(() => expect(entered).toBe(true));
    // A second request on the same chat, as the gateway would pass it on at once.
    let restoreSettled = false;
    const restoring = chats.restore(project, chat.directoryId).finally(() => {
      restoreSettled = true;
    });
    // While the delete holds the chat, the restore can neither read nor write it: given time it
    // would take to finish on its own, it is still waiting.
    await expect(
      vi.waitFor(() => expect(restoreSettled).toBe(true), { timeout: RESTORE_WAIT_MS }),
    ).rejects.toThrow();
    release();
    expect(await deleting).toEqual([]);
    await expect(restoring).rejects.toThrow("This chat is no longer in the archive.");
    expect(await readdir(join(root, "chats"))).toEqual([]);
  });

  it("refuses to delete a chat that is not archived", async () => {
    const chat = saved({ archived: false });
    const { root } = await onDisk(project, chat);
    const { ports: p, workers } = ports();
    await expect(new ArchiveChats(p).delete(project, chat.directoryId)).rejects.toThrow(
      "Archive this chat before deleting it.",
    );
    expect(await readdir(join(root, "chats"))).toEqual([`${chat.directoryId}.json`]);
    expect(workers).not.toHaveBeenCalled();
  });

  it("lets its campaign's delete take a campaign chat that is open, and no other", async () => {
    const campaign = randomUUID();
    const owner = saved({ archived: false, campaign: { id: campaign } });
    const stranger = saved({ archived: false, campaign: { id: randomUUID() } });
    await onDisk(project, owner, stranger);
    const chats = new ArchiveChats(ports().ports);
    expect(await chats.ofCampaign(project, campaign)).toEqual([owner.directoryId]);
    const scope = { id: campaign, archived: () => true };
    await expect(chats.delete(project, stranger.directoryId, scope)).rejects.toThrow(
      "Archive this chat",
    );
    expect(await chats.delete(project, owner.directoryId, scope)).toEqual([]);
  });

  it("keeps a campaign's chat once the campaign was restored, asking at the moment it goes", async () => {
    const campaign = randomUUID();
    const owner = saved({ archived: true, campaign: { id: campaign } });
    const { root } = await onDisk(project, owner);
    const { ports: p, workers } = ports();
    const archived = vi.fn(() => false);
    await expect(
      new ArchiveChats(p).delete(project, owner.directoryId, { id: campaign, archived }),
    ).rejects.toThrow("Its campaign was restored, so this chat stays.");
    expect(archived).toHaveBeenCalled();
    expect(await readdir(join(root, "chats"))).toEqual([`${owner.directoryId}.json`]);
    expect(workers).not.toHaveBeenCalled();
  });

  it("leaves workers alone and says so when the project folder is missing", async () => {
    const chat = saved({
      tasks: [
        {
          id: randomUUID(),
          title: "t",
          turn: 1,
          project,
          planIds: [],
          workers: [{ runId: "w-1", turn: 1 }],
        } as unknown as SavedChat["tasks"][number],
      ],
    });
    await onDisk(project, chat);
    const { ports: p, workers } = ports({ folderExists: async () => false });
    const left = await new ArchiveChats(p).delete(project, chat.directoryId);
    expect(left).toEqual([
      "The worktrees of its workers in shop were left: the project folder is missing.",
    ]);
    expect(workers).not.toHaveBeenCalled();
  });

  it("reopens a campaign's Work Owner archived last", async () => {
    const campaign = randomUUID();
    const older = saved({ campaign: { id: campaign }, archivedAt: 1, format: 3 });
    const newer = saved({ campaign: { id: campaign }, archivedAt: 2, format: 3 });
    const { store } = await onDisk(project, older, newer);
    expect(await new ArchiveChats(ports().ports).reopenOwner(project, campaign)).toBe(newer.runId);
    const after = (await store.load(true)).chats;
    expect(after.find((chat) => chat.runId === newer.runId)?.archived).toBe(false);
    expect(after.find((chat) => chat.runId === older.runId)?.archived).toBe(true);
    expect(await new ArchiveChats(ports().ports).reopenOwner(project, randomUUID())).toBe(
      undefined,
    );
  });
});

describe("archived chats of a loaded project", () => {
  function loaded(...sessions: ChatSession[]) {
    const forget = vi.fn((session: ChatSession) => {
      list.splice(list.indexOf(session), 1);
    });
    const list = [...sessions];
    const owner = {
      closed: false,
      state: { chatRegistryLoaded: true, conversations: { sessions: list, forget } },
    };
    return { owner, forget, list };
  }
  const session = (archived: boolean, title: string) => {
    const value = new ChatSession(1);
    value.archived = archived;
    value.title = title;
    value.chatDirectory = join(home, randomUUID());
    value.historyRun = { id: `chat-${title}` } as ChatSession["historyRun"];
    return value;
  };

  it("lists, restores and deletes the live sessions, stopping a deleted chat's workers", async () => {
    const archived = session(true, "a");
    archived.archivedAt = 7;
    const open = session(false, "b");
    const { owner, forget } = loaded(archived, open);
    await privateDirectory(projectChatRoot(database, project));
    const { ports: p } = ports({
      projects: { find: () => owner as never, run: (_owner, operation) => operation() },
    });
    const chats = new ArchiveChats(p);
    const listed = await chats.list([project]);
    expect(listed.chats.map((chat) => [chat.name, chat.archivedAt])).toEqual([["a", 7]]);
    const directory = listed.chats[0]?.directoryId ?? "";
    expect(await chats.restore(project, directory)).toBe("chat-a");
    expect(archived.archived).toBe(false);
    expect(archived.archivedAt).toBeUndefined();
    expect(p.saveChat).toHaveBeenCalledWith(archived);
    archived.archived = true;
    expect(await chats.delete(project, directory)).toEqual([]);
    expect(p.stopWorkers).toHaveBeenCalledWith(archived);
    expect(p.disposeChat).toHaveBeenCalledWith(archived);
    expect(forget).toHaveBeenCalledWith(archived);
    expect(p.forgetMail).toHaveBeenCalledWith("chat:chat-a");
    // Nothing saves a deleted chat again.
    expect(archived.chatDirectory).toBeNull();
  });
});

describe("deleting a chat of a loaded project", () => {
  /** An archived live session whose record and folder are on disk. */
  async function live(over: Partial<ArchiveChatPorts> = {}) {
    const chat = saved({ title: "Gone" });
    const { root } = await onDisk(project, chat);
    const value = new ChatSession(1);
    value.archived = true;
    value.saved = chat;
    value.chatDirectory = join(root, chat.directoryId);
    value.historyRun = { id: chat.runId } as ChatSession["historyRun"];
    const forget = vi.fn();
    const owner = {
      closed: false,
      state: { chatRegistryLoaded: true, conversations: { sessions: [value], forget } },
    };
    const { ports: p, workers } = ports({
      projects: { find: () => owner as never, run: (_owner, operation) => operation() },
      ...over,
    });
    return { chat, root, session: value, forget, chats: new ArchiveChats(p), workers };
  }

  it("removes the record before it forgets the session, and reports schedules it could not end", async () => {
    const { chat, root, forget, chats } = await live({
      endSchedules: async () => Promise.reject(new Error("scheduler gone")),
    });
    expect(await chats.delete(project, chat.directoryId)).toEqual([
      "The chat's schedules could not be ended.",
    ]);
    expect(await readdir(join(root, "chats"))).toEqual([]);
    expect(forget).toHaveBeenCalledOnce();
  });

  it("keeps the session, with its folder, when its record could not be removed", async () => {
    const { chat, root, session, forget, chats } = await live();
    const directory = session.chatDirectory;
    // The store's folder is replaced by a file, so nothing in it can be removed.
    await rm(root, { recursive: true });
    await writeFile(root, "not a folder");
    await expect(chats.delete(project, chat.directoryId)).rejects.toThrow();
    expect(forget).not.toHaveBeenCalled();
    expect(session.chatDirectory).toBe(directory);
  });
});

describe("a campaign restored while its chat is being deleted (#1112 review)", () => {
  const workerRun = (id: string, ownerAddress: string) => ({ id, ownerAddress }) as RunRecord;
  /** An open campaign chat, loaded, as a campaign's delete takes it. */
  async function live(over: Partial<ArchiveChatPorts> = {}) {
    const campaign = randomUUID();
    const chat = saved({ title: "Owner", archived: false, campaign: { id: campaign } });
    const { root } = await onDisk(project, chat);
    const value = new ChatSession(1);
    value.archived = false;
    value.campaign = { id: campaign } as ChatSession["campaign"];
    value.saved = chat;
    value.chatDirectory = join(root, chat.directoryId);
    value.historyRun = { id: chat.runId } as ChatSession["historyRun"];
    const forget = vi.fn();
    const owner = {
      closed: false,
      state: { chatRegistryLoaded: true, conversations: { sessions: [value], forget } },
    };
    const { ports: p, workers } = ports({
      projects: { find: () => owner as never, run: (_owner, operation) => operation() },
      ...over,
    });
    let archived = true;
    const scope = { id: campaign, archived: () => archived };
    const restore = () => {
      archived = false;
    };
    return {
      chat,
      root,
      session: value,
      forget,
      p,
      workers,
      scope,
      restore,
      chats: new ArchiveChats(p),
    };
  }

  it("keeps a loaded chat when the campaign is restored while its agent stops", async () => {
    const made = await live({ disposeChat: vi.fn(async () => made.restore()) });
    const { chat, root, session, forget, workers, scope, chats, p } = made;
    const directory = session.chatDirectory;
    await expect(chats.delete(project, chat.directoryId, scope)).rejects.toThrow(
      "Its campaign was restored, so this chat stays.",
    );
    expect(workers).not.toHaveBeenCalled();
    expect(p.endSchedules).not.toHaveBeenCalled();
    expect(p.forgetMail).not.toHaveBeenCalled();
    expect(p.forgetMemory).not.toHaveBeenCalled();
    expect(await readdir(join(root, "chats"))).toEqual([`${chat.directoryId}.json`]);
    expect(forget).not.toHaveBeenCalled();
    expect(session.chatDirectory).toBe(directory);
  });

  it("keeps a loaded chat's record when the campaign is restored while its data goes", async () => {
    const made = await live({ forgetMemory: vi.fn(async () => made.restore()) });
    await expect(made.chats.delete(project, made.chat.directoryId, made.scope)).rejects.toThrow(
      "Its campaign was restored, so this chat stays.",
    );
    expect(await readdir(join(made.root, "chats"))).toEqual([`${made.chat.directoryId}.json`]);
    expect(made.forget).not.toHaveBeenCalled();
  });

  it("says what already went when the campaign is restored while its data goes (#1123)", async () => {
    const made = await live({
      // Two workers in the project: one is this chat's and goes, the other is not picked.
      workers: vi.fn(async (_project, owned, removed) => {
        const mine = workerRun("w-1", `chat:${made.chat.runId}`);
        expect([mine, workerRun("w-2", "chat:someone-else")].map(owned)).toEqual([true, false]);
        removed?.(mine);
        return [];
      }),
      forgetMail: vi.fn(async () => {
        throw new Error("mail is down");
      }),
      forgetMemory: vi.fn(async () => made.restore()),
    });
    await expect(made.chats.delete(project, made.chat.directoryId, made.scope)).rejects.toThrow(
      /^Its campaign was restored, so this chat stays\. Already removed from this chat: the worktrees of 1 worker, its schedules and its memories\.$/,
    );
    expect(await readdir(join(made.root, "chats"))).toEqual([`${made.chat.directoryId}.json`]);
    expect(await made.chats.gone(project, made.chat.directoryId)).toBe(false);
  });

  it("counts only the workers whose worktree went in that message (#1123)", async () => {
    const campaign = randomUUID();
    const chat = saved({ title: "Owner", archived: false, campaign: { id: campaign } });
    const { root } = await onDisk(project, chat);
    let archived = true;
    const { ports: p } = ports({
      // Four of its workers: two lose their worktree, one had none left, one is busy.
      workers: vi.fn(async (_project, owned, removed) => {
        for (const id of ["w-1", "w-2", "w-3", "w-4"]) {
          const run = workerRun(id, `chat:${chat.runId}`);
          owned(run);
          if (id === "w-1" || id === "w-2") removed?.(run);
        }
        return ["Worker w-4 in shop: busy"];
      }),
      endSchedules: vi.fn(async () => {
        throw new Error("down");
      }),
      forgetMemory: vi.fn(async () => {
        archived = false;
        return 0;
      }),
    });
    await expect(
      new ArchiveChats(p).delete(project, chat.directoryId, {
        id: campaign,
        archived: () => archived,
      }),
    ).rejects.toThrow(
      /^Its campaign was restored, so this chat stays\. Already removed from this chat: the worktrees of 2 workers, its mailbox and its memories\.$/,
    );
    expect(await readdir(join(root, "chats"))).toEqual([`${chat.directoryId}.json`]);
  });

  it("never says a chat went when its record cannot be checked (#1123 review)", async () => {
    const chat = saved();
    const { store } = await onDisk(project, chat);
    let connected: string | undefined = database;
    const chats = new ArchiveChats(ports({ database: () => connected }).ports);
    expect(await chats.gone(project, chat.directoryId)).toBe(false);
    await store.remove(chat.directoryId);
    expect(await chats.gone(project, chat.directoryId)).toBe(true);
    connected = undefined;
    expect(await chats.gone(project, chat.directoryId)).toBe(false);
  });

  it("keeps a loaded chat that is itself restored while its agent stops", async () => {
    const chat = saved({ title: "Plain" });
    const { root } = await onDisk(project, chat);
    const value = new ChatSession(1);
    value.archived = true;
    value.saved = chat;
    value.chatDirectory = join(root, chat.directoryId);
    value.historyRun = { id: chat.runId } as ChatSession["historyRun"];
    const owner = {
      closed: false,
      state: { chatRegistryLoaded: true, conversations: { sessions: [value], forget: vi.fn() } },
    };
    const { ports: p, workers } = ports({
      projects: { find: () => owner as never, run: (_owner, operation) => operation() },
      disposeChat: vi.fn(async () => {
        value.archived = false;
      }),
    });
    await expect(new ArchiveChats(p).delete(project, chat.directoryId)).rejects.toThrow(
      "Archive this chat before deleting it.",
    );
    expect(workers).not.toHaveBeenCalled();
    expect(await readdir(join(root, "chats"))).toEqual([`${chat.directoryId}.json`]);
  });

  it("keeps a saved chat's record when the campaign is restored while its workers go", async () => {
    const campaign = randomUUID();
    const chat = saved({ title: "Owner", archived: false, campaign: { id: campaign } });
    const { root } = await onDisk(project, chat);
    let archived = true;
    const { ports: p } = ports({
      workers: vi.fn(async () => {
        archived = false;
        return [];
      }),
    });
    await expect(
      new ArchiveChats(p).delete(project, chat.directoryId, {
        id: campaign,
        archived: () => archived,
      }),
    ).rejects.toThrow("Its campaign was restored, so this chat stays.");
    expect(await readdir(join(root, "chats"))).toEqual([`${chat.directoryId}.json`]);
    expect(await readdir(root)).toContain(chat.directoryId);
  });
});

describe("the workers a chat owns", () => {
  const run = (id: string, ownerAddress?: string) =>
    ({ id, ...(ownerAddress ? { ownerAddress } : {}) }) as RunRecord;
  it("are those whose record names it, or names nobody and the chat saved", () => {
    const { owned, listed } = chatWorkers({
      runId: "chat-1",
      tasks: [{ workers: [{ runId: "w-1" }, { runId: "w-2" }] }] as never,
      retiredWorkers: ["w-3"],
    });
    expect([...listed].sort()).toEqual(["w-1", "w-2", "w-3"]);
    expect(owned(run("w-9", "chat:chat-1"))).toBe(true);
    expect(owned(run("w-1"))).toBe(true);
    expect(owned(run("w-3"))).toBe(true);
    // Another owner's worker is never this chat's, even when this chat saved its id.
    expect(owned(run("w-2", "chat:chat-2"))).toBe(false);
    expect(owned(run("w-4"))).toBe(false);
    expect(owned(run("w-5", "assistant:x"))).toBe(false);
  });
});

it("a restored saved chat drops what only archived and legacy chats carry", () => {
  const restored = restoredSaved({
    ...saved({ format: 3, archivedAt: 3 }),
    spec: { id: "x" },
    workflow: { id: "y" },
  } as SavedChat);
  expect(restored).not.toHaveProperty("spec");
  expect(restored).not.toHaveProperty("workflow");
  expect(restored).not.toHaveProperty("archivedAt");
  expect(restored).toMatchObject({ archived: false, format: 1 });
  expect(
    restoredSaved(saved({ format: 3, queue: [{ images: [{}] }] as unknown as SavedChat["queue"] }))
      .format,
  ).toBe(2);
  expect(restoredSaved(saved({ format: 2 })).format).toBe(2);
  // A queued answer to a card keeps the format that holds it.
  const decision = { id: "c", kind: "options", title: "Export", outcome: "answered" };
  expect(
    restoredSaved(
      saved({ format: 4, archivedAt: 3, queue: [{ decision }] as unknown as SavedChat["queue"] }),
    ).format,
  ).toBe(4);
});
