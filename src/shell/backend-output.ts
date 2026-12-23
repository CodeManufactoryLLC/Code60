import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

/**
 * Reads both of the backend's output pipes for as long as it runs. A pipe nobody reads fills at
 * about 64 KB; after that the backend's writes block its event loop on Linux and pile up in its
 * memory on macOS. With `onStderrLine` (dev telemetry), each stderr line is passed on as well.
 */
export function drainBackendOutput(
  child: { stdout: Readable; stderr: Readable },
  onStderrLine?: (line: string) => void,
): void {
  if (onStderrLine) createInterface({ input: child.stderr }).on("line", onStderrLine);
  child.stdout.resume();
  child.stderr.resume();
}
