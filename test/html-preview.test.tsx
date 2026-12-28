import { afterEach, describe, expect, it, vi } from "vitest";
import { elements } from "./support/hook-harness.js";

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

import {
  HtmlFile,
  type HtmlView,
  htmlPreviewUrl,
  previewsHtml,
} from "../src/renderer/html-preview.js";

const local = { protocol: "http:", hostname: "127.0.0.1", port: "6060" };
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

afterEach(() => runtime.current?.unmount());

describe("HTML preview addresses", () => {
  it("offers previews only to a page on the computer Code60 runs on", () => {
    expect(previewsHtml(local)).toBe(true);
    expect(previewsHtml({ ...local, hostname: "localhost", port: "" })).toBe(true);
    expect(previewsHtml({ ...local, hostname: "192.168.1.4" })).toBe(false);
    expect(previewsHtml({ ...local, protocol: "https:" })).toBe(false);
    expect(previewsHtml(undefined)).toBe(false);
  });

  it("names the file on the preview's own origin", () => {
    expect(htmlPreviewUrl("ab", "my site/a#1.html", local)).toBe(
      "http://ab.localhost:6060/my%20site/a%231.html",
    );
    expect(htmlPreviewUrl("ab", "a.html", { ...local, port: "" })).toBe(
      "http://ab.localhost/a.html",
    );
  });
});

describe("HtmlFile", () => {
  const show = (change: Partial<HtmlView> = {}, version: string | undefined = "1") => {
    const view: HtmlView = {
      source: false,
      onSource: vi.fn(),
      open: vi.fn().mockResolvedValue("http://ab.localhost/a.html"),
      ...change,
    };
    const render = (now = version) =>
      elements(
        runtime.current!.render(() =>
          HtmlFile({ path: "a.html", view, version: now, children: "the source" }),
        ),
      );
    return { view, render };
  };
  const frame = (tree: ReturnType<typeof elements>) => {
    const shown = tree.find((element) => element.type === "iframe");
    return shown && { props: shown.props, key: (shown as { key?: unknown }).key };
  };

  it("shows the page in a frame that cannot move Code60's window", async () => {
    const { view, render } = show();
    expect(frame(render())).toBeUndefined();
    await settle();
    const shown = frame(render());
    expect(view.open).toHaveBeenCalledWith("a.html");
    expect(shown?.props.src).toBe("http://ab.localhost/a.html");
    expect(shown?.props.sandbox).not.toContain("allow-top-navigation");
  });

  it("loads the page again when the file changes or the person reloads it", async () => {
    const { view, render } = show();
    render();
    await settle();
    const first = frame(render())?.key;
    expect(frame(render())?.key).toBe(first);
    const changed = frame(render("2"))?.key;
    expect(changed).not.toBe(first);
    const reload = render("2").find((el) => el.props["aria-label"] === "Reload preview");
    (reload!.props.onClick as () => void)();
    expect(frame(render("2"))?.key).not.toBe(changed);
    expect(view.open).toHaveBeenCalledTimes(2);
  });

  it("shows a compact single-line header with the file name and no content switcher or Open in browser link", async () => {
    const { render } = show();
    render();
    await settle();
    const tree = render();
    const pathEl = tree.find((element) => element.props.className === "html-preview-path");
    expect(pathEl?.props.children).toBe("a.html");
    expect(pathEl?.props.title).toBe("a.html");
    expect(tree.find((element) => element.props["aria-label"] === "Show file as")).toBeUndefined();
    expect(tree.find((element) => element.props.className === "html-preview-open")).toBeUndefined();
    expect(tree.find((element) => element.props["aria-label"] === "Reload preview")).toBeDefined();
  });

  it("shows the source without asking for a page when source mode is requested", () => {
    const { view, render } = show({ source: true });
    const tree = render();
    expect(frame(tree)).toBeUndefined();
    expect(view.open).not.toHaveBeenCalled();
  });

  it("says why a page cannot be shown", async () => {
    const { render } = show({ open: vi.fn().mockRejectedValue(new Error("“a.html” was moved.")) });
    render();
    await settle();
    const tree = render();
    expect(frame(tree)).toBeUndefined();
    expect(tree.some((element) => element.props.message === "“a.html” was moved.")).toBe(true);
  });
});
