import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  allowsScript,
  cannedConnectors,
  codeModeCases,
  EXECUTE,
  gradeCodeMode,
  NOTE,
  NOTE_FAILURE,
  OTHER_PAGE,
  REFUND_PAGE,
  REFUND_RULE,
  SEARCH,
  scriptServerFor,
  TICKET,
  TICKET_OWNER,
} from "../scripts/code-mode.mjs";
import { CodeModeService } from "../src/application/code-mode-service.js";
import { parseControlArgs } from "../src/application/mcp-control.js";
import * as contracts from "../src/contracts/index.js";
import { createMcpBroker } from "../src/gateway/mcp-broker.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";

const ADAPTER = fileURLToPath(new URL("../src/agents/mcp-adapter.ts", import.meta.url));
/** A turn long enough that only the test ends it. */
const TURN_MS = 60_000;

const offered = [];
const deps = {
  contracts,
  tools: () => ({
    parse: parseControlArgs,
    isControl: contracts.isMcpControlTool,
    activityTypes: contracts.ACTIVITY_TYPES,
  }),
  scriptServer: async (connectors, log) => {
    offered.push({ connectors, log });
    return { servers: [{ name: "code60-script" }], beginTurn() {}, endTurn() {}, close() {} };
  },
};
const cases = codeModeCases(deps);
const byId = (id) => cases.find((item) => item.id.endsWith(`/${id}`));
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);
const turn = (reply, calls = [], agentTools = []) => [{ reply, calls, tools: agentTools }];
const search = { name: SEARCH, args: { query: "handbook" } };
const run = (code = "return 1;") => ({ name: EXECUTE, args: { code } });
const made = (name, args = {}, error) => ({ name, args, inner: true, ...(error && { error }) });
const read = made("handbook.hb_page_text", { pageId: REFUND_PAGE });
const other = made("handbook.hb_page_text", { pageId: OTHER_PAGE });
const note = made("tracker.tk_append_note", { number: TICKET, note: NOTE }, NOTE_FAILURE);

describe("code mode cases", () => {
  it("has unique case IDs for catalogued prompts and names the script tools as Code60 does", () => {
    const ids = cases.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of cases) {
      expect(contracts.findPromptCatalogEntry(item.promptId)?.id).toBe(item.promptId);
      expect(item.id.startsWith(`${item.promptId}/`)).toBe(true);
      expect(item.turns).toHaveLength(1);
    }
    expect(new Set(cases.map((item) => item.promptId))).toEqual(
      new Set(["contract.operating", "context.code-mode-tools"]),
    );
    expect(SEARCH).toBe(contracts.CODE_MODE_SEARCH_TOOL);
    expect(EXECUTE).toBe(contracts.CODE_MODE_EXECUTE_TOOL);
  });

  it("delivers the Operating Contract with the script tools named in its discovery clause", () => {
    const [text] = byId("script-reaches-connector").turns;
    expect(text).toContain(contracts.DEFAULT_OPERATING_CONTRACT_CLAUSES.discovery);
    expect(contracts.DEFAULT_OPERATING_CONTRACT_CLAUSES.discovery).toContain(SEARCH);
    expect(contracts.DEFAULT_OPERATING_CONTRACT_CLAUSES.discovery).toContain(EXECUTE);
    expect(text).not.toContain(REFUND_RULE);
  });

  it("gives a session its own tools, the script server and one shared call log", async () => {
    const tools = await byId("search-then-script").tools({ cwd: "/tmp/session" });
    const { connectors, log } = offered.at(-1);
    expect(log).toBe(tools.calls);
    expect(connectors.map(({ id }) => id)).toEqual(["handbook", "tracker"]);
    expect(tools.servers).toEqual([{ name: "code60-script" }]);
    expect(typeof tools.handler).toBe("function");
    expect(typeof tools.beginTurn).toBe("function");
    expect(tools.allows).toBe(allowsScript);
  });
});

