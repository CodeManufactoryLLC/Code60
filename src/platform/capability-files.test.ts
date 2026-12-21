import { mkdirSync, openSync, readSync, renameSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readCapabilityText, revealCapability, safeFilePart } from "./capability-files.js";
import { hostPlatform } from "./host.js";

const launch = vi.hoisted(() =>
  vi.fn((_file: string, _args: string[], _options: unknown, done: () => void) => done()),
);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: launch,
}));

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

it("reveals a validated large file without reading its body", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-reveal-")));
  try {
    writeFileSync(join(root, "large.md"), "x".repeat(524289));
    vi.mocked(readSync).mockClear();
    launch.mockClear();
    await revealCapability(root, "large.md", true);
    expect(readSync).not.toHaveBeenCalled();
    expect(launch).toHaveBeenCalledOnce();
    expect(() => revealCapability(root, "../large.md", true)).toThrow();
    expect(() => revealCapability(root, "missing.md", true)).toThrow();
    expect(launch).toHaveBeenCalledOnce();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.runIf(hostPlatform().os !== "win32")(
  "reveals native spellings while enforcing portable generated names",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "code60-native-")));
    try {
      const folder = "Questions?";
      const name = "Q4 | Notes.md";
      const directory = join(root, folder);
      mkdirSync(directory);
      const path = join(directory, name);
      writeFileSync(path, "current");
      for (const part of [folder, name, "a".repeat(221), "CON.txt"])
        expect(() => safeFilePart(part)).toThrow();
      launch.mockClear();
      await revealCapability(root, folder + "/" + name, true);
      const selected = hostPlatform().os === "darwin" ? path : directory;
      expect(launch.mock.calls[0]?.[1]).toContain(selected);
      expect(readCapabilityText(root, folder + "/" + name)?.text).toBe("current");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
