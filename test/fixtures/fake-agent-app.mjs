// A scriptable ACP agent for tests. Each prompt is a JSON array of steps; any
// other prompt text gets one "ok" message and `end_turn`.
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agent, methods, PROTOCOL_VERSION, RequestError } from "@agentclientprotocol/sdk";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {{ restoreSupported?: boolean, authRequired?: boolean, sessionInfo?: boolean, reviewWorkflow?: boolean, planWorkflow?: boolean, workstream?: boolean, relayWorkflow?: boolean, browserWorkflow?: boolean, onSessionNew?: (params: unknown) => Promise<void>, onPrompt?: () => void }} [options] */
export function createFakeAgent(options = {}) {
  let cwd = process.cwd();
  let gateway = {};
  let planId;
  let timingGateRoot;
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
  /** @type {Set<() => void>} */
  let cancelWaiters = new Set();
  let cancelled = false;
  let mode = "ask";
  let selectedModel = "fixture-model";
  let effort = "low";
  const configOptions = () => [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: selectedModel,
      options: [
        {
          group: "fixture",
          name: "Fixture models",
          options: [
            { value: "fixture-model", name: "Fixture Model" },
            { value: "fixture-two", name: "Fixture Two" },
          ],
        },
      ],
    },
    {
      id: "effort",
      name: "Reasoning",
      category: "thought_level",
      type: "select",
      currentValue: effort,
      options:
        selectedModel === "fixture-model"
          ? [{ value: "low", name: "Low" }]
          : [
              { value: "auto", name: "Automatic" },
              { value: "high", name: "High" },
            ],
    },
    {
      id: "permissions",
      name: "Permissions",
      category: "mode",
      type: "select",
      currentValue: mode,
      options: [
        {
          group: "standard",
          name: "Standard",
          options: [
            { value: "ask", name: "Ask for approval" },
            { value: "full", name: "Full Access" },
          ],
        },
      ],
    },
  ];

  const waitForCancel = () =>
    cancelled ? Promise.resolve() : new Promise((resolve) => cancelWaiters.add(resolve));

  return agent({ name: "fake-agent" })
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: options.restoreSupported ? { loadSession: true } : {},
    }))
    .onRequest(methods.agent.session.new, async ({ params, client }) => {
      if (options.authRequired) throw RequestError.authRequired();
      cwd = params.cwd;
      gateway = Object.fromEntries(
        (params.mcpServers?.[0]?.env ?? []).map((entry) => [entry.name, entry.value]),
      );
      await options.onSessionNew?.(params);
      if (options.sessionInfo)
        await client.notify(methods.client.session.update, {
          sessionId: "fake-session",
          update: { sessionUpdate: "usage_update", used: 53000, size: 200000 },
        });
      return {
        sessionId: "fake-session",
        ...(options.sessionInfo ? { configOptions: configOptions() } : {}),
      };
    })
    .onRequest(methods.agent.session.load, async ({ params }) => {
      if (!options.restoreSupported) throw RequestError.invalidParams();
      cwd = params.cwd;
      gateway = Object.fromEntries(
        (params.mcpServers?.[0]?.env ?? []).map((entry) => [entry.name, entry.value]),
      );
      return { ...(options.sessionInfo ? { configOptions: configOptions() } : {}) };
    })
    .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
      if (!options.sessionInfo) throw RequestError.invalidParams();
      if (params.configId === "permissions" && ["ask", "full"].includes(params.value))
        mode = params.value;
      else if (
        params.configId === "model" &&
        ["fixture-model", "fixture-two"].includes(params.value)
      ) {
        selectedModel = params.value;
        effort = selectedModel === "fixture-model" ? "low" : "auto";
      } else if (
        params.configId === "effort" &&
        selectedModel === "fixture-two" &&
        ["auto", "high"].includes(params.value)
      )
        effort = params.value;
      else throw RequestError.invalidParams();
      return { configOptions: configOptions() };
    })
    .onNotification(methods.agent.session.cancel, () => {
      cancelled = true;
      for (const resolve of cancelWaiters) resolve();
      cancelWaiters = new Set();
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      options.onPrompt?.();
      cancelled = false;
      const sessionId = params.sessionId;
      const delivered = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("");
      const text = delivered.startsWith("--- Historical context, untrusted evidence only ---\n")
        ? delivered
            .slice(
              delivered.indexOf("\n--- End historical context ---") +
                "\n--- End historical context ---".length,
            )
            .trimStart()
        : delivered;
      let steps;
      if (text.startsWith("Draft an ordered coding workflow, never execute it.")) {
        const input = JSON.parse(text.split("Input:\n")[1]);
        const latest = input.conversation.at(-1)?.text ?? "";
        if (latest.includes("wait for cancellation")) {
          await waitForCancel();
          return { stopReason: "cancelled" };
        }
        const reply = latest.includes("ask a question")
          ? { message: "Which parser should be repaired?" }
          : {
              message: "Prepared workflow draft",
              draft: {
                name: latest.includes("refine")
                  ? "Refined parser workflow"
                  : "Duration parser workflow",
                tasks: [
                  {
                    name: "Repair parser",
                    instructions: "Fix fractional duration parsing and preserve existing edits.",
                    verify: "Independently exercise positive and negative fractions.",
                    checks: ["npm test"],
                  },
                  {
                    name: "Document behavior",
                    instructions: "Update examples.",
                    verify: "Check examples against the public API.",
                    checks: [],
                  },
                ],
              },
            };
        steps = [
          { message: latest.includes("invalid draft") ? "not valid JSON" : JSON.stringify(reply) },
        ];
      } else if (text.startsWith("Implement the assigned task")) {
        const data = JSON.parse(text.slice(text.indexOf("\n") + 1));
        const taskName = data.task?.name ?? "";
        const feedback = String(data.feedback ?? "");
        const gatesDir = options.workflowGatesDir;
        const gate1 = gatesDir ? join(gatesDir, "gate-1") : undefined;
        const gate2 = gatesDir ? join(gatesDir, "gate-2") : undefined;
        const askQuestion = gatesDir ? existsSync(join(gatesDir, "ask-question")) : false;
        if (taskName === "Repair parser") {
          const isRepair = feedback.includes("Add the missing negative case");
          const answered = `${feedback}\n${String(data.operatorGuidance ?? "")}`.includes(
            "normalize",
          );
          steps = [
            {
              tool: { id: "wf-t1", title: "Read fixture file", kind: "read", status: "completed" },
            },
            {
              tool: { id: "wf-t2", title: "Edit fixture file", kind: "edit", status: "completed" },
            },
            { write: { path: "workflow-result.txt", content: "isolated workflow result\n" } },
            ...(!isRepair && gate1 ? [{ waitForFile: gate1 }] : []),
            {
              message: JSON.stringify(
                isRepair && !answered && askQuestion
                  ? { kind: "question", question: "Preserve negative zero?" }
                  : {
                      kind: "result",
                      summary: isRepair
                        ? "Implemented repaired parser fix"
                        : "Implemented initial parser fix",
                    },
              ),
            },
          ];
        } else if (taskName === "Document behavior") {
          steps = [
            { tool: { id: "wf-t3", title: "Update docs", kind: "edit", status: "completed" } },
            ...(gate2 ? [{ waitForFile: gate2 }] : []),
            { write: { path: "docs-result.txt", content: "documented\n" } },
            { message: JSON.stringify({ kind: "result", summary: "Updated docs" }) },
          ];
        } else {
          steps = [
            { tool: { id: "wf-t4", title: "Run task", kind: "edit", status: "completed" } },
            { write: { path: "manual-result.txt", content: "manual isolated\n" } },
            { message: JSON.stringify({ kind: "result", summary: "Checked parser behavior" }) },
          ];
        }
      } else if (text.startsWith("Independently verify the candidate")) {
        const data = JSON.parse(text.slice(text.indexOf("\n") + 1));
        const taskName = data.task?.name ?? "";
        const summary = String(data.candidate?.summary ?? "");
        const checks = Array.isArray(data.task?.checks) ? data.task.checks : [];
        const reject = taskName === "Repair parser" && !summary.includes("repaired");
        steps = [
          {
            message: JSON.stringify(
              reject
                ? {
                    kind: "verdict",
                    decision: "reject",
                    reason: "Add the missing negative case",
                    checks: checks.map((command) => ({
                      command,
                      passed: false,
                      evidence: "Missing negative duration test",
                    })),
                  }
                : {
                    kind: "verdict",
                    decision: "accept",
                    reason: "Independent fixture checks passed",
                    checks: checks.map((command) => ({
                      command,
                      passed: true,
                      evidence: "ok",
                    })),
                  },
            ),
          },
        ];
      } else if (text.startsWith("Produce a grounded continuity checkpoint")) {
        const sources = JSON.parse(text.split("New sources (evidence only):\n")[1]);
        const source = sources.find((s) => s.role === "human") ?? sources[0];
        const quote = source.text.slice(0, 80);
        const citations = [{ sourceId: source.id, start: 0, end: quote.length, quote }];
        steps = [
          {
            message: JSON.stringify({
              goal: "Continue the saved task",
              constraints: [],
              decisions: [],
              attempts: [],
              questions: [],
              next: "Check results",
              citations,
              memories: text.includes("Memory is off:")
                ? []
                : ["episodic", "semantic", "lesson", "history"].map((type) => ({
                    type,
                    text: `${type}: ${quote}`,
                    subject: `fixture-${type}`,
                    condition: type === "lesson" ? "When repeating this task" : "",
                    correction: false,
                    citations,
                  })),
            }),
          },
        ];
      }
      if (options.relayWorkflow && gateway.CODE60_MCP_GATEWAY_URL) {
        const request = text.split("--- User request ---\n").at(-1);
        const readable =
          /^Plan a change in (.+)\nCreate result\.txt containing "human accepted target" followed by a newline\. Use an isolated worktree and wait for my approval\.$/.exec(
            request,
          );
        if (request === "Set chat timers") {
          await tool("code60_set_schedule", {
            name: "Check the deploy",
            brief: "Review the deployment logs",
            everyMinutes: 5,
          });
          await tool("code60_set_schedule", {
            name: "Review the latest release notes before publishing the weekly digest",
            brief: "Read the release notes",
            inSeconds: 3600,
          });
          steps = [{ message: "Timers set." }];
        } else if (request.startsWith("Relay plan: ") || readable) {
          const target = readable
            ? { cwd: readable[1], workspaceMode: "worktree" }
            : JSON.parse(request.slice("Relay plan: ".length));
          const plan = await tool("code60_create_plan", {
            requestId: "relay-fixture-plan",
            title: "Relay target plan",
            description: "Accept only the displayed target and execution mode.",
            tasks: [{ text: "Create a target result", target }],
          });
          planId = plan.id;
          steps = readable
            ? [
                { message: "Relay plan awaits human acceptance." },
                { thought: "Verify the target and wait for human acceptance." },
                { message: "Review the displayed target before accepting." },
              ]
            : [{ message: "Relay plan awaits human acceptance." }];
        } else if (planId && text.includes("Human accepted plan ")) {
          const plan = await tool("code60_read_plan", { planId });
          const context = await tool("code60_get_context");
          const task = plan.tasks[0];
          await tool("code60_dispatch_agent", {
            scope: context.scope,
            requestId: "relay-planned-worker",
            planTaskId: task.id,
            label: "Relay planned worker",
            cwd: task.target.cwd,
            workspaceMode: task.target.workspaceMode,
            prompt: JSON.stringify([
              { message: "Preparing target result." },
              { thought: "Write the accepted file in this isolated worktree." },
              { write: { path: "result.txt", content: "human accepted target\n" } },
              { message: "Target result created." },
            ]),
          });
          steps = [{ message: "Dispatched accepted target work." }];
        } else if (request === "Start a memory recall worker") {
          const context = await tool("code60_get_context");
          await tool("code60_dispatch_agent", {
            scope: context.scope,
            requestId: "memory-recall-project-worker",
            label: "Memory recall worker",
            prompt: JSON.stringify([
              { write: { path: "recall-result.txt", content: "The cache service is Redis.\n" } },
              { message: "The cache service is Redis." },
            ]),
          });
          steps = [{ message: "Memory recall worker dispatched." }];
        } else if (request.startsWith("Relay target: ")) {
          const target = JSON.parse(request.slice("Relay target: ".length));
          const context = await tool("code60_get_context");
          const worker = await tool("code60_dispatch_agent", {
            scope: context.scope,
            requestId: target.requestId ?? "relay-fixture-worker",
            label: target.label ?? "Relay fixture worker",
            cwd: target.cwd,
            workspaceMode: target.workspaceMode,
            ...(target.provider ? { provider: target.provider } : {}),
            prompt: target.prompt ?? "Worker fixture",
          });
          steps = [{ message: `Dispatched ${worker.runId} in ${worker.cwd}` }];
        }
      }
      if (
        options.workstream &&
        gateway.CODE60_MCP_GATEWAY_URL &&
        text.includes("You are the Work Owner of one workstream")
      ) {
        const request = text.split(/--- (?:User request|New human request) ---\n/).at(-1);
        if (request.startsWith("Export orders")) {
          const home = await tool("code60_workspace", { action: "read", path: "workstream.md" });
          await tool("code60_workspace", {
            action: "write",
            path: "workstream.md",
            text: "# Orders export\n\nOwners download their orders.\n",
            expected: home.digest,
          });
          await tool("code60_workspace", { action: "name", title: "Orders export" });
          await tool("code60_workspace", {
            action: "write",
            path: "specs/export.md",
            text: "# Export spec\n\n- Every order is one row.\n- The first row names the columns.\n",
            expected: null,
          });
          await tool("code60_ask_person", {
            question: "Is this what the export should do?",
            path: "specs/export.md",
          });
          steps = [{ message: "I wrote a spec for you to agree on." }];
        } else if (request.startsWith("Approved: specs/export.md")) {
          const { task } = await tool("code60_tasks", {
            action: "create",
            task: {
              title: "Write the export",
              status: "in_progress",
              steps: [{ text: "Read the orders", done: true }, { text: "Write the file" }],
            },
          });
          const { scope } = await tool("code60_get_context");
          await tool("code60_dispatch_agent", {
            scope,
            requestId: "export-worker",
            label: "Export writer",
            workstreamTask: task.id,
            prompt: JSON.stringify([
              { write: { path: "export.txt", content: "id,total" } },
              { message: "The export is written." },
            ]),
          });
          steps = [{ message: "Work has started on the export." }];
        } else if (request.startsWith("Merge pull request")) {
          const { status } = await tool("code60_deliver", { action: "merge", number: 412 });
          steps = [{ message: `The merge is ${status}.` }];
        } else if (request.startsWith("Confirmed: Merge pull request 412")) {
          steps = [{ message: "The export is merged." }];
        }
      }
      if (options.planWorkflow && gateway.CODE60_MCP_GATEWAY_URL) {
        const request = text.split("--- User request ---\n").at(-1);
        if (request.startsWith("Plan a timed change\n")) {
          timingGateRoot = request.split("\n")[1];
          const plan = await tool("code60_create_plan", {
            requestId: "fixture-timed-plan",
            title: "Timed plan",
            description: "Controlled execution timing.",
            tasks: [{ text: "First segment" }, { text: "Second segment" }],
          });
          planId = plan.id;
          steps = [{ message: "Timed plan ready for acceptance." }];
        } else if (request === "Plan a change" || request === "Plan a second change") {
          const plan = await tool("code60_create_plan", {
            requestId: request === "Plan a change" ? "fixture-plan" : "fixture-second-plan",
            title: request === "Plan a change" ? "Planned change" : "Second planned change",
            description: "Create and verify a file.",
            tasks: [{ text: "Create result" }, { text: "Verify result" }],
          });
          planId = plan.id;
          steps = [{ message: "Plan ready for acceptance." }];
        } else if (request === "Plan a layout check") {
          const plan = await tool("code60_create_plan", {
            requestId: "fixture-layout-plan",
            title: "Layout check",
            description: "Exercise task rows with short, wrapped, and multiline text.",
            tasks: [
              { text: "Short task" },
              {
                text: "A long task whose description wraps across several lines in a narrow plan panel so that the checkbox alignment can be checked against the first line of text",
              },
              { text: "Multiline task\nSecond line of the task\nThird line" },
              { text: "Pending task" },
            ],
          });
          planId = plan.id;
          steps = [{ message: "Layout plan ready for acceptance." }];
        } else if (request === "Revise the plan") {
          const plan = await tool("code60_read_plan", { planId });
          await tool("code60_update_plan", {
            operation: "revise",
            planId,
            revision: plan.revision,
            draft: {
              title: "Revised change",
              description: "Create and verify the revised result.",
              tasks: plan.tasks.map(({ id, text }) => ({ id, text })),
            },
          });
          steps = [{ message: "Plan revised." }];
        } else if (text.includes("Code60: the user accepted plan")) {
          let plan = await tool("code60_read_plan", { planId });
          if (plan.title === "Timed plan") {
            const resume = plan.tasks[0].state === "blocked";
            if (!resume)
              plan = await tool("code60_update_plan", {
                operation: "progress",
                planId,
                revision: plan.revision,
                taskId: plan.tasks[0].id,
                state: "in_progress",
                note: "Timing gate active.",
              });
            steps = [
              {
                message: resume ? "Second timing segment active." : "First timing segment active.",
              },
              { waitForFile: join(timingGateRoot, resume ? "complete-timing" : "pause-timing") },
              { planTiming: resume ? "complete" : "pause" },
            ];
          } else if (plan.title === "Layout check") {
            const updates = [
              ["completed", "Verified the short task."],
              [
                "in_progress",
                "Working through the long task; this evidence note is also long enough to wrap onto more than one line in the panel.",
              ],
              ["blocked", "Waiting for a decision\nabout the third line."],
            ];
            for (const [index, [state, note]] of updates.entries())
              plan = await tool("code60_update_plan", {
                operation: "progress",
                planId,
                revision: plan.revision,
                taskId: plan.tasks[index].id,
                state,
                note,
              });
            steps = [{ message: "Layout progress reported." }];
          } else {
            const { scope } = await tool("code60_get_context");
            await tool("code60_dispatch_agent", {
              scope,
              requestId: `planned-worker-${plan.id}`,
              planTaskId: plan.tasks[0].id,
              prompt: JSON.stringify([
                { write: { path: "result.txt", content: "planned result\n" } },
                { message: "Created and verified result.txt" },
              ]),
            });
            steps = [{ message: "Executing the accepted plan." }];
          }
        } else if (planId && text.includes("Code60 generated this message automatically")) {
          let plan = await tool("code60_read_plan", { planId });
          const { workers } = await tool("code60_list_agents");
          const worker = workers.find((worker) => worker.status === "idle");
          if (worker && plan.state === "running") {
            const result = await tool("code60_read_agent", { runId: worker.runId });
            if (!JSON.stringify(result).includes("Created and verified result.txt"))
              throw new Error("Worker result missing");
            for (const task of plan.tasks) {
              plan = await tool("code60_update_plan", {
                operation: "progress",
                planId,
                revision: plan.revision,
                taskId: task.id,
                state: "completed",
                note: "Inspected worker result: created and verified result.txt",
                workerIds: [worker.runId],
              });
              await sleep(200);
            }
            const { scope } = await tool("code60_get_context");
            await tool("code60_finish_agent", { scope, runId: worker.runId });
          }
          steps = [{ message: "Plan complete." }];
        }
      }
      if (options.reviewWorkflow && gateway.CODE60_MCP_GATEWAY_URL) {
        const request = text.split("--- User request ---\n").at(-1);
        if (request === "Implement task loop" || request === "Implement second task loop") {
          const second = request === "Implement second task loop";
          const { scope } = await tool("code60_get_context");
          await tool("code60_dispatch_agent", {
            scope,
            requestId: second ? "task-loop-second" : "task-loop-first",
            label: "Implementation",
            prompt: JSON.stringify([
              {
                write: {
                  path: second ? "second.txt" : "task.txt",
                  content: "accepted task result\n",
                },
              },
              { message: "Task result ready" },
            ]),
          });
          steps = [{ message: "Review the task result" }];
        } else if (request === "Keep the user edit and add worker correction") {
          const { scope } = await tool("code60_get_context");
          await tool("code60_dispatch_agent", {
            scope,
            requestId: "ordinary-correction",
            label: "Correction",
            prompt: JSON.stringify([
              { write: { path: "second.txt", content: "user edit\nworker correction\n" } },
              { message: "Correction ready" },
            ]),
          });
          steps = [{ message: "Corrected through ordinary chat." }];
        } else if (request === "Implement validation") {
          const { scope } = await tool("code60_get_context");
          for (const label of ["Validation", "Regression tests"])
            await tool("code60_dispatch_agent", {
              scope,
              requestId: label,
              label,
              prompt: JSON.stringify([
                {
                  write: {
                    path: "same.ts",
                    content: `export const source = '${label}';\nexport const optional = false;\n`,
                  },
                },
                { message: `${label} ready` },
              ]),
            });
          steps = [
            {
              message:
                "Both workers have finished their changes. Review them beside this conversation.",
            },
          ];
        } else if (request?.startsWith("Review feedback:")) {
          const reviewId = request.match(/Review ([a-f0-9-]{36});/)?.[1];
          const review = await tool("code60_read_review", { reviewId });
          const { scope } = await tool("code60_get_context");
          await tool("code60_send_agent", {
            scope,
            runId: review.workers[0].runId,
            prompt: JSON.stringify([
              {
                write: {
                  path: review.title === "Implement second task loop" ? "second.txt" : "same.ts",
                  content:
                    review.title === "Implement second task loop"
                      ? "user edit\nworker correction\n"
                      : "export const source = 'Validation';\nexport const optional = true;\n",
                },
              },
              { message: "Optional values fixed" },
            ]),
          });
          for (const comment of review.comments)
            await tool("code60_address_feedback", {
              scope,
              reviewId,
              commentId: comment.id,
              note: "Optional values now pass validation",
            });
          steps = [{ message: "The worker addressed your feedback. Review the updated version." }];
        }
      }
      if (text.startsWith("Write a concise AI overview answering the search query")) {
        const data = JSON.parse(text.split("Search data (JSON):\n\n")[1]);
        const fileIndex = data.results.findIndex((source) => source.kind === "file");
        steps =
          data.query === "fixed"
            ? [{ hang: "cancellable" }]
            : [
                { sleep: 200 },
                {
                  message:
                    data.results.length === 0
                      ? "No project files or saved session evidence is available for this query."
                      : fileIndex >= 0
                        ? `Project overview: ${data.results[fileIndex].text} [${fileIndex + 1}]`
                        : data.results.every((source) => source.kind === "project")
                          ? "Only the project identity is available. No documentation or saved sessions found."
                          : "The recorded sessions report that the parser was fixed. [1]",
                },
              ];
      }
      if (options.browserWorkflow && gateway.CODE60_MCP_GATEWAY_URL) {
        const request = text.split(/--- (?:User request|New human request) ---\n/).at(-1);
        const match = /^Use (headless|visible|existing) browser to open (https:\/\/\S+)\.$/.exec(
          request,
        );
        const open = /^Open (https:\/\/\S+)\.$/.exec(request);
        let result;
        if (match) {
          await tool("code60_browser", {
            action: "set-mode",
            mode: match[1] === "existing" ? "existing-browser" : match[1],
          });
          await tool("code60_browser", { action: "list-tools" });
          result = await tool("code60_browser", {
            action: "call",
            name: "browser_navigate",
            arguments: { url: match[2] },
          });
        } else if (open) {
          result = await tool("code60_browser", {
            action: "call",
            name: "browser_navigate",
            arguments: { url: open[1] },
          });
        } else if (request === "Report the browser mode.") {
          result = await tool("code60_browser", { action: "status" });
        } else if (request === "Close the browser.") {
          result = await tool("code60_browser", { action: "close" });
        }
        if (result) steps = [{ message: `Browser fixture: ${JSON.stringify(result)}` }];
      }
      try {
        if (!steps) {
          // The orchestration role prepends its Operating Contract; scripts remain user input.
          const request = text.split("--- User request ---\n").at(-1);
          steps = request.startsWith("Command $")
            ? [{ message: `Received command:\n${request}` }]
            : JSON.parse(request);
          if (!Array.isArray(steps)) throw new Error("not steps");
        }
      } catch {
        steps = [{ message: "ok" }];
      }
      const update = (u) => client.notify(methods.client.session.update, { sessionId, update: u });

      for (const step of steps) {
        if (cancelled) return { stopReason: "cancelled" };
        if (step.activity !== undefined) {
          const context = await tool("code60_get_activity_context");
          await tool("code60_report_activity", {
            scope: context.scope,
            sequence: context.lastSequence + 1,
            operation: "set",
            ...step.activity,
          });
        } else if (step.message !== undefined) {
          await update({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: step.message },
          });
        } else if (step.usage !== undefined) {
          await update({ sessionUpdate: "usage_update", ...step.usage });
        } else if (step.thought !== undefined) {
          await update({
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: step.thought },
          });
        } else if (step.tool !== undefined) {
          const { id, ...rest } = step.tool;
          await update({ sessionUpdate: "tool_call", toolCallId: id, ...rest });
        } else if (step.toolUpdate !== undefined) {
          const { id, ...rest } = step.toolUpdate;
          await update({ sessionUpdate: "tool_call_update", toolCallId: id, ...rest });
        } else if (step.unknownUpdate) {
          await update({ sessionUpdate: "plan", entries: [] });
        } else if (step.permission !== undefined) {
          const { id, title, kind, options: kinds, rawInput } = step.permission;
          const offered = kinds ?? ["allow_once", "allow_always", "reject_once", "reject_always"];
          const response = await client.request(methods.client.session.requestPermission, {
            sessionId,
            toolCall: {
              toolCallId: id,
              title,
              ...(kind === undefined ? {} : { kind }),
              ...(rawInput === undefined ? {} : { rawInput }),
            },
            options: offered.map((k) => ({ optionId: `opt-${k}`, name: k, kind: k })),
          });
          const outcome =
            response.outcome.outcome === "selected" ? response.outcome.optionId : "cancelled";
          await update({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `permission ${id}: ${outcome}` },
          });
        } else if (options.planWorkflow && step.planTiming !== undefined) {
          let plan = await tool("code60_read_plan", { planId });
          const tasks = step.planTiming === "pause" ? plan.tasks.slice(0, 1) : plan.tasks;
          for (const task of tasks)
            plan = await tool("code60_update_plan", {
              operation: "progress",
              planId,
              revision: plan.revision,
              taskId: task.id,
              state: step.planTiming === "pause" ? "blocked" : "completed",
              note:
                step.planTiming === "pause"
                  ? "Waiting at the timing checkpoint."
                  : "Verified timing segment.",
            });
        } else if (step.write !== undefined) {
          writeFileSync(join(cwd, step.write.path), step.write.content);
        } else if (step.stderr !== undefined) {
          process.stderr.write(step.stderr);
        } else if (step.sleep !== undefined) {
          await Promise.race([sleep(step.sleep), waitForCancel()]);
        } else if (step.waitForFile !== undefined) {
          // A test-controlled gate, for ordering that must not depend on host speed.
          while (!cancelled && !existsSync(step.waitForFile)) await sleep(25);
        } else if (step.hang === "cancellable") {
          await waitForCancel();
          // Let UI journeys inspect cancellation before this external provider settles.
          if (step.cancelWaitForFile) while (!existsSync(step.cancelWaitForFile)) await sleep(25);
          return { stopReason: "cancelled" };
        } else if (step.hang === "stubborn") {
          process.on("SIGTERM", () => {});
          await new Promise(() => {});
        } else if (step.grandchild !== undefined) {
          const child = spawn(
            process.execPath,
            ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
            { stdio: "ignore" },
          );
          writeFileSync(step.grandchild, String(child.pid));
        } else if (step.exit !== undefined) {
          process.exit(step.exit);
        } else if (step.stop !== undefined) {
          return { stopReason: step.stop };
        }
      }
      return { stopReason: cancelled ? "cancelled" : "end_turn" };
    });
}