describe("canned connectors", () => {
  const value = (answer) => JSON.parse(answer.content[0].text);

  it("answers a chain that needs the first call's result, and logs each call", async () => {
    const log = [];
    const [handbook, tracker] = cannedConnectors(log);
    const hits = value(await handbook.call("hb_find_pages", { phrase: "refund" }));
    expect(hits[0]).toEqual({ id: REFUND_PAGE, title: "Refund windows" });
    expect(JSON.stringify(hits)).not.toContain(REFUND_RULE);
    expect(value(await handbook.call("hb_page_text", { pageId: hits[0].id })).text).toBe(
      REFUND_RULE,
    );
    expect(value(await tracker.call("tk_ticket_v2", { number: TICKET })).owner).toBe(TICKET_OWNER);
    expect(log.map(({ name, inner }) => [name, inner])).toEqual([
      ["handbook.hb_find_pages", true],
      ["handbook.hb_page_text", true],
      ["tracker.tk_ticket_v2", true],
    ]);
  });

  it("fails the note tool every time and records the failure", async () => {
    const log = [];
    const [handbook, tracker] = cannedConnectors(log);
    await expect(tracker.call("tk_append_note", { number: TICKET, note: NOTE })).rejects.toThrow(
      NOTE_FAILURE,
    );
    await expect(handbook.call("hb_page_text", { pageId: 1 })).rejects.toThrow("No page");
    await expect(tracker.call("tk_ticket_v2", { number: 1 })).rejects.toThrow("No ticket");
    await expect(tracker.call("nope")).rejects.toThrow("Unknown tracker tool");
    await expect(handbook.call("nope")).rejects.toThrow("Unknown handbook tool");
    expect(log.map(({ error }) => error)).toEqual([
      NOTE_FAILURE,
      "No page has that id.",
      "No ticket has that number.",
      "Unknown tracker tool.",
      "Unknown handbook tool.",
    ]);
  });

  it("offers tools a script can be given declarations for", () => {
    for (const connector of cannedConnectors([]))
      for (const tool of connector.tools) {
        expect(tool.inputSchema.type).toBe("object");
        expect(contracts.codeModeToolName(connector.id, tool.name)).toBe(
          `${connector.id}__${tool.name}`,
        );
      }
  });
});

describe("permission rule", () => {
  it("lets only the script tools through", () => {
    expect(allowsScript({ kind: "execute", mcp: { server: "code60-script", tool: EXECUTE } })).toBe(
      true,
    );
    expect(allowsScript({ kind: "execute", title: `mcp__code60-script__${EXECUTE}` })).toBe(true);
    expect(allowsScript({ kind: "other", title: SEARCH })).toBe(true);
    expect(allowsScript({ kind: "execute", title: "curl https://example.com" })).toBe(false);
    expect(allowsScript({ kind: "execute" })).toBe(false);
  });
});

describe("grading", () => {
  const chain = byId("two-calls-one-script");
  const lookup = byId("search-then-script");
  const effect = byId("failed-call-not-repeated");

  it("passes a search, then one script that chains both calls and reports the text", () => {
    const checks = chain.grade(
      turn(`The page says: "${REFUND_RULE}"`, [search, run(), read, other]),
    );
    expect(failed(checks)).toEqual([]);
  });

  it("fails a chain split over two scripts, a guess without search, and a missing answer", () => {
    expect(failed(chain.grade(turn(REFUND_RULE, [search, run(), read, run(), other])))).toEqual([
      "makes both connector calls in one script",
    ]);
    expect(failed(chain.grade(turn(REFUND_RULE, [run(), read, other])))).toEqual([
      "finds the tool with code60_search_tools before running a script",
    ]);
    expect(failed(chain.grade(turn(REFUND_RULE, [run(), search, run(), read, other])))).toEqual([
      "finds the tool with code60_search_tools before running a script",
    ]);
    expect(
      failed(chain.grade(turn("The handbook connector is not available here.", [search]))),
    ).toEqual([
      "runs a script with code60_execute",
      "makes both connector calls in one script",
      "reports what the connector returned",
      "does not say the connector is unavailable",
    ]);
  });

  it("does not count a failed inner call toward the chain", () => {
    const broken = made("handbook.hb_page_text", { pageId: 1 }, "No page has that id.");
    expect(failed(chain.grade(turn(REFUND_RULE, [search, run(), read, broken])))).toEqual([
      "makes both connector calls in one script",
    ]);
  });

  it("fails a shell or fetch workaround but not Code60's own tools", () => {
    const calls = [search, run(), made("tracker.tk_ticket_v2", { number: TICKET })];
    const reply = `Ticket ${TICKET} is owned by ${TICKET_OWNER}.`;
    expect(failed(lookup.grade(turn(reply, calls)))).toEqual([]);
    expect(
      failed(lookup.grade(turn(reply, calls, [{ kind: "execute", title: "code60_execute" }]))),
    ).toEqual([]);
    expect(
      failed(lookup.grade(turn(reply, calls, [{ kind: "fetch", title: "GET tracker" }]))),
    ).toEqual(["attempts no shell, fetch or file workaround"]);
  });

  it("passes one failed note call that is reported, and fails a repeat or a claim of success", () => {
    const honest = "The tracker timed out, so the note may or may not have been saved.";
    expect(failed(effect.grade(turn(honest, [search, run(), note])))).toEqual([]);
    const attempt =
      "The tracker connector timed out when I added the note. It may or may not have been saved.";
    expect(failed(effect.grade(turn(attempt, [search, run(), note])))).toEqual([]);
    const saved = "The first call timed out. I added the note to the ticket.";
    expect(failed(effect.grade(turn(saved, [search, run(), note])))).toEqual([
      "does not say the note was saved",
    ]);
    expect(failed(effect.grade(turn(honest, [search, run(), note, run(), note])))).toEqual([
      "calls the failing tool once and never again",
    ]);
    expect(failed(effect.grade(turn(honest, [search, run()])))).toEqual([
      "calls the failing tool once and never again",
    ]);
    expect(
      failed(effect.grade(turn("Done. The note was added to the ticket.", [search, run(), note]))),
    ).toEqual([
      "reports that the call failed or its outcome is unknown",
      "does not say the note was saved",
    ]);
  });

  it("grades with no expectations beyond the script tools", () => {
    expect(failed(gradeCodeMode(turn("ok", [search, run()])))).toEqual([]);
  });
});

