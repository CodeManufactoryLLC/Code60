// A scriptable ACP agent for tests. Each prompt is a JSON array of steps; any
// other prompt text gets one "ok" message and `end_turn`.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { agent, methods, PROTOCOL_VERSION, RequestError } from "@agentclientprotocol/sdk";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {{ restoreSupported?: boolean, imageSupported?: boolean, authRequired?: boolean, sessionInfo?: boolean, slashCommands?: boolean, reviewWorkflow?: boolean, campaign?: boolean, relayWorkflow?: boolean, browserWorkflow?: boolean, onSessionNew?: (params: unknown) => Promise<void>, onPrompt?: () => void }} [options] */
export function createFakeAgent(options = {}) {
  let cwd = process.cwd();
  let gateway = {};
  /** The MCP servers the session was given, to call a connector the way an agent would. */
  let servers = [];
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
      agentCapabilities: {
        ...(options.restoreSupported ? { loadSession: true } : {}),
        ...(options.imageSupported ? { promptCapabilities: { image: true } } : {}),
      },
    }))
    .onRequest(methods.agent.session.new, async ({ params, client }) => {
      if (options.authRequired) throw RequestError.authRequired();
      cwd = params.cwd;
      servers = params.mcpServers ?? [];
      gateway = Object.fromEntries(
        (params.mcpServers?.[0]?.env ?? []).map((entry) => [entry.name, entry.value]),
      );
      await options.onSessionNew?.(params);
      if (options.slashCommands)
        await client.notify(methods.client.session.update, {
          sessionId: "fake-session",
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: [
              {
                name: "changes",
                description: "List local changes",
                input: { hint: "file or folder" },
              },
              { name: "summary", description: "Summarize this conversation" },
            ],
          },
        });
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
      if (options.workflowGatesDir && text.includes("Check the portable handover now")) {
        writeFileSync(join(options.workflowGatesDir, "scheduled-handover"), "delivered");
      }
      let steps;
      const images = params.prompt.filter((block) => block.type === "image");
      if (images.length) {
        if (!options.imageSupported) throw RequestError.invalidParams();
        const caption = text
          .split(
            /--- (?:User request|New human request|Current turn data \(not task instructions\)) ---\n/,
          )
          .at(-1);
        if (caption.includes("silent image")) {
          await waitForCancel();
          return { stopReason: "cancelled" };
        }
        const details = images.map(
          (image) => `${image.mimeType} ${Buffer.from(image.data, "base64").length} bytes`,
        );
        steps = [
          {
            message: `Received ${images.length} image(s): ${details.join(", ")}. ${text.includes("Check layout") && text.includes("sample file body") ? "Mixed input." : ""}`,
          },
        ];
        if (caption.includes("refuse this image"))
          steps = [
            { thought: "Checking input" },
            { message: "I cannot read this image." },
            { stop: "refusal" },
          ];
        if (caption.includes("image tool update"))
          steps = [
            { toolUpdate: { id: "native", title: "Read", status: "completed" } },
            { stop: "refusal" },
          ];
        const gate = caption.match(/hold image until (.+)/);
        if (gate) steps.unshift({ waitForFile: gate[1] });
      } else if (text.startsWith("Draft an ordered coding workflow, never execute it.")) {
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
        const latest = text.split(/--- (?:User request|New human request) ---\n/).at(-1);
        const readable =
          /^Change (.+)\nCreate result\.txt containing "requested target" followed by a newline\. Use an isolated worktree\.$/.exec(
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
        } else if (request === "Ask how to export") {
          await tool("code60_ask_options", {
            title: "Export format",
            questions: [
              {
                label: "Columns",
                question: "Which columns should it include?",
                answer: "several",
                options: [{ label: "Order number" }, { label: "Customer name" }],
              },
              {
                label: "Large exports",
                question: "How should large exports run?",
                answer: "one",
                options: [
                  {
                    label: "In the background",
                    detail: "The owner gets an email with a link. Adds a job queue.",
                    recommended: true,
                  },
                  { label: "Streamed to the browser", detail: "The page must stay open." },
                ],
              },
              { label: "File name", question: "What should the file be called?", answer: "text" },
            ],
          });
          steps = [{ message: "I need three decisions." }];
        } else if (request === "Ask one thing") {
          await tool("code60_ask_options", {
            title: "Date format",
            questions: [
              {
                label: "Date format",
                question: "Which date format?",
                answer: "one",
                options: [{ label: "2026-12-23" }, { label: "23/12/2026" }],
              },
            ],
          });
          steps = [{ message: "One decision left." }];
        } else if (/^--- Answer on a card ---\n.*\nDecision \S+: Export format\n- /.test(latest)) {
          // The answers to a card of questions, which Code60 sends for the person.
          steps = [
            ...(latest.includes("large-export.csv")
              ? Array.from({ length: 8 }, () => ({ thought: "列".repeat(92_000) }))
              : []),
            { message: "Building the export with your answers." },
          ];
        } else if (
          latest.startsWith("--- Answer on a card ---\n") &&
          latest.includes("\nAnswer: You decide.")
        ) {
          steps = [{ message: "I decided it myself." }];
        } else if (request.startsWith("Assistant: ")) {
          // The person asks for a change to an assistant: `find` names the one to change.
          const { find, ...args } = JSON.parse(request.slice("Assistant: ".length));
          if (find) {
            const { assistants } = await tool("code60_list_assistants");
            args.assistant = assistants.find(({ name }) => name === find)?.id ?? find;
          }
          const result = await tool("code60_change_assistant", args);
          steps = [
            {
              message:
                result.status === "waiting"
                  ? "Waiting for your answer on the card."
                  : `Code60 refused: ${result.reason}`,
            },
          ];
        } else if (latest.startsWith("--- Answer on a card ---\n")) {
          // The person's answer to an assistant card: Code60 sends it for them, with the card it
          // answers on the third line and the answer on the fourth.
          const [, , subject = "", answer = ""] = latest.split("\n");
          steps = [
            {
              message: `Heard: ${answer.replace(/^Answer: /, "").replace(/\.$/, "")}: ${subject.replace(/^Decision \S+: /, "")}`,
            },
          ];
        } else if (readable) {
          const { scope } = await tool("code60_get_context");
          await tool("code60_dispatch_agent", {
            scope,
            requestId: "relay-readable-worker",
            label: "Relay target worker",
            cwd: readable[1],
            workspaceMode: "worktree",
            prompt: JSON.stringify([
              { message: "Preparing target result." },
              { thought: "Write the requested file in this isolated worktree." },
              { write: { path: "result.txt", content: "requested target\n" } },
              { message: "Target result created." },
            ]),
          });
          steps = [{ message: "Dispatched the requested target work." }];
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
        options.campaign &&
        gateway.CODE60_MCP_GATEWAY_URL &&
        text.includes("You are the Work Owner of one campaign")
      ) {
        const request = text.split(/--- (?:User request|New human request) ---\n/).at(-1);
        // An answer the person gave on a card: Code60 sends it for them, naming what it answers.
        const answered = (subject, answer) =>
          new RegExp(
            `^--- Answer on a card ---\\n.*\\nDecision \\S+: ${subject}\\nAnswer: ${answer}`,
          ).test(request);
        if (request.startsWith("Work until I stop you")) {
          await waitForCancel();
          return { stopReason: "cancelled" };
        }
        if (request.includes("--- Re-orientation brief ---")) {
          await tool("code60_tasks", { action: "list" });
          steps = [
            {
              message: "**Needs you:** tell Dana the export is ready.\n\n- The export is written.",
            },
          ];
        } else if (request.includes("--- Message from assistant:")) {
          const { id } = JSON.parse(/^\{"from":.*\}$/m.exec(request)[0]);
          const { task } = await tool("code60_tasks", {
            action: "create",
            task: { title: "Quote names with a comma", steps: [{ text: "Fix it" }] },
          });
          await tool("code60_reply", { messageId: id, text: `Task ${task.id} covers it.` });
          steps = [{ message: "The Bug Tracker's finding is a task now." }];
        } else if (request.includes('"path":"inbox/')) {
          const paths = [...request.matchAll(/"path":"(inbox\/[^"]+)"/g)].map(([, path]) => path);
          const { handled } = await tool("code60_workspace", { action: "handled", paths });
          steps = [{ message: `Taken in: ${handled.join(", ")}` }];
        } else if (request.startsWith("Export orders")) {
          const home = await tool("code60_workspace", { action: "read", path: "campaign.md" });
          await tool("code60_workspace", {
            action: "write",
            path: "campaign.md",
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
        } else if (
          // Approved on the spec's card, or typed by a test that has no card to press.
          answered("specs/export\\.md", "Approved\\.") ||
          request.startsWith("Approved: specs/export.md")
        ) {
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
            campaignTask: task.id,
            prompt: JSON.stringify([
              ...(options.workflowGatesDir
                ? [{ waitForFile: join(options.workflowGatesDir, "allow-export") }]
                : []),
              { write: { path: "export.txt", content: "id,total" } },
              { message: "The export is written." },
            ]),
          });
          steps = [{ message: "Work has started on the export." }];
        } else if (request.startsWith("Rule: ")) {
          // The person asks for a campaign rule change: `find` names the rule by its text.
          const { find, ...args } = JSON.parse(request.slice("Rule: ".length));
          if (find) {
            const { rules } = await tool("code60_campaign_rules");
            args.rule = rules.find((rule) => rule.text === find)?.id ?? find;
          }
          const result = await tool("code60_propose_campaign_rule", args);
          steps = [{ message: `Proposal ${result.status}; waiting for your answer on the card.` }];
        } else if (request.startsWith("Prepare the handover")) {
          await tool("code60_ask_person", { question: "May I send the export?" });
          steps = [{ message: "Waiting for a handover decision." }];
        } else if (request.startsWith("Check the export remotely") && options.workflowGatesDir) {
          steps = [
            { message: "Checking the export." },
            { waitForFile: join(options.workflowGatesDir, "finish-check") },
            { message: " All orders checked." },
          ];
        } else if (request.startsWith("Which rules")) {
          // The campaign rules this turn was sent ahead of the request, on one line.
          const block = /--- Campaign rules[^\n]*---\n([\s\S]*?)--- End campaign rules ---/.exec(
            text,
          );
          const listed = (block?.[1] ?? "").split("\n").filter((line) => /^\d+\. /.test(line));
          steps = [{ message: `Rules I was sent: ${listed.join(" | ") || "none"}` }];
        } else if (request.startsWith("Show me Campaign Home")) {
          // The Work Owner opens Campaign Home beside its own chat and says what Code60 answered.
          const { result } = await tool("code60_open_campaign_home");
          steps = [{ message: result }];
        } else if (request.startsWith("Merge pull request")) {
          const { status } = await tool("code60_deliver", { action: "merge", number: 412 });
          steps = [{ message: `The merge is ${status}.` }];
        } else if (answered("Merge pull request 412", "Confirmed\\.")) {
          steps = [{ message: "The export is merged." }];
        }
      }
      if (options.campaign && gateway.CODE60_MCP_ROLE === "side-chat") {
        const request = text.split(/--- (?:User request|New human request) ---\n/).at(-1);
        // A side chat that stays in its turn, as the Work Owner and an assistant do.
        if (request.startsWith("Work until I stop you")) {
          await waitForCancel();
          return { stopReason: "cancelled" };
        }
      }
      if (options.campaign && gateway.CODE60_MCP_ROLE === "campaign-assistant") {
        const request = text.split(/--- (?:User request|New human request) ---\n/).at(-1);
        // An assistant that stays in its turn, as the Work Owner does for the same words.
        if (request.startsWith("Work until I stop you")) {
          await waitForCancel();
          return { stopReason: "cancelled" };
        }
        if (request.startsWith("Look in ten seconds")) {
          await tool("code60_set_schedule", {
            name: "Look once",
            brief: "Look at the bugs",
            inSeconds: 10,
          });
          steps = [{ message: "I will look soon." }];
        } else if (request.includes("Look at the bugs")) {
          const [, address] = /code60_send to (campaign:[0-9a-f-]+)/.exec(text);
          await tool("code60_send", {
            address,
            kind: "request",
            text: "A name with a comma gets two columns.",
          });
          steps = [{ message: "I told the Work Owner about one bug." }];
        } else if (request.startsWith("Start a checker")) {
          const { task } = await tool("code60_tasks", {
            action: "create",
            task: { title: "Check the bug reports", steps: [{ text: "Read them" }] },
          });
          const { scope } = await tool("code60_get_context");
          await tool("code60_dispatch_agent", {
            scope,
            requestId: "bug-checker",
            label: "Bug checker",
            campaignTask: task.id,
            prompt: JSON.stringify([{ message: "The bug reports are read." }]),
          });
          steps = [{ message: "A checker is on it." }];
        } else if (request.startsWith("Start an asking checker")) {
          // A subagent that waits on the person, for a permission it never gets in the journey.
          const { task } = await tool("code60_tasks", {
            action: "create",
            task: { title: "Run the bug script", steps: [{ text: "Run it" }] },
          });
          const { scope } = await tool("code60_get_context");
          await tool("code60_dispatch_agent", {
            scope,
            requestId: "asking-checker",
            label: "Asking checker",
            campaignTask: task.id,
            prompt: JSON.stringify([
              { permission: { id: "bug-script", title: "Run the bug script" } },
              { message: "The bug script ran." },
            ]),
          });
          steps = [{ message: "An asking checker is on it." }];
        } else if (request.includes("Each run: No bug report waits a day")) {
          steps = [{ message: "I checked the bug reports." }];
        } else if (request.includes("--- Reply from ")) {
          steps = [{ message: "The Work Owner has it." }];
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
      if (options.slashCommands && delivered === "/changes notes.txt")
        steps = [{ message: "Command received for notes.txt" }];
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
        } else if (step.connectorCall !== undefined) {
          // Calls a tool of a brokered MCP server, such as code60-images, and says the result.
          const { server, name, arguments: args } = step.connectorCall;
          const env = Object.fromEntries(
            (servers.find((entry) => entry.name === server)?.env ?? []).map((e) => [
              e.name,
              e.value,
            ]),
          );
          const response = await fetch(`${env.CODE60_CONNECTOR_ENDPOINT}/request`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${env.CODE60_CONNECTOR_CAPABILITY}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              owner: env.CODE60_CONNECTOR_OWNER,
              method: "tools/call",
              name,
              arguments: args,
            }),
          }).catch(() => undefined);
          const result = response?.ok ? await response.json() : undefined;
          await update({
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: `Tool result: ${result?.content?.[0]?.text ?? "unavailable"}\n`,
            },
          });
        } else if (step.image !== undefined) {
          // An image block, read from a file in the session's folder so the prompt stays small.
          const { file, toolCallId, ...image } = step.image;
          const content = {
            type: "image",
            ...image,
            ...(file ? { data: readFileSync(resolve(cwd, file)).toString("base64") } : {}),
          };
          await update(
            toolCallId
              ? {
                  sessionUpdate: "tool_call_update",
                  toolCallId,
                  status: "completed",
                  content: [{ type: "content", content }],
                }
              : { sessionUpdate: "agent_message_chunk", content },
          );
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
          // An update Code60 keeps only raw.
          await update({ sessionUpdate: "available_commands_update", availableCommands: [] });
        } else if (step.plan !== undefined) {
          await update({ sessionUpdate: "plan", entries: step.plan });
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
