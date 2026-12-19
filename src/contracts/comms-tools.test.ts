import { describe, expect, it } from "vitest";
import { MESSAGE_KINDS } from "./agent-routes.js";
import {
  COMMS_LIMITS,
  COMMS_TOOLS,
  isCommsTool,
  MCP_COMMS_TOOL_DEFINITIONS,
  parseCommsToolArgs,
  renderCommsToolText,
} from "./comms-tools.js";
import { isProjectTool, MCP_TOOL_DEFINITIONS, mcpToolsForRole } from "./mcp-tools.js";
import { findPromptCatalogEntry } from "./prompt-catalog.js";
import { isRelaySpecChatTool } from "./spec-chat-tools.js";
import { TOOL_KIND_PROMPTS } from "./tool-text.js";

const specId = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
const messageId = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const send = { address: `spec:${specId}`, kind: "request", text: "Revise the design." };
const roles = ["relay", "assistant", "project"] as const;

describe("the messaging tools (REQ-1.1, REQ-1.2)", () => {
  it("are code60_send and code60_reply, of kind comms", () => {
    expect(MCP_COMMS_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([...COMMS_TOOLS]);
    expect(COMMS_TOOLS).toEqual(["code60_send", "code60_reply"]);
    for (const tool of MCP_COMMS_TOOL_DEFINITIONS) {
      expect(tool).toMatchObject({ kind: "comms", readOnly: false, destructive: false });
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(isCommsTool(tool.name)).toBe(true);
      expect(MCP_TOOL_DEFINITIONS).toContain(tool);
    }
    expect(isCommsTool("code60_list_spec_chats")).toBe(false);
  });

  it("take an address, a kind and a text to send, and a message id and a text to reply", () => {
    const [sendTool, replyTool] = MCP_COMMS_TOOL_DEFINITIONS;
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
  });

  it("keep a message to 8,000 characters and a sender to 50 open requests", () => {
    expect(COMMS_LIMITS).toEqual({ message: 8_000, open: 50 });
  });
});

describe("who is offered the messaging tools (REQ-1.1, REQ-1.2, REQ-3.6)", () => {
  it.each(roles)("offers both to %s", (role) => {
    const names = mcpToolsForRole(role).map((tool) => tool.name);
    for (const name of COMMS_TOOLS) expect(names.filter((n) => n === name)).toHaveLength(1);
  });

  it("offers every role the same descriptions and arguments, but for the project a call names", () => {
    const offered = (role: (typeof roles)[number]) =>
      mcpToolsForRole(role).filter((tool) => isCommsTool(tool.name));
    expect(offered("project")).toEqual(MCP_COMMS_TOOL_DEFINITIONS);
    expect(offered("assistant")).toEqual(offered("relay"));
    for (const tool of offered("relay")) {
      const own = MCP_COMMS_TOOL_DEFINITIONS.find((definition) => definition.name === tool.name);
      expect(tool.description).toBe(own?.description);
      const { project, ...properties } = tool.inputSchema.properties as Record<string, unknown>;
      expect(project).toBeDefined();
      expect(properties).toEqual(own?.inputSchema.properties);
      expect(tool.inputSchema.required).toEqual(["project", ...(own?.inputSchema.required ?? [])]);
    }
  });

  it("names the project in Relay's call, like the other project tools", () => {
    for (const name of COMMS_TOOLS) expect(isProjectTool(name)).toBe(true);
  });

  it("leaves Relay the list of Work Owners, which points to code60_send (REQ-6.2)", () => {
    // That the earlier Relay message tool is in no role is checked in test/spec-chat-tools.test.ts.
    expect(MCP_TOOL_DEFINITIONS.map((tool) => tool.name).filter(isRelaySpecChatTool)).toEqual([
      "code60_list_spec_chats",
    ]);
    const relay = mcpToolsForRole("relay");
    const list = relay.find((tool) => tool.name === "code60_list_spec_chats");
    expect(list?.description).toContain("code60_send to spec:<specId>");
    expect(list?.description).toContain("comes back to you later as a turn of its own");
    expect(list?.description).toContain("message id, kind and age");
    expect(mcpToolsForRole("assistant").map((tool) => tool.name)).not.toContain(
      "code60_list_spec_chats",
    );
  });
});

describe("arguments (REQ-1.4)", () => {
  it("accepts a send, parsing its address and trimming its text", () => {
    expect(parseCommsToolArgs("code60_send", { ...send, text: "  Revise the design.\n" })).toEqual({
      address: { type: "spec", specId },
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
      "a spec address without a spec id",
      { ...send, address: "spec:7" },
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
    ["an argument the tool does not take", { ...send, specId }, "Unrecognized key"],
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
    expect(text).toContain("spec:<specId>");
    expect(text).toContain("message id");
    expect(text).not.toMatch(/—|--/);
  });
});
