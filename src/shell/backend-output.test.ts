import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { drainBackendOutput } from "./backend-output.js";

/** A pipe with the default 16 KB high-water mark, as a child process pipe has on the read side. */
function pipe() {
  return new PassThrough();
}

/** Writes more than a pipe holds and reports whether every write was accepted without backpressure. */
async function flood(stream: PassThrough, bytes: number) {
  const chunk = Buffer.alloc(1024, 0x61);
  for (let written = 0; written < bytes; written += chunk.length) {
    if (!stream.write(chunk)) await new Promise<void>((resolve) => stream.once("drain", resolve));
  }
  await new Promise<void>((resolve) => setImmediate(resolve));
  return stream.writableLength;
}

describe("backend output pipes", () => {
  it("drains stdout and stderr when nobody wants the lines", async () => {
    const stdout = pipe();
    const stderr = pipe();
    drainBackendOutput({ stdout, stderr });
    // 256 KB each, well past what an unread pipe holds; awaiting drain would hang if unread.
    expect(await flood(stdout, 256 * 1024)).toBe(0);
    expect(await flood(stderr, 256 * 1024)).toBe(0);
    expect(stdout.readableFlowing).toBe(true);
    expect(stderr.readableFlowing).toBe(true);
  });

  it("holds back writes on an unread pipe, which is the failure being fixed", async () => {
    const stdout = pipe();
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    expect(stdout.write(chunk)).toBe(false);
    expect(stdout.readableFlowing).toBe(null);
  });

  it("still passes each stderr line on when telemetry wants them, and drains stdout", async () => {
    const stdout = pipe();
    const stderr = pipe();
    const lines: string[] = [];
    drainBackendOutput({ stdout, stderr }, (line) => lines.push(line));
    stderr.write("first warning\nsecond ");
    stderr.write("warning\n");
    stderr.end();
    await new Promise<void>((resolve) => stderr.once("end", resolve));
    expect(lines).toEqual(["first warning", "second warning"]);
    expect(await flood(stdout, 256 * 1024)).toBe(0);
  });
});
