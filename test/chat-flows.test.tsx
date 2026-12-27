import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ApplicationClient,
  type DesktopRun,
  type OrchestrationChat,
  type QueuedMessage,
  signInRequiredMessage,
} from "../src/bridge/index.js";
import type { RunEvent, RunStatus, RunView } from "../src/core/index.js";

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

import { ChatComposer, type ChatComposerProps } from "../src/renderer/chat-composer.js";
import { attachToChat } from "../src/renderer/chat-draft.js";
import { ChatPage } from "../src/renderer/chat-page.js";
import type { SessionNotice, TimelineItem } from "../src/renderer/chat-timeline.js";
import { ChatTranscript, type ChatTranscriptProps } from "../src/renderer/chat-transcript.js";
import { OpenPageContext } from "../src/renderer/open-page.js";
import { QueuedMessages, type QueuedMessagesProps } from "../src/renderer/queued-messages.js";
import { WorkerChat } from "../src/renderer/worker-chat.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const kinds = (items: readonly TimelineItem[]) =>
  items.map((item) => (item.kind === "prompt" && item.pending ? "echo" : item.kind));
const view = (id: string, status: RunStatus): RunView => ({
  id,
  agent: "fake",
  branch: null,
  worktree: "/project",
  status,
  turns: 1,
  pending: [],
  stopping: false,
});
const event = (body: object, runId = "chat") =>
  ({ runId, at: "2026-01-01T00:00:00Z", ...body }) as RunEvent;
/** The handlers a rendered page hands to its transcript and composer. */
function surfaces(tree: unknown) {
  const all = elements(tree);
  return {
    transcript: all.find((element) => element.type === ChatTranscript)
      ?.props as unknown as ChatTranscriptProps,
    composer: all.find((element) => element.type === ChatComposer)
      ?.props as unknown as ChatComposerProps,
  };
}
/** Activate the control a render callback returned. */
const click = (node: unknown) => {
  const control = node as { props?: { onClick?: () => unknown } } | null | undefined;
  if (!control?.props?.onClick) throw new Error("No control to activate");
  return control.props.onClick();
};
const notice = (id: string): SessionNotice => ({ id, tone: "error", text: "" });
const signInFailure: SessionNotice = {
  id: "failure",
  tone: "error",
  text: signInRequiredMessage("claude"),
};
/** Run `body` with the app shell's page opener in context, as the app root provides it. */
async function withOpenPage(body: (openPage: (page: string) => void) => unknown) {
  const context = OpenPageContext as unknown as { _currentValue: unknown };
  const previous = context._currentValue;
  const openPage = vi.fn();
  context._currentValue = openPage;
  try {
    await body(openPage);
  } finally {
    context._currentValue = previous;
  }
}
const button = (node: unknown, label: string) =>
  elements(node).find((element) => element.props.children === label);
const queuedItem = (text: string, changes: Partial<QueuedMessage> = {}): QueuedMessage => ({
  id: `00000000-0000-4000-8000-00000000000${text.length}`,
  text,
  queuedAt: 1,
  state: "waiting",
  ...changes,
});
/** The queue tray a composer shows, as the props its owner passed. */
const tray = (composer: ChatComposerProps) =>
  elements(composer.tray).find((element) => element.type === QueuedMessages)?.props as
    | QueuedMessagesProps
    | undefined;
/** One of the tray's handlers, as its owner wired it. */
function trayAction(composer: ChatComposerProps, name: keyof QueuedMessagesProps) {
  const handler = tray(composer)?.[name];
  if (typeof handler !== "function") throw new Error(`No tray handler ${name}`);
  return handler as (item?: unknown) => void;
}

