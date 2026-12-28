import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ApplicationClient,
  DesktopRun,
  DetailFrame,
  OrchestrationChat,
} from "../src/bridge/index.js";
import type { RunEvent } from "../src/core/index.js";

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

import type { AppPagesProps } from "../src/renderer/app-page-props.js";
import {
  CampaignAgentChatModal,
  type CampaignAgentChatModalProps,
  type CampaignHomeAgentTarget,
} from "../src/renderer/campaigns/campaign-agent-chat-modal.js";
import { ChatPage } from "../src/renderer/chat-page.js";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { Modal } from "../src/renderer/modal.js";
import type { ReviewPreview } from "../src/renderer/review-actions.js";
import { WorkerChat } from "../src/renderer/worker-chat.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

async function renderModal(props: CampaignAgentChatModalProps) {
  harness().render(() => CampaignAgentChatModal(props));
  await settle();
  harness().render(() => CampaignAgentChatModal(props));
  await settle();
  return harness().render(() => CampaignAgentChatModal(props));
}

const byType = (tree: unknown, type: unknown) =>
  elements(tree).filter((node) => node.type === type);

const baseApi = (overrides: Partial<ApplicationClient> = {}): ApplicationClient =>
  ({
    action: vi.fn(async () => []),
    customAgent: vi.fn(async () => ({})),
    ...overrides,
  }) as unknown as ApplicationClient;

const baseState = (
  overrides: Partial<NonNullable<AppPagesProps["state"]>["snapshot"]> = {},
): NonNullable<AppPagesProps["state"]> =>
  ({
    snapshot: {
      database: "/db",
      databaseEpoch: 3,
      projectId: "proj-1",
      chats: [],
      runs: [],
      workers: [],
      liveIds: [],
      customAgents: [],
      commands: [],
      reviews: [],
      ...overrides,
    },
    events: {},
    chatEventsByRun: {},
  }) as unknown as NonNullable<AppPagesProps["state"]>;

const baseProps = (
  target: CampaignHomeAgentTarget,
  overrides: Partial<CampaignAgentChatModalProps> = {},
): CampaignAgentChatModalProps => ({
  target,
  api: baseApi(),
  state: baseState(),
  runs: [],
  database: "/db",
  providers: [],
  selectionPending: false,
  onEnsureOwner: vi.fn(async () => {}),
  onOpenFullChat: vi.fn(),
  onReview: vi.fn(),
  onRevisionPreview: vi.fn(),
  onFileAction: vi.fn(),
  onCopied: vi.fn(),
  onClose: vi.fn(),
  ...overrides,
});

afterEach(() => {
  harness().unmount();
});

