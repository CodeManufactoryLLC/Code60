import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectTask } from "../src/bridge/index.js";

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

import type { PullRequestState } from "../src/renderer/kit.js";
import type { LineGroup, LineRow } from "../src/renderer/plugins/factory/factory-line.js";
import { FactoryLineStage } from "../src/renderer/plugins/factory/factory-line-view.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Node = ReturnType<typeof elements>[number];

afterEach(() => {
  harness().unmount();
});

const url = "https://github.com/acme/app/pull/42";
const task = {
  id: "login-task",
  specId: "login-spec",
  name: "Login",
  status: "factory-review",
  updatedAt: "2026-12-15T00:00:00.000Z",
} as unknown as ProjectTask;
const rowWith = (pull: LineRow["pull"]): LineRow => ({
  projectId: "app",
  project: "app",
  specId: "login-spec",
  title: "Login",
  updatedAt: task.updatedAt,
  task,
  pull,
  advance: { kind: "continue" } as unknown as LineRow["advance"],
});
const groupOf = (row: LineRow): LineGroup => ({
  stage: "factory-review",
  name: "In review",
  rows: [row],
});

function stage(row: LineRow) {
  const handlers = {
    openLink: vi.fn(async () => true),
    onOpenSpec: vi.fn(),
    onPlay: vi.fn(),
    onWatch: vi.fn(),
    onActions: vi.fn(),
  };
  const render = () => FactoryLineStage({ group: groupOf(row), ...handlers });
  const tree = elements(harness().render(render));
  harness().unmount();
  const markup = renderToStaticMarkup(render());
  return { handlers, tree, markup };
}

const badgeOf = (tree: Node[]) => tree.find((node) => node.props.className === "factory-line-pull");
const linkOf = (tree: Node[]) => tree.find((node) => node.props.href === url);
const activate = (link: Node | undefined) => {
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
  const onClick = link?.props.onClick;
  if (typeof onClick !== "function") throw new Error("No click handler");
  onClick(event);
  return event;
};
const expectOnlyOpened = (handlers: ReturnType<typeof stage>["handlers"]) => {
  expect(handlers.openLink).toHaveBeenCalledExactlyOnceWith({ url });
  expect(handlers.onOpenSpec).not.toHaveBeenCalled();
  expect(handlers.onPlay).not.toHaveBeenCalled();
  expect(handlers.onWatch).not.toHaveBeenCalled();
  expect(handlers.onActions).not.toHaveBeenCalled();
};

describe("A card's pull request on the Factory line", () => {
  it("is one link with the icon, the number, the hover text and a full accessible name", () => {
    const { tree, markup } = stage(rowWith({ number: 42, url, state: "open" }));
    expect(badgeOf(tree)?.props.title).toBe("Open pull request #42");
    const link = linkOf(tree);
    expect(link?.props["aria-label"]).toBe("Pull request #42, open, opens GitHub in your browser");
    // The link sits in the badge, beside the title's button rather than inside it.
    expect(elements(badgeOf(tree)?.props.children)).toContain(link);
    expect(markup).toMatch(
      /<p class="factory-line-pull" title="Open pull request #42"><a [^>]*href="https:\/\/github.com\/acme\/app\/pull\/42"[^>]*aria-label="Pull request #42, open, opens GitHub in your browser"[^>]*>.*#42<\/a><\/p>/,
    );
    // A real link reached by Tab: nothing takes it out of the tab order.
    expect(markup).not.toMatch(/<a [^>]*tabindex="-1"/);
  });

  it("opens through the web-link opener on a click and nothing else on the card", () => {
    const { handlers, tree } = stage(rowWith({ number: 42, url, state: "open" }));
    const event = activate(linkOf(tree));
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
    expectOnlyOpened(handlers);
  });

  it("opens once on Enter, which a link turns into the same click", () => {
    const { handlers, tree } = stage(rowWith({ number: 42, url, state: "closed" }));
    const link = linkOf(tree);
    // No key handler of its own: Enter on the focused link fires its click once.
    expect(link?.props.onKeyDown).toBeUndefined();
    const event = activate(link);
    expect(event.stopPropagation).toHaveBeenCalled();
    expectOnlyOpened(handlers);
  });

  it("shows the icon and number as plain text without a valid GitHub address", () => {
    for (const bad of [
      undefined,
      "",
      "http://github.com/acme/app/pull/42",
      "https://example.com/acme/app/pull/42",
      "https://github.com/acme/app/pull/7",
      "https://me:secret@github.com/acme/app/pull/42",
    ]) {
      const { tree, markup } = stage(rowWith({ number: 42, url: bad as string, state: "merged" }));
      expect(badgeOf(tree)?.props.title).toBe("Merged pull request #42");
      expect(tree.some((node) => "href" in node.props)).toBe(false);
      expect(markup).toMatch(
        /<p class="factory-line-pull" title="Merged pull request #42"><svg[\s\S]*#42<\/p>/,
      );
      harness().unmount();
    }
  });

  // GitHub's drafts reach the line as open (`PullRequestState` has no draft), so these are all.
  it("links an open, merged or closed pull request alike", () => {
    const states: [PullRequestState, string][] = [
      ["open", "Open"],
      ["merged", "Merged"],
      ["closed", "Closed"],
    ];
    for (const [state, label] of states) {
      const { handlers, tree } = stage(rowWith({ number: 42, url, state }));
      const link = linkOf(tree);
      expect(link?.props["aria-label"]).toBe(
        `Pull request #42, ${state}, opens GitHub in your browser`,
      );
      expect(badgeOf(tree)?.props.title).toBe(`${label} pull request #42`);
      activate(link);
      expectOnlyOpened(handlers);
      harness().unmount();
    }
  });
});
