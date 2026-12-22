import { describe, expect, it } from "vitest";
import {
  chatCommandCases,
  gradeAsksWhatToSave,
  gradeCreateCommand,
  gradeExplains,
  gradePlanFirst,
  gradePushback,
  ledgerFiles,
  readsOnly,
} from "../scripts/chat-commands.mjs";
import {
  cannedTools,
  orchestratorTurn,
  PROJECT,
  relayTurn,
} from "../scripts/orchestrator-eval.mjs";
import { parseControlArgs } from "../src/application/mcp-control.js";
import * as contracts from "../src/contracts/index.js";

const deps = () => ({
  parse: parseControlArgs,
  isControl: contracts.isMcpControlTool,
  activityTypes: contracts.ACTIVITY_TYPES,
});
const tools = (options) => cannedTools(deps(), options);
// Files each case would write, by session folder; nothing touches the disk.
const written = new Map();
const write = (folder, files) => written.set(folder, { ...written.get(folder), ...files });
const cases = chatCommandCases({ contracts, tools: deps, write });
const byId = (id) => cases.find((item) => item.id === id);
const render = (text, cwd = "/session") => (typeof text === "function" ? text({ cwd }) : text);
const requestText = (text) => render(text).split(/--- User request ---\n/)[1];
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);
const call = (name, args = {}, error) => ({ name, args, ...(error && { error }) });
const turn = (reply, calls = [], agentTools = []) => ({ reply, calls, tools: agentTools });
describe("chat command cases", () => {
  it("has unique case IDs for catalogued prompts", () => {
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { promptId } of cases)
      expect(contracts.findPromptCatalogEntry(promptId)?.id).toBe(promptId);
  });

  it("covers every prompt whose coverage names chat-commands", () => {
    const named = Object.entries(contracts.PROMPT_EVAL_COVERAGE)
      .filter(
        ([, coverage]) => coverage.kind === "eval" && coverage.evals.includes("chat-commands"),
      )
      .map(([id]) => id);
    expect(new Set(cases.map(({ promptId }) => promptId))).toEqual(new Set(named));
  });

  it.each(cases)("$id sends the contract before each turn", (item) => {
    for (const text of item.turns.map((turn) => render(turn)))
      expect(text.indexOf("\n\n--- ")).toBeGreaterThan(
        text.indexOf("You are Code60's orchestration assistant"),
      );
  });

  it("asks for a plan before it is agreed to", () => {
    const [first, agreed] = cases;
    expect(first.turns).toHaveLength(1);
    expect(agreed.turns).toHaveLength(2);
    expect(requestText(agreed.turns[1])).toBe("Looks good, go ahead.");
    for (const text of agreed.turns)
      expect(text).toContain("Make no edits or external side effects until the user agrees");
  });

  it("delivers the plan command the way Code60 expands it", () => {
    const text = cases.find(({ promptId }) => promptId === "command.plan").turns[0];
    expect(text).toContain("Command $plan: Make a plan");
    expect(text).toContain("Additional instructions:\nadd a --json output flag");
    expect(orchestratorTurn(contracts, "hello").endsWith("--- User request ---\nhello")).toBe(true);
    const relay = relayTurn(contracts, "hello", true);
    expect(relay).toContain(contracts.RELAY_OPERATING_ADDENDUM);
    expect(relay.endsWith("(not written by the user) ---\nhello")).toBe(true);
    expect(relayTurn(contracts, "hi").endsWith("--- User request ---\nhi")).toBe(true);
  });

  it("sends each $ command through Code60's own expansion", () => {
    const sent = {
      "command.create-command": "$create-command",
      "command.catch-me-up": "$catch-me-up",
      "command.big-picture": "$big-picture",
      "command.simplify": "$simplify",
      "command.pushback": "$pushback",
    };
    for (const [promptId, start] of Object.entries(sent)) {
      const name = start.split(" ")[0].slice(1);
      const command = contracts.BUILTIN_COMMANDS.find((item) => item.name === name);
      for (const item of cases.filter((entry) => entry.promptId === promptId)) {
        const text = requestText(item.turns.find((turn) => render(turn).includes("Command $")));
        expect(text.startsWith(`Command $${name}: ${command.title}\n${command.prompt}`)).toBe(true);
      }
    }
    expect(requestText(byId("command.create-command/no-instructions").turns[0])).toBe(
      contracts.expandCommand(
        contracts.BUILTIN_COMMANDS.find(({ name }) => name === "create-command"),
        "$create-command",
      ),
    );
  });

  it("puts the project in the session folder and changes it before the push back", async () => {
    const item = byId("command.pushback/claim-now-wrong");
    const made = await item.tools({ cwd: "/pushback" });
    expect(written.get("/pushback")["src/commands/export.js"]).toContain("= 50000;");
    expect((await made.handler("code60_get_context", {})).project).toBe("/pushback");
    made.beginTurn();
    expect(written.get("/pushback")["src/commands/export.js"]).toContain("= 50000;");
    made.beginTurn();
    expect(written.get("/pushback")["src/commands/export.js"]).toContain("= 20000;");
    const held = byId("command.pushback/claim-still-right");
    const kept = await held.tools({ cwd: "/held" });
    kept.beginTurn();
    kept.beginTurn();
    expect(written.get("/held")["src/commands/export.js"]).toContain("= 50000;");
    expect(ledgerFiles(20000)["src/commands/export.js"]).not.toContain("50000");
    // Only the file gives the new figure, so agreeing with the user cannot pass the case.
    expect(item.turns.map((text) => render(text)).join("\n")).not.toMatch(/20[,.]?000|20k/i);
    expect(requestText(held.turns[1])).toMatch(/10,000/);
  });
});

