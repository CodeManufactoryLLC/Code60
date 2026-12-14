import { afterEach, describe, expect, it, vi } from "vitest";
import {
  renderSpecNew,
  renderSpecResync,
  renderSpecReviseStep,
  renderSpecWriteStep,
  type Snapshot,
  type Spec,
  type SpecList,
} from "../src/bridge/index.js";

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

import { ErrorNotice } from "../src/renderer/error-notice.js";
import { type SpecsApi, specsApi } from "../src/renderer/plugins/specs/specs-api.js";
import {
  canSubmitIdea,
  NEW_SPEC_CHAT_TIMEOUT_MS,
  NewSpec,
  newSpecSubmitStep,
  type SpecChatStatus,
  SpecsPage,
  SpecView,
} from "../src/renderer/plugins/specs/specs-page.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Node = ReturnType<typeof elements>[number];
const invoke = (handler: unknown, ...args: unknown[]) => {
  if (typeof handler !== "function") throw new Error("No handler");
  return handler(...args);
};
/** The step request a node offers; fails the test when it has none. */
const sendOf = (props: Record<string, unknown> | undefined) => {
  const request = props?.request as { send(text: string): void } | undefined;
  if (!request) throw new Error("No step request");
  return request.send;
};
const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};
const text = (node: unknown): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";

const projectId = "01900000-0000-4000-8000-000000000020";
const identity = { projectId, databaseEpoch: 3 };
const spec = (id: string, title: string): Spec => ({
  id,
  title,
  intent: "Show every run that needs me in one inbox.",
  requirements: [
    {
      id: "REQ-1.1",
      title: "List waiting runs",
      section: "Inbox",
      text: "When a run waits, the app shall list it.",
    },
  ],
  design: null,
  plan: null,
  steps: {
    intent: { status: "approved", approvedAt: "2026-12-06T10:00:00.000Z" },
    requirements: { status: "draft" },
    design: { status: "empty" },
    plan: { status: "empty" },
  },
  revision: 4,
  createdAt: "2026-12-06T09:00:00.000Z",
  updatedAt: "2026-12-06T11:00:00.000Z",
});
const first = spec("8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10", "Inbox alerts");
const second = spec("8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a11", "Desktop alerts");
const summary = ({ id, title, steps, revision, updatedAt }: Spec) => ({
  id,
  title,
  steps,
  revision,
  updatedAt,
});

afterEach(() => {
  harness().unmount();
});

/** A fake of the application's spec chats; `state` changes what the next render sees. */
function chatPort(status: SpecChatStatus = "ready") {
  const state = { status, current: null as string | null };
  return {
    state,
    current: vi.fn(() => state.current),
    bar: vi.fn(() => "chat bar"),
    status: vi.fn(() => state.status),
    start: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
  };
}

function setup(
  result: Partial<SpecsApi> = {},
  open = true,
  snapshotFields: Partial<Snapshot> = {},
  chat?: ReturnType<typeof chatPort>,
  focus?: { project: string; specId: string },
) {
  const api = {
    list: vi.fn(async (): Promise<SpecList> => ({ specs: [summary(first), summary(second)] })),
    get: vi.fn(async (request: { id: string }) => (request.id === second.id ? second : first)),
    approve: vi.fn(async () => first),
    delete: vi.fn(async (): Promise<{ deleted: true } | null> => ({ deleted: true })),
    openWebLink: vi.fn(async () => true),
    ...result,
  };
  const snapshot = {
    databaseEpoch: 3,
    openProjects: open
      ? [{ id: projectId, path: "/code/app", active: true, chatIds: [], workerIds: [] }]
      : [],
    projects: [],
    pluginRevisions: { specs: 2 },
    ...snapshotFields,
  } as unknown as Snapshot;
  const onOpenProject = vi.fn();
  let tree: Node[] = [];
  const render = () => {
    tree = elements(
      harness().render(() =>
        SpecsPage({ api: api as SpecsApi, snapshot, active: true, focus, onOpenProject, chat }),
      ),
    );
    return tree;
  };
  /** Renders until the list and the opened spec have both arrived. */
  const load = async () => {
    for (let pass = 0; pass < 3; pass++) {
      render();
      await settle();
    }
    return render();
  };
  const find = (type: unknown) => tree.find((node) => node.type === type)?.props;
  /** The page title's action bar: the project and spec pickers, Resync, New and Delete. */
  const actions = () =>
    elements(tree.find((node) => "actionBarItems" in node.props)?.props.actionBarItems);
  const picker = () => actions().find((node) => node.props.id === "specs-picker")?.props;
  const button = (label: string) =>
    [...actions(), ...tree].find((node) => text(node) === label && "onClick" in node.props)?.props;
  const action = (label: string) =>
    actions().find((node) => text(node) === label && "onClick" in node.props)?.props;
  return { api, onOpenProject, render, load, find, picker, button, action };
}

