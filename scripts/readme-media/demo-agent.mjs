#!/usr/bin/env node
// A scripted ACP agent for README screenshots. It plays believable runs on the demo project from
// demo-content.mjs: a Relay plan with one worker per accepted task (the first runs a Code Mode
// script), a spec written one step per turn, and a staged workflow whose first check fails and is
// repaired. It never calls a model and never leaves its working folder. Not used by tests; see
// capture.spec.ts.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import {
  DEMO_REQUEST,
  SPEC,
  WORKER_SCRIPTS,
  WORKFLOW_DRAFT,
  WORKFLOW_REJECTION,
} from "./demo-content.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const option = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const pace = Number(option("--pace") ?? process.env.CODE60_DEMO_PACE ?? "2");
const project = option("--project");
/** With --log <file>, notes each session and prompt, for debugging a capture. */
const logFile = option("--log");
const note = (value) =>
  logFile && appendFileSync(logFile, `${new Date().toISOString()} ${value}\n`);
process.on("uncaughtException", (error) => note(`crash ${error.stack}`));
process.on("unhandledRejection", (error) => note(`rejection ${error?.stack ?? error}`));

let cwd = process.cwd();
let gateway = {};
/** Code60's Code Mode server, offered in place of the codebase tools when Code Mode is on. */
let scriptServer;
let planId;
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

