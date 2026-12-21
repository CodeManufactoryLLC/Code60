import { openSync, readSync, renameSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readCapabilityText, revealCommand } from "./capability-files.js";
import { hostPlatform } from "./host.js";
import { createFakeHost } from "./host-fake.js";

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

it("selects an ordinary file in Finder without launching it and keeps directory opening intact", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "capability-reveal-")));
  try {
    const name = "Some notes.md";
    const path = join(root, name);
    writeFileSync(path, "Text");
    const mac = createFakeHost({ os: "darwin" });
    if (hostPlatform().os !== "win32") {
      for (const native of ["What changed?.md", "Design | QA.md", "A".repeat(221) + ".txt"]) {
        const existing = join(root, native);
        writeFileSync(existing, "Saved outside Code60");
        expect(revealCommand(root, native, mac)).toEqual({
          file: "/usr/bin/open",
          args: ["-R", existing],
        });
      }
    }
    expect(revealCommand(root, name, mac)).toEqual({ file: "/usr/bin/open", args: ["-R", path] });
    expect(revealCommand(root, "", mac)).toEqual(mac.openCommand(root));
    expect(revealCommand(root, name, createFakeHost({ os: "linux" }))).toEqual({
      file: "xdg-open",
      args: [root],
    });
    expect(revealCommand(root, name, createFakeHost({ os: "win32" })).args).toEqual([
      "/select,",
      path,
    ]);
    expect(() => revealCommand(root, "../outside", mac)).toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