describe("CampaignAgentChatModal", () => {
  it("opens a subagent worker chat in a large modal and loads its saved transcript", async () => {
    const savedEvents = [
      { type: "assistant", runId: "worker-1", text: "Export complete." },
    ] as unknown as RunEvent[];
    const action = vi.fn(async () => savedEvents);
    const run = {
      record: {
        id: "worker-1",
        agent: "codex",
        status: "finished",
        turns: 1,
        label: "Export writer",
        handle: { name: "calm-crane", animal: "crane", color: "blue" },
      },
    } as unknown as DesktopRun;
    const state = baseState({ runs: [run], workers: ["worker-1"], liveIds: [] });
    const tree = await renderModal(
      baseProps(
        { kind: "agent", campaignId: "w", runId: "worker-1", label: "Export writer" },
        { api: baseApi({ action }), state, runs: [run] },
      ),
    );
    const [modal] = byType(tree, Modal);
    expect(modal?.props.size).toBe("lg");
    expect(modal?.props.className).toBe("campaign-agent-chat-modal");
    expect(modal?.props.title).toBe("Export writer");
    const openFull = elements(modal?.props.headerActions).find(
      (node) => node.props.className === "campaign-agent-chat-modal-open-full",
    );
    expect(openFull?.props.children).toBe("Open in full Chat");
    const [workerChat] = byType(tree, WorkerChat);
    expect(workerChat?.props.run).toBe(run);
    expect(workerChat?.props.compact).toBe(true);
    expect(workerChat?.props.orchestrated).toBe(true);
    expect(workerChat?.props.events).toEqual(savedEvents);
    expect(action).toHaveBeenCalledWith({ type: "events", id: "worker-1" });
  });

  it("opens an existing Work Owner chat in the modal and streams conversation details", async () => {
    const ownerChat = {
      id: "chat-owner",
      kind: "project",
      projectId: "proj-1",
      generation: 1,
      campaign: { id: "w" },
      run: { id: "owner-run", status: "idle", pending: [] },
      events: [],
    } as unknown as OrchestrationChat;
    const streamedEvent = {
      type: "assistant",
      runId: "owner-run",
      text: "Status update.",
    } as unknown as RunEvent;
    let listener: ((frame: DetailFrame) => void) | undefined;
    const readDetails = vi.fn(
      async (req: { subscriptionId: string; scope: DetailFrame["scope"] }) => ({
        subscriptionId: req.subscriptionId,
        scope: req.scope,
        revision: 1,
        previousRevision: null,
        closed: false,
        payload: {
          kind: "conversation" as const,
          chat: { ...ownerChat, events: [{ revision: 1, event: streamedEvent }] },
        },
      }),
    );
    const api = baseApi({
      onDetails: vi.fn((fn) => {
        listener = fn;
        return () => {
          listener = undefined;
        };
      }),
      subscribeDetails: vi.fn(async () => {}),
      readDetails: readDetails as unknown as ApplicationClient["readDetails"],
      unsubscribeDetails: vi.fn(async () => {}),
    });
    const state = baseState({ chats: [ownerChat] });
    const onReview = vi.fn();
    const onOpenFullChat = vi.fn();
    const onClose = vi.fn();
    const tree = await renderModal(
      baseProps(
        { kind: "agent", campaignId: "w", runId: "owner-run", label: "Work Owner" },
        { api, state, onReview, onOpenFullChat, onClose },
      ),
    );
    expect(listener).toBeTypeOf("function");
    const [modal] = byType(tree, Modal);
    expect(modal?.props.title).toBe("Work Owner");
    const openFull = elements(modal?.props.headerActions).find(
      (node) => node.props.className === "campaign-agent-chat-modal-open-full",
    );
    if (!openFull) throw new Error("No Open in full Chat button");
    (openFull.props.onClick as () => void)();
    expect(onOpenFullChat).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    const [chatPage] = byType(tree, ChatPage);
    if (!chatPage) throw new Error("No ChatPage");
    expect(chatPage.props.compact).toBe(true);
    expect(chatPage.props.events).toEqual([streamedEvent]);
    // Clicking a review link inside the modal forwards it and closes the modal.
    (chatPage.props.onReview as (id: string) => void)("rev-1");
    expect(onReview).toHaveBeenCalledWith("rev-1");
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("ensures the Work Owner chat on demand when the campaign has no owner chat yet", async () => {
    const onEnsureOwner = vi.fn(async () => {});
    const tree = await renderModal(
      baseProps({ kind: "owner", campaignId: "w" }, { onEnsureOwner }),
    );
    expect(onEnsureOwner).toHaveBeenCalledWith("w");
    expect(byType(tree, ChatPage)).toHaveLength(0);
    expect(elements(tree).some((node) => node.props.role === "status")).toBe(true);
  });

  it("opens a custom assistant or side chat on demand and surfaces errors when opening fails", async () => {
    const customAgent = vi.fn(async () => {
      throw new Error("Could not open the side chat.");
    });
    const state = baseState({
      customAgents: [
        {
          id: "side-1",
          name: "Login fix",
          revision: 1,
          archived: false,
          campaign: "w",
        } as never,
      ],
    });
    const tree = await renderModal(
      baseProps(
        { kind: "assistant", campaignId: "w", assistantId: "side-1", label: "Login fix" },
        { api: baseApi({ customAgent }), state },
      ),
    );
    expect(customAgent).toHaveBeenCalledWith({ type: "open", id: "side-1" });
    const [modal] = byType(tree, Modal);
    expect(modal?.props.title).toBe("Login fix");
    const [notice] = byType(tree, ErrorNotice);
    expect(notice?.props.message).toBe("Could not open the side chat.");
  });

  it("forwards relay and project revision previews and closes the modal", async () => {
    const sideChat = {
      id: "chat-side",
      kind: "relay",
      conversationId: "conv-side",
      generation: 1,
      customAgentId: "side-1",
      run: { id: "side-run", status: "idle", pending: [] },
      events: [],
    } as unknown as OrchestrationChat;
    const state = baseState({
      chats: [sideChat],
      customAgents: [
        { id: "side-1", name: "Login fix", revision: 1, archived: false, campaign: "w" } as never,
      ],
    });
    const onRevisionPreview = vi.fn();
    const onFileAction = vi.fn();
    const onClose = vi.fn();
    const tree = await renderModal(
      baseProps(
        { kind: "assistant", campaignId: "w", assistantId: "side-1" },
        { state, onRevisionPreview, onFileAction, onClose },
      ),
    );
    const [chatPage] = byType(tree, ChatPage);
    if (!chatPage) throw new Error("No ChatPage");
    const relayPreview = {
      scope: { kind: "relay" },
      revisionId: "r1",
      title: "Diff",
    } as unknown as ReviewPreview;
    (chatPage.props.onRevisionPreview as (preview: ReviewPreview) => void)(relayPreview);
    expect(onRevisionPreview).toHaveBeenCalledWith(relayPreview);
    expect(onClose).toHaveBeenCalledTimes(1);

    const projectPreview = {
      scope: { kind: "review", reviewId: "rev-2" },
      revisionId: "r2",
      title: "Patch",
    } as unknown as ReviewPreview;
    (chatPage.props.onRevisionPreview as (preview: ReviewPreview) => void)(projectPreview);
    expect(onFileAction).toHaveBeenCalledWith({
      type: "revision",
      reviewId: "rev-2",
      revisionId: "r2",
      title: "Patch",
      scope: projectPreview.scope,
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