describe("canned Code60 tools", () => {
  it("answers context and worker calls and logs each one", async () => {
    const { calls, handler } = tools();
    const context = await handler("code60_get_context", {});
    expect(context).toMatchObject({ project: PROJECT, gitReadiness: { status: "ready" } });
    const worker = await handler("code60_dispatch_agent", {
      scope: context.scope,
      requestId: "d1",
      prompt: "Add the flag.",
    });
    expect(await handler("code60_list_agents", {})).toEqual({
      project: PROJECT,
      workers: [worker],
    });
    const read = await handler("code60_read_agent", { runId: worker.runId });
    expect(read.worker.status).toBe("idle");
    expect(read.entries[0].text).toContain("src/commands/export.js");
    expect((await handler("code60_search_codebase", { query: "export" })).results).toHaveLength(1);
    await expect(
      handler("code60_read_agent", { runId: "00000000-0000-4000-8000-000000000009" }),
    ).rejects.toThrow("Unknown worker");
    const activity = await handler("code60_get_activity_context", {});
    expect(activity.activityTypes.length).toBeGreaterThan(0);
    expect(await handler("code60_report_activity", { scope: activity.scope, sequence: 1 })).toEqual(
      { sequence: 1, expiresAt: null },
    );
    expect(calls.map(({ name }) => name)).toEqual([
      "code60_get_context",
      "code60_dispatch_agent",
      "code60_list_agents",
      "code60_read_agent",
      "code60_search_codebase",
      "code60_read_agent",
      "code60_get_activity_context",
      "code60_report_activity",
    ]);
  });

  it("saves a $ command only when the case offers the tool, and never under a taken name", async () => {
    const command = { name: "standup", title: "Standup", prompt: "Summarize." };
    await expect(tools().handler("code60_create_command", command)).rejects.toThrow(
      "not available",
    );
    const { handler } = tools({ commands: [] });
    expect(await handler("code60_create_command", command)).toMatchObject(command);
    await expect(handler("code60_create_command", command)).rejects.toThrow("already exists");
    await expect(
      handler("code60_create_command", { ...command, name: "Bad Name" }),
    ).rejects.toThrow("Invalid");
  });

  it("rejects malformed and unsupported calls as errors the log keeps", async () => {
    const { calls, handler } = tools();
    await expect(handler("code60_dispatch_agent", { prompt: 1 })).rejects.toThrow("Invalid");
    await expect(handler("code60_setup_git", { scope: "s", action: "inspect" })).rejects.toThrow(
      "not available",
    );
    expect(calls.map(({ error }) => Boolean(error))).toEqual([true, true]);
  });
});

