import { isHostOs } from "./host.js";

/** Fail before running host operations on an operating system without an adapter. */
export function assertSupportedPlatform(os: string = process.platform): void {
  if (!isHostOs(os)) throw new Error("Code60 supports macOS, Linux and Windows only");
}
