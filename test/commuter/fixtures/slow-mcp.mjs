// Minimal stdio MCP server for tests: one tool, named by the first argument. It answers
// `tools/list` only once the gate file (second argument) exists, then creates `<gate>.listed`.
// A test releases its servers one at a time, in the order it wants them to become ready, and
// waits on a condition each time, never on elapsed time.
import { access, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const tool = process.argv[2];
const gate = process.argv[3];

/** Resolves when the gate file exists; the test creates it to let this server answer. */
async function released() {
  for (;;) {
    try {
      await access(gate);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === "initialize")
    return send({
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: tool, version: "1.0.0" },
      },
    });
  if (msg.method === "tools/list") {
    await released();
    send({
      id: msg.id,
      result: {
        tools: [
          { name: tool, description: "A tool", inputSchema: { type: "object", properties: {} } },
        ],
      },
    });
    return writeFile(`${gate}.listed`, "");
  }
  return send({ id: msg.id, result: {} });
});
