import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  // A test's stubbed store must not reach the next one; burn-in runs them shuffled.
  vi.restoreAllMocks();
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

it("lists a spec's or workflow's old chat as closed, and leaves its file as it was", async () => {
  const path = await database();
  const directoryId = randomUUID();
  const root = await saveChat(path, "/a", {
    directoryId,
    runId: "spec-chat",
    selectedAt: 4,
    spec: { id: randomUUID() },
  });
  await saveChat(path, "/a", { runId: "new-spec-chat", selectedAt: 3, spec: {} });
  await saveChat(path, "/a", { runId: "workflow-chat", selectedAt: 2, workflow: {} });
  await saveChat(path, "/a", { runId: "plain-chat", selectedAt: 1 });
  const file = join(root, "chats", `${directoryId}.json`);
  const before = await readFile(file, "utf8");
  const index = new ChatIndex(() => {});
  await index.indexRecent(path, [{ path: "/a", openedAt: at(1) }]);
  expect(index.chats("/a")).toEqual({
    chats: [
      { id: "spec-chat", archived: true, selectedAt: 4 },
      { id: "new-spec-chat", archived: true, selectedAt: 3 },
      { id: "workflow-chat", archived: true, selectedAt: 2 },
      { id: "plain-chat", archived: false, selectedAt: 1 },
    ],
    unreadable: false,
  });
  expect(await readFile(file, "utf8")).toBe(before);
});

it("reports chats left out by the total size limit apart from unreadable ones (#1161)", async () => {
  const path = await database();
  await saveChat(path, "/work/big", { title: "Kept", selectedAt: 2 });
  vi.spyOn(ChatStore.prototype, "snapshot").mockResolvedValue({
    chats: [],
    errors: ["A saved chat (00000000) was not loaded: past the total size limit."],
    notLoaded: 1,
  });
  const index = new ChatIndex(() => {});
  await index.refresh(path, ["/work/big"]);
  expect(index.chats("/work/big")).toMatchObject({ unreadable: false, notLoaded: true });
});
