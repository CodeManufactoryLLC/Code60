import assert from "node:assert/strict";
import { open, readdir } from "node:fs/promises";
import { join, sep } from "node:path";

const runTemporary =
  /(?:^|\/)[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/;
const liveSocket = /(?:^|\/)\.live\/[a-f0-9]{16}\.sock$/;

export async function assertProviderStateSecretFree(
  root: string,
  options: { live?: boolean; beforeOpen?(entry: string): Promise<void> } = {},
) {
  for (const listed of await readdir(root, { recursive: true })) {
    // Entries are named with "/" on every system, as the patterns above and callers expect.
    const entry = listed.replaceAll(sep, "/");
    await options.beforeOpen?.(entry);
    const file = await open(join(root, entry), "r").catch((error: NodeJS.ErrnoException) => {
      // Unix domain liveness sockets cannot be opened as regular files (ENXIO on Linux / EOPNOTSUPP on macOS).
      if ((error.code === "ENXIO" || error.code === "EOPNOTSUPP") && liveSocket.test(entry))
        return null;
      // Live atomic writers can rename their UUID sibling or release a diagnostic lock or liveness socket.
      // The journey repeats this scan strictly after all backend writers have stopped.
      if (
        options.live &&
        error.code === "ENOENT" &&
        (entry.endsWith("/.lock") || runTemporary.test(entry) || liveSocket.test(entry))
      )
        return null;
      throw error;
    });
    if (!file) continue;
    try {
      if ((await file.stat()).isFile())
        assert.doesNotMatch(await file.readFile("utf8"), /QA60-1234|QA60-PASTE|PRIVATE-STATE/);
    } finally {
      await file.close();
    }
  }
}
