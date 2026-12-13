import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Command } from "../bridge/index.js";
import {
  ChatComposer,
  composerKey,
  insertCommand,
  matchingCommands,
  sendNowShortcut,
} from "./chat-composer.js";

const commands = [
  { id: "1", name: "review", title: "Review changes", content: "x", enabled: true },
  { id: "2", name: "ship", title: "Ship it", content: "x", enabled: true },
] as unknown as Command[];
const key = (name: string, options = 0, extra: Partial<Parameters<typeof composerKey>[0]> = {}) =>
  composerKey({ key: name, shiftKey: false, composing: false, options, selected: 0, ...extra });

describe("composer keys", () => {
  it("sends on Enter and breaks the line on Shift+Enter", () => {
    expect(key("Enter")).toEqual({ type: "send" });
    expect(key("Enter", 0, { shiftKey: true })).toBeNull();
    expect(key("a")).toBeNull();
    expect(key("Tab")).toBeNull();
    expect(key("Escape")).toBeNull();
  });

  it("never acts while an input method is composing", () => {
    expect(key("Enter", 0, { composing: true })).toBeNull();
    expect(key("Enter", 2, { composing: true })).toBeNull();
  });

  it("gives an open command list the keys before sending", () => {
    expect(key("Enter", 2)).toEqual({ type: "insert" });
    expect(key("Tab", 2)).toEqual({ type: "insert" });
    expect(key("Escape", 2)).toEqual({ type: "dismiss" });
    expect(key("ArrowDown", 2)).toEqual({ type: "select", index: 1 });
    expect(key("ArrowDown", 2, { selected: 1 })).toEqual({ type: "select", index: 0 });
    expect(key("ArrowUp", 2)).toEqual({ type: "select", index: 1 });
    expect(key("Enter", 2, { shiftKey: true })).toBeNull();
  });
});

describe("composer keys while a turn runs", () => {
  it("queues on Enter and sends now on Cmd/Ctrl+Enter, keeping Shift+Enter a line break", () => {
    expect(key("Enter", 0, { busy: true })).toEqual({ type: "send", delivery: "queue" });
    expect(key("Enter", 0, { busy: true, modifier: true })).toEqual({
      type: "send",
      delivery: "interrupt",
    });
    expect(key("Enter", 0, { busy: true, shiftKey: true })).toBeNull();
    expect(key("Enter", 0, { busy: true, composing: true })).toBeNull();
  });

  it("leaves idle sending unchanged and lets an open command list take Enter first", () => {
    expect(key("Enter", 0, { modifier: true })).toEqual({ type: "send" });
    expect(key("Enter", 2, { busy: true })).toEqual({ type: "insert" });
    expect(key("Enter", 2, { busy: true, modifier: true })).toEqual({ type: "insert" });
  });

  it("names the Send now shortcut for the platform", () => {
    expect(sendNowShortcut("mac")).toBe("⌘Enter");
    expect(sendNowShortcut("other")).toBe("Ctrl+Enter");
  });
});

describe("composer commands", () => {
  it("offers commands only while the caret is in a leading slash or dollar token", () => {
    // Built-in commands follow the project's own.
    expect(
      matchingCommands(commands, "/", 1)
        .slice(0, 2)
        .map((entry) => entry.name),
    ).toEqual(["review", "ship"]);
    expect(matchingCommands(commands, "$revi", 5).map((entry) => entry.name)).toEqual(["review"]);
    expect(matchingCommands(commands, "/SHIP", 5).map((entry) => entry.name)).toEqual(["ship"]);
    expect(matchingCommands(commands, "$review now", 9)).toEqual([]);
    expect(matchingCommands(commands, "$re", 0)).toEqual([]);
    expect(matchingCommands(commands, "say /review", 11)).toEqual([]);
    expect(matchingCommands(commands, "/no-such-command", 16)).toEqual([]);
  });

  it("inserts the canonical token and keeps the arguments", () => {
    expect(insertCommand("/re the diff", "review")).toEqual({
      text: "$review the diff",
      caret: 8,
    });
    expect(insertCommand("$", "ship")).toEqual({ text: "$ship ", caret: 6 });
  });
});