/** The JSON data line a workflow turn ends with. */
const turnData = (text) => JSON.parse(text.trim().split("\n").at(-1));
const reply = (value) => JSON.stringify(value);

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
    note(`session ${params.cwd} servers=${servers.map((server) => server.name).join(",")}`);
    note(
      `shapes ${JSON.stringify(servers.map((server) => ({ ...server, env: (server.env ?? []).map((entry) => entry.name), headers: (server.headers ?? []).map((entry) => entry.name) })))}`,
    );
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
    note(`prompt ${JSON.stringify(text.slice(-300))}`);
    const update = (value) =>
      client.notify(methods.client.session.update, { sessionId, update: value });
    const say = (value) =>
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });
    const think = (value) =>
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: value } });

    if (text.includes("Draft an ordered coding workflow, never execute it.")) {
      await sleep(900 * pace);
      await say(
        reply({
          message: "Three tasks in two stages: two lanes run at once, then the docs.",
          draft: WORKFLOW_DRAFT,
        }),
      );
      return done(9_000, 900);
    }

    if (text.includes("You coordinate a workflow")) {
      const { point } = turnData(text);
      await sleep(300 * pace);
      await say(
        point === "stage_start"
          ? reply({ kind: "briefing", briefings: [] })
          : reply({ kind: "stage", decision: "pass" }),
      );
      return done(6_000, 120);
    }

    if (text.includes("Implement the assigned task")) {
      const data = turnData(text);
      const task = WORKFLOW_DRAFT.tasks.find((candidate) => candidate.name === data.task?.name);
      const repair = String(data.feedback ?? "").length > 0;
      const file = { T1: "src/validate.js", T2: "src/request-id.js", T3: "docs/errors.md" }[
        task?.id ?? "T3"
      ];
      const step = async (id, title, kind, ms) => {
        await update({
          sessionUpdate: "tool_call",
          toolCallId: id,
          title,
          kind,
          status: "in_progress",
        });
        await sleep(ms * pace);
        await update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
      };
      await step(`${task?.id}-read`, "Read src/routes.js", "read", 600);
      await step(`${task?.id}-edit`, `${repair ? "Edit" : "Create"} ${file}`, "edit", 1200);
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), `// ${task?.name}${repair ? " (empty body handled)" : ""}\n`);
      await step(`${task?.id}-test`, "Run node --test", "execute", 1000);
      await say(
        reply({
          kind: "result",
          summary: repair
            ? "Repaired: an empty body now returns 400; added the case to the tests."
            : `Done: ${task?.instructions ?? "task complete"}`,
        }),
      );
      return done(30_000, 2_400);
    }

    if (text.includes("Independently verify the candidate")) {
      const data = turnData(text);
      const checks = data.task?.checks ?? [];
      const reject =
        data.task?.name === WORKFLOW_DRAFT.tasks[0].name &&
        !String(data.candidate?.summary ?? "").startsWith("Repaired");
      await sleep(1200 * pace);
      await say(
        reply(
          reject
            ? {
                kind: "verdict",
                decision: "reject",
                reason: WORKFLOW_REJECTION,
                checks: checks.map((command) => ({
                  command,
                  passed: false,
                  evidence: "1 failing: POST /harvests with an empty body returned 500",
                })),
              }
            : {
                kind: "verdict",
                decision: "accept",
                reason: "Checks pass and the change matches the task.",
                checks: checks.map((command) => ({
                  command,
                  passed: true,
                  evidence: "all tests pass",
                })),
              },
        ),
      );
      return done(16_000, 500);
    }

    if (text.includes("--- Spec assistant ---") && gateway.CODE60_MCP_GATEWAY_URL) {
      const step = /Write the (requirements|design|plan) for spec ([\w-]+)/.exec(request);
      await think("Read the routes and the records store before writing this step.");
      await sleep(900 * pace);
      if (!step) {
        await tool("code60_create_spec", { title: SPEC.title, intent: SPEC.intent });
        await say("I wrote the intent. Review it on the Specs page, then approve it to continue.");
        return done(12_000, 700);
      }
      const [, name, specId] = step;
      const spec = await tool("code60_read_spec", { specId });
      await tool("code60_update_spec", {
        specId,
        revision: spec.revision ?? spec.spec?.revision,
        [name]: SPEC[name],
      });
      await say(`I wrote the ${name}. Review it on the Specs page, then approve it to continue.`);
      return done(14_000, 1_400);
    }

    if (text.includes("Write a descriptive chat title")) {
      await say("API rate limits");
      return done(900, 12);
    }

    if (request.trim() === DEMO_REQUEST && gateway.CODE60_MCP_GATEWAY_URL) {
      await think(
        "Split the work so each worker owns separate files and can run at the same time.",
      );
      await sleep(400 * pace);
      const plan = await tool("code60_create_plan", {
        requestId: "demo-rate-limit-plan",
        title: "Rate limit the public API",
        description:
          "Three workers in isolated worktrees. Nothing touches the project folder until you apply it.",
        tasks: WORKER_SCRIPTS.map((script) => ({
          text: script.task,
          target: { cwd: project ?? cwd, workspaceMode: "worktree" },
        })),
      });
      planId = plan.id;
      await sleep(1500 * pace);
      await say(
        "I drafted a three-part plan: the limiter itself, its tests and the API guide. Each part runs in its own worktree, so they cannot collide. Accept the plan to start.",
      );
      return done(18_400, 1_150);
    }

    if (planId && text.includes("Human accepted plan ")) {
      const plan = await tool("code60_read_plan", { planId });
      const context = await tool("code60_get_context");
      for (const [index, task] of plan.tasks.entries()) {
        const script = WORKER_SCRIPTS[index];
        await tool("code60_dispatch_agent", {
          scope: context.scope,
          requestId: `demo-worker-${index + 1}`,
          planTaskId: task.id,
          label: script.label,
          cwd: task.target.cwd,
          workspaceMode: task.target.workspaceMode,
          prompt: script.task,
        });
      }
      await say("Dispatched three workers. I will check each result against the plan.");
      return done(21_000, 420);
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
          await connectorCall(scriptServer, "code60_execute", { code }).then(
            (result) => note(`script ${JSON.stringify(result).slice(0, 600)}`),
            (error) => note(`script failed ${error.message}`),
          );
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

    if (planId && checked < WORKER_SCRIPTS.length) {
      // Relay hears back once per finished worker; mark the next task verified each time.
      await think("Compare the worker's diff and test output with its task.");
      await sleep(1200 * pace);
      let plan = await tool("code60_read_plan", { planId });
      const task = plan.tasks[checked];
      plan = await tool("code60_update_plan", {
        operation: "progress",
        planId,
        revision: plan.revision,
        taskId: task.id,
        state: "completed",
        note: WORKER_SCRIPTS[checked].checked,
      });
      checked += 1;
      await say(
        checked < WORKER_SCRIPTS.length
          ? `Checked ${checked} of ${WORKER_SCRIPTS.length}: ${WORKER_SCRIPTS[checked - 1].checked}`
          : "All three tasks are done and checked. Open the changes to review them, then choose Apply to project.",
      );
      return done(24_000 + 2_000 * checked, 600);
    }
    await say("Tell me what you would like to change, and I will propose a plan first.");
    return done(1_200, 40);
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
