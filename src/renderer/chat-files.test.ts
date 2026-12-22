import { describe, expect, it, vi } from "vitest";
import { readChatFiles } from "./chat-files.js";

function picked(name: string, content: string | Uint8Array) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const arrayBuffer = vi.fn(async () => bytes.slice().buffer);
  return { name, size: bytes.byteLength, arrayBuffer };
}

describe("reading chosen chat files", () => {
  it("adds UTF-8 text by name and refuses binary, empty and long files by name", async () => {
    const text = picked("main.ts", "export const ok = true;\n");
    const binary = picked("image.png", new Uint8Array([0x89, 0x50, 0xff, 0xfe]));
    const nul = picked("data.bin", "a\0b");
    const long = picked("long.txt", "x".repeat(8001));
    const huge = picked("huge.log", "");
    huge.size = 1_000_000;
    const empty = picked("empty.txt", "");
    const result = await readChatFiles([text, binary, nul, long, huge, empty], 8);
    expect(result.added).toEqual([{ name: "main.ts", text: "export const ok = true;\n" }]);
    expect(result.refused).toEqual([
      {
        name: "image.png",
        message:
          "Could not attach image.png. Choose a valid PNG or JPEG up to 24 MiB and 32 megapixels.",
      },
      { name: "data.bin", message: "data.bin is not a text file and was not attached." },
      {
        name: "long.txt",
        message: "long.txt is longer than 8,000 characters and was not attached.",
      },
      {
        name: "huge.log",
        message: "huge.log is longer than 8,000 characters and was not attached.",
      },
      { name: "empty.txt", message: "empty.txt is empty and was not attached." },
    ]);
    expect(text.arrayBuffer).toHaveBeenCalledTimes(1);
    expect(huge.arrayBuffer).not.toHaveBeenCalled();
    expect(empty.arrayBuffer).not.toHaveBeenCalled();
  });
  it("keeps UTF-8 SVG as quoted file text and rejects binary SVG", async () => {
    const text = "<svg><text>Résumé</text></svg>";
    const type = "image/svg+xml";
    const result = await readChatFiles(
      [
        { ...picked("diagram.svg", text), type },
        { ...picked("bad.svg", new Uint8Array([255])), type },
      ],
      2,
    );
    expect(result.added).toEqual([{ name: "diagram.svg", text }]);
    expect(result.refused).toEqual([
      { name: "bad.svg", message: "bad.svg is not a text file and was not attached." },
    ]);
  });
  it("counts characters after decoding and keeps exactly 8,000", async () => {
    const result = await readChatFiles([picked("wide.txt", "é".repeat(8000))], 1);
    expect(result.added[0]).toMatchObject({ text: "é".repeat(8000) });
  });
  it("adds only the files that fit in the remaining room and states the limit", async () => {
    const files = ["a", "b", "c"].map((name) => picked(`${name}.md`, name));
    const result = await readChatFiles(files, 2);
    expect(result.added.map((file) => file.name)).toEqual(["a.md", "b.md"]);
    expect(result.refused).toEqual([
      { name: "", message: "Attachment limit reached (8 max). Some files were not attached." },
    ]);
  });
  it("refuses unreadable files and names that cannot travel as labels", async () => {
    const unreadable = picked("gone.txt", "x");
    unreadable.arrayBuffer.mockRejectedValue(new Error("removed"));
    const result = await readChatFiles([unreadable, picked("a\nb.txt", "x")], 8);
    expect(result.added).toEqual([]);
    expect(result.refused.map((item) => item.message)).toEqual([
      "gone.txt could not be read and was not attached.",
      "a\nb.txt has a name that cannot be attached.",
    ]);
  });
});
