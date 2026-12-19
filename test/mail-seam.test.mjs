import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LEGACY_SENDS,
  mailRoutes,
  mailSeamFailures,
  routeKeys,
  SEAM_SENDS,
  scanRepository,
  scanSource,
  senderBuilders,
} from "../scripts/check-mail-seam.mjs";

const builders = ["workerUpdatesSender", "briefSender", "automaticSender"];
const scan = (source) => scanSource(source, builders);

describe("scanning production sources for automatic conversation sends", () => {
  it("counts sendAutomatic, automatic origins, automatic builders and task sends", () => {
    expect(scan("await chats.sendAutomatic(session, text);").sends).toBe(1);
    expect(scan('emit({ type: "prompt", origin: "automatic" });').sends).toBe(1);
    expect(scan('this.send(session, text, "automatic", undefined, null);').sends).toBe(1);
    expect(scan("chat.reply(run.id, text, briefSender(from));").sends).toBe(1);
    expect(scan("await this.ports.sendTask(session, text, undefined, null);").sends).toBe(1);
  });

  it("ignores comments, type annotations, builder declarations and other uses of the word", () => {
    expect(
      scan(
        [
          "// chats.sendAutomatic(session, text)",
          "/* origin: 'automatic' */",
          'function send(origin?: "automatic" | PromptSender) {}',
          'const field = { origin: "automatic" | PromptSender };',
          "export function briefSender(from) {}",
          'this.repair(caseId, "automatic");',
        ].join("\n"),
      ).sends,
    ).toBe(0);
  });

  it("reads each postAutomatic route, null when it is not a string literal", () => {
    expect(
      scan(
        'mail.postAutomatic("worker.updates", to, payload); mail.postAutomatic(route, to, payload);',
      ).routes,
    ).toEqual(["worker.updates", null]);
    expect(scan("postAutomatic(route: MailRouteId, to: Address): void;").routes).toEqual([]);
  });

  it("reads the route ids from the MAIL_ROUTES table", () => {
    expect(
      routeKeys(
        [
          "export const MAIL_ROUTES = {",
          '  "worker.updates": { kind: "update", priority: 1, group: ["task"] },',
          "  schedules: { kind: 'timer', nested: { inner: 1 } },",
          "} as const;",
        ].join("\n"),
      ),
    ).toEqual(["worker.updates", "schedules"]);
    expect(routeKeys("export const OTHER = { a: 1 };")).toEqual([]);
  });
});

describe("the mail seam", () => {
  let base;
  afterEach(() => {
    if (base) rmSync(base, { recursive: true, force: true });
    base = undefined;
  });
  const tree = (files) => {
    base = mkdtempSync(join(tmpdir(), "mail-seam-"));
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(base, file)), { recursive: true });
      writeFileSync(join(base, file), text);
    }
    return base;
  };

  it("accepts the repository as it is", () => {
    expect(mailSeamFailures(scanRepository(), mailRoutes())).toEqual([]);
  });

  it("finds the automatic sender builders the repository exports", () => {
    expect(senderBuilders()).toEqual(
      expect.arrayContaining(["workerUpdatesSender", "specChatSender", "automaticSender"]),
    );
  });

  it("rejects a new direct automatic send outside the mailbox module", () => {
    const root = tree({
      "src/core/senders.ts": "export function briefSender() {}",
      "src/application/new-helper.ts": "chat.reply(run.id, text, briefSender());",
      "src/application/mail/deliver.ts": "chat.reply(run.id, text, briefSender());",
      "src/application/new-helper.test.ts": "chats.sendAutomatic(session, text);",
    });
    const failures = mailSeamFailures(scanRepository(root), [], {}, {});
    expect(failures).toEqual([
      expect.stringContaining(
        "src/application/new-helper.ts: 1 direct automatic send(s) to a conversation, 0 allowed",
      ),
    ]);
    expect(failures[0]).toContain("postAutomatic");
  });

  it("rejects an extra send in a seam file and asks for a lowered entry once one goes", () => {
    const seam = { "src/a.ts": { count: 2, reason: "seam" } };
    expect(mailSeamFailures({ "src/a.ts": { sends: 3, routes: [] } }, [], {}, seam)).toEqual([
      expect.stringContaining("3 direct automatic send(s) to a conversation, 2 allowed"),
    ]);
    expect(mailSeamFailures({ "src/a.ts": { sends: 1, routes: [] } }, [], {}, seam)).toEqual([
      expect.stringContaining("SEAM_SENDS allows 2 send(s) but 1 found"),
    ]);
  });

  it("fails while any legacy send is listed", () => {
    const legacy = { "src/a.ts": { count: 1, reason: "legacy" } };
    expect(mailSeamFailures({ "src/a.ts": { sends: 1, routes: [] } }, [], legacy, {})).toEqual([
      expect.stringContaining("src/a.ts: LEGACY_SENDS must be empty"),
    ]);
  });

  it("rejects an unknown or non-literal route and accepts a known one", () => {
    const root = tree({
      "src/contracts/mail-routes.ts": 'export const MAIL_ROUTES = { "worker.updates": {} };',
      "src/application/known.ts": 'mail.postAutomatic("worker.updates", to, payload);',
      "src/application/unknown.ts": 'mail.postAutomatic("nope", to, payload);',
      "src/application/computed.ts": "mail.postAutomatic(route, to, payload);",
    });
    const failures = mailSeamFailures(scanRepository(root), mailRoutes(root), {}, {});
    expect(failures).toHaveLength(2);
    expect(failures).toEqual(
      expect.arrayContaining([
        expect.stringContaining('src/application/unknown.ts: postAutomatic route "nope"'),
        expect.stringContaining(
          "src/application/computed.ts: postAutomatic is called with a non-literal route",
        ),
      ]),
    );
  });

  it("allows no route at all until the route table exists", () => {
    const root = tree({ "src/application/early.ts": 'mail.postAutomatic("worker.updates", to);' });
    expect(mailRoutes(root)).toEqual([]);
    expect(mailSeamFailures(scanRepository(root), mailRoutes(root), {}, {})).toEqual([
      expect.stringContaining('postAutomatic route "worker.updates" is not in MAIL_ROUTES'),
    ]);
  });

  it("keeps the legacy list empty: every automatic route goes through the mailbox", () => {
    expect(LEGACY_SENDS).toEqual({});
    expect(Object.isFrozen(LEGACY_SENDS)).toBe(true);
  });

  it("lists only sends that are not automatic mail as seams, each with a reason", () => {
    expect(Object.keys(SEAM_SENDS).sort()).toEqual([
      "src/application/host-chats.ts",
      "src/application/spec-chat-host.ts",
      "src/core/run.ts",
      "src/core/workflow-engine.ts",
    ]);
    for (const [file, site] of Object.entries(SEAM_SENDS)) {
      expect(file.startsWith("src/application/mail/"), file).toBe(false);
      expect(site.reason.trim(), file).not.toBe("");
      expect(Number.isInteger(site.count) && site.count > 0, file).toBe(true);
    }
  });
});