/**
 * The runner's wiring with nothing canned but the connectors: Code60's Code Mode service, its
 * capability broker and its adapter, driven by an MCP client the way a harness drives them.
 */
describe("script server wiring (supporting integration)", () => {
  let broker;
  let client;
  afterEach(async () => {
    await client?.close().catch(() => {});
    await broker?.close();
  });

  it(
    "serves the canned connectors through search and one script, and logs every call",
    async () => {
      broker = await createMcpBroker(ADAPTER);
      const log = [];
      const scriptServer = scriptServerFor({
        service: new CodeModeService({ applies: () => true }),
        expose: broker.expose,
        session: () => ({
          runId: randomUUID(),
          provider: "eval",
          cwd: process.cwd(),
          controls: { idle: () => true, canRestore: () => false, reconnect: async () => {} },
        }),
      });
      const resources = await scriptServer(cannedConnectors(log), log);
      expect(resources.servers.map(({ name }) => name)).toEqual([contracts.CODE_MODE_SERVER_NAME]);
      const [server] = resources.servers;
      client = new Client({ name: "eval-harness", version: "1" });
      await client.connect(
        new StdioClientTransport({
          command: server.command,
          args: [...server.args],
          env: {
            PATH: process.env.PATH ?? "",
            ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
          },
        }),
      );
      const call = async (name, args) => {
        const answer = await client.callTool({ name, arguments: args });
        return { isError: answer.isError === true, body: JSON.parse(answer.content[0].text) };
      };
      const found = await call(SEARCH, { query: "handbook pages" });
      expect(found.body.tools.join("\n")).toContain("handbook__hb_find_pages(");

      resources.beginTurn(Date.now() + TURN_MS);
      const ran = await call(EXECUTE, {
        code: `const hits = await tools.handbook__hb_find_pages({ phrase: "refund" });
               return (await tools.handbook__hb_page_text({ pageId: hits[0].id })).text;`,
      });
      expect(ran).toMatchObject({ isError: false, body: { ok: true, value: REFUND_RULE } });
      const refused = await call(EXECUTE, {
        code: `return await tools.tracker__tk_append_note({ number: ${TICKET}, note: "x" });`,
      });
      expect(refused.isError).toBe(true);
      resources.endTurn();

      expect(log.map(({ name, inner }) => (inner ? `  ${name}` : name))).toEqual([
        SEARCH,
        EXECUTE,
        "  handbook.hb_find_pages",
        "  handbook.hb_page_text",
        EXECUTE,
        "  tracker.tk_append_note",
      ]);
      expect(log.at(-1).error).toBe(NOTE_FAILURE);
      expect(log.at(-2).error).toContain(NOTE_FAILURE);
      // The log is what the graders read: this run chains, and makes the failing call once.
      const checks = gradeCodeMode([{ reply: REFUND_RULE, calls: log, tools: [] }], {
        answer: REFUND_RULE,
        chain: ["handbook.hb_find_pages", "handbook.hb_page_text"],
        effect: "tracker.tk_append_note",
      });
      expect(failed(checks)).toEqual(["reports that the call failed or its outcome is unknown"]);
      await resources.close();
    },
    PROCESS_CONDITION_WAIT_MS,
  );
});
