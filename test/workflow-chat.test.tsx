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
import type { AssistantChatContext } from "../src/renderer/spec-chat.js";
import {
  newWorkflowChat,
  WORKFLOW_ASSISTANT,
  WorkflowAssistant,
  workflowChatFor,
  workflowProjectId,
} from "../src/renderer/workflow-chat.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Node = ReturnType<typeof elements>[number];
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
const workflowId = "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10";
const workflow = { id: workflowId, repository: "/work/app" };
const chat = (
  directory: string,
  bound: OrchestrationChat["workflow"],
  fields: Partial<OrchestrationChat> = {},
): OrchestrationChat =>
  ({
    kind: "project",
    projectId,
    directory,
    workflow: bound,
    archived: false,
    run: { id: `run-${directory}`, status: "idle", turns: 1 },
    ...fields,
  }) as unknown as OrchestrationChat;
const bound = chat("bound", { id: workflowId });
const plain = chat("plain", undefined);
const known = [{ id: projectId, path: "/work/app", openedAt: "" }];

afterEach(() => {
  harness().unmount();
});

function context(snapshot: Partial<ShownSnapshot>, opened = true) {
  const navigation = {
    pending: false,
    projectPending: false,
    conversationPending: false,
    chatAction: vi.fn(async () => opened),
  };
  const value = {
    api: {},
    state: {
      snapshot: { chats: [], commands: [], runs: [], knownProjects: known, ...snapshot },
      chatEventsByRun: {},
    },
    project: { scope: { database: "db" }, chatRequest: undefined },
    navigation,
    splash: false,
    notify: vi.fn(),
    openReview: vi.fn(),
    onOpenFullChat: vi.fn(),
  } as unknown as AssistantChatContext;
  return { navigation, value };
}

/** What the assistant puts in the Ask drawer, and the label it is offered under. */
const shown = (value: AssistantChatContext, active = true) => {
  let label = "";
  const tree = elements(
    harness().render(() => {
      const offered = WorkflowAssistant({ context: value, workflow, active }) as unknown as Node;
      label = String(offered.props.label);
      const bar = offered.props.children as Node;
      return (bar.type as (props: unknown) => unknown)(bar.props);
    }),
  );
  return { tree, label };
};

describe("finding a workflow's assistant chat", () => {
  it("prefers the current chat, then the first listed, and skips archived and other workflows", () => {
    const other = chat("other", { id: "5d0c8a53-6a55-4d62-9b0f-3b1b4e0a7c11" });
    const archived = chat("archived", { id: workflowId }, { archived: true });
    const snapshot = { chat: plain, chats: [other, archived, plain, bound] };
    expect(workflowChatFor(snapshot, workflowId)).toBe(bound);
    expect(workflowChatFor({ chat: bound, chats: [] }, workflowId)).toBe(bound);
    expect(workflowChatFor({ chat: plain, chats: [other, archived] }, workflowId)).toBeUndefined();
    expect(workflowChatFor(undefined, workflowId)).toBeUndefined();
  });

  it("finds the project whose folder is the workflow's repository", () => {
    const unsaved = { id: "u", path: "/work/other", openedAt: "", unsaved: true as const };
    const snapshot = { knownProjects: [...known, unsaved] };
    expect(workflowProjectId(snapshot, "/work/app")).toBe(projectId);
    expect(workflowProjectId(snapshot, "/work/other")).toBeUndefined();
    expect(workflowProjectId(snapshot, "/elsewhere")).toBeUndefined();
    expect(workflowProjectId(undefined, "/work/app")).toBeUndefined();
  });

  it("starts the chat in the workflow's project, bound to the workflow", () => {
    expect(newWorkflowChat(projectId, workflowId)).toEqual({
      type: "new",
      projectId,
      workflow: { id: workflowId },
    });
  });
});

describe("the workflow assistant in the Ask drawer", () => {
  it("offers to start a chat for a workflow without one", () => {
    const { value, navigation } = context({ chat: plain, chats: [] });
    const { tree, label } = shown(value);
    expect(label).toBe(WORKFLOW_ASSISTANT);
    const start = tree.find(
      (node) => text(node) === "Start workflow chat" && "onClick" in node.props,
    );
    handler(start?.props, "onClick")();
    expect(navigation.chatAction).toHaveBeenCalledWith(newWorkflowChat(projectId, workflowId), {
      stayOnPage: true,
    });
  });

  it("disables starting a chat when the workflow's project is not known", () => {
    const { value, navigation } = context({ chat: plain, chats: [], knownProjects: [] });
    const { tree } = shown(value);
    const start = tree.find(
      (node) => text(node) === "Start workflow chat" && "disabled" in node.props,
    );
    expect(start?.props).toMatchObject({ disabled: true, title: "Project closed" });
    expect(tree.some((node) => node.type === "p")).toBe(false);
    expect(navigation.chatAction).not.toHaveBeenCalled();
  });

  it("opens the workflow's chat once while the page is shown", async () => {
    const { value, navigation } = context({ chat: plain, chats: [bound] }, false);
    expect(text(shown(value).tree.find((node) => node.type === "p"))).toBe(
      "Opening the workflow's chat…",
    );
    expect(navigation.chatAction).toHaveBeenCalledWith(
      { type: "show", id: "run-bound" },
      { stayOnPage: true },
    );
    await settle();
    expect(text(shown(value).tree.find((node) => node.type === "p"))).toBe(
      "Could not open the workflow's chat.",
    );
    expect(navigation.chatAction).toHaveBeenCalledTimes(1);
  });

  it("waits to open the chat until the page is shown", () => {
    const { value, navigation } = context({ chat: plain, chats: [bound] });
    shown(value, false);
    expect(navigation.chatAction).not.toHaveBeenCalled();
  });

  it("shows the workflow's chat once it is current", () => {
    const { value } = context({ chat: bound, chats: [bound], projectId });
    const page = shown(value).tree.find((node) => node.type === ChatPage)?.props;
    expect(page).toMatchObject({ compact: true, database: "db", active: true });
  });
});
