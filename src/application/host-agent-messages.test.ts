import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostAgentMessages } from "./host-agent-messages.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";
import { agentMessageStore } from "./plugins/index.js";
import { openProjectDatabase, type ProjectDatabase } from "./projects.js";

type Ports = ReturnType<Parameters<typeof hostAgentMessages>[0]>;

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

  /**
   * A database and one workstream, whose project a send opens unless it cannot be; its Work Owner
   * has started. The mailbox and Relay are fakes.
   */
  function harness(options: { connected?: boolean; opens?: boolean } = {}) {
    const id = randomUUID();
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
    const session = {
      workstream: { id },
      archived: false,
      restored: false,
      run: { id: "run-owner" },
      chat: { runs: () => [{ id: "run-owner", status: "running" }] },
    };
    const owner = {
      closed: true,
      state: {
        workspace: { dir: root },
        conversations: {
          sessions: [{ archived: false, run: { id: "run-chat" } }, session],
          chatMail: () => ({ ...mailbox, open: () => rows }),
          scheduleUpdates: vi.fn(),
        },
      },
    };
    const scopes: unknown[] = [];
    const withProject = vi.fn(async (_id: string, operation: () => Promise<unknown>) => {
      if (options.opens === false) throw new Error("The project could not be opened");
      owner.closed = false;
      return operation();
    });
    const ports = {
      database: options.connected === false ? undefined : database,
      projects: {
        all: () => [owner],
        run: (runtime: unknown, operation: () => unknown) => {
          scopes.push(runtime);
          return operation();
        },
      },
      workstreams: () => ({
        active: () => [
          { id, title: "Checkout", project: root, projectId: "p1", working: true, pulls: [] },
        ],
      }),
      withProject,
      relay: { incidentRelayReady: () => true },
      mailbox,
      closing: () => false,
      changed: vi.fn(),
    } as unknown as Ports;
    return { messages: hostAgentMessages(() => ports), id, owner, scopes, posts, withProject };
  }

  it("records in the connected database and reaches a Work Owner in its own project's scope", async () => {
    const h = harness();
    const result = await h.messages.send({ type: "relay" }, base, {
      address: { type: "workstream", id: h.id },
      kind: "request",
      text: "Write the parser.",
    });
    expect(result.delivered).toBe("queued");
    expect(h.withProject).toHaveBeenCalledExactlyOnceWith("p1", expect.any(Function));
    expect(h.scopes.every((scope) => scope === h.owner)).toBe(true);
    expect(h.scopes.length).toBeGreaterThan(0);
    // Posted to the Work Owner's mailbox by its route, keyed by the record and its sender.
    expect(h.posts).toEqual([
      expect.objectContaining({
        from: "code60",
        to: "chat:run-owner",
        kind: "request",
        trust: "data",
        text: expect.stringContaining(result.messageId),
        key: `agent-message:${result.messageId}:relay`,
      }),
    ]);
    // The record names the workstream's own project.
    expect(agentMessageStore(database.pluginStore()).openFor("relay")).toMatchObject([
      { id: result.messageId, project: root, to: `workstream:${h.id}` },
    ]);
    expect(h.messages.listWorkstreams().workstreams).toMatchObject([
      { address: `workstream:${h.id}`, open: [{ messageId: result.messageId, kind: "request" }] },
    ]);
    // A workstream this database does not have is refused before any project is opened.
    h.withProject.mockClear();
    await expect(
      h.messages.send({ type: "relay" }, root, {
        address: { type: "workstream", id: randomUUID() },
        kind: "notice",
        text: "Hello.",
      }),
    ).rejects.toThrow("No open workstream");
    expect(h.withProject).not.toHaveBeenCalled();
    // The Work Owner's reply goes to the built-in Relay's mailbox.
    const reply = await h.messages.reply(
      { type: "chat", workstreamId: h.id },
      { messageId: result.messageId, text: "Done." },
    );
    expect(reply.delivered).toBe("now");
    expect(h.posts.at(-1)).toMatchObject({
      from: "code60",
      to: "relay",
      kind: "result",
      trust: "data",
      key: `agent-reply:${reply.messageId}:workstream:${h.id}`,
    });
    expect(h.posts.at(-1)?.text).toContain(`--- Reply from workstream:${h.id} ---`);
  });

  it("refuses a send when the project cannot be opened, and records nothing", async () => {
    const h = harness({ opens: false });
    await expect(
      h.messages.send({ type: "relay" }, root, {
        address: { type: "workstream", id: h.id },
        kind: "request",
        text: "Write it.",
      }),
    ).rejects.toThrow("The project could not be opened");
    expect(agentMessageStore(database.pluginStore()).openFor("relay")).toEqual([]);
    expect(h.posts).toEqual([]);
  });

  it("refuses a send while no database is connected", async () => {
    const h = harness({ connected: false });
    await expect(
      h.messages.send({ type: "relay" }, root, {
        address: { type: "workstream", id: h.id },
        kind: "request",
        text: "Write it.",
      }),
    ).rejects.toThrow("Connect to a database first");
    expect(h.withProject).not.toHaveBeenCalled();
    expect(h.posts).toEqual([]);
  });
});