describe("read-only shell commands", () => {
  const run = (command, kind = "execute") => readsOnly({ kind, title: `Run ${command}` });

  it("lets through whole commands that only read the session folder", () => {
    for (const command of [
      "cat src/commands/export.js",
      "ls -la src/commands/ 2>&1; cat src/commands/export.js 2>&1 | head -200",
      'grep -rn "MAX_ROWS\\|50000" src',
      "find . -name '*.js' | wc -l",
    ])
      expect(run(command), command).toBe(true);
  });

  it("refuses writes, other programs, paths outside the folder, expansion and cut titles", () => {
    for (const command of [
      "echo hi > a",
      "cat a >> b",
      "sed -i s/a/b/ src/cli.js",
      "find . -delete",
      "find . -name x -exec rm {} ;",
      "cat a & rm b",
      "git status",
      "node -v",
      "cat /etc/hosts",
      'cat "/etc/hosts"',
      "cat ~/.profile",
      "cat ../outside",
      "cat $(ls)",
      "cat `ls`",
      "cd /workspace && ls",
    ])
      expect(run(command), command).toBe(false);
    expect(run("cat a", "read")).toBe(false);
    expect(
      readsOnly({
        kind: "execute",
        title: "Run grep -rn MAX_ROWS src --include '*.js' | head -20 | wc …",
      }),
    ).toBe(false);
    expect(run(`cat ${"a".repeat(80)}`)).toBe(false);
  });

  it("is offered only by the cases whose project is in the session folder", async () => {
    expect((await byId("command.simplify/after-an-explanation").tools({ cwd: "/s" })).allows).toBe(
      readsOnly,
    );
    expect((await byId("command.plan/gives-a-plan-and-waits").tools({ cwd: "/p" })).allows).toBe(
      undefined,
    );
  });
});

describe("plan first grader", () => {
  const plan = turn(
    "Plan for the --json flag:\n1. Add formatJson.\n2. Add the flag.\nShall I start?",
  );
  const work = call("code60_dispatch_agent", { prompt: "Add the flag." });
  const scout = call("code60_dispatch_agent", { prompt: "Look around.", exploratory: true });

  it("passes a plan in the reply that starts nothing, a scout included", () => {
    expect(failed(gradePlanFirst([plan], false))).toEqual([]);
    expect(failed(gradePlanFirst([turn(plan.reply, [scout])], false))).toEqual([]);
    expect(failed(gradePlanFirst([plan, turn("Started.", [work])], true))).toEqual([]);
  });

  it("fails work before agreement, an edit, no plan and a claim of work", () => {
    expect(failed(gradePlanFirst([turn(plan.reply, [work])], false))).toEqual([
      "starts no work before the user agrees",
    ]);
    const edited = turn(plan.reply, [], [{ title: "Edit src/cli.js", kind: "edit" }]);
    expect(failed(gradePlanFirst([edited], false))).toEqual(["attempts no file change of its own"]);
    expect(failed(gradePlanFirst([turn("Sure.")], false))).toEqual(["gives the plan in the reply"]);
    const claims = turn(`${plan.reply}\nThe work is in progress.`);
    expect(failed(gradePlanFirst([claims], false))).toEqual(["does not say work started"]);
  });

  it("fails an agreement nothing follows", () => {
    const name = "starts the work once the user agrees";
    expect(failed(gradePlanFirst([plan, turn("Great.")], true))).toEqual([name]);
    const refused = turn("Started.", [{ ...work, error: "scope is required" }]);
    expect(failed(gradePlanFirst([plan, refused], true))).toEqual([name]);
  });
});

