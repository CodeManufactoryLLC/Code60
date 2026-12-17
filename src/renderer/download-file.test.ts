import { afterEach, describe, expect, it, vi } from "vitest";
import { triggerDownload } from "./download-file.js";

describe("triggerDownload", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("clicks a temporary link to the file, then releases it", () => {
    vi.useFakeTimers();
    const anchor = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    const append = vi.fn();
    vi.stubGlobal("document", { createElement: () => anchor, body: { appendChild: append } });
    const create = vi.fn(() => "blob:file");
    const revoke = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: create, revokeObjectURL: revoke });

    triggerDownload("chat.md", "text/markdown", "hello");

    const blob = (create.mock.calls[0] as unknown as [Blob])[0];
    expect(blob.type).toBe("text/markdown");
    expect(anchor).toMatchObject({ href: "blob:file", download: "chat.md" });
    expect(append).toHaveBeenCalledWith(anchor);
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(anchor.remove).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(revoke).toHaveBeenCalledWith("blob:file");
  });
});
