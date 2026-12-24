import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../core/index.js";
import { ShownImage, shownImageLabel } from "./chat-image.js";
import { chatHistory } from "./chat-timeline.js";
import { Modal } from "./modal.js";
import { transcript } from "./transcript.js";

type Slot = { value?: unknown; dependencies?: readonly unknown[] | undefined };
const hooks = vi.hoisted(() => ({
  slots: [] as Slot[],
  index: 0,
  effects: [] as (() => unknown)[],
}));

// Supporting lifecycle tests only: the browser journey covers the real DOM.
const slot = (): Slot => {
  const index = hooks.index++;
  hooks.slots[index] ??= {};
  return hooks.slots[index];
};
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const state = slot();
      if (!Object.hasOwn(state, "value")) state.value = initial;
      return [
        state.value,
        (update: unknown) => {
          state.value = typeof update === "function" ? update(state.value) : update;
        },
      ];
    },
    useEffect: (effect: () => unknown, dependencies?: readonly unknown[]) => {
      const state = slot();
      const changed =
        !state.dependencies ||
        dependencies?.some((value, index) => !Object.is(value, state.dependencies?.[index]));
      if (changed) hooks.effects.push(effect);
      state.dependencies = dependencies;
    },
  };
});

afterEach(() => {
  Object.assign(hooks, { slots: [], index: 0, effects: [] });
});

const image = {
  sha256: "a".repeat(64),
  mimeType: "image/png" as const,
  width: 640,
  height: 320,
  caption: "Login <script>alert(1)</script>",
};
const PNG = "iVBORw0KGgo=";

/** Renders the component as a function, runs its effects, and returns its tree. */
function render(props: Parameters<typeof ShownImage>[0]): ReactElement {
  hooks.index = 0;
  const tree = ShownImage(props) as ReactElement;
  for (const effect of hooks.effects.splice(0)) effect();
  return tree;
}

type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function find(node: ReactNode, match: (element: Element) => boolean): Element[] {
  if (!isValidElement(node)) return [];
  const element = node as Element;
  const children = ([] as ReactNode[]).concat(element.props.children ?? []);
  return [...(match(element) ? [element] : []), ...children.flatMap((child) => find(child, match))];
}

describe("ShownImage", () => {
  it("shows a caption only as text, as the alt text and the visible caption", () => {
    const markup = renderToStaticMarkup(
      <ShownImage image={image} read={undefined} eventIndex={4} />,
    );
    expect(markup).toContain(
      "<figcaption>Login &lt;script&gt;alert(1)&lt;/script&gt;</figcaption>",
    );
    expect(markup).toContain('aria-label="Login &lt;script&gt;alert(1)&lt;/script&gt;"');
    expect(markup).toContain('data-event-index="4"');
    expect(markup).not.toContain("<script>");
    expect(shownImageLabel({})).toBe("Image from the agent");
  });

  it("loads the image by its hash, opens it larger and frees it when it goes", async () => {
    const read = vi.fn(async () => ({ mimeType: "image/png" as const, data: PNG }));
    const created = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:shown");
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const props = { image, read };
    hooks.index = 0;
    ShownImage(props);
    const cleanup = hooks.effects.splice(0).map((effect) => effect())[0] as () => void;
    await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(read).toHaveBeenCalledWith(image.sha256);
    let tree = render(props);
    const [button] = find(tree, (element) => element.type === "button");
    expect(button?.props).toMatchObject({ "aria-label": `Open larger: ${image.caption}` });
    const [thumbnail] = find(button, (element) => element.type === "img");
    expect(thumbnail?.props).toMatchObject({ src: "blob:shown", alt: image.caption, width: 640 });
    expect(find(tree, (element) => element.type === Modal)).toEqual([]);
    const open = button?.props.onClick as (() => void) | undefined;
    expect(open).toBeTypeOf("function");
    open?.();
    tree = render(props);
    const [dialog] = find(tree, (element) => element.type === Modal);
    expect(dialog?.props).toMatchObject({ title: image.caption, closeLabel: "Close image" });
    const close = dialog?.props.onClose as (() => void) | undefined;
    expect(close).toBeTypeOf("function");
    close?.();
    expect(find(render(props), (element) => element.type === Modal)).toEqual([]);
    cleanup();
    expect(revoked).toHaveBeenCalledWith("blob:shown");
  });

  it("says when an image is no longer saved or cannot load", async () => {
    for (const [read, text] of [
      [async () => null, "This image is no longer saved."],
      [async () => Promise.reject(new Error("offline")), "Could not load this image."],
    ] as const) {
      Object.assign(hooks, { slots: [], effects: [] });
      const props = { image, read };
      render(props);
      await vi.waitFor(() => {
        const [placeholder] = find(render(props), (element) => element.props.role === "img");
        expect(placeholder?.props.children).toBe(text);
      });
    }
  });
});

it("places an image after the reply of its turn, never among the steps", () => {
  const at = "2026-12-24T00:00:00.000Z";
  const events: RunEvent[] = [
    { runId: "r1", at, type: "prompt", turn: 1, text: "show me" },
    { runId: "r1", at, type: "message", text: "Here it is." },
    {
      runId: "r1",
      at,
      type: "image",
      sha256: image.sha256,
      mimeType: "image/png",
      bytes: 10,
      width: 2,
      height: 2,
      source: "tool",
      caption: "Shot",
    },
  ];
  expect(transcript(events).at(-1)).toMatchObject({ type: "image", text: "Shot" });
  const { items } = chatHistory({ events, status: "idle" });
  expect(items.map((item) => item.kind)).toEqual(["prompt", "reply", "image"]);
});
