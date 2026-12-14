import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrchestrationChat } from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import { ChatPage } from "../src/renderer/chat-page.js";
import type { ShownSnapshot } from "../src/renderer/shown-view.js";
import {
  currentSpecChat,
  newSpecChat,
  type SpecChatContext,
  specChat,
  specChatFor,
  specChatReady,
} from "../src/renderer/spec-chat.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Node = ReturnType<typeof elements>[number];
/** A prop the test calls; fails the test when the node or the prop is missing. */
const handler = (props: Record<string, unknown> | undefined, name: string) => {
  const value = props?.[name];
  if (typeof value !== "function") throw new Error(`No ${name} handler`);
  return value as (...args: unknown[]) => unknown;
};
const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};
const text = (node: unknown): string =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";

const projectId = "01900000-0000-4000-8000-000000000020";
const specId = "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10";
const chat = (
  directory: string,
  spec: OrchestrationChat["spec"],
  fields: Partial<OrchestrationChat> = {},
): OrchestrationChat =>
  ({
    kind: "project",
    projectId,
    directory,
    spec,
    archived: false,
    run: { id: `run-${directory}`, status: "idle", turns: 1 },
    ...fields,
  }) as unknown as OrchestrationChat;

const bound = chat("bound", { id: specId });
const unbound = chat("unbound", {});
const plain = chat("plain", undefined);

afterEach(() => {
  harness().unmount();
});

describe("finding a spec's chat", () => {
  it("prefers the current chat, then the first listed, in the spec's project only", () => {
    const other = chat("other", { id: specId }, { projectId: "elsewhere" });
    const archived = chat("archived", { id: specId }, { archived: true });
    const snapshot = { chat: plain, chats: [other, archived, plain, unbound, bound] };
    expect(specChatFor(snapshot, projectId, specId)).toBe(bound);
    expect(specChatFor(snapshot, projectId, undefined)).toBe(unbound);
    expect(specChatFor({ chat: bound, chats: [] }, projectId, specId)).toBe(bound);
    expect(specChatFor(snapshot, "elsewhere", undefined)).toBeUndefined();
    expect(specChatFor(undefined, projectId, specId)).toBeUndefined();
  });

  it("names the current chat's spec, or new before it has one", () => {
    expect(currentSpecChat({ chat: bound }, projectId)).toBe(specId);
    expect(currentSpecChat({ chat: unbound }, projectId)).toBe("new");
    expect(currentSpecChat({ chat: plain }, projectId)).toBeNull();
    expect(currentSpecChat({ chat: bound }, "elsewhere")).toBeNull();
  });

  it("takes requests in the current chat when no turn is in progress", () => {
    const ready = (fields: Partial<OrchestrationChat>, run: object = {}) => {
      const value = chat(
        "bound",
        { id: specId },
        {
          ...fields,
          run: { id: "run-bound", status: "idle", turns: 1, ...run } as never,
        },
      );
      return specChatReady(value, { chat: value });
    };
    expect(specChatReady(bound, { chat: bound })).toBe(true);
    expect(specChatReady(bound, { chat: plain })).toBe(false);
    expect(specChatReady(undefined, { chat: bound })).toBe(false);
    // A session that ended (the backend restarted, say) starts again on the next message.
    expect(ready({}, { status: "finished", turns: 0 })).toBe(true);
    expect(ready({}, { status: "running" })).toBe(false);
    expect(ready({}, { status: "waiting" })).toBe(false);
    expect(ready({ restored: true }, { status: "running" })).toBe(true);
    expect(ready({}, { stopping: true })).toBe(false);
    expect(ready({}, { modeChanging: true })).toBe(false);
    expect(ready({ checkpoint: { phase: "undoing" } as never })).toBe(false);
  });

  it("starts a spec chat for a spec or for a new one", () => {
    expect(newSpecChat(projectId, specId)).toEqual({
      type: "new",
      projectId,
      spec: { id: specId },
    });
    expect(newSpecChat(projectId, undefined)).toEqual({ type: "new", projectId, spec: {} });
  });
});

function context(snapshot: Partial<ShownSnapshot>, opened = true) {
  const api = { orchestrationChatAction: vi.fn(async () => undefined) };
  const navigation = {
    pending: false,
    projectPending: false,
    conversationPending: false,
    chatAction: vi.fn(async () => opened),
  };
  const value = {
    api,
    state: { snapshot: { chats: [], commands: [], runs: [], ...snapshot }, chatEventsByRun: {} },
    project: { scope: { database: "db" }, chatRequest: undefined },
    navigation,
    splash: false,
    notify: vi.fn(),
    openReview: vi.fn(),
    onOpenFullChat: vi.fn(),
  } as unknown as SpecChatContext;
  return { api, navigation, value };
}

