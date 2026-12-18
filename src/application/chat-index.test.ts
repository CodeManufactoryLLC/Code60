import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { SavedChat } from "../bridge/index.js";
import { privateDirectory } from "../platform/index.js";
import { ChatIndex, INDEXED_PROJECTS } from "./chat-index.js";
import { ChatStore } from "./chat-store.js";
import { projectChatRoot } from "./project-search-reader.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function database() {
  const parent = await mkdtemp(join(tmpdir(), "code60-chat-index-"));
  roots.push(parent);
  return join(parent, "code60.sqlite");
}

async function saveChat(path: string, project: string, chat: Partial<SavedChat>) {
  const root = projectChatRoot(path, project);
  await privateDirectory(root);
  await new ChatStore(root).save({
    format: 1,
    directoryId: randomUUID(),
    runId: randomUUID(),
    provider: "claude",
    commandHash: "a".repeat(64),
    archived: false,
    selectedAt: 1,
    tasks: [],
    ...chat,
  });
  return root;
}

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

it("lists each project's saved chats from storage, most recently shown first", async () => {
  const path = await database();
  await saveChat(path, "/a", { runId: "older", selectedAt: 1 });
  await saveChat(path, "/a", { runId: "newer", selectedAt: 5, title: "Named", archived: true });
  const broken = await saveChat(path, "/c", { runId: "kept", selectedAt: 2 });
  await writeFile(join(broken, "chats", `${randomUUID()}.json`), "{not json");
  const changed = vi.fn();
  const index = new ChatIndex(changed);
  await index.indexRecent(path, [
    { path: "/a", openedAt: at(1) },
    { path: "/b", openedAt: at(2) },
    { path: "/c", openedAt: at(3) },
  ]);
  expect(index.chats("/a")).toEqual({
    chats: [
      { id: "newer", title: "Named", archived: true, selectedAt: 5 },
      { id: "older", archived: false, selectedAt: 1 },
    ],
    unreadable: false,
  });
  // A project with no chat storage has no chats; nothing is created for it.
  expect(index.chats("/b")).toEqual({ chats: [], unreadable: false });
  expect(index.chats("/c")).toEqual({
    chats: [{ id: "kept", archived: false, selectedAt: 2 }],
    unreadable: true,
  });
  expect(changed).toHaveBeenCalledTimes(1);
});

it("reads only the most recently opened projects and drops reads a database switch overtook", async () => {
  const path = await database();
  const projects = Array.from({ length: INDEXED_PROJECTS + 1 }, (_, minute) => ({
    path: `/p${minute}`,
    openedAt: at(minute),
  }));
  const changed = vi.fn();
  const index = new ChatIndex(changed);
  await index.indexRecent(path, projects);
  expect(index.chats("/p0")).toBeUndefined();
  expect(index.chats(`/p${INDEXED_PROJECTS}`)).toEqual({ chats: [], unreadable: false });

  await saveChat(path, "/p0", { runId: "late" });
  const stale = index.refresh(path, ["/p0"]);
  index.clear();
  await stale;
  await index.settled();
  expect(index.chats("/p0")).toBeUndefined();
  expect(changed).toHaveBeenCalledTimes(1);
  await index.refresh(path, ["/p0"]);
  expect(index.chats("/p0")?.chats.map((chat) => chat.id)).toEqual(["late"]);
});

it("keeps the spec chats, open or closed, of every indexed project's saved chats", async () => {
  const path = await database();
  const spec = randomUUID();
  const other = randomUUID();
  const open = randomUUID();
  const closed = randomUUID();
  const elsewhere = randomUUID();
  await saveChat(path, "/a", { directoryId: open, spec: { id: spec } });
  await saveChat(path, "/a", { directoryId: closed, spec: { id: spec }, archived: true });
  // A spec chat that has not created its spec yet, and a plain chat: neither counts for a spec.
  await saveChat(path, "/a", { spec: {} });
  await saveChat(path, "/a", {});
  await saveChat(path, "/b", { directoryId: elsewhere, spec: { id: other } });
  const index = new ChatIndex(() => {});
  await index.indexRecent(path, [
    { path: "/a", openedAt: at(1) },
    { path: "/b", openedAt: at(2) },
  ]);
  expect(index.specChats().sort((x, y) => x.chatId.localeCompare(y.chatId))).toEqual(
    [
      { specId: spec, chatId: open },
      { specId: spec, chatId: closed },
      { specId: other, chatId: elsewhere },
    ].sort((x, y) => x.chatId.localeCompare(y.chatId)),
  );
  // The listing the page shows is unchanged.
  expect(Object.keys(index.chats("/a") ?? {})).toEqual(["chats", "unreadable"]);
  index.clear();
  expect(index.specChats()).toEqual([]);
});

it("reads spec chats of projects past the recent ones once, without listing their chats", async () => {
  const path = await database();
  const spec = randomUUID();
  const chat = randomUUID();
  await saveChat(path, "/old", { directoryId: chat, spec: { id: spec } });
  const changed = vi.fn();
  const index = new ChatIndex(changed);
  const read = index.indexSpecChats(path, ["/old"]);
  // Asked again while the read is under way, the project is not read twice.
  await index.indexSpecChats(path, ["/old"]);
  await read;
  expect(index.specChats()).toEqual([{ specId: spec, chatId: chat }]);
  expect(index.chats("/old")).toBeUndefined();
  expect(changed).not.toHaveBeenCalled();
  await saveChat(path, "/old", { spec: { id: randomUUID() } });
  await index.indexSpecChats(path, ["/old"]);
  expect(index.specChats()).toHaveLength(1);
});
