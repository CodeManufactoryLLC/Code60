import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import type { OwnedProcess } from "../platform/index.js";
import { OwnedStdio } from "./mcp-transport.js";

/** Stands in for the platform process-spawn boundary (`spawnOwnedProcess`). */
function ownedProcess(stop: () => Promise<void>): OwnedProcess & { stops: number } {
  const owned = {
    pid: 4242,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exited: new Promise<never>(() => {}),
    hasExited: () => false,
    stops: 0,
    stop: async () => {
      owned.stops++;
      await stop();
    },
  };
  return owned;
}

describe("owned stdio MCP transport", () => {
  it("a close requested during launch waits for the launched process and reports a failed stop", async () => {
    let launched = (_process: OwnedProcess) => {};
    const launch = new Promise<OwnedProcess>((resolve) => {
      launched = resolve;
    });
    let failStop = true;
    const child = ownedProcess(async () => {
      if (failStop) throw new Error("process group still running");
    });
    const transport = new OwnedStdio(() => launch);
    const starting = transport.start();
    const closing = transport.close();
    let closed = false;
    void closing.then(
      () => {
        closed = true;
      },
      () => {},
    );
    await Promise.resolve();
    // The close cannot be reported as done while the process is still being launched.
    expect(closed).toBe(false);
    launched(child);
    await expect(starting).rejects.toThrow("cancelled");
    await expect(closing).rejects.toThrow("process group still running");
    expect(child.stops).toBe(1);
    // The failed cleanup stays retryable and succeeds once the process can be stopped.
    failStop = false;
    await expect(transport.close()).resolves.toBeUndefined();
    expect(child.stops).toBe(2);
  });
  it("a close during a failed launch settles without a process to stop", async () => {
    const transport = new OwnedStdio(async () => {
      throw new Error("launch failed");
    });
    const starting = transport.start();
    const closing = transport.close();
    await expect(starting).rejects.toThrow("launch failed");
    await expect(closing).resolves.toBeUndefined();
  });
});
