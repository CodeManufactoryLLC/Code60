import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as download from "./download-file.js";
import { ExportChatButton } from "./export-chat-button.js";

describe("ExportChatButton", () => {
  it("is disabled until the chat has a message", () => {
    const empty = renderToStaticMarkup(<ExportChatButton title="Chat" blocks={[]} />);
    expect(empty).toContain('aria-label="Export transcript"');
    expect(empty).toContain("disabled");
    const said = renderToStaticMarkup(
      <ExportChatButton title="Chat" blocks={[{ key: "0", type: "prompt", text: "Hi" }]} />,
    );
    expect(said).toContain('aria-label="Export transcript"');
    expect(said).not.toContain("disabled");
  });

  it("saves the chat as a Markdown file when clicked", () => {
    const save = vi.spyOn(download, "triggerDownload").mockImplementation(() => undefined);
    const element = ExportChatButton({
      title: "Build fix",
      blocks: [{ key: "0", type: "prompt", text: "Hi" }],
    });
    (element.props as { onClick(): void }).onClick();
    expect(save).toHaveBeenCalledOnce();
    const [filename, mime, content] = save.mock.calls[0] as [string, string, string];
    expect(filename).toMatch(/^build-fix-\d{4}-\d{2}-\d{2}\.md$/);
    expect(mime).toBe("text/markdown");
    expect(content).toContain("# Build fix");
    expect(content).toContain("## You\n\nHi");
    save.mockRestore();
  });
});
