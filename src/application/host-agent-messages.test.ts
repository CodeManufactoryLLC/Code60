import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostAgentMessages } from "./host-agent-messages.js";
import type { MailPost } from "./mailbox-store.js";
import { specStore } from "./plugins/index.js";
import { openProjectDatabase, type ProjectDatabase } from "./projects.js";
import type { SpecChats } from "./spec-chats.js";

type Ports = ReturnType<Parameters<typeof hostAgentMessages>[1]>;

const AT = "2026-12-18T00:00:00.000Z";

describe("hostAgentMessages", () => {
  let root: string;
  let database: ProjectDatabase;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "code60-host-agent-messages-"));
    database = openProjectDatabase(join(root, "app.sqlite"), true);
  });
  afterEach(async () => {
    database.close();
    await rm(root, { recursive: true, force: true });
  });

  /** A database that knows one project with one spec, open or not, and a fake Relay. */
  function harness(open: boolean) {
    database.record(root, AT);
    const specId = randomUUID();
    specStore(database.pluginStore()).create(root, {
      id: specId,
      title: "Spec",
      intent: "Do it.",
      requirements: [],
      design: null,
      plan: null,
      steps: {
        intent: { status: "draft" },
        requirements: { status: "empty" },
        design: { status: "empty" },
        plan: { status: "empty" },
      },
      context: [],
      revision: 1,
      createdAt: AT,
      updatedAt: AT,
    });
    const owner = { state: { workspace: open ? { dir: root } : undefined } };
    const scopes: unknown[] = [];
    const session = {};
    const specChats = {
      open: vi.fn(async () => session),
      free: vi.fn(() => false),
    };
    const relay = { incidentRelayReady: vi.fn(() => true) };
    const posts: MailPost[] = [];
    const mail = {
      post: (post: MailPost) => {
        posts.push(post);
        return { ...post, id: `mail-${posts.length}` };
      },
      list: () => [],
    };
    const ports = {
      database,
      projects: {
        find: (path: string) => (path === root ? owner : undefined),
        run: (runtime: unknown, operation: () => unknown) => {
          scopes.push(runtime);
          return operation();
        },
      },
      relay,
      mail: () => mail,
      closing: () => false,
      changed: vi.fn(),
    } as unknown as Ports;
    const messages = hostAgentMessages(specChats as unknown as SpecChats, () => ports);
    return { messages, specId, specChats, relay, owner, scopes, posts };
  }

  it("records in the connected database and reaches a Work Owner in its own project's scope", async () => {
    const h = harness(true);
    const result = await h.messages.send({ type: "relay" }, join(root, "."), {
      address: { type: "spec", specId: h.specId },
      kind: "request",
      text: "Write the Design step.",
    });
    expect(result.delivered).toBe("queued");
    expect(h.specChats.open).toHaveBeenCalledWith(h.specId);
    expect(h.scopes.every((scope) => scope === h.owner)).toBe(true);
    expect(h.scopes.length).toBeGreaterThan(0);
    // Posted to the Work Owner's lasting mailbox, from Relay's own address.
    expect(h.posts).toMatchObject([
      {
        from: "relay",
        to: `spec:${h.specId}`,
        kind: "request",
        trust: "data",
        text: expect.stringContaining(result.messageId),
      },
    ]);
    // The record names the project by the folder the database knows it by.
    expect(h.messages.openFor({ type: "relay" }, root)).toMatchObject([
      { id: result.messageId, project: root, to: `spec:${h.specId}` },
    ]);
    // A spec the project does not have is refused before any Work Owner is opened.
    h.specChats.open.mockClear();
    await expect(
      h.messages.send({ type: "relay" }, root, {
        address: { type: "spec", specId: randomUUID() },
        kind: "notice",
        text: "Hello.",
      }),
    ).rejects.toThrow("exists in this project");
    expect(h.specChats.open).not.toHaveBeenCalled();
    // The Work Owner's reply goes to the built-in Relay's mailbox, which nothing else holds.
    const reply = await h.messages.reply(
      { type: "chat", specId: h.specId },
      { messageId: result.messageId, text: "Done." },
    );
    expect(reply.delivered).toBe("now");
    expect(h.posts.at(-1)).toMatchObject({
      from: `spec:${h.specId}`,
      to: "relay",
      text: expect.stringContaining(`--- Reply from spec:${h.specId} ---`),
    });
  });

  it("refuses a send to a project that is not open, and records nothing", async () => {
    const h = harness(false);
    await expect(
      h.messages.send({ type: "relay" }, root, {
        address: { type: "spec", specId: h.specId },
        kind: "request",
        text: "Write it.",
      }),
    ).rejects.toThrow("That project is not open");
    expect(h.messages.openFor({ type: "relay" })).toEqual([]);
    expect(h.specChats.open).not.toHaveBeenCalled();
  });
});
