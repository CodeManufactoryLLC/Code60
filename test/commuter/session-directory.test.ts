import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { sessionDirectoryFor } from "../../src/commuter/session-directory.js";

const AGENT = "/home/someone/.pi/agent";
/** The root working directories resolve under: "/" on POSIX, the current drive on Windows. */
const ROOT = resolve("/");
/** pi's encoding of a working directory as a directory name, without the "--" around it. */
const encoded = (path: string) => path.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-");
/** What the root adds to a default name: nothing on POSIX, the drive on Windows. */
const ROOT_BYTES = Buffer.byteLength(encoded(ROOT));
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

/** A real directory whose path is at least `length` characters, built from short components. */
async function longDirectory(length: number): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-long-")));
  directories.push(root);
  let path = root;
  while (path.length < length) path = join(path, "a".repeat(40));
  await mkdir(path, { recursive: true });
  return path;
}

/** Write a user and an assistant message, which makes pi write the session file. */
function exchange(manager: SessionManager): void {
  manager.appendMessage({ role: "user", content: [{ type: "text", text: "hello" }], timestamp: 1 });
  manager.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "hi" }],
    timestamp: 2,
  } as never);
}

describe("session directory for a working directory", () => {
  it("keeps pi's default for an ordinary path", () => {
    expect(sessionDirectoryFor("/work/project", AGENT)).toBeUndefined();
    expect(sessionDirectoryFor(`/${"p".repeat(200)}`, AGENT)).toBeUndefined();
  });

  it("switches exactly when the default name would exceed 255 bytes", () => {
    // The default name is "--" + path without its leading slash + "--".
    const fits = join(ROOT, "p".repeat(251 - ROOT_BYTES));
    const tooLong = join(ROOT, "p".repeat(252 - ROOT_BYTES));
    expect(sessionDirectoryFor(fits, AGENT)).toBeUndefined();
    expect(sessionDirectoryFor(tooLong, AGENT)).toBeDefined();
    // Bytes, not characters: a multi-byte path reaches the limit sooner.
    expect(sessionDirectoryFor(`/${"é".repeat(130)}`, AGENT)).toBeDefined();
    expect(sessionDirectoryFor(`/${"é".repeat(120)}`, AGENT)).toBeUndefined();
  });

  it("gives a long path a short, stable name of its own under the agent's sessions", () => {
    const first = sessionDirectoryFor(`/${"p".repeat(300)}/one`, AGENT) as string;
    const second = sessionDirectoryFor(`/${"p".repeat(300)}/two`, AGENT) as string;
    expect(first.startsWith(`${join(resolve(AGENT), "sessions")}${sep}`)).toBe(true);
    expect(Buffer.byteLength(basename(first))).toBeLessThanOrEqual(255);
    expect(basename(first)).toMatch(/^--long-path-[a-f0-9]{48}--$/);
    expect(first).not.toBe(second);
    expect(sessionDirectoryFor(`/${"p".repeat(300)}/one`, AGENT)).toBe(first);
    // The same directory spelled with a trailing separator or a dot segment maps to the same name.
    expect(sessionDirectoryFor(`/${"p".repeat(300)}/./one/`, AGENT)).toBe(first);
  });

  it("lets a session be created, found and listed for a path pi's default cannot hold", async () => {
    const cwd = await longDirectory(330);
    const agentDir = await realpath(await mkdtemp(join(tmpdir(), "code60-agent-")));
    directories.push(agentDir);

    // The failure this guards against: pi's own default directory name is too long to create.
    // pi creates the directory when it writes the first session file, so the write fails.
    expect(() =>
      exchange(SessionManager.create(cwd, join(agentDir, "sessions", `--${encoded(cwd)}--`))),
    ).toThrow(
      // Windows reports a name it cannot hold as a path it cannot find.
      process.platform === "win32" ? /ENOENT/ : /ENAMETOOLONG/,
    );

    const directory = sessionDirectoryFor(cwd, agentDir) as string;
    const manager = SessionManager.create(cwd, directory);
    exchange(manager);
    const id = manager.getSessionId();
    expect(await readdir(directory)).toHaveLength(1);
    expect(SessionManager.findById(cwd, id, directory)).toBeTruthy();
    expect((await SessionManager.list(cwd, directory)).map((info) => info.id)).toEqual([id]);
    // Another long directory never sees it.
    const other = await longDirectory(330);
    expect(sessionDirectoryFor(other, agentDir)).not.toBe(directory);
    expect(SessionManager.findById(other, id, sessionDirectoryFor(other, agentDir))).toBeFalsy();

    // A reopened session given the directory starts its next session there too.
    const reopened = SessionManager.open(
      SessionManager.findById(cwd, id, directory) as string,
      directory,
    );
    reopened.newSession();
    exchange(reopened);
    expect(reopened.getSessionDir()).toBe(directory);
    expect(await readdir(directory)).toHaveLength(2);
  });
});