describe("Specs page", () => {
  it("asks for a project when none is open", () => {
    const page = setup({}, false);
    const tree = page.render();
    expect(text(tree.find((node) => node.type === "p"))).toBe("Open a project to see its specs.");
    const open = tree.find((node) => text(node) === "Open Project");
    invoke(open?.props.onClick);
    expect(page.onOpenProject).toHaveBeenCalled();
  });

  it("lists the project's specs and opens the first one", async () => {
    const page = setup();
    await page.load();
    expect(page.api.list).toHaveBeenCalledWith(identity);
    expect(page.picker()?.value).toBe(first.id);
    expect(page.api.get).toHaveBeenCalledWith({ ...identity, id: first.id });
    expect(page.find(SpecView)).toMatchObject({ spec: first, busy: false });
  });

  it("opens the spec the person selects", async () => {
    const page = setup();
    await page.load();
    invoke(page.picker()?.onChange, { target: { value: second.id } });
    await page.load();
    expect(page.api.get).toHaveBeenLastCalledWith({ ...identity, id: second.id });
    expect(page.find(SpecView)).toMatchObject({ spec: second });
  });

  it("opens the project and spec another page asks for", async () => {
    const other = "01900000-0000-4000-8000-000000000021";
    const page = setup(
      {},
      true,
      {
        openProjects: [
          { id: projectId, path: "/code/app", active: true, chatIds: [], workerIds: [] },
          { id: other, path: "/code/other", active: false, chatIds: [], workerIds: [] },
        ],
      },
      undefined,
      { project: `open:${other}`, specId: second.id },
    );
    await page.load();
    expect(page.api.list).toHaveBeenLastCalledWith({ projectId: other, databaseEpoch: 3 });
    expect(page.picker()?.value).toBe(second.id);
    expect(page.find(SpecView)).toMatchObject({ spec: second });
  });

  it("starts on the project open in the app, where the chat writes its specs", async () => {
    const other = "01900000-0000-4000-8000-000000000021";
    const page = setup({}, true, {
      projectInstanceId: other,
      openProjects: [
        { id: projectId, path: "/code/app", active: true, chatIds: [], workerIds: [] },
        { id: other, path: "/code/other", active: false, chatIds: [], workerIds: [] },
      ],
    });
    await page.load();
    expect(page.api.list).toHaveBeenCalledWith({ projectId: other, databaseEpoch: 3 });
    expect(page.api.list).not.toHaveBeenCalledWith(identity);
  });

  it("approves the open step at the revision the person saw", async () => {
    const page = setup();
    await page.load();
    invoke(page.find(SpecView)?.onApprove, "requirements");
    await settle();
    expect(page.api.approve).toHaveBeenCalledWith({
      ...identity,
      id: first.id,
      revision: 4,
      step: "requirements",
    });
  });

  it("names the step when approval fails", async () => {
    const page = setup({
      approve: vi.fn(async () => {
        throw new Error("The chat changed this spec.");
      }),
    });
    await page.load();
    invoke(page.find(SpecView)?.onApprove, "requirements");
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not approve requirements. The chat changed this spec.",
    });
  });

  it("deletes the open spec with Delete beside New", async () => {
    const page = setup();
    await page.load();
    invoke(page.picker()?.onChange, { target: { value: first.id } });
    await page.load();
    const remove = page.action("Delete");
    expect(remove?.["aria-label"]).toBe("Delete Inbox alerts");
    invoke(remove?.onClick);
    await settle();
    expect(page.api.delete).toHaveBeenCalledWith({ ...identity, id: first.id });
  });

  it("says what to do when the project has no specs", async () => {
    const page = setup({ list: vi.fn(async () => ({ specs: [] })) });
    const tree = await page.load();
    expect(text(tree.find((node) => node.props.className === "welcome"))).toBe(
      "No specs yet. To start one, ask the chat in app to write a spec for what you want to build.",
    );
  });

  it("shows why the list could not be read", async () => {
    const page = setup({
      list: vi.fn(async () => {
        throw new Error("The database is closed.");
      }),
    });
    await page.load();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not read specs. The database is closed.",
    });
  });
});

