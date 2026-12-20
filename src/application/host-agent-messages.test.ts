import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMail } from "./conversation-coordinator.js";
import { hostAgentMessages } from "./host-agent-messages.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";
import { specStore } from "./plugins/index.js";
import { openProjectDatabase, type ProjectDatabase } from "./projects.js";
import type { SpecChats } from "./spec-chats.js";

type Ports = ReturnType<Parameters<typeof hostAgentMessages>[1]>;

const AT = "2026-12-18T00:00:00.000Z";

describe("hostAgentMessages", () => {
  let root: string;
  let base: string;
  let database: ProjectDatabase;
  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "code60-host-agent-messages-")));
    root = join(base, "repository");
    database = openProjectDatabase(join(base, "app.sqlite"), true);
  });
  afterEach(async () => {
    database.close();
    await rm(base, { recursive: true, force: true });
  });

  /** A database that knows one project with one spec, open or not, a fake mailbox and Relay. */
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
    const posts: MailPost[] = [];
    const rows: MailRecord[] = [];
    const mailbox = {
      post: vi.fn((post: MailPost) => {
        posts.push(post);
        const row = { ...post, id: `mail-${posts.length}`, state: "waiting" } as MailRecord;
        rows.push(row);
        return row;
      }),
      list: vi.fn((address: string) => rows.filter((row) => row.to === address)),
    };
    const specChats = {
      open: vi.fn(async () => session),
      // The Work Owner posts the message to its own mailbox, as `SpecChats.agentMessage` does.
      agentMessage: vi.fn(async (_session: unknown, send: (mail: ChatMail) => unknown) => {
        send(mailbox as unknown as ChatMail);
        return "queued" as const;
      }),
    };
    const relay = { incidentRelayReady: vi.fn(() => true) };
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
      mailbox,
      closing: () => false,
      changed: vi.fn(),
    } as unknown as Ports;
    const messages = hostAgentMessages(specChats as unknown as SpecChats, () => ports);
    return { messages, specId, specChats, relay, mailbox, owner, scopes, posts };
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
    // Posted to the Work Owner's mailbox by its route, keyed by the record and its sender.
    expect(h.posts).toEqual([
      expect.objectContaining({
        from: "code60",
        to: `spec:${h.specId}`,
        kind: "request",
        trust: "data",
        text: expect.stringContaining(result.messageId),
        key: `agent-message:${result.messageId}:relay`,
      }),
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
    // The Work Owner's reply goes to the built-in Relay's mailbox.
    const reply = await h.messages.reply(
      { type: "chat", specId: h.specId },
      { messageId: result.messageId, text: "Done." },
    );
    expect(reply.delivered).toBe("now");
    expect(h.posts.at(-1)).toMatchObject({
      from: "code60",
      to: "relay",
      kind: "result",
      trust: "data",
      key: `agent-reply:${reply.messageId}:spec:${h.specId}`,
    });
    expect(h.posts.at(-1)?.text).toContain(`--- Reply from spec:${h.specId} ---`);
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