describe("composer dock", () => {
  const render = (props: Partial<Parameters<typeof ChatComposer>[0]> = {}) =>
    renderToStaticMarkup(
      <ChatComposer
        active
        label="Message to orchestrator"
        draft=""
        disabled={false}
        canSend
        onEdit={vi.fn()}
        onSend={vi.fn()}
        {...props}
      />,
    );

  it("orders tray, text, then controls with Send, and renders nothing after them", () => {
    const html = render({
      draft: "Hello",
      commands,
      tray: <p>1 attachment</p>,
      controls: <span>Model</span>,
    });
    expect(html).toMatch(/^<section class="chat-composer" aria-label="Chat composer"/);
    const order = ["1 attachment", "<textarea", "Model", 'aria-label="Send"'].map((part) =>
      html.indexOf(part),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(html).toMatch(/<\/button><\/div><\/section>$/);
    expect(html).toContain('aria-label="Message to orchestrator"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).not.toContain('role="combobox"');
    expect(html).toContain('placeholder="Message… (type / for commands)"');
    expect(html).toContain('spellCheck="false"');
    expect(html).toContain(">Hello</textarea>");
    expect(html).toContain('data-can-send="true"');
    expect(html).not.toContain('class="command-picker"');
  });

  it("disables Send without text or permission, and swaps it for Stop during a turn", () => {
    const send = (html: string) => html.match(/<button[^>]*aria-label="Send"[^>]*>/)?.[0] ?? "";
    expect(send(render())).toContain('disabled=""');
    expect(send(render({ draft: "   " }))).toContain('disabled=""');
    expect(send(render({ draft: "Go" }))).not.toContain("disabled");
    expect(send(render({ draft: "Go" }))).toContain("cds--btn--primary");
    const blocked = render({ draft: "Go", canSend: false });
    expect(send(blocked)).toContain('disabled=""');
    expect(blocked).not.toContain("data-can-send");
    const working = render({ draft: "Go", stop: vi.fn() });
    expect(working).toContain('aria-label="Stop"');
    expect(working).not.toContain('aria-label="Send"');
    expect(render({ disabled: true })).toMatch(/<textarea[^>]*disabled=""/);
  });

  it("keeps the field editable during a turn and offers Stop, Queue and Send now", () => {
    const html = render({ draft: "Next", busy: true, stop: vi.fn() });
    expect(html).not.toMatch(/<textarea[^>]*disabled=""/);
    const buttons = [...html.matchAll(/aria-label="([^"]+)"/g)].map((match) => match[1]);
    expect(buttons.slice(-3)).toEqual(["Stop", "Queue", "Send now"]);
    expect(html).not.toContain('aria-label="Send"');
    expect(html).toContain('data-tooltip="Queue: send when this turn ends (Enter)"');
    expect(html).toMatch(
      /data-tooltip="Send now: stop this turn and send \((⌘Enter|Ctrl\+Enter)\)"/,
    );
    const queue = html.match(/<button[^>]*aria-label="Queue"[^>]*>/)?.[0] ?? "";
    expect(queue).not.toContain("disabled");
    // Nothing to queue yet: both stay disabled until there is text.
    const empty = render({ busy: true });
    expect(empty.match(/<button[^>]*aria-label="Queue"[^>]*>/)?.[0]).toContain('disabled=""');
    expect(empty.match(/<button[^>]*aria-label="Send now"[^>]*>/)?.[0]).toContain('disabled=""');
  });

  it("uses the label as the placeholder without commands and can hide text entry", () => {
    const plain = render({ label: "Describe the workflow", limit: 16_000 });
    expect(plain).toContain('placeholder="Describe the workflow"');
    expect(plain).toContain('maxLength="16000"');
    expect(plain).not.toContain("aria-autocomplete");
    const inactive = render({ hideInput: true, tray: <p>Agent is inactive.</p> });
    expect(inactive).toContain("Agent is inactive.");
    expect(inactive).not.toContain("<textarea");
    expect(inactive).not.toContain("</button>");
    expect(inactive).not.toContain('aria-label="Send"');
  });
});
