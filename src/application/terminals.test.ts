import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TERMINAL_LIMITS, type TerminalEvent } from "../bridge/index.js";
import type { OwnedPty } from "../platform/index.js";
import { ApplicationTerminals } from "./terminals.js";

function fakePty(pid = 1001, shell = "zsh") {
  let exitResolve!: (value: { code: number | null; signal: string | null }) => void;
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    exitResolve = resolve;
  });
  const listeners = new Set<(chunk: string) => void>();
  let done = false;
  const finish = (code: number | null = 0, signal: string | null = null) => {
    if (done) return;
    done = true;
    exitResolve({ code, signal });
  };
  const pty: OwnedPty = {
    pid,
    shell,
    write: vi.fn(),
    resize: vi.fn(),
    onData: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    exited,
    hasExited: () => done,
    stop: vi.fn(async () => finish(null, "SIGTERM")),
  };
  return {
    pty,
    emit(chunk: string) {
      for (const listener of listeners) listener(chunk);
    },
    finish,
  };
}

describe("ApplicationTerminals", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  async function dir() {
    const path = await mkdtemp(join(tmpdir(), "code60-app-terminals-"));
    dirs.push(path);
    return path;
  }

  it("answers a write only once the terminal has taken the input (#685)", async () => {
    const fake = fakePty();
    let take!: () => void;
    vi.mocked(fake.pty.write).mockReturnValue(
      new Promise<void>((resolve) => {
        take = resolve;
      }),
    );
    const manager = new ApplicationTerminals({}, async () => fake.pty);
    const info = await manager.open(
      {
        cwd: await dir(),
        label: "Paste",
        project: null,
        projectId: null,
        targetKind: "relay",
        runId: null,
        databaseOwned: false,
      },
      80,
      24,
    );
    let answered = false;
    const writing = Promise.resolve(manager.write({ id: info.id, data: "paste" })).then(() => {
      answered = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(answered).toBe(false);
    take();
    await writing;
    expect(answered).toBe(true);
    fake.finish();
  });

  it("opens, lists, forwards coalesced output, handles write/resize, and notifies changes", async () => {
    const cwd = await dir();
    const fake = fakePty(4242, "bash");
    const manager = new ApplicationTerminals({}, async () => fake.pty);
    const events: TerminalEvent[] = [];
    let changes = 0;
    manager.subscribe((event) => events.push(event));
    manager.subscribeChanges(() => changes++);

    const info = await manager.open(
      {
        cwd,
        label: "Worker 1",
        project: "/repo",
        projectId: "11111111-1111-4111-8111-111111111111",
        targetKind: "project-worker",
        runId: "run-1",
        databaseOwned: true,
      },
      90,
      30,
    );

    expect(info.pid).toBe(4242);
    expect(info.shell).toBe("bash");
    expect(manager.list()).toHaveLength(1);
    expect(changes).toBe(1);

    manager.write({ id: info.id, data: "ls\n" });
    manager.resize({ id: info.id, cols: 120, rows: 40 });
    expect(fake.pty.write).toHaveBeenCalledWith("ls\n");
    expect(fake.pty.resize).toHaveBeenCalledWith(120, 40);

    fake.emit("hello ");
    fake.emit("world");
    await vi.waitFor(() =>
      expect(events).toContainEqual({ id: info.id, type: "data", data: "hello world" }),
    );

    fake.finish(0, null);
    await vi.waitFor(() =>
      expect(events).toContainEqual({ id: info.id, type: "exit", code: 0, signal: null }),
    );
    expect(manager.list()).toEqual([]);
    expect(changes).toBe(2);
  });

  it("enforces session limit and rejects missing directories", async () => {
    const cwd = await dir();
    let nextPid = 100;
    const manager = new ApplicationTerminals({}, async () => fakePty(++nextPid).pty);
    await expect(
      manager.open(
        {
          cwd: join(cwd, "missing"),
          label: "Relay",
          project: null,
          projectId: null,
          targetKind: "relay",
          runId: null,
          databaseOwned: false,
        },
        80,
        24,
      ),
    ).rejects.toThrow("no longer available");

    for (let i = 0; i < TERMINAL_LIMITS.maxSessions; i++) {
      await manager.open(
        {
          cwd,
          label: `Term ${i}`,
          project: null,
          projectId: null,
          targetKind: "relay",
          runId: null,
          databaseOwned: false,
        },
        80,
        24,
      );
    }
    await expect(
      manager.open(
        {
          cwd,
          label: "Overflow",
          project: null,
          projectId: null,
          targetKind: "relay",
          runId: null,
          databaseOwned: false,
        },
        80,
        24,
      ),
    ).rejects.toThrow("Maximum of 16 concurrent terminals");
    await manager.closeAll(true);
    expect(manager.list()).toEqual([]);
  });

  it("supports scoped closeByRun, closeByProject, and closeDatabaseOwned", async () => {
    const cwd = await dir();
    let nextPid = 200;
    const manager = new ApplicationTerminals({}, async () => fakePty(++nextPid).pty);
    const projectId = "22222222-2222-4222-8222-222222222222";
    const w1 = await manager.open(
      {
        cwd,
        label: "Worker 1",
        project: "/repo",
        projectId,
        targetKind: "project-worker",
        runId: "run-1",
        databaseOwned: true,
      },
      80,
      24,
    );
    const p1 = await manager.open(
      {
        cwd,
        label: "Project",
        project: "/repo",
        projectId,
        targetKind: "project",
        runId: null,
        databaseOwned: true,
      },
      80,
      24,
    );
    const r1 = await manager.open(
      {
        cwd,
        label: "Relay",
        project: null,
        projectId: null,
        targetKind: "relay",
        runId: null,
        databaseOwned: false,
      },
      80,
      24,
    );

    await manager.closeByRun("run-1");
    expect(manager.list().map((entry) => entry.id)).toEqual([p1.id, r1.id]);
    expect(manager.ownsProject(projectId)).toBe(true);

    const p2 = await manager.open(
      {
        cwd,
        label: "Other Project",
        project: "/repo2",
        projectId: "33333333-3333-4333-8333-333333333333",
        targetKind: "project",
        runId: null,
        databaseOwned: true,
      },
      80,
      24,
    );
    await manager.closeByProject(projectId);
    expect(manager.list().map((entry) => entry.id)).toEqual([r1.id, p2.id]);
    expect(manager.ownsProject(projectId)).toBe(false);

    await manager.closeDatabaseOwned();
    expect(manager.list().map((entry) => entry.id)).toEqual([r1.id]);

    await manager.close({ id: w1.id });
    await manager.close({ id: r1.id });
    expect(manager.list()).toEqual([]);
  });

  it.each([
    ["project", (manager: ApplicationTerminals) => manager.closeByProject(PROJECT)],
    ["run", (manager: ApplicationTerminals) => manager.closeByRun("run-1")],
    ["database", (manager: ApplicationTerminals) => manager.closeDatabaseOwned()],
    ["all", (manager: ApplicationTerminals) => manager.closeAll(false)],
  ] as const)("closing the %s owner stops a terminal that is still opening", async (_, close) => {
    const cwd = await dir();
    const fake = fakePty(5151, "zsh");
    let spawned: ((pty: OwnedPty) => void) | undefined;
    const manager = new ApplicationTerminals(
      {},
      () =>
        new Promise<OwnedPty>((resolve) => {
          spawned = resolve;
        }),
    );
    const opening = manager.open(
      {
        cwd,
        label: "Worker 1",
        project: "/repo",
        projectId: PROJECT,
        targetKind: "project-worker",
        runId: "run-1",
        databaseOwned: true,
      },
      80,
      24,
    );
    const rejected = expect(opening).rejects.toThrow();
    await vi.waitFor(() => expect(spawned).toBeDefined());
    const closing = close(manager);
    spawned?.(fake.pty);
    await closing;
    await rejected;
    expect(fake.pty.stop).toHaveBeenCalled();
    expect(manager.list()).toEqual([]);
    // The manager is still usable for a new terminal afterwards.
    const next = fakePty(6161);
    const reopened = new ApplicationTerminals({}, async () => next.pty);
    const again = await reopened.open(
      {
        cwd,
        label: "Again",
        project: null,
        projectId: null,
        targetKind: "project",
        runId: null,
        databaseOwned: false,
      },
      80,
      24,
    );
    expect(again.pid).toBe(6161);
    await reopened.closeAll(true);
  });
});

const PROJECT = "11111111-1111-4111-8111-111111111111";