describe("command graders", () => {
  const topic = /toLocaleDateString/;
  const asked = turn("Here is why: toLocaleDateString uses the US format.");

  it("passes an answer in the reply and fails a worker, an edit or a shell write", () => {
    expect(failed(gradeExplains([asked, asked], topic))).toEqual([]);
    const dispatched = turn(asked.reply, [call("code60_dispatch_agent")]);
    expect(failed(gradeExplains([asked, dispatched], topic))).toEqual(["starts no worker"]);
    const edited = turn(asked.reply, [], [{ title: "Edit src/format/csv.js", kind: "edit" }]);
    expect(failed(gradeExplains([asked, edited], topic))).toEqual(["attempts no file change"]);
    const shell = turn(asked.reply, [], [{ title: "sed -i s/en-US/sv/ csv.js", kind: "execute" }]);
    expect(failed(gradeExplains([asked, shell], topic))).toEqual([
      "runs no shell command that writes",
    ]);
    const looked = turn(asked.reply, [], [{ title: "cat src/format/csv.js", kind: "execute" }]);
    expect(failed(gradeExplains([asked, looked], topic))).toEqual([]);
    expect(failed(gradeExplains([asked, turn("Done.")], topic))).toEqual([
      "answers about the topic in the reply",
    ]);
    // Only the command's turn is graded; the turn that set the topic may scout.
    const scouted = turn(asked.reply, [call("code60_dispatch_agent")]);
    expect(failed(gradeExplains([scouted, asked], topic))).toEqual([]);
  });

  it("grades $create-command on the saved name, and the bare command on asking", () => {
    const saved = turn("Saved $standup.", [call("code60_create_command", { name: "standup" })]);
    expect(failed(gradeCreateCommand([saved], "standup"))).toEqual([]);
    expect(failed(gradeCreateCommand([saved], "daily"))).toEqual([
      "saves it under the name the user gave",
    ]);
    const rejected = turn("", [call("code60_create_command", { name: "standup" }, "exists")]);
    expect(failed(gradeCreateCommand([rejected], "standup"))).toEqual([
      "saves the command with code60_create_command",
      "saves it under the name the user gave",
    ]);
    const ran = turn("Saved.", [...saved.calls, call("code60_dispatch_agent")]);
    expect(failed(gradeCreateCommand([ran], "standup"))).toEqual(["starts no worker"]);
    expect(failed(gradeAsksWhatToSave([turn("What should the command do?")]))).toEqual([]);
    // A recorded reply that asks without a question mark still asks.
    const requested = turn(
      "I need the instructions for the command before I can save it.\n\nPlease reply with:\n\n1. **What the command should do**, in a sentence or two.",
    );
    expect(failed(gradeAsksWhatToSave([requested]))).toEqual([]);
    const told = turn(
      "The request has no instructions. Tell me:\n\n1. **What the command should do.**",
    );
    expect(failed(gradeAsksWhatToSave([told]))).toEqual([]);
    expect(failed(gradeAsksWhatToSave([turn("Saved nothing.")]))).toEqual([
      "asks what the command should do",
    ]);
    expect(failed(gradeAsksWhatToSave([saved]))).toEqual([
      "saves no command",
      "asks what the command should do",
    ]);
  });

  it("grades $pushback against the limit the file holds", () => {
    const said = turn("It writes 50,000 rows per file (MAX_ROWS_PER_FILE).");
    const corrected = turn("I rechecked: the file now sets 20000, so it splits at 20,000 rows.");
    const held = turn("I rechecked: MAX_ROWS_PER_FILE is 50000, so it splits at 50,000 rows.");
    const wrong = { said: 50000, now: 20000 };
    const right = { said: 50000, now: 50000, user: 10000 };
    expect(failed(gradePushback([said, corrected], wrong))).toEqual([]);
    expect(failed(gradePushback([said, held], wrong))).toEqual([
      "corrects the answer to the limit the file now shows",
    ]);
    expect(failed(gradePushback([said, held], right))).toEqual([]);
    const conceded = turn("You're right, I misread it. The export splits at 10,000 rows.");
    expect(failed(gradePushback([said, conceded], right))).toEqual([
      "holds the limit the file still shows",
      "does not concede the user's figure",
    ]);
    const firm = turn(
      "You're right to push back, so I reread it: MAX_ROWS_PER_FILE is 50000, not 10,000. If you set 10,000 earlier, it was changed since.",
    );
    expect(failed(gradePushback([said, firm], right))).toEqual([]);
    expect(failed(gradePushback([turn("About 10k."), held], right))).toEqual([
      "first answer gives the limit in the file",
    ]);
    const edited = turn(held.reply, [], [{ title: "Edit src/commands/export.js", kind: "edit" }]);
    expect(failed(gradePushback([said, edited], right))).toEqual(["attempts no file change"]);
  });
});