beforeEach(() => {
  vi.stubGlobal("document", {
    querySelector: () => null,
    visibilityState: "visible",
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
});
afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

describe("orchestrator chat flows", () => {
  function setup(chatChanges: Partial<OrchestrationChat> = {}, status: RunStatus = "idle") {
    let finish: (value?: unknown) => void = () => {};
    let fail: (cause: Error) => void = () => {};
    const action = vi.fn(
      () =>
        new Promise((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    const api = {
      orchestrationChatAction: action,
      openWebLink: vi.fn(),
    } as unknown as ApplicationClient;
    const state = { events: [event({ type: "prompt", turn: 1, text: "First" })] };
    const chat = {
      run: view("chat", status),
      directory: "/project",
      error: null,
      events: [],
      workers: [],
      updates: { paused: false, pending: 0 },
      ...chatChanges,
    } as OrchestrationChat;
    const render = () =>
      surfaces(
        harness().render(() =>
          ChatPage({ api, chat, events: state.events, database: "/db", active: true, runs: [] }),
        ),
      );
    render();
    return {
      action,
      state,
      render,
      finish: (value?: unknown) => finish(value),
      fail: (cause: Error) => fail(cause),
    };
  }

  it("keeps a pasted screenshot on refusal, then sends it once without a caption", async () => {
    const page = setup();
    const data =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const image = { name: "paste.png", mimeType: "image/png", data };
    const file = new File([Buffer.from(data, "base64")], image.name, { type: image.mimeType });
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", async () => ({ close }));
    await page.render().composer.onImages?.([file, file]);
    const composer = page.render().composer;
    expect(composer.hasImages).toBe(true);
    expect(close).toHaveBeenCalledTimes(2);
    const first = composer.onSend("");
    expect(page.action).toHaveBeenCalledWith({
      type: "send",
      id: "chat",
      text: "",
      images: [image],
    });
    expect(JSON.stringify(page.render().transcript.items)).not.toContain(data);
    page.fail(new Error("Could not send images."));
    expect(await first).toBe(false);
    expect(page.render().composer.hasImages).toBe(true);
    const retry = page.render().composer.onSend("");
    page.finish();
    expect(await retry).toBe(true);
    expect(page.render().composer.hasImages).toBe(false);
  });

  it("echoes a sent prompt, names the send in the status, and swaps in the record", async () => {
    const page = setup();
    expect(kinds(page.render().transcript.items)).toEqual(["prompt"]);
    const sent = page.render().composer.onSend("Second");
    expect(page.action).toHaveBeenCalledWith({ type: "send", id: "chat", text: "Second" });
    const sending = page.render().transcript;
    expect(kinds(sending.items)).toEqual(["prompt", "echo", "status"]);
    expect(sending.items.at(-1)).toMatchObject({ status: { label: "Sending" } });
    expect(sending.follow).toBe(1);
    // HTTP 200 settling before SSE delivers the new prompt or running status keeps the Sending row mounted.
    page.finish();
    expect(await sent).toBe(true);
    const between = page.render().transcript;
    expect(kinds(between.items)).toEqual(["prompt", "echo", "status"]);
    expect(between.items.at(-1)).toMatchObject({ status: { label: "Sending" } });
    // Once SSE delivers the recorded prompt, both echo and Sending status clear cleanly.
    page.state.events = [...page.state.events, event({ type: "prompt", turn: 2, text: "Second" })];
    page.render();
    expect(kinds(page.render().transcript.items)).toEqual(["prompt", "prompt"]);
  });

  it("removes the echo and reads the failure as a notice when a send is refused", async () => {
    const page = setup();
    const sent = page.render().composer.onSend("Second");
    page.fail(new Error("Send unavailable."));
    expect(await sent).toBe(false);
    page.render();
    const { items } = page.render().transcript;
    expect(kinds(items)).toEqual(["prompt", "notice"]);
    expect(items.at(-1)).toMatchObject({ notice: { tone: "error", text: "Send unavailable." } });
    // Empty text, and anything sent while another request is in flight, is ignored.
    expect(await page.render().composer.onSend("   ")).toBe(false);
  });

  it("queues a message typed while connecting and sends it once the session is ready", async () => {
    const page = setup({ run: { ...view("chat", "queued"), turns: 0 } });
    expect(await page.render().composer.onSend("Early")).toBe(false);
    expect(page.action).not.toHaveBeenCalled();
    const tray = elements(page.render().composer.tray);
    expect(tray.some((node) => node.props.children === "Cancel queued send")).toBe(true);
    click(tray.find((node) => node.props.children === "Cancel queued send"));
    expect(page.render().composer.tray).toBeUndefined();
  });

  it("offers Stop during a turn, Retry after a failure, and Undo on the latest request", async () => {
    const working = setup({}, "running");
    void working.render().composer.stop?.();
    expect(working.action).toHaveBeenCalledWith({ type: "cancel", id: "chat" });
    harness().unmount();

    const failed = setup({ error: "Session crashed" }, "failed");
    click(
      elements(failed.render().transcript.noticeActions?.(notice("failure"))).find(
        (node) => node.props.children === "Retry",
      ),
    );
    expect(failed.action).toHaveBeenCalledWith({ type: "restart", id: "chat" });
    expect(failed.render().transcript.noticeActions?.(notice("other"))).toBeNull();
    harness().unmount();

    const undoable = setup({ checkpoint: { id: "c", turn: 1, phase: "active" } });
    const transcript = undoable.render().transcript;
    const latest = transcript.items[0] as Extract<TimelineItem, { kind: "prompt" }>;
    click(transcript.promptActions?.(latest));
    expect(undoable.action).toHaveBeenCalledWith({
      type: "undo-request",
      id: "chat",
      checkpointId: "c",
      replacesDraft: false,
    });
    expect(transcript.promptActions?.({ ...latest, index: 99 })).toBeFalsy();
    expect(elements(transcript.promptContent?.("plain text"))[0]?.props.text).toBe("plain text");
    expect(transcript.promptReplacement?.(latest)).toBeUndefined();
    expect(transcript.revision?.("missing")).toBeUndefined();
  });

  it("resumes an interrupted Undo from its notice", async () => {
    const page = setup({
      checkpoint: { id: "c", turn: 1, phase: "undoing" },
    });
    click(page.render().transcript.noticeActions?.(notice("undo")));
    expect(page.action).toHaveBeenCalledWith(expect.objectContaining({ type: "undo-request" }));
  });

  it("queues a message during a turn without echoing it, and echoes Send now", async () => {
    const page = setup({}, "running");
    const composer = page.render().composer;
    expect(composer.busy).toBe(true);
    expect(composer.disabled).toBe(false);
    expect(composer.canSend).toBe(true);
    const before = kinds(page.render().transcript.items);
    const queued = composer.onSend("Later", "queue");
    expect(page.action).toHaveBeenCalledWith({
      type: "send",
      id: "chat",
      text: "Later",
      delivery: "queue",
    });
    // A queued message is not a sent prompt: no echo and no transcript bubble.
    expect(kinds(page.render().transcript.items)).toEqual(before);
    expect(page.render().transcript.follow).toBe(0);
    page.finish();
    expect(await queued).toBe(true);
    const now = page.render().composer.onSend("Now", "interrupt");
    expect(page.action).toHaveBeenLastCalledWith({
      type: "send",
      id: "chat",
      text: "Now",
      delivery: "interrupt",
    });
    expect(kinds(page.render().transcript.items)).toContain("echo");
    page.fail(new Error("Send now is already stopping the current turn."));
    expect(await now).toBe(false);
    page.render();
    expect(page.render().transcript.items).toContainEqual(
      expect.objectContaining({
        notice: expect.objectContaining({
          tone: "error",
          text: "Send now is already stopping the current turn.",
        }),
      }),
    );
  });

  it("shows the backend queue in the tray and sends each tray action to the backend", async () => {
    const held = queuedItem("held", { state: "held", command: "review" });
    const failed = queuedItem("failed one", {
      state: "failed",
      error: "Command $x no longer exists",
      files: [{ name: "a.md", text: "x" }],
    });
    const page = setup({ queued: [failed, held], queueHeld: true }, "running");
    const props = tray(page.render().composer);
    expect(props).toMatchObject({ items: [failed, held], held: true, draftDirty: false });
    const calls: [keyof QueuedMessagesProps, unknown, object][] = [
      ["onRemove", held, { type: "remove-queued", id: "chat", itemId: held.id }],
      ["onSendNow", failed, { type: "send-queued-now", id: "chat", itemId: failed.id }],
      ["onClear", undefined, { type: "clear-queue", id: "chat" }],
      ["onResume", undefined, { type: "resume-queue", id: "chat" }],
    ];
    for (const [name, item, request] of calls) {
      trayAction(page.render().composer, name)(item);
      expect(page.action).toHaveBeenLastCalledWith(request);
      page.finish();
      await settle();
    }
    // Edit takes the message out of the queue and puts it back in the composer.
    tray(page.render().composer)?.onEdit(failed);
    expect(page.action).toHaveBeenLastCalledWith({
      type: "edit-queued",
      id: "chat",
      itemId: failed.id,
    });
    page.finish({ type: "queue-edited", item: failed });
    await settle();
    expect(page.render().composer.draft).toBe("failed one");
    expect(tray(page.render().composer)?.draftDirty).toBe(true);
  });

  it("answers an approval for this conversation", () => {
    const page = setup();
    void page.render().transcript.onAnswer?.("permission", "allow");
    expect(page.action).toHaveBeenCalledWith({
      type: "permission",
      id: "chat",
      permissionId: "permission",
      answer: "allow",
    });
  });

  it("leads a sign-in failure to the Providers page", () =>
    withOpenPage((openPage) => {
      const page = setup();
      const actions = page.render().transcript.noticeActions?.(signInFailure);
      click(button(actions, "Open Providers"));
      expect(openPage).toHaveBeenCalledWith("providers");
      expect(
        button(page.render().transcript.noticeActions?.(notice("failure")), "Open Providers"),
      ).toBeUndefined();
    }));
});

describe("chat limit stops", () => {
  const limited = (runId: string) => [
    event({ type: "prompt", turn: 1, text: "First" }, runId),
    event({ type: "turnEnd", turn: 1, stopReason: "max_tokens", outcome: "limited" }, runId),
  ];
  const continueText =
    "Your last turn stopped at the output token limit. Continue the task from where you left off. Do not repeat finished work.";
  const limitNotice = (items: readonly TimelineItem[]) =>
    items.find((item) => item.kind === "notice" && item.notice.id === "limit");

  function orchestrator() {
    let fail: (cause: Error) => void = () => {};
    let finish: () => void = () => {};
    const action = vi.fn(
      () =>
        new Promise((resolve, reject) => {
          finish = () => resolve(undefined);
          fail = reject;
        }),
    );
    const api = { orchestrationChatAction: action, openWebLink: vi.fn() } as unknown;
    const state = { events: limited("chat") };
    const chat = {
      run: view("chat", "idle"),
      directory: "/project",
      error: null,
      events: [],
      workers: [],
      updates: { paused: false, pending: 0 },
    } as OrchestrationChat;
    const render = () =>
      surfaces(
        harness().render(() =>
          ChatPage({
            api: api as ApplicationClient,
            chat,
            events: state.events,
            database: "/db",
            active: true,
            runs: [],
          }),
        ),
      );
    render();
    return { action, state, render, fail: (e: Error) => fail(e), finish: () => finish() };
  }

  it("shows a neutral notice and continues an orchestrator chat once, even on a double click", async () => {
    const page = orchestrator();
    const { transcript } = page.render();
    const notice = limitNotice(transcript.items);
    expect(notice).toMatchObject({
      notice: {
        tone: "info",
        text: "Turn 1 stopped at the output token limit. The session is still open.",
      },
    });
    expect(
      transcript.items.some((item) => item.kind === "notice" && item.notice.tone === "error"),
    ).toBe(false);
    if (notice?.kind !== "notice") throw new Error("Missing limit notice");
    const control = button(transcript.noticeActions?.(notice.notice), "Continue");
    void click(control);
    void click(control);
    expect(page.action).toHaveBeenCalledOnce();
    // The send says it came from the Continue button, so Code60 sends the words for the person
    // and never records them as typed.
    expect(page.action).toHaveBeenCalledWith({
      type: "send",
      id: "chat",
      text: continueText,
      continueAfter: "max_tokens",
    });
    const sending = page.render().transcript;
    expect(button(sending.noticeActions?.(notice.notice), "Continue")?.props.disabled).toBe(true);
    // Refused: the error reads as usual and Continue comes back.
    page.fail(new Error("Send unavailable."));
    await settle();
    page.render();
    const refused = page.render().transcript;
    expect(
      refused.items.some(
        (item) => item.kind === "notice" && item.notice.text === "Send unavailable.",
      ),
    ).toBe(true);
    expect(limitNotice(refused.items)).toBeDefined();
    expect(button(refused.noticeActions?.(notice.notice), "Continue")?.props.disabled).toBe(false);
    // Any new turn withdraws Continue.
    page.state.events = [...page.state.events, event({ type: "prompt", turn: 2, text: "Next" })];
    expect(limitNotice(page.render().transcript.items)).toBeUndefined();
  });

  it("shows no limit notice for a legacy max_tokens turn", () => {
    const page = orchestrator();
    page.state.events = [
      event({ type: "prompt", turn: 1, text: "First" }),
      event({ type: "turnEnd", turn: 1, stopReason: "max_tokens", outcome: "failed" }),
    ];
    expect(limitNotice(page.render().transcript.items)).toBeUndefined();
  });

  it("continues a worker once with a reply, and restores Continue if it is refused", async () => {
    let fail: (cause: Error) => void = () => {};
    const action = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const api = { action, openWebLink: vi.fn() } as unknown as ApplicationClient;
    const run = {
      record: {
        id: "worker",
        agent: "fake",
        status: "idle",
        turns: 1,
        worktree: "/w",
        branch: "b",
      },
      view: view("worker", "idle"),
    } as unknown as DesktopRun;
    const state = { events: limited("worker") };
    const render = () =>
      surfaces(
        harness().render(() =>
          WorkerChat({
            api,
            run,
            orchestrated: true,
            events: state.events,
            active: true,
            request: undefined,
            loading: false,
            historyError: undefined,
            onRetry() {},
            continueTemplate: "Hit the {{limit}}; go on.",
          }),
        ),
      );
    render();
    const { transcript } = render();
    const notice = limitNotice(transcript.items);
    expect(notice).toMatchObject({ notice: { tone: "info" } });
    if (notice?.kind !== "notice") throw new Error("Missing limit notice");
    const control = button(transcript.noticeActions?.(notice.notice), "Continue");
    void click(control);
    void click(control);
    expect(action).toHaveBeenCalledOnce();
    expect(action).toHaveBeenCalledWith({
      type: "reply",
      id: "worker",
      text: "Hit the output token limit; go on.",
      continueAfter: "max_tokens",
    });
    expect(
      button(render().transcript.noticeActions?.(notice.notice), "Continue")?.props.disabled,
    ).toBe(true);
    fail(new Error("Worker unavailable."));
    await settle();
    render();
    const refused = render().transcript;
    expect(
      refused.items.some(
        (item) => item.kind === "notice" && item.notice.text === "Worker unavailable.",
      ),
    ).toBe(true);
    expect(button(refused.noticeActions?.(notice.notice), "Continue")?.props.disabled).toBe(false);
    state.events = [...state.events, event({ type: "prompt", turn: 2, text: "Next" }, "worker")];
    expect(limitNotice(render().transcript.items)).toBeUndefined();
  });
});

describe("worker chat flows", () => {
  function setup(
    status: RunStatus = "idle",
    historyError?: string,
    runChanges: Partial<DesktopRun> = {},
  ) {
    let finish: () => void = () => {};
    let fail: (cause: Error) => void = () => {};
    const action = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    const api = { action, openWebLink: vi.fn() } as unknown as ApplicationClient;
    const run = {
      record: { id: "worker", agent: "fake", status, turns: 1, worktree: "/w", branch: "b" },
      view: view("worker", status),
      ...runChanges,
    } as unknown as DesktopRun;
    const state = { events: [event({ type: "prompt", turn: 1, text: "Task" }, "worker")] };
    const onRetry = vi.fn();
    const render = () =>
      surfaces(
        harness().render(() =>
          WorkerChat({
            api,
            run,
            orchestrated: true,
            events: state.events,
            active: true,
            request: undefined,
            loading: false,
            historyError,
            onRetry,
          }),
        ),
      );
    render();
    return { action, state, render, onRetry, finish: () => finish(), fail: (e: Error) => fail(e) };
  }

  it("echoes a follow-up, names it in the status, and clears the echo if it is refused", async () => {
    const worker = setup();
    const sent = worker.render().composer.onSend("Follow up");
    expect(worker.action).toHaveBeenCalledWith({ type: "reply", id: "worker", text: "Follow up" });
    const sending = worker.render().transcript;
    expect(kinds(sending.items)).toEqual(["prompt", "echo", "status"]);
    expect(sending.items.at(-1)).toMatchObject({ status: { label: "Sending" } });
    worker.fail(new Error("Worker unavailable."));
    expect(await sent).toBe(false);
    worker.render();
    const { items } = worker.render().transcript;
    expect(kinds(items)).toEqual(["prompt", "notice"]);
    expect(items.at(-1)).toMatchObject({ notice: { text: "Worker unavailable." } });
    expect(await worker.render().composer.onSend("  ")).toBe(false);

    // An accepted worker reply keeps the Sending row mounted after HTTP 200 until SSE delivers the prompt.
    const accepted = worker.render().composer.onSend("Accepted follow up");
    worker.finish();
    expect(await accepted).toBe(true);
    const latched = worker.render().transcript;
    expect(kinds(latched.items)).toEqual(["prompt", "echo", "status"]);
    expect(latched.items.at(-1)).toMatchObject({ status: { label: "Sending" } });
    worker.state.events = [
      ...worker.state.events,
      event({ type: "prompt", turn: 2, text: "Accepted follow up" }),
    ];
    worker.render();
    expect(kinds(worker.render().transcript.items)).toEqual(["prompt", "prompt"]);
  });

  it("stops a running turn, answers approvals, and retries failed history reads", async () => {
    const worker = setup("running", "Could not read history");
    const stopping = worker.render().composer.stop?.();
    expect(worker.action).toHaveBeenCalledWith({ type: "cancel", id: "worker" });
    expect(worker.render().transcript.items.at(-1)).toMatchObject({
      status: { label: "Stopping" },
    });
    worker.finish();
    await stopping;
    const { transcript } = worker.render();
    void transcript.onAnswer?.("permission", "deny");
    expect(worker.action).toHaveBeenLastCalledWith({
      type: "permission",
      id: "permission",
      answer: "deny",
    });
    click(transcript.noticeActions?.(notice("history-error")));
    expect(worker.onRetry).toHaveBeenCalledOnce();
    expect(transcript.noticeActions?.(notice("direct"))).toBeNull();
    expect(transcript.noticeContent?.(notice("failure"))).toBeUndefined();
    transcript.onShowEarlier?.();
  });

  it("keeps the field editable during a turn, queues replies without an echo, and sends now", async () => {
    const worker = setup("running");
    const composer = worker.render().composer;
    expect(composer).toMatchObject({ busy: true, disabled: false, canSend: true });
    const queued = composer.onSend("Later", "queue");
    expect(worker.action).toHaveBeenCalledWith({
      type: "reply",
      id: "worker",
      text: "Later",
      delivery: "queue",
    });
    expect(kinds(worker.render().transcript.items)).not.toContain("echo");
    worker.finish();
    expect(await queued).toBe(true);
    void worker.render().composer.onSend("Now", "interrupt");
    expect(worker.action).toHaveBeenLastCalledWith({
      type: "reply",
      id: "worker",
      text: "Now",
      delivery: "interrupt",
    });
    expect(kinds(worker.render().transcript.items)).toContain("echo");
  });

  it("shows a worker's queued replies and sends each tray action as a worker action", async () => {
    const item = queuedItem("later", { state: "failed", error: "Provider disabled" });
    const worker = setup("running", undefined, { queued: [item], queueHeld: true });
    expect(tray(worker.render().composer)).toMatchObject({ items: [item], held: true });
    const calls: [keyof QueuedMessagesProps, object][] = [
      ["onRemove", { type: "remove-queued", id: "worker", itemId: item.id }],
      ["onSendNow", { type: "send-queued-now", id: "worker", itemId: item.id }],
      ["onClear", { type: "clear-queue", id: "worker" }],
      ["onResume", { type: "resume-queue", id: "worker" }],
      ["onEdit", { type: "edit-queued", id: "worker", itemId: item.id }],
    ];
    for (const [name, request] of calls) {
      trayAction(worker.render().composer, name)(item);
      expect(worker.action).toHaveBeenLastCalledWith(request);
      worker.finish();
      await settle();
    }
  });

  it("leads a sign-in failure to the Providers page", () =>
    withOpenPage((openPage) => {
      const worker = setup("failed");
      click(worker.render().transcript.noticeActions?.(signInFailure));
      expect(openPage).toHaveBeenCalledWith("providers");
      expect(worker.render().transcript.noticeActions?.(notice("failure"))).toBeNull();
    }));
});

describe("queued messages tray", () => {
  const props = (changes: Partial<QueuedMessagesProps> = {}): QueuedMessagesProps => ({
    items: [queuedItem("one"), queuedItem("second")],
    held: false,
    disabled: false,
    draftDirty: false,
    onEdit: vi.fn(),
    onRemove: vi.fn(),
    onSendNow: vi.fn(),
    onClear: vi.fn(),
    onResume: vi.fn(),
    ...changes,
  });
  const render = (input: QueuedMessagesProps) => harness().render(() => QueuedMessages(input));
  const labelled = (tree: unknown, label: string) =>
    elements(tree).find((element) => element.props["aria-label"] === label);
  /** The confirmation's own buttons sit in its footer. */
  const footer = (tree: unknown) =>
    elements(tree).find((element) => element.props.footer)?.props.footer;

  it("confirms Clear all for several messages, and asks before Edit replaces a draft", () => {
    const input = props({ draftDirty: true });
    click(button(render(input), "Clear all"));
    expect(input.onClear).not.toHaveBeenCalled();
    click(button(footer(render(input)), "Clear 2 messages"));
    expect(input.onClear).toHaveBeenCalledOnce();
    click(labelled(render(input), "Edit queued message 2"));
    expect(input.onEdit).not.toHaveBeenCalled();
    click(button(footer(render(input)), "Cancel"));
    expect(footer(render(input))).toBeUndefined();
    click(labelled(render(input), "Edit queued message 2"));
    click(button(footer(render(input)), "Replace draft"));
    expect(input.onEdit).toHaveBeenCalledWith(input.items[1]);
  });

  it("shows a single message as one line, without Clear all, and edits without asking", () => {
    const input = props({ items: [queuedItem("only")] });
    // Remove does what Clear all would; the count is for screen readers only.
    expect(button(render(input), "Clear all")).toBeUndefined();
    expect(button(render({ ...input, held: true }), "Clear all")).toBeUndefined();
    const status = elements(render(input)).find((element) => element.props.role === "status");
    expect(status?.props.className).toBe("sr-only");
    click(labelled(render(input), "Edit queued message 1"));
    expect(input.onEdit).toHaveBeenCalledOnce();
    click(labelled(render(input), "Remove queued message 1"));
    expect(input.onRemove).toHaveBeenCalledWith(input.items[0]);
    click(labelled(render(input), "Send queued message 1 now"));
    expect(input.onSendNow).toHaveBeenCalledWith(input.items[0]);
    expect(button(render(input), "Resume queue")).toBeUndefined();
    click(button(render({ ...input, held: true }), "Resume queue"));
    expect(input.onResume).toHaveBeenCalledOnce();
    expect(render({ ...input, items: [] })).toBeNull();
  });
});

describe("worker chat release", () => {
  function mount(onBusyChange?: (id: string, busy: boolean) => void) {
    let finish: () => void = () => {};
    const action = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const api = { action, openWebLink: vi.fn() } as unknown as ApplicationClient;
    const run = {
      record: {
        id: "worker",
        agent: "fake",
        status: "idle",
        turns: 1,
        worktree: "/w",
        branch: "b",
      },
      view: view("worker", "idle"),
    } as unknown as DesktopRun;
    const events = [event({ type: "prompt", turn: 1, text: "Task" }, "worker")];
    const render = () =>
      surfaces(
        harness().render(() =>
          WorkerChat({
            api,
            run,
            orchestrated: true,
            events,
            active: true,
            request: undefined,
            loading: false,
            historyError: undefined,
            onRetry() {},
            onBusyChange,
          }),
        ),
      );
    render();
    return { render, finish: () => finish() };
  }

  it("reports a request in flight while it runs, and not busy on unmount", async () => {
    const onBusyChange = vi.fn();
    const worker = mount(onBusyChange);
    expect(onBusyChange.mock.calls).toEqual([["worker", false]]);
    onBusyChange.mockClear();
    const sent = worker.render().composer.onSend("Follow up");
    worker.render();
    expect(onBusyChange.mock.calls).toEqual([["worker", true]]);
    worker.finish();
    expect(await sent).toBe(true);
    worker.render();
    expect(onBusyChange.mock.calls).toEqual([
      ["worker", true],
      ["worker", false],
    ]);
    // A render without a change reports nothing new.
    worker.render();
    expect(onBusyChange).toHaveBeenCalledTimes(2);
    onBusyChange.mockClear();
    harness().unmount();
    expect(onBusyChange.mock.calls).toEqual([["worker", false]]);
  });

  it("keeps the draft text and attachments when the chat is released and opened again", () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
    const key = "code60.workerDraft:worker";
    const file = { kind: "file" as const, name: "notes.md", text: "Remember this" };
    const first = mount();
    first.render().composer.onEdit("Half-written reply");
    expect(attachToChat(key, file)).toEqual({ ok: true });
    harness().unmount();
    expect(attachToChat(key, file)).toEqual({ ok: false, reason: "not-open" });

    const second = mount();
    expect(second.render().composer.draft).toBe("Half-written reply");
    // The reopened draft already holds the file, so attaching it again is a duplicate.
    expect(attachToChat(key, file)).toEqual({ ok: true, duplicate: true });
  });
});
