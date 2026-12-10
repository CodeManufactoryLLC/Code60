#!/usr/bin/env node
// A scripted ACP agent for README screenshots. It plays a believable Relay run on the demo
// project from demo-content.mjs: a three-task plan, then one worker per accepted task that
// streams tool calls and writes real files. It never calls a model and never leaves its
// worktree. Not used by tests; see capture.spec.ts.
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
let planId;
let checked = 0;

const tool = async (name, args = {}) => {
  const response = await fetch(gateway.CODE60_MCP_GATEWAY_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${gateway.CODE60_MCP_GATEWAY_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ name, arguments: args }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result.result;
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
    gateway = Object.fromEntries(
      (params.mcpServers?.[0]?.env ?? []).map((entry) => [entry.name, entry.value]),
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