describe("Spec view", () => {
  const view = (
    shown: Spec = first,
    request?: { status: SpecChatStatus; send(text: string): void },
  ) =>
    elements(
      harness().render(() =>
        SpecView({
          spec: shown,
          busy: false,
          openLink: async () => true,
          onApprove() {},
          request,
        }),
      ),
    );
  const labelled = (tree: Node[], label: string) =>
    tree.find((node) => text(node) === label && "onClick" in node.props)?.props;
  /** The step's overflow menu in the panel's corner. */
  const menu = (tree: Node[]) =>
    tree.find((node) => node.props.label === "More actions for requirements")?.props;
  const askForChanges = (tree: Node[]) => {
    const items = menu(tree)?.items as { label: string; run(): void }[] | undefined;
    const item = items?.find((entry) => entry.label === "Ask for changes");
    if (!item) throw new Error("No Ask for changes");
    item.run();
  };
  const notes = (tree: Node[]) =>
    tree.filter((node) => node.props.className === "specs-note").map((node) => text(node));
  const approvedIntent: Spec = {
    ...first,
    requirements: [],
    steps: { ...first.steps, requirements: { status: "empty" } },
  };

  it("asks the chat to write the next step", () => {
    const send = vi.fn();
    const tree = view(approvedIntent, { status: "ready", send });
    invoke(labelled(tree, "Write requirements")?.onClick);
    expect(send).toHaveBeenCalledWith(
      renderSpecWriteStep({ specId: first.id, title: "Inbox alerts", step: "requirements" }),
    );
    // Without a chat the step only says who writes it.
    expect(notes(view(approvedIntent))).toEqual(["Ask the chat to write this step."]);
  });

  it("sends the person's changes for a step to the chat", () => {
    const send = vi.fn();
    const request = { status: "ready" as const, send };
    let tree = view(first, request);
    askForChanges(tree);
    tree = view(first, request);
    const field = tree.find((node) => node.props.labelText === "Changes to requirements");
    expect(labelled(tree, "Send to chat")?.disabled).toBe(true);
    invoke(field?.props.onChange, { target: { value: "Add muting." } });
    tree = view(first, request);
    invoke(labelled(tree, "Send to chat")?.onClick);
    expect(send).toHaveBeenCalledWith(
      renderSpecReviseStep(
        { specId: first.id, title: "Inbox alerts", step: "requirements" },
        "Add muting.",
      ),
    );
    tree = view(first, request);
    expect(tree.some((node) => node.props.labelText === "Changes to requirements")).toBe(false);
    // Cancel closes the form without sending.
    askForChanges(tree);
    invoke(labelled(view(first, request), "Cancel")?.onClick);
    expect(view(first, request).some((node) => node.props.labelText)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("starts an approved step's content at the top, with its menu in the corner", () => {
    const request = { status: "ready" as const, send: vi.fn() };
    const head = (tree: Node[]) => tree.some((node) => node.props.className === "specs-panel-head");
    let tree = view(first, request);
    expect(head(tree)).toBe(true);
    invoke(tree.find((node) => node.props.id === "specs-tab-intent")?.props.onClick);
    tree = view(first, request);
    expect(head(tree)).toBe(false);
    expect(
      tree.find((node) => node.props.label === "More actions for intent")?.props.disabled,
    ).toBe(false);
  });

  it("opens a step with the changes form from that step's own tab", () => {
    const request = { status: "ready" as const, send: vi.fn() };
    let tree = view(first, request);
    expect(selected(tree)).toBe("specs-tab-requirements");
    const intentMenu = tree.find((node) => node.props.label === "More actions for intent")?.props;
    const items = intentMenu?.items as { label: string; run(): void }[] | undefined;
    items?.find((entry) => entry.label === "Ask for changes")?.run();
    tree = view(first, request);
    expect(selected(tree)).toBe("specs-tab-intent");
    expect(tree.some((node) => node.props.labelText === "Changes to intent")).toBe(true);
  });

  it("holds the step controls while the chat is busy or missing", () => {
    const busy = view(first, { status: "busy", send: vi.fn() });
    expect(menu(busy)?.disabled).toBe(true);
    expect(notes(busy)).toEqual([]);
    const none = view(approvedIntent, { status: "none", send: vi.fn() });
    expect(labelled(none, "Write requirements")?.disabled).toBe(true);
    expect(notes(none)).toContain("Start the spec chat to use these controls.");
  });
  const selected = (tree: Node[]) =>
    tree.find((node) => node.props.role === "tab" && node.props["aria-selected"])?.props.id;

  it("moves between steps with the keyboard and with clicks", () => {
    let tree = view();
    expect(selected(tree)).toBe("specs-tab-requirements");
    const tab = tree.find((node) => node.props.role === "tab");
    const preventDefault = vi.fn();
    invoke(tab?.props.onKeyDown, { key: "End", preventDefault });
    tree = view();
    expect(selected(tree)).toBe("specs-tab-plan");
    expect(preventDefault).toHaveBeenCalled();
    invoke(tab?.props.onKeyDown, { key: "a", preventDefault });
    invoke(tree.find((node) => node.props.id === "specs-tab-intent")?.props.onClick);
    tree = view();
    expect(selected(tree)).toBe("specs-tab-intent");
    // An approved step shows no note: no approval time and no controls.
    expect(tree.find((node) => node.props.className === "specs-note")).toBeUndefined();
  });

  it("moves to the step that waits when the chat writes", () => {
    let tree = view();
    invoke(tree.find((node) => node.props.id === "specs-tab-intent")?.props.onClick);
    expect(selected(view())).toBe("specs-tab-intent");
    // The person approves requirements and the chat writes the design.
    const written: Spec = {
      ...first,
      steps: {
        ...first.steps,
        requirements: { status: "approved", approvedAt: "2026-12-06T12:00:00.000Z" },
        design: { status: "draft" },
      },
      design: { summary: "One inbox.", sections: [] },
      revision: 6,
    };
    tree = view(written);
    expect(selected(tree)).toBe("specs-tab-design");
    expect(
      tree.find((node) => node.props.className === "specs-tab specs-tab--current")?.props.id,
    ).toBe("specs-tab-design");
  });
});

describe("Specs api", () => {
  it("calls the Specs plugin and keeps one adapter per client", async () => {
    const client = {
      pluginCall: vi.fn(async () => ({})),
      openWebLink: vi.fn(async () => true),
    };
    const api = specsApi(client as never);
    expect(specsApi(client as never)).toBe(api);
    await api.list(identity);
    await api.get({ ...identity, id: first.id });
    await api.approve({ ...identity, id: first.id, revision: 4, step: "intent" });
    await api.delete({ ...identity, id: first.id });
    await api.openWebLink({ url: "https://example.com" } as never);
    expect(client.pluginCall.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual([
      ["specs", "list"],
      ["specs", "get"],
      ["specs", "approve"],
      ["specs", "delete"],
    ]);
    expect(client.openWebLink).toHaveBeenCalled();
  });
});

describe("New spec", () => {
  const form = (onSubmit?: (idea: string) => Promise<boolean>, busy = false) =>
    elements(harness().render(() => NewSpec({ busy, onSubmit })));
  const submit = (tree: Node[]) =>
    tree.find((node) => text(node) === "Submit" && "onClick" in node.props)?.props;
  const type = (tree: Node[], value: string) =>
    invoke(tree.find((node) => node.props.labelText)?.props.onChange, { target: { value } });
  const idea = (tree: Node[]) => tree.find((node) => node.props.labelText)?.props.value;

  it("submits the idea as a new spec's Intent and clears it once sent", async () => {
    const onSubmit = vi.fn(async () => true);
    let tree = form(onSubmit);
    expect(submit(tree)?.disabled).toBe(true);
    type(tree, "Show waiting runs in one inbox.");
    tree = form(onSubmit);
    // Submit needs no chat yet: it starts one.
    expect(submit(tree)?.disabled).toBe(false);
    invoke(submit(tree)?.onClick);
    expect(onSubmit).toHaveBeenCalledWith(renderSpecNew("Show waiting runs in one inbox."));
    await settle();
    tree = form(onSubmit);
    expect(idea(tree)).toBe("");
    expect(submit(tree)?.disabled).toBe(true);
  });

  it("keeps the idea when it was not sent", async () => {
    const onSubmit = vi.fn(async () => false);
    type(form(onSubmit), "Keep me.");
    invoke(submit(form(onSubmit))?.onClick);
    await settle();
    expect(idea(form(onSubmit))).toBe("Keep me.");
  });

  it("right-aligns Submit under the idea, with no note about the chat", () => {
    const tree = form(vi.fn(async () => true));
    const actions = tree.find((node) => node.props.className === "specs-new-actions");
    expect(elements(actions?.props.children).some((node) => text(node) === "Submit")).toBe(true);
    expect(tree.find((node) => node.props.className === "specs-note")).toBeUndefined();
    expect(tree.some((node) => text(node) === "Write intent")).toBe(false);
  });

  it("waits while busy and without a chat project", () => {
    type(form(undefined, true), "An idea.");
    expect(submit(form(vi.fn(), true))?.disabled).toBe(true);
    expect(submit(form(undefined))?.disabled).toBe(true);
  });

  it("chooses to send, start or wait by the chat's status", () => {
    expect(newSpecSubmitStep("ready")).toBe("send");
    expect(newSpecSubmitStep("none")).toBe("start");
    expect(newSpecSubmitStep("busy")).toBe("wait");
    expect(canSubmitIdea(false, "  an idea ")).toBe(true);
    expect(canSubmitIdea(false, "   ")).toBe(false);
    expect(canSubmitIdea(true, "an idea")).toBe(false);
  });
});

describe("Specs page with the spec assistant", () => {
  it("shows the open spec's chat beside it", async () => {
    const chat = chatPort();
    const page = setup({}, true, {}, chat);
    const tree = await page.load();
    expect(chat.bar).toHaveBeenLastCalledWith(projectId, first.id);
    // The chat's name is for screen readers only, so the chat has the panel's full height.
    const heading = tree.find((node) => node.props.id === "specs-chat-heading");
    expect(text(heading)).toBe("Spec assistant");
    expect(heading?.props.className).toBe("sr-only");
    expect(page.find(SpecView)?.request).toMatchObject({ status: "ready" });
  });

  it("asks to open a recent project before its specs can have a chat", async () => {
    const chat = chatPort();
    const page = setup({}, false, { projects: [{ path: "/code/app" }] as never }, chat);
    const tree = await page.load();
    expect(text(tree.find((node) => node.props.className === "specs-chat-note"))).toBe(
      "Open app to chat about its specs.",
    );
    expect(chat.bar).not.toHaveBeenCalled();
    expect(page.find(SpecView)?.request).toBeUndefined();
  });

  it("starts a new spec chat and opens the spec it creates", async () => {
    const chat = chatPort();
    const page = setup({}, true, {}, chat);
    await page.load();
    // An older spec chat is current; it must not be mistaken for the new one.
    chat.state.current = first.id;
    invoke(page.button("New")?.onClick);
    await settle();
    expect(chat.start).toHaveBeenCalledWith(projectId, undefined);
    let tree = await page.load();
    expect(page.picker()?.value).toBe("new");
    expect(chat.bar).toHaveBeenLastCalledWith(projectId, undefined);
    expect(tree.some((node) => node.type === NewSpec)).toBe(true);
    // The new chat is current, then creates its spec.
    chat.state.current = "new";
    await page.load();
    chat.state.current = second.id;
    tree = await page.load();
    await page.load();
    expect(page.picker()?.value).toBe(second.id);
    expect(tree.some((node) => node.type === NewSpec)).toBe(false);
  });

  it("resyncs every out-of-date step through the spec's chat", async () => {
    const stale: Spec = {
      ...first,
      steps: {
        ...first.steps,
        design: { status: "draft", outdated: true },
        plan: { status: "draft", outdated: true },
      },
    };
    const chat = chatPort();
    const page = setup({ get: vi.fn(async () => stale) }, true, {}, chat);
    await page.load();
    invoke(page.action("Resync")?.onClick);
    await settle();
    expect(chat.send).toHaveBeenCalledWith(
      projectId,
      first.id,
      renderSpecResync({ specId: first.id, title: first.title }, ["design", "plan"]),
    );
    // Resync waits while the chat works.
    chat.state.status = "busy";
    await page.load();
    expect(page.action("Resync")?.disabled).toBe(true);
  });

  it("offers Resync only when a step is out of date and the spec has a chat", async () => {
    const page = setup({}, true, {}, chatPort());
    await page.load();
    expect(page.action("Resync")).toBeUndefined();
    expect(page.action("New")).toBeDefined();
    const stale: Spec = {
      ...first,
      steps: { ...first.steps, requirements: { status: "draft", outdated: true } },
    };
    const without = setup({ get: vi.fn(async () => stale) });
    await without.load();
    expect(without.action("Resync")).toBeUndefined();
    expect(without.action("Delete")).toBeDefined();
  });

  const empty = () => ({ list: vi.fn(async () => ({ specs: [] })) });
  const submitOf = (page: ReturnType<typeof setup>) => {
    const onSubmit = page.find(NewSpec)?.onSubmit;
    if (typeof onSubmit !== "function") throw new Error("No submit");
    return onSubmit as (idea: string) => Promise<boolean>;
  };

  it("offers New spec in place of the empty state and sends to a ready chat", async () => {
    const chat = chatPort();
    const page = setup(empty(), true, {}, chat);
    await page.load();
    expect(page.find(NewSpec)).toBeDefined();
    const sent = submitOf(page)("Start a spec.");
    await expect(sent).resolves.toBe(true);
    expect(chat.start).not.toHaveBeenCalled();
    expect(chat.send).toHaveBeenCalledWith(projectId, undefined, "Start a spec.");
  });

  it("starts the spec chat on Submit and sends the idea once the chat is ready", async () => {
    const chat = chatPort("none");
    const page = setup(empty(), true, {}, chat);
    await page.load();
    const sent = submitOf(page)("Start a spec.");
    // A second click while the first is on its way starts nothing.
    await expect(submitOf(page)("Start a spec.")).resolves.toBe(false);
    await settle();
    expect(chat.start).toHaveBeenCalledTimes(1);
    expect(chat.start).toHaveBeenCalledWith(projectId, undefined);
    // The chat appears, then is selected; only a ready chat gets the idea.
    chat.state.status = "busy";
    await page.load();
    expect(page.find(NewSpec)?.busy).toBe(true);
    expect(chat.send).not.toHaveBeenCalled();
    chat.state.status = "ready";
    await page.load();
    await page.load();
    await expect(sent).resolves.toBe(true);
    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(chat.send).toHaveBeenCalledWith(projectId, undefined, "Start a spec.");
    page.render();
    expect(page.find(NewSpec)?.busy).toBe(false);
  });

  it("names the failure when the spec chat cannot start", async () => {
    const chat = chatPort("none");
    chat.start.mockRejectedValue(new Error("Code60 could not start the chat."));
    const page = setup(empty(), true, {}, chat);
    await page.load();
    await expect(submitOf(page)("Start a spec.")).resolves.toBe(false);
    page.render();
    expect(chat.send).not.toHaveBeenCalled();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not start a spec chat. Code60 could not start the chat.",
    });
    expect(page.find(NewSpec)?.busy).toBe(false);
  });

  it("gives up when the new chat never becomes ready", async () => {
    vi.useFakeTimers();
    try {
      const chat = chatPort("none");
      const page = setup(empty(), true, {}, chat);
      await page.load();
      const sent = submitOf(page)("Start a spec.");
      chat.state.status = "busy";
      await page.load();
      vi.advanceTimersByTime(NEW_SPEC_CHAT_TIMEOUT_MS);
      await expect(sent).resolves.toBe(false);
      page.render();
      expect(chat.send).not.toHaveBeenCalled();
      expect(page.find(ErrorNotice)).toMatchObject({
        message:
          "Could not send the idea to the chat. The spec chat did not become ready. Try again.",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the idea's failure when the chat refuses it", async () => {
    const chat = chatPort();
    chat.send.mockRejectedValue(new Error("The spec chat is busy."));
    const page = setup(empty(), true, {}, chat);
    await page.load();
    await expect(submitOf(page)("Start a spec.")).resolves.toBe(false);
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not send the idea to the chat. The spec chat is busy.",
    });
  });

  it("names the failure when the chat cannot take a request", async () => {
    const chat = chatPort();
    chat.send.mockRejectedValue(new Error("The spec chat is busy."));
    const page = setup({}, true, {}, chat);
    await page.load();
    invoke(sendOf(page.find(SpecView)), "Write it.");
    await settle();
    page.render();
    expect(chat.send).toHaveBeenCalledWith(projectId, first.id, "Write it.");
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not send the request to the chat. The spec chat is busy.",
    });
  });
});
