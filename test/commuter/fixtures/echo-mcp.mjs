// Minimal stdio MCP server for tests: one tool that echoes its `text` argument. The tool is `say`
// unless a name is given as the first argument.
import { createInterface } from "node:readline";

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  switch (msg.method) {
    case "initialize":
      return send({
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "echo", version: "1.0.0" },
        },
      });
    case "tools/list":
      return send({
        id: msg.id,
        result: {
          tools: [
            {
              name: process.argv[2] ?? "say",
              description: "Echo the text back",
              inputSchema: {
                type: "object",
                properties: { text: { type: "string" } },
                required: ["text"],
              },
            },
          ],
        },
      });
    case "tools/call":
      return send({
        id: msg.id,
        result: { content: [{ type: "text", text: `echo: ${msg.params?.arguments?.text ?? ""}` }] },
      });
    case "ping":
      return send({ id: msg.id, result: {} });
    default:
      return send({
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      });
  }
});
