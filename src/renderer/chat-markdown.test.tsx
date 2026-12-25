import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChatMarkdown, frameThrottle } from "./chat-markdown.js";

const render = (text: string) =>
  renderToStaticMarkup(<ChatMarkdown text={text} openLink={async () => true} />);

it("renders Markdown and GFM as semantic React elements", () => {
  const html = render(
    [
      "# Heading",
      "",
      "**Bold** and *italic* and ~~removed~~ with `Code`.",
      "",
      "> Quote",
      "",
      "1. First",
      "2. Second",
      "",
      "- [x] Done",
      "- [ ] Next",
      "",
      "| Name | Value |",
      "| --- | --- |",
      "| One | Two |",
      "",
      "```ts",
      "const value = '<tag>'; // Keep CASE",
      "```",
    ].join("\n"),
  );
  for (const fragment of [
    "<h1>Heading</h1>",
    "<strong>Bold</strong>",
    "<em>italic</em>",
    "<del>removed</del>",
    "<code>Code</code>",
    "<blockquote>",
    "<ol>",
    "<table>",
    "<th>Name</th>",
    'type="checkbox" disabled="" checked=""',
    'class="language-ts"',
    "const value = &#x27;&lt;tag&gt;&#x27;; // Keep CASE",
  ])
    expect(html).toContain(fragment);
});

it("keeps HTML literal, suppresses image loads and makes unsupported destinations inert", () => {
  const html = render(
    [
      '<script>alert("no")</script>',
      "",
      '<img src="https://example.com/beacon" onerror="alert(1)">',
      "",
      "![Image description](https://example.com/image.png)",
      "",
      "[Unsafe](javascript:alert%281%29) [Local](file:///tmp/test) [Relative](src/file.ts)",
      "[Mail](mailto:user@example.com) [Credentials](https://user:pass@example.com)",
      "[Web](https://example.com/path)",
    ].join("\n"),
  );
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("Image description");
  expect(html).not.toMatch(/<(?:script|img|iframe)\b/);
  expect(html).not.toContain('href="file:');
  expect(html).not.toContain('href="javascript:');
  expect(html).not.toContain('href="mailto:');
  expect(html.match(/<a /g)).toHaveLength(1);
  expect(html).toContain('href="https://example.com/path"');
  expect(html).toContain("opens browser after confirmation");
});

it("accepts incomplete streamed Markdown without opening links or modifying source", () => {
  const openLink = vi.fn(async () => true);
  const text =
    "# Result\n\n**Still streaming**\n\n```ts\nconst x = '<tag>';\n```\n\n[Web](https://example.com)";
  for (let end = 1; end <= text.length; end++) {
    expect(() =>
      renderToStaticMarkup(<ChatMarkdown text={text.slice(0, end)} openLink={openLink} />),
    ).not.toThrow();
  }
  expect(openLink).not.toHaveBeenCalled();
  expect(text).toContain("**Still streaming**");
});

describe("frameThrottle", () => {
  /** Frames that run only when the test says, as a browser runs one per display refresh. */
  function frames() {
    const queued: (() => void)[] = [];
    return {
      request: (callback: () => void) => queued.push(callback),
      run() {
        for (const callback of queued.splice(0)) callback();
      },
      get pending() {
        return queued.length;
      },
    };
  }

  it("shows the first change at once and later ones in the same frame on the next frame", () => {
    const frame = frames();
    const redraw = vi.fn();
    const throttle = frameThrottle("", frame.request, redraw);
    expect(throttle.show("Hel")).toBe("Hel");
    expect(throttle.show("Hello")).toBe("Hel");
    expect(throttle.show("Hello, wor")).toBe("Hel");
    // One frame is asked for, however many chunks arrive in it.
    expect(frame.pending).toBe(1);
    frame.run();
    expect(redraw).toHaveBeenCalledTimes(1);
    expect(throttle.show("Hello, wor")).toBe("Hello, wor");
  });

  it("always shows the final text once the stream ends", () => {
    const frame = frames();
    let rendered = "";
    const throttle = frameThrottle("", frame.request, () => {
      rendered = throttle.show(latest);
    });
    let latest = "";
    for (const chunk of ["One", " two", " three", " four."]) {
      latest += chunk;
      rendered = throttle.show(latest);
    }
    expect(rendered).toBe("One");
    // The stream has ended: no chunk follows, and the next frames settle on the whole reply.
    while (frame.pending) frame.run();
    expect(rendered).toBe("One two three four.");
  });

  it("asks for nothing when the text did not change or the shown text is current", () => {
    const frame = frames();
    const redraw = vi.fn();
    const throttle = frameThrottle("Done", frame.request, redraw);
    expect(throttle.show("Done")).toBe("Done");
    expect(frame.pending).toBe(0);
    throttle.show("Done!");
    frame.run();
    expect(redraw).not.toHaveBeenCalled();
  });

  it("shows every text at once without animation frames", () => {
    const throttle = frameThrottle("", undefined, () => undefined);
    expect(throttle.show("a")).toBe("a");
    expect(throttle.show("ab")).toBe("ab");
  });
});
