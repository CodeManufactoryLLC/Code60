import { openSync, readSync, renameSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readCapabilityText } from "./capability-files.js";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync), readSync: vi.fn(fs.readSync) };
});

it("refuses a capability file replaced after open, before reading either file", async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-capability-")));
  const path = join(root, "intent.md");
  try {
    expect(readCapabilityText(root, "intent.md")).toBeNull();
    writeFileSync(path, "Original");
    vi.mocked(openSync).mockImplementationOnce((...args) => {
      const handle = fs.openSync(...args);
      renameSync(path, join(root, "old.md"));
      writeFileSync(path, "Replaced");
      return handle;
    });
    vi.mocked(readSync).mockClear();
    expect(() => readCapabilityText(root, "intent.md")).toThrow("ordinary file");
    expect(readSync).not.toHaveBeenCalled();
    expect(readCapabilityText(root, "intent.md")?.text).toBe("Replaced");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
