import { once } from "node:events";
import { openAsBlob } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { json } from "node:stream/consumers";
import { expect, it, onTestFinished } from "vitest";
import { compareVersions } from "../scripts/upkeep-report.mjs";
import { createAgents } from "../src/agents/index.js";
import { PROVIDER_RELEASES } from "../src/application/provider-artifacts.js";
import { createProviderRuntime, providerAgents } from "../src/application/provider-runtime.js";
import { mcpToolsForRole, STANDARD_AGENT_COMMANDS } from "../src/bridge/index.js";
import { CODE60_VERSION } from "../src/core/version.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";
import { createHermeticEnvironment } from "./support/hermetic-env.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

it("keeps every Copilot archive at or above the release verified with ACP stdio MCP", () => {
  // 1.0.114 accepts session/new but silently drops the client's stdio servers.
  const { version, archives } = PROVIDER_RELEASES.copilot;
  expect(compareVersions(version, "1.0.129")).toBeGreaterThanOrEqual(0);
  for (const [target, archive] of Object.entries(archives)) {
    expect(archive.url.endsWith(`/copilot-${target}-${version}.tgz`)).toBe(true);
  }
});

// Supply the host's pinned npm tarball to exercise the real CLI without sign-in or network
// downloads. The production installer still checks the archive against its pinned SHA-512.
const archive = process.env.CODE60_COPILOT_ARCHIVE;
it.runIf(archive)(
  "offers the Campaign Manager's Code60 tools to Copilot's model on the first turn",
  async () => {
    const { home, env, cleanup } = await createHermeticEnvironment();
    onTestFinished(cleanup);
    const runtime = createProviderRuntime(env, {
      fetch: async () => new Response(await openAsBlob(archive)),
    });
    const signal = AbortSignal.timeout(PROCESS_CONDITION_WAIT_MS);
    await runtime.policies.copilot.install(signal);

    // Inspect the actual model request. A successful ACP handshake alone missed the regression.
    const requests = [];
    const model = createServer(async (request, response) => {
      const { tools } = await json(request);
      requests.push(tools?.map((tool) => tool.function.name) ?? []);
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = { choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }] };
      response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
    });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    onTestFinished(() => model[Symbol.asyncDispose]());
    const url = `http://127.0.0.1:${model.address().port}/v1`;
    const agents = providerAgents(createAgents({ clientVersion: CODE60_VERSION }), env);
    const session = await agents.start(
      {
        name: "copilot",
        command: STANDARD_AGENT_COMMANDS.copilot,
        cwd: home,
        env: {
          COPILOT_HOME: join(home, ".copilot"),
          COPILOT_CACHE_HOME: join(home, ".cache"),
          COPILOT_DISABLE_LOGIN_SHELL_ENV: "true",
          COPILOT_OFFLINE: "true",
          COPILOT_PROVIDER_BASE_URL: url,
          COPILOT_MODEL: "gpt-4.1",
        },
        mcpServers: [
          {
            name: "code60",
            command: process.execPath,
            args: [
              "--import",
              import.meta.resolve("tsx"),
              resolve("src/application/mcp-server.ts"),
            ],
            env: [
              { name: "CODE60_MCP_GATEWAY_URL", value: `${url}/call` },
              { name: "CODE60_MCP_GATEWAY_TOKEN", value: syntheticSecret("fixture", "gateway") },
              { name: "CODE60_MCP_ROLE", value: "work-owner" },
            ],
          },
        ],
      },
      signal,
    );
    onTestFinished(() => session.stop());
    expect(await session.prompt("List available tools.")).toBe("end_turn");
    const expected = mcpToolsForRole("work-owner").map(({ name }) => `code60-${name}`);
    expect(requests[0]).toEqual(expect.arrayContaining(expected));
  },
  PROCESS_CONDITION_WAIT_MS,
);
