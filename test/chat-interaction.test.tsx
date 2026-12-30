import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Command } from "../src/bridge/index.js";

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
import { ChatSteps } from "../src/renderer/chat-steps.js";
import type { TimelineItem } from "../src/renderer/chat-timeline.js";
import { ChatTranscript, type ChatTranscriptProps } from "../src/renderer/chat-transcript.js";
import { ToolStep } from "../src/renderer/tool-step.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Props = Record<string, unknown>;
const call = (props: Props, name: string, ...args: unknown[]) =>
  (props[name] as (...args: unknown[]) => unknown)(...args);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.stubGlobal("document", {
    querySelector: () => null,
    activeElement: null,
    body: null,
    documentElement: null,
    getElementById: () => ({ scrollIntoView: vi.fn() }),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

describe("composer interaction", () => {
  const commands = [
    { id: "1", name: "review", title: "Review changes", content: "x", enabled: true },
  ] as unknown as Command[];
  function setup(overrides: Partial<ChatComposerProps> = {}) {
    const field = {
      style: {} as Record<string, string>,
      scrollHeight: 96,
      value: "",
      selectionStart: 0,
      focus: vi.fn(),
      setSelectionRange: vi.fn(),
    };
    const root = { closest: () => null, contains: () => false };
    const state = { draft: "" };
    const props: ChatComposerProps = {
      active: true,
      label: "Message",
      draft: "",
      disabled: false,
      canSend: true,
      onEdit: (text) => {
        state.draft = text;
      },
      onSend: vi.fn(async () => true),
      ...overrides,
    };
    const render = () => {
      const tree = harness().render(
        () => ChatComposer({ ...props, draft: state.draft }),
        (output) => {
          const mounted = elements(output);
          const node = mounted.find((element) => element.type === "textarea");
          if (node) (node.props.ref as { current: unknown }).current = field;
          (mounted[0]?.props.ref as { current: unknown }).current = root;
        },
      );
      const all = elements(tree);
      const input = all.find((element) => element.type === "textarea");
      return {
        input: input?.props as Props,
        options: all.filter((element) => element.props.role === "option").map((e) => e.props),
        button: (label: string) =>
          all.find((element) => element.props["aria-label"] === label)?.props as Props | undefined,
      };
    };
    const type = (text: string) => {
      field.value = text;
      field.selectionStart = text.length;
      call(render().input, "onChange", { target: field });
    };
    const key = (name: string, extra: Props = {}) => {
      const event = {
        key: name,
        shiftKey: false,
        nativeEvent: { isComposing: false },
        currentTarget: field,
        preventDefault: vi.fn(),
        ...extra,
      };
      call(render().input, "onKeyDown", event);
      return event;
    };
    render();
    return { field, state, props, render, type, key };
  }

  it("leaves text paste alone and queues an image-only paste from clipboard items", () => {
    const onImages = vi.fn();
    const composer = setup({ busy: true, onImages });
    const photo = new File(["fixture"], "paste.png", { type: "image/png" });
    const text = { kind: "string", type: "text/plain" };
    const image = { kind: "file", type: photo.type, getAsFile: () => photo };
    const paste = (files: File[], items: unknown[]) => {
      const preventDefault = vi.fn();
      call(composer.render().input, "onPaste", { clipboardData: { files, items }, preventDefault });
      return preventDefault;
    };
    expect(paste([], [text])).not.toHaveBeenCalled();
    expect(paste([], [text, image])).toHaveBeenCalledOnce();
    expect(paste([photo], [image])).toHaveBeenCalledOnce();
    expect(onImages.mock.calls).toEqual([[[photo]], [[photo]]]);
    expect(composer.render().button("Queue")?.disabled).toBe(true);
    composer.props.hasImages = true;
    expect(composer.render().button("Queue")?.disabled).toBe(false);
    composer.key("Enter");
    expect(composer.props.onSend).toHaveBeenCalledWith("", "queue");
  });

  it("grows with its text and takes focus once when asked", () => {
    const composer = setup({ focus: 1 });
    expect(composer.field.style.height).toBe("96px");
    expect(composer.field.focus).toHaveBeenCalledOnce();
    composer.render();
    expect(composer.field.focus).toHaveBeenCalledOnce();
    // A conversation retained off screen keeps its draft but has no field to latch onto.
    const hidden = setup({ present: false, draft: "kept" });
    expect(hidden.render().input).toBeUndefined();
    expect(hidden.field.style.height).toBeUndefined();
    hidden.props.present = true;
    expect(hidden.render().input.value).toBe("");
    expect(hidden.field.style.height).toBe("96px");
  });

  it("sends on Enter, empties at once, and shows the draft again if the send is refused", async () => {
    let finish: (accepted: boolean) => void = () => {};
    const onSend = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const composer = setup({ onSend });
    composer.type("  Hello  ");
    expect(composer.state.draft).toBe("  Hello  ");
    expect(composer.key("Enter", { shiftKey: true }).preventDefault).not.toHaveBeenCalled();
    expect(composer.key("Enter").preventDefault).toHaveBeenCalled();
    expect(onSend).toHaveBeenCalledWith("Hello");
    expect(composer.render().input.value).toBe("");
    expect(composer.render().button("Send")?.disabled).toBe(true);
    // A second Enter while the first is in flight is ignored.
    composer.key("Enter");
    expect(onSend).toHaveBeenCalledOnce();
    finish(false);
    await settle();
    expect(composer.render().input.value).toBe("  Hello  ");
    call(composer.render().button("Send") as Props, "onClick");
    expect(onSend).toHaveBeenCalledTimes(2);
    composer.state.draft = "";
    finish(true);
    await settle();
    expect(composer.render().input.value).toBe("");
  });

  it.each([
    ["Win32", { ctrlKey: true }, { metaKey: true }],
    ["MacIntel", { metaKey: true }, { ctrlKey: true }],
  ])(
    "during a turn on %s, Enter queues, the platform modifier sends now, Shift+Enter breaks the line",
    async (platform, modifier, other) => {
      vi.stubGlobal("navigator", { platform });
      const onSend = vi.fn(async () => true);
      const composer = setup({ busy: true, onSend });
      composer.type("Next");
      expect(composer.key("Enter", { shiftKey: true }).preventDefault).not.toHaveBeenCalled();
      composer.key("Enter");
      expect(onSend).toHaveBeenLastCalledWith("Next", "queue");
      await settle();
      composer.key("Enter", other);
      expect(onSend).toHaveBeenLastCalledWith("Next", "queue");
      await settle();
      composer.key("Enter", modifier);
      expect(onSend).toHaveBeenLastCalledWith("Next", "interrupt");
      await settle();
      call(composer.render().button("Queue") as Props, "onClick");
      expect(onSend).toHaveBeenLastCalledWith("Next", "queue");
      await settle();
      call(composer.render().button("Send now") as Props, "onClick");
      expect(onSend).toHaveBeenLastCalledWith("Next", "interrupt");
    },
  );

  it("keeps the draft when a queued or Send now message is refused", async () => {
    const onSend = vi.fn(async () => false);
    const composer = setup({ busy: true, onSend });
    composer.type("Keep me");
    composer.key("Enter");
    await settle();
    expect(composer.render().input.value).toBe("Keep me");
    expect(composer.state.draft).toBe("Keep me");
  });

  it("filters live commands and follows replacements without sending", () => {
    const onSend = vi.fn(async () => true);
    const status = { name: "git:status", description: "Review local edits", hint: "paths" };
    const list = { name: "list", description: "List files" };
    const composer = setup({ commands, agentCommands: [list, status], onSend });
    call(composer.render().input, "onFocus");
    composer.type("/");
    expect(composer.render().options).toHaveLength(2);
    composer.key("ArrowDown");
    expect(composer.render().input["aria-activedescendant"]).toBe(composer.render().options[1]?.id);
    composer.key("Escape");
    expect(composer.render().options).toHaveLength(0);
    composer.type("/rev");
    expect(composer.render().options).toHaveLength(1);
    composer.props.agentCommands = [list];
    expect(composer.render().options).toHaveLength(0);
    expect(composer.state.draft).toBe("/rev");
    composer.props.agentCommands = [status];
    composer.key("Tab");
    expect(onSend).not.toHaveBeenCalled();
    expect(composer.state.draft).toBe("/git:status ");
    expect(composer.render().input.placeholder).toBe("paths");
    expect(composer.field.setSelectionRange).toHaveBeenCalledWith(12, 12);
    composer.type("/git");
    composer.key("Enter");
    expect(composer.state.draft).toBe("/git:status ");
    expect(onSend).not.toHaveBeenCalled();
    composer.type("/git:status src");
    composer.key("Enter");
    expect(onSend).toHaveBeenCalledWith("/git:status src");
  });

  it("sends slash text unchanged even when a project command matches", () => {
    const onSend = vi.fn(async () => true);
    const composer = setup({ commands, onSend });
    composer.type("/rev");
    call(composer.render().input, "onFocus");
    expect(composer.render().options).toHaveLength(0);
    composer.key("Enter");
    expect(onSend).toHaveBeenCalledWith("/rev");
  });

  it("still inserts a command on Enter while a turn runs", () => {
    const onSend = vi.fn(async () => true);
    const composer = setup({ busy: true, commands, onSend });
    composer.type("$rev");
    call(composer.render().input, "onFocus");
    composer.key("Enter");
    expect(onSend).not.toHaveBeenCalled();
    expect(composer.state.draft).toBe("$review ");
  });

  it("does not send without text or permission, and Stop replaces Send during a turn", () => {
    const onSend = vi.fn(async () => true);
    const empty = setup({ onSend });
    empty.key("Enter");
    const blocked = setup({ onSend, canSend: false });
    blocked.type("Hello");
    blocked.key("Enter");
    expect(onSend).not.toHaveBeenCalled();
    const stop = vi.fn();
    const working = setup({ stop });
    expect(working.render().button("Send")).toBeUndefined();
    call(working.render().button("Stop") as Props, "onClick");
    expect(stop).toHaveBeenCalledOnce();
  });

  it("offers commands while focused and inserts the chosen one by key or click", () => {
    const onSend = vi.fn(async () => true);
    const composer = setup({ commands, onSend });
    composer.type("$rev");
    expect(composer.render().options).toHaveLength(0);
    call(composer.render().input, "onFocus");
    const [option] = composer.render().options;
    expect(option?.["aria-selected"]).toBe(true);
    expect(composer.render().input["aria-activedescendant"]).toBe(option?.id);
    composer.key("ArrowDown");
    // Enter chooses the command instead of sending the unfinished token.
    composer.key("Enter");
    expect(onSend).not.toHaveBeenCalled();
    expect(composer.state.draft).toBe("$review ");
    composer.render();
    expect(composer.field.setSelectionRange).toHaveBeenCalledWith(8, 8);
    expect(composer.render().options).toHaveLength(0);

    composer.type("$rev");
    const click = composer.render().options[0] as Props;
    const down = { preventDefault: vi.fn() };
    call(click, "onMouseDown", down);
    expect(down.preventDefault).toHaveBeenCalled();
    call(click, "onClick");
    expect(composer.state.draft).toBe("$review ");

    composer.type("$rev");
    expect(composer.render().options).toHaveLength(1);
    composer.key("Escape");
    expect(composer.render().options).toHaveLength(0);
    call(composer.render().input, "onSelect", { currentTarget: { selectionStart: 2 } });
    call(composer.render().input, "onBlur");
  });
});

describe("transcript interaction", () => {
  it("mounts the read-only edit and literal output only while its own step is open", () => {
    const props: Parameters<typeof ToolStep>[0] = {
      address: "worker:1",
      block: { key: "1", type: "toolCall", text: "Edit", step: { title: "Edit", meta: "" } },
      tool: {
        locations: [
          { path: "notes.txt", line: 2 },
          { path: "notes.txt", line: 3 },
        ],
        diffs: [{ path: "notes.txt", oldText: "before", newText: "after", truncated: true }],
        output: { text: "<b>done</b>", truncated: true },
      },
    };
    const render = () => elements(harness().render(() => ToolStep(props)));
    const button = () => render().find((node) => node.type === "button")?.props as Props;
    expect(button()["aria-expanded"]).toBe(false);
    expect(render().some((node) => node.type === "pre")).toBe(false);
    call(button(), "onClick");
    expect(button()["aria-expanded"]).toBe(true);
    expect(render().find((node) => node.type === "pre")?.props.children).toBe("<b>done</b>");
    expect(render().find((node) => node.props.modified === "after")?.props.original).toBe("before");
    expect(
      render()
        .filter((node) => node.props.line)
        .map((node) => node.props.line),
    ).toEqual([3, 2]);
    call(button(), "onClick");
    expect(render().some((node) => node.type === "pre")).toBe(false);
  });

  const items: TimelineItem[] = [
    {
      kind: "steps",
      id: "t1:s",
      steps: [{ key: "4", type: "thought", text: "Checking" }],
      live: false,
    },
    {
      kind: "reply",
      id: "t1:m0",
      index: 5,
      at: undefined,
      block: { key: "5", type: "message", text: "Done" },
    },
  ];
  function setup(overrides: Partial<ChatTranscriptProps> = {}) {
    let top = 0;
    const listeners = new Map<string, () => void>();
    const viewport = {
      scrollHeight: 1000,
      clientHeight: 400,
      get scrollTop() {
        return top;
      },
      set scrollTop(value: number) {
        top = Math.max(0, Math.min(600, value));
      },
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    };
    const match = { scrollIntoView: vi.fn(), focus: vi.fn() };
    const list = { querySelector: vi.fn(() => match) };
    const props: ChatTranscriptProps = {
      scrollKey: "chat",
      active: true,
      label: "Chat",
      items,
      openLink: vi.fn(),
      ...overrides,
    };
    const render = () => {
      const named = (tree: unknown, name: string) =>
        elements(tree).find((element) =>
          String(element.props.className ?? "")
            .split(" ")
            .includes(name),
        );
      const all = elements(
        harness().render(
          () => ChatTranscript(props),
          (output) => {
            call(named(output, "chat-transcript")?.props as Props, "ref", viewport);
            call(named(output, "chat-transcript-list")?.props as Props, "ref", list);
          },
        ),
      );
      const find = (name: string) => named(all, name);
      return {
        steps: all.find((element) => element.type === ChatSteps)?.props as Props,
        earlier: find("chat-show-earlier")?.props as Props | undefined,
        jump: find("chat-jump-latest")?.props as Props | undefined,
      };
    };
    render();
    render();
    return { props, render, viewport, listeners, match, list };
  }

  it("opens step details on request and stops following while they are read", () => {
    const transcript = setup();
    expect(transcript.viewport.scrollTop).toBe(600);
    expect(transcript.render().steps.expanded).toBe(false);
    expect(transcript.render().jump).toBeUndefined();
    call(transcript.render().steps, "onToggle");
    expect(transcript.render().steps.expanded).toBe(true);
    // Reading details is not following: new content must not move the reader.
    const jump = transcript.render().jump;
    expect(jump?.["aria-label"]).toBe("Jump to latest");
    call(jump as Props, "onClick");
    expect(transcript.render().jump).toBeUndefined();
    call(transcript.render().steps, "onToggle");
    expect(transcript.render().steps.expanded).toBe(false);
  });

  it("shows earlier history without following, and follows again after sending", () => {
    const onShowEarlier = vi.fn();
    const transcript = setup({ earlier: 3, onShowEarlier });
    call(transcript.render().earlier as Props, "onClick");
    expect(onShowEarlier).toHaveBeenCalledOnce();
    expect(transcript.render().jump).toBeDefined();
    transcript.props.follow = 1;
    transcript.render();
    expect(transcript.render().jump).toBeUndefined();
    expect(transcript.viewport.scrollTop).toBe(600);
  });

  it("reveals a search result once, opening the step summary that holds it", () => {
    const transcript = setup({ target: { eventIndex: 4, serial: 1 } });
    expect(transcript.render().steps.expanded).toBe(true);
    expect(transcript.list.querySelector).toHaveBeenCalledWith('[data-event-index="4"]');
    expect(transcript.match.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    expect(transcript.match.focus).toHaveBeenCalledWith({ preventScroll: true });
    transcript.render();
    expect(transcript.match.scrollIntoView).toHaveBeenCalledOnce();
    // A repeated search for the same place reveals it again.
    transcript.props.target = { eventIndex: 5, serial: 2 };
    transcript.render();
    expect(transcript.match.scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("forgets open details when the conversation changes", () => {
    const transcript = setup();
    call(transcript.render().steps, "onToggle");
    expect(transcript.render().steps.expanded).toBe(true);
    transcript.props.scrollKey = "another";
    transcript.render();
    expect(transcript.render().steps.expanded).toBe(false);
  });
});
