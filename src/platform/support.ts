import { isHostOs, windowsPreview } from "./host.js";

/** Fail before running host operations on an operating system without an adapter. */
export function assertSupportedPlatform(os: string = process.platform): void {
  if (os === "win32" && windowsPreview()) return;
  if (!isHostOs(os)) throw new Error("Code60 supports macOS and Linux only");
}
