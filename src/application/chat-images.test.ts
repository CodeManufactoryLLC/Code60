import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  type ChatImage,
  chatImagesSchema,
  MAX_CHAT_IMAGE_BYTES,
  parseOrchestrationChatAction,
  savedChatSchema,
} from "../bridge/index.js";
import { ChatCheckpoints } from "./chat-checkpoints.js";
import { validateImages } from "./chat-images.js";
import { savedChatOf, takeSavedChat } from "./chat-saved.js";
import { ChatStore } from "./chat-store.js";
import { ChatSession } from "./conversation-coordinator.js";
import {
  claimQueued,
  emptyQueue,
  enqueue,
  QueueFile,
  queueView,
  restoreQueue,
  resumeAfterSend,
  savedQueue,
  takeQueued,
} from "./message-queue.js";

const png: ChatImage = {
  name: "capture.png",
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};
const request = { type: "send", id: "chat-1", text: "", images: [png] };
describe("image attachment boundaries", () => {
  it("accepts image-only and mixed requests and rejects invalid, disguised and excess content", async () => {
    await validateImages([png]);
    expect(parseOrchestrationChatAction(request)).toEqual(request);
    const file = { name: "README", text: "notes" };
    const mixed = { ...request, text: "Check this", files: [file] };
    expect(parseOrchestrationChatAction(mixed)).toEqual(mixed);
    for (const change of [
      { name: "../path.png" },
      { mimeType: "image/gif" },
      { mimeType: "image/jpeg", name: "a.jpg" },
      { name: "a.jpg" },
      { path: "private" },
      { data: `${png.data} ` },
      { data: "dGV4dA==" },
      { data: png.data.slice(0, -4) },
      { data: "A".repeat((MAX_CHAT_IMAGE_BYTES * 4) / 3 + 4) },
    ])
      expect(() =>
        parseOrchestrationChatAction({ ...request, images: [{ ...png, ...change }] }),
      ).toThrow();
    expect(() => parseOrchestrationChatAction({ ...request, files: Array(8).fill(file) })).toThrow(
      "Attach at most 8",
    );
    const broken = Buffer.from(png.data, "base64");
    broken[43] = 0;
    await expect(validateImages([{ ...png, data: broken.toString("base64") }])).rejects.toThrow(
      "Could not read image",
    );
    const data = (
      await sharp({ create: { width: 360, height: 360, channels: 3, background: "white" } })
        .png({ compressionLevel: 0 })
        .toBuffer()
    ).toString("base64");
    const big = { ...png, data };
    expect(chatImagesSchema.safeParse([big]).success).toBe(true);
    expect(() => parseOrchestrationChatAction({ ...request, images: [big, big] })).toThrow(
      "672 KiB",
    );
  });
  it("recovers an interrupted Work Owner image ahead of held text and returns to format 1 after editing", () => {
    const session = new ChatSession(1);
    session.workstream = { id: randomUUID() };
    session.directNotes = [{ runId: "worker-1", text: "Use blue" }];
    const identity = {
      directoryId: randomUUID(),
      runId: "chat-1",
      provider: "claude",
      commandHash: "a".repeat(64),
    };
    const first = enqueue(session, request);
    enqueue(session, { text: "Later" });
    expect(savedChatOf(session, identity).format).toBe(2);
    claimQueued(session, first.id);
    const saved = savedChatOf(session, identity);
    expect(saved.format).toBe(2);
    expect(savedChatSchema.safeParse({ ...saved, format: 1 }).success).toBe(false);
    const restored = new ChatSession(2);
    takeSavedChat(restored, savedChatSchema.parse(JSON.parse(JSON.stringify(saved))));
    expect(restored.workstream).toEqual(session.workstream);
    expect(restored.directNotes).toEqual(session.directNotes);
    expect(restored.queueHeld).toBe(true);
    expect(restored.queue).toMatchObject([
      { id: first.id, state: "failed", error: expect.stringContaining("interrupted") },
      { text: "Later", state: "held" },
    ]);
    expect(takeQueued(restored, first.id).images).toEqual([png]);
    const textOnly = savedChatOf(restored, identity);
    expect(textOnly.format).toBe(1);
    expect(savedChatSchema.safeParse({ ...textOnly, format: 2 }).success).toBe(false);
    expect(JSON.stringify(textOnly)).not.toContain(png.data);
  });
  it("round-trips private project and Relay queues held with metadata-only views, and restores bytes for editing", async () => {
    const state = emptyQueue();
    const queued = enqueue(state, request);
    expect(claimQueued(state, queued.id)).toBe(queued);
    expect(queueView(state, false)).toEqual({});
    expect(() => claimQueued(state, queued.id)).toThrow("no longer in the queue");
    const root = await mkdtemp(join(tmpdir(), "image-queue-"));
    try {
      const store = new ChatStore(join(root, "project"));
      await store.save({
        format: 2,
        directoryId: randomUUID(),
        runId: "chat-1",
        provider: "claude",
        commandHash: "a".repeat(64),
        archived: false,
        selectedAt: 1,
        tasks: [],
        queue: savedQueue(state),
      });
      let saved: unknown;
      const io = {
        read: async () => saved,
        write: async (_path: string, value: unknown) => {
          saved = structuredClone(value);
        },
      };
      await new QueueFile("queue.json", io).save(new Map([["relay", state]]));
      const relay = await new QueueFile("queue.json", io).load();
      for (const queue of [(await store.load()).chats[0]?.queue, relay.get("relay")]) {
        const restored = emptyQueue();
        restoreQueue(restored, queue);
        resumeAfterSend(restored);
        expect(restored.queue[0]).toMatchObject({
          state: "failed",
          error: expect.stringContaining("interrupted"),
        });
        expect(restored.queueHeld).toBe(true);
        for (const summary of [false, true]) {
          const view = queueView(restored, summary);
          expect(view.queued?.[0]?.images?.[0]?.name).toBe(png.name);
          expect(JSON.stringify(view)).not.toContain(png.data);
        }
        expect(takeQueued(restored, queued.id).images).toEqual([png]);
        expect(restored.queue).toHaveLength(0);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("reopens image checkpoints without inflating the journal and preserves the previous Undo on refusal", async () => {
    const root = await mkdtemp(join(tmpdir(), "image-undo-"));
    try {
      const store = await ChatCheckpoints.open(root);
      const first = { runId: "chat", turn: 1, text: "", before: 0, taskCount: 0, images: [png] };
      const id = await store.begin(first);
      const second = await store.begin({ ...first, turn: 2 });
      await store.abandon(second);
      const restored = await ChatCheckpoints.open(root);
      expect(restored.undoTarget?.id).toBe(id);
      expect(await readFile(join(root, "state.json"), "utf8")).not.toContain(png.data);
      const original = await restored.restore(id, 1);
      expect(await restored.restoreImages(original)).toEqual([png]);
      await restored.complete(id);
      expect(restored.undoTarget).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
