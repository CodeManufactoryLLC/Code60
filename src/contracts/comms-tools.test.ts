import { describe, expect, it } from "vitest";
import { MESSAGE_KINDS } from "./agent-routes.js";
import {
  COMMS_LIMITS,
  COMMS_TOOLS,
  isCommsTool,
  isRelayOnlyTool,
  MCP_COMMS_TOOL_DEFINITIONS,
  parseCommsToolArgs,
  renderCommsToolText,
} from "./comms-tools.js";
import { isProjectTool, MCP_TOOL_DEFINITIONS, mcpToolsForRole } from "./mcp-tools.js";
import { findPromptCatalogEntry } from "./prompt-catalog.js";
import { TOOL_KIND_PROMPTS } from "./tool-text.js";

const workstreamId = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
const messageId = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const send = { address: `workstream:${workstreamId}`, kind: "request", text: "Revise the design." };
const roles = ["relay", "assistant", "project"] as const;

describe("the messaging tools (REQ-1.1, REQ-1.2)", () => {
  it("are code60_send, code60_reply and the read-only code60_list_workstreams, of kind comms", () => {
    expect(MCP_COMMS_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([...COMMS_TOOLS]);
    expect(COMMS_TOOLS).toEqual(["code60_send", "code60_reply", "code60_list_workstreams"]);
    for (const tool of MCP_COMMS_TOOL_DEFINITIONS) {
      expect(tool).toMatchObject({
        kind: "comms",
        readOnly: tool.name === "code60_list_workstreams",
        destructive: false,
      });
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(isCommsTool(tool.name)).toBe(true);
      expect(MCP_TOOL_DEFINITIONS).toContain(tool);
    }
    expect(isCommsTool("code60_dispatch_agent")).toBe(false);
  });

  it("take an address, a kind and a text to send, a message id and a text to reply, and nothing to list", () => {
    const [sendTool, replyTool, listTool] = MCP_COMMS_TOOL_DEFINITIONS;
    expect(Object.keys(sendTool?.inputSchema.properties ?? {})).toEqual([
      "address",
      "kind",
      "text",
    ]);
    expect(sendTool?.inputSchema.required).toEqual(["address", "kind", "text"]);
    expect(sendTool?.inputSchema.properties.kind?.enum).toEqual([...MESSAGE_KINDS]);
    expect(sendTool?.inputSchema.properties.text?.maxLength).toBe(COMMS_LIMITS.message);
    expect(Object.keys(replyTool?.inputSchema.properties ?? {})).toEqual(["messageId", "text"]);
    expect(replyTool?.inputSchema.required).toEqual(["messageId", "text"]);
    expect(replyTool?.inputSchema.properties.text?.maxLength).toBe(COMMS_LIMITS.message);
    expect(listTool?.inputSchema.properties).toEqual({});
    expect(listTool?.inputSchema.required).toEqual([]);
    expect(parseCommsToolArgs("code60_list_workstreams", {})).toEqual({});
    expect(() => parseCommsToolArgs("code60_list_workstreams", { archived: true })).toThrow(
      "Unrecognized key",
    );
  });

  it("keep a message to 8,000 characters and a sender to 50 open requests", () => {
    expect(COMMS_LIMITS).toEqual({ message: 8_000, open: 50, pullRequests: 10 });
  });
});

describe("who is offered the messaging tools (REQ-1.1, REQ-1.2, REQ-3.6)", () => {
  it.each(roles)("offers sending and replying to %s", (role) => {
    const names = mcpToolsForRole(role).map((tool) => tool.name);
    for (const name of ["code60_send", "code60_reply"])
      expect(names.filter((n) => n === name)).toHaveLength(1);
  });

  it("offers every role the same descriptions and arguments, which name no project", () => {
    const shared = MCP_COMMS_TOOL_DEFINITIONS.filter((tool) => !isRelayOnlyTool(tool.name));
    expect(shared.map((tool) => tool.name)).toEqual(["code60_send", "code60_reply"]);
    for (const role of roles)
      expect(
        mcpToolsForRole(role).filter(
          (tool) => isCommsTool(tool.name) && !isRelayOnlyTool(tool.name),
        ),
      ).toEqual(shared);
    for (const name of COMMS_TOOLS) expect(isProjectTool(name)).toBe(false);
  });

  it("leaves Relay alone the list of workstreams, which points to code60_send (REQ-6.2)", () => {
    expect(MCP_TOOL_DEFINITIONS.map((tool) => tool.name).filter(isRelayOnlyTool)).toEqual([
      "code60_list_workstreams",
    ]);
    const list = mcpToolsForRole("relay").find((tool) => tool.name === "code60_list_workstreams");
    expect(list?.description).toContain("each one's address for code60_send");
    expect(list?.description).toContain("that have no reply yet");
    for (const role of ["assistant", "project"] as const)
      expect(mcpToolsForRole(role).map((tool) => tool.name)).not.toContain(
        "code60_list_workstreams",
      );
  });
});

describe("arguments (REQ-1.4)", () => {
  it("accepts a send, parsing its address and trimming its text", () => {
    expect(parseCommsToolArgs("code60_send", { ...send, text: "  Revise the design.\n" })).toEqual({
      address: { type: "workstream", id: workstreamId },
      kind: "request",
      text: "Revise the design.",
    });
    expect(parseCommsToolArgs("code60_send", { ...send, address: "relay" }).address).toEqual({
      type: "relay",
    });
    for (const kind of MESSAGE_KINDS)
      expect(parseCommsToolArgs("code60_send", { ...send, kind }).kind).toBe(kind);
  });

  it("accepts a reply, trimming its text", () => {
    expect(parseCommsToolArgs("code60_reply", { messageId, text: " Done. " })).toEqual({
      messageId,
      text: "Done.",
    });
  });

  it("accepts a text at the limit and refuses one over it", () => {
    const atLimit = "a".repeat(COMMS_LIMITS.message);
    expect(parseCommsToolArgs("code60_send", { ...send, text: atLimit }).text).toBe(atLimit);
    expect(parseCommsToolArgs("code60_reply", { messageId, text: atLimit }).text).toBe(atLimit);
    for (const call of [
      () => parseCommsToolArgs("code60_send", { ...send, text: `${atLimit}a` }),
      () => parseCommsToolArgs("code60_reply", { messageId, text: `${atLimit}a` }),
    ])
      expect(call).toThrow(
        "Invalid message at text: The text is over the limit of 8000 characters",
      );
  });

  it.each([
    [
      "an unknown address form",
      { ...send, address: "chat:1" },
      'at address: Unknown address "chat:1"',
    ],
    [
      "a workstream address without a workstream id",
      { ...send, address: "workstream:7" },
      "at address: Unknown address",
    ],
    [
      "an address that is not text",
      { ...send, address: 7 },
      "at address: Give the address as text",
    ],
    [
      "a missing address",
      { kind: "request", text: "Hello" },
      "at address: Give the address as text",
    ],
    [
      "an unknown kind",
      { ...send, kind: "order" },
      "at kind: Unknown kind: use request, question, notice",
    ],
    ["a missing kind", { address: "relay", text: "Hello" }, "at kind: Unknown kind"],
    ["an empty text", { ...send, text: "" }, "at text: The text is empty"],
    ["a text of spaces only", { ...send, text: " \n\t " }, "at text: The text is empty"],
    ["a text that is not text", { ...send, text: 5 }, "at text: Give the text as text"],
    ["an argument the tool does not take", { ...send, workstreamId }, "Unrecognized key"],
    ["no arguments", undefined, "at address"],
  ])("refuses a send with %s", (_what, args, message) => {
    expect(() => parseCommsToolArgs("code60_send", args)).toThrow(message);
    expect(() => parseCommsToolArgs("code60_send", args)).toThrow(/^Invalid message/);
  });

  it.each([
    [
      "a message id that is not a UUID",
      { messageId: "12", text: "Done." },
      "at messageId: Give the id",
    ],
    ["a missing message id", { text: "Done." }, "at messageId: Give the id"],
    ["an empty text", { messageId, text: "  " }, "at text: The text is empty"],
    ["an address", { messageId, text: "Done.", address: "relay" }, "Unrecognized key"],
  ])("refuses a reply with %s", (_what, args, message) => {
    expect(() => parseCommsToolArgs("code60_reply", args)).toThrow(message);
  });

  it("names the first problem, in the order the tool lists its arguments", () => {
    expect(() =>
      parseCommsToolArgs("code60_send", { address: "nobody", kind: "order", text: "" }),
    ).toThrow(/^Invalid message at address: /);
    expect(() =>
      parseCommsToolArgs("code60_send", { address: "relay", kind: "order", text: "" }),
    ).toThrow(/^Invalid message at kind: /);
    expect(() => parseCommsToolArgs("code60_reply", { messageId: "x", text: "" })).toThrow(
      /^Invalid message at messageId: /,
    );
  });

  it("never repeats the refused text in the error", () => {
    const secret = `token-${"z".repeat(COMMS_LIMITS.message)}`;
    let message = "";
    try {
      parseCommsToolArgs("code60_send", { ...send, text: secret });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("over the limit");
    expect(message).not.toContain("token-");
  });
});

describe("the catalog text", () => {
  it("is one line per tool, and what the prompt catalog shows for comms tools", () => {
    expect(renderCommsToolText().split("\n")).toEqual(
      MCP_COMMS_TOOL_DEFINITIONS.map((tool) => `${tool.name}: ${tool.description}`),
    );
    expect(TOOL_KIND_PROMPTS.comms).toBe("context.comms-tools");
    const entry = findPromptCatalogEntry("context.comms-tools");
    expect(entry?.editable).toBe(false);
    expect(entry?.editable === false && entry.builtInText).toBe(renderCommsToolText());
  });

  it("tells the model the address forms, the kinds and that a reply names its message", () => {
    const text = renderCommsToolText();
    expect(text).toContain("relay");
    expect(text).toContain("workstream:<id>");
    expect(text).toContain("message id");
    expect(text).not.toMatch(/—|--/);
  });
});
