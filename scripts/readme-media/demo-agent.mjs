#!/usr/bin/env node
// A scripted ACP agent for README screenshots. It plays believable runs on the demo project from
// demo-content.mjs: a Relay request with one worker per task (the first runs a Code Mode script).
// It never calls a model and never leaves its working folder. Not used by tests; see
// capture.spec.ts.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { DEMO_REQUEST, WORKER_SCRIPTS } from "./demo-content.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const option = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const pace = Number(option("--pace") ?? process.env.CODE60_DEMO_PACE ?? "2");
const project = option("--project");

let cwd = process.cwd();
let gateway = {};
/** Code60's Code Mode server, offered in place of the codebase tools when Code Mode is on. */
let scriptServer;
let dispatched = false;
let checked = 0;

const SCRIPT_SERVER = "code60-script";
const envOf = (server) =>
  Object.fromEntries((server?.env ?? []).map((entry) => [entry.name, entry.value]));

const call = async (server, name, args = {}) => {
  const response = await fetch(server.CODE60_MCP_GATEWAY_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${server.CODE60_MCP_GATEWAY_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ name, arguments: args }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result.result;
};
const tool = (name, args) => call(gateway, name, args);

/**
 * Calls a tool on a connector server, the way Code60's MCP adapter does: a lease held open for
 * the session authorizes each request, and closing it revokes the capability.
 */
const leases = new Map();
const connectorCall = async (server, name, args = {}) => {
  const endpoint = server.CODE60_CONNECTOR_ENDPOINT;
  const headers = {
    authorization: `Bearer ${server.CODE60_CONNECTOR_CAPABILITY}`,
    "content-type": "application/json",
    "x-code60-owner": server.CODE60_CONNECTOR_OWNER,
  };
  if (!leases.has(endpoint)) {
    const lease = await fetch(`${endpoint}/lease`, { headers });
    if (!lease.ok || !lease.body) throw new Error(`lease refused (${lease.status})`);
    const reader = lease.body.getReader();
    void (async () => {
      while (!(await reader.read().catch(() => ({ done: true }))).done) {}
    })();
    leases.set(endpoint, reader);
  }
  const response = await fetch(`${endpoint}/request`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      owner: server.CODE60_CONNECTOR_OWNER,
      method: "tools/call",
      name,
      arguments: args,
    }),
  });
  if (!response.ok) throw new Error(`request refused (${response.status})`);
  return response.json();
};

/** Fixed token counts per turn, reported the standard ACP way, so Mission Control has spend to plot. */
const done = (inputTokens, outputTokens) => ({
  stopReason: "end_turn",
  usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
});

let model = "balanced";
const configOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: model,
    options: [
      { value: "balanced", name: "Balanced" },
      { value: "deep", name: "Deep reasoning" },
    ],
  },
];

agent({ name: "demo-agent" })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: {},
  }))
  .onRequest(methods.agent.session.new, async ({ params, client }) => {
    cwd = params.cwd;
    const servers = params.mcpServers ?? [];
    const script = servers.find((server) => server.name === SCRIPT_SERVER);
    scriptServer = script ? envOf(script) : undefined;
    gateway = envOf(
      servers.find(
        (server) => server.name !== SCRIPT_SERVER && envOf(server).CODE60_MCP_GATEWAY_URL,
      ),
    );
    await client.notify(methods.client.session.update, {
      sessionId: "demo-session",
      update: { sessionUpdate: "usage_update", used: 18400, size: 200000 },
    });
    return { sessionId: "demo-session", configOptions: configOptions() };
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    if (params.configId === "model") model = params.value;
    return { configOptions: configOptions() };
  })
  .onNotification(methods.agent.session.cancel, () => {})
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const sessionId = params.sessionId;
    const text = params.prompt.map((block) => (block.type === "text" ? block.text : "")).join("");
    const request = text.split("--- User request ---\n").at(-1) ?? "";
    const update = (value) =>
      client.notify(methods.client.session.update, { sessionId, update: value });
    const say = (value) =>
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });
    const think = (value) =>
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: value } });

    if (text.includes("Write a descriptive chat title")) {
      await say("API rate limits");
      return done(900, 12);
    }

    if (request.trim() === DEMO_REQUEST && gateway.CODE60_MCP_GATEWAY_URL) {
      await think(
        "Split the work so each worker owns separate files and can run at the same time.",
      );
      await sleep(400 * pace);
      const context = await tool("code60_get_context");
      for (const [index, script] of WORKER_SCRIPTS.entries()) {
        await tool("code60_dispatch_agent", {
          scope: context.scope,
          requestId: `demo-worker-${index + 1}`,
          label: script.label,
          cwd: project ?? cwd,
          workspaceMode: "worktree",
          prompt: script.task,
        });
      }
      dispatched = true;
      await say(
        "I split this into three parts: the limiter itself, its tests and the API guide. Each worker has its own worktree, so they cannot collide. I will check each result.",
      );
      return done(21_000, 1_150);
    }

    const worker = WORKER_SCRIPTS.findIndex((script) => request.trim() === script.task);
    if (worker >= 0) {
      for (const step of WORKER_SCRIPTS[worker].steps) {
        if (step.thought) await think(step.thought);
        if (step.message) await say(step.message);
        if (step.script && scriptServer) {
          const { id, title, code } = step.script;
          await update({
            sessionUpdate: "tool_call",
            toolCallId: id,
            title,
            kind: "execute",
            status: "in_progress",
            rawInput: { code },
            _meta: { claudeCode: { toolName: `mcp__${SCRIPT_SERVER}__code60_execute` } },
          });
          // The run itself goes through Code60, which records each tool call the script makes.
          await connectorCall(scriptServer, "code60_execute", { code }).catch(() => undefined);
          await sleep((step.script.ms ?? 500) * pace);
          await update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
        }
        if (step.tool) {
          const { id, title, kind, locations } = step.tool;
          await update({
            sessionUpdate: "tool_call",
            toolCallId: id,
            title,
            kind,
            status: "in_progress",
            ...(locations
              ? { locations: locations.map((path) => ({ path: join(cwd, path) })) }
              : {}),
          });
          await sleep((step.tool.ms ?? 500) * pace);
          await update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
        }
        if (step.write) {
          const path = join(cwd, step.write.path);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, step.write.content);
        }
        if (step.append) {
          const path = join(cwd, step.append.path);
          writeFileSync(path, readFileSync(path, "utf8") + step.append.content);
        }
        if (step.sleep) await sleep(step.sleep * pace);
      }
      return done(42_000 + 9_000 * worker, 3_800);
    }

    if (dispatched && checked < WORKER_SCRIPTS.length) {
      // Relay hears back once per finished worker; it checks one result each time.
      await think("Compare the worker's diff and test output with its task.");
      await sleep(1200 * pace);
      checked += 1;
      await say(
        checked < WORKER_SCRIPTS.length
          ? `Checked ${checked} of ${WORKER_SCRIPTS.length}: ${WORKER_SCRIPTS[checked - 1].checked}`
          : "All three tasks are done and checked. Open the changes tag above the message box to review them.",
      );
      return done(24_000 + 2_000 * checked, 600);
    }
    await say("Tell me what you would like to change, and I will split it between workers.");
    return done(1_200, 40);
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