describe("the Specs page's chat port", () => {
  it("reports whether the spec's chat can take a request", () => {
    const { value } = context({ chat: bound, chats: [bound] });
    const port = specChat(value, true);
    expect(port.status(projectId, specId)).toBe("ready");
    expect(port.status(projectId, undefined)).toBe("none");
    expect(port.current(projectId)).toBe(specId);
    const other = specChat(context({ chat: plain, chats: [bound] }).value, true);
    expect(other.status(projectId, specId)).toBe("busy");
  });

  it("starts a chat only when the spec has none", async () => {
    const existing = context({ chat: plain, chats: [unbound] });
    await specChat(existing.value, true).start(projectId, undefined);
    expect(existing.navigation.chatAction).not.toHaveBeenCalled();
    const fresh = context({ chat: plain, chats: [] });
    await specChat(fresh.value, true).start(projectId, specId);
    expect(fresh.navigation.chatAction).toHaveBeenCalledWith(newSpecChat(projectId, specId), {
      stayOnPage: true,
    });
    const refused = context({ chat: plain, chats: [] }, false);
    await expect(specChat(refused.value, true).start(projectId, undefined)).rejects.toThrow(
      "Code60 could not start the chat.",
    );
  });

  it("sends a request to the spec's chat only when it is ready", async () => {
    const ready = context({ chat: bound, chats: [bound] });
    await specChat(ready.value, true).send(projectId, specId, "Write it.");
    expect(ready.api.orchestrationChatAction).toHaveBeenCalledWith({
      type: "send",
      id: "run-bound",
      text: "Write it.",
    });
    const busy = context({ chat: plain, chats: [bound] });
    await expect(specChat(busy.value, true).send(projectId, specId, "Write it.")).rejects.toThrow(
      "The spec chat is busy.",
    );
  });
});

describe("the chat bar", () => {
  const bar = (value: SpecChatContext, id: string | undefined, active = true) => {
    const element = specChat(value, active).bar(projectId, id) as unknown as Node;
    const component = element.type as (props: unknown) => unknown;
    // The assistant renders into the Ask drawer through a portal; render what it puts there.
    return elements(
      harness().render(() => {
        const offered = component(element.props) as Node;
        const shown = offered.props.children as Node;
        return (shown.type as (props: unknown) => unknown)(shown.props);
      }),
    );
  };

  it("offers to start a chat for a spec without one", () => {
    const { value, navigation } = context({ chat: plain, chats: [] });
    const tree = bar(value, specId);
    expect(text(tree.find((node) => node.type === "p"))).toBe(
      "This spec has no assistant chat yet. Start one to write and change its steps.",
    );
    const start = tree.find((node) => text(node) === "Start spec chat" && "onClick" in node.props);
    handler(start?.props, "onClick")();
    expect(navigation.chatAction).toHaveBeenCalledWith(newSpecChat(projectId, specId), {
      stayOnPage: true,
    });
    expect(text(bar(value, undefined).find((node) => node.type === "p"))).toBe(
      "Start a spec chat, then tell it what you want to build.",
    );
  });

  it("opens the spec's chat once while the page is shown", async () => {
    const { value, navigation } = context({ chat: plain, chats: [bound] }, false);
    let tree = bar(value, specId);
    expect(text(tree.find((node) => node.type === "p"))).toBe("Opening the spec's chat…");
    expect(navigation.chatAction).toHaveBeenCalledWith(
      { type: "show", id: "run-bound" },
      { stayOnPage: true },
    );
    await settle();
    tree = bar(value, specId);
    expect(text(tree.find((node) => node.type === "p"))).toBe("Could not open the spec's chat.");
    expect(navigation.chatAction).toHaveBeenCalledTimes(1);
  });

  it("waits to open the chat until the page is shown", () => {
    const { value, navigation } = context({ chat: plain, chats: [bound] });
    bar(value, specId, false);
    expect(navigation.chatAction).not.toHaveBeenCalled();
  });

  it("shows the spec's chat once it is current", () => {
    const { value } = context({ chat: bound, chats: [bound], projectId: projectId });
    const page = bar(value, specId).find((node) => node.type === ChatPage)?.props;
    expect(page).toMatchObject({ compact: true, database: "db", active: true });
    handler(page, "onCopied")();
    expect(value.notify).toHaveBeenCalledWith("Copied.");
    handler(page, "onReview")("review-1");
    expect(value.openReview).toHaveBeenCalledWith("review-1");
    expect(value.onOpenFullChat).toHaveBeenCalled();
  });
});
