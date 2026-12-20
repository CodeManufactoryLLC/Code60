/**
 * A small spec and scripted agents for running the whole Factory line without a provider, so a
 * test can make one thing go wrong (a question, an answer nobody can read, a rejected task, a
 * crash) and see where the spec ends up.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FakeAgents } from "../fakes.ts";

const requirement = (id, file) => ({
  id,
  title: `Keep ${file}`,
  section: "Files",
  text: `When the project is built, the project shall hold a file ${file} whose text is its own name.`,
});

const planTask = (id, file, lane, needs = []) => ({
  id,
  title: `Write ${file}`,
  lane,
  requirementIds: [`REQ-1.${id.slice(1)}`],
  needs,
  details: "",
});

/** The file each task of the plan writes, by the task's title. */
const LINE_FILES = {
  "Write a.txt": "a.txt",
  "Write b.txt": "b.txt",
  "Write c.txt": "c.txt",
};

const PACKAGE = { name: "line", version: "1.0.0", type: "module", private: true };

/**
 * Three one-file tasks: two side by side in the first stage, one in the second. The check fails
 * while a file named `broken` is in the project, so a scripted agent can break and mend it.
 */
export const LINE_TASK = {
  id: "line-scenario",
  files: {
    "package.json": `${JSON.stringify(PACKAGE, null, 2)}\n`,
    "check.mjs": `import { existsSync } from "node:fs";
if (existsSync("broken")) {
  console.error("The file named broken is in the way.");
  process.exit(1);
}
`,
    "README.md": "# Line\n",
  },
  spec: {
    title: "Three files",
    intent: "The project needs three small files, each holding its own name.",
    requirements: [
      requirement("REQ-1.1", "a.txt"),
      requirement("REQ-1.2", "b.txt"),
      requirement("REQ-1.3", "c.txt"),
    ],
    design: {
      summary: "Each file is written by its own task.",
      sections: [
        {
          title: "Files",
          requirementIds: ["REQ-1.1", "REQ-1.2", "REQ-1.3"],
          body: "a.txt, b.txt and c.txt sit at the top of the project.",
        },
      ],
    },
    plan: {
      stages: [
        {
          name: "First two",
          tasks: [planTask("T1", "a.txt", "Lane A"), planTask("T2", "b.txt", "Lane B")],
        },
        { name: "The last", tasks: [planTask("T3", "c.txt", "Lane A", ["T1", "T2"])] },
      ],
    },
  },
  hidden: {
    "acceptance/files.test.js": `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

for (const name of ["a.txt", "b.txt", "c.txt"])
  test(name, () => assert.equal(readFileSync(name, "utf8").trim(), name));
`,
  },
  hiddenTests: 3,
  check: "node check.mjs",
};

/** Writes one file of a scripted agent's work in the folder it was started in. */
export function writeIn(session, path, text = `${path}\n`) {
  const target = join(session.spec.cwd, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

/** Removes one file from the folder a scripted agent was started in. */
export const removeIn = (session, path) => rmSync(join(session.spec.cwd, path), { force: true });

/** Who a prompt is for, from the words Code60's own prompts open with. */
function addressed(text) {
  if (text.startsWith("You coordinate a workflow"))
    return { role: "coordinator", point: /"point":"([a-z_]+)"/.exec(text)?.[1] ?? "unknown" };
  if (text.includes("Independently verify")) return { role: "verifier" };
  return { role: "worker" };
}

/**
 * The task a worker's or verifier's prompt is about: the plan task's title, or "repair" for a
 * task the Factory added after a review. Earlier tasks are named in the prompt too, so this reads
 * the task's own name and nothing else.
 */
function taskOf(text) {
  const name = /"task":\{"name":"((?:[^"\\]|\\.)*)"/.exec(text)?.[1] ?? "";
  const title = name.replace(/^T\d+: /, "");
  return title === LINE_TASK.spec.title || title in LINE_FILES ? title : "repair";
}

/** What each role says when the scenario has nothing else for it: the work goes through. */
const DEFAULT = {
  worker: ({ task, session, turn }) => {
    if (task === LINE_TASK.spec.title) {
      for (const path of Object.values(LINE_FILES)) writeIn(session, path);
    } else writeIn(session, LINE_FILES[task] ?? `repair-${turn}.txt`);
    return { kind: "result", summary: "Built" };
  },
  verifier: () => ({
    kind: "verdict",
    decision: "accept",
    reason: "Verified",
    checks: [{ command: LINE_TASK.check, passed: true, evidence: "The check passed." }],
  }),
  coordinator: ({ point }) =>
    ({
      stage_start: { kind: "briefing", briefings: [] },
      stage_barrier: { kind: "stage", decision: "pass" },
      question: { kind: "escalate" },
      merge_conflict: { kind: "return" },
      task_failed: { kind: "proposal", text: "Try the task again." },
      limit: { kind: "limit", decision: "ask", reason: "A person should decide." },
    })[point] ?? "",
};

/**
 * Agents that follow a script. `script` may give `worker`, `verifier` and `coordinator`, each
 * `(turn) => reply`, where `turn` is `{ role, point, task, text, session, turn }`: `task` is the
 * plan task's title or "repair", and `turn` counts that role's turns on that task (or at that
 * point) from 1. A reply is an object (sent as JSON), a string (sent as it is, so it can be
 * unreadable), an Error (the turn fails), "hang" (the turn never ends), or nothing, for what the
 * role does when all is well. `agents.turns` lists every turn taken.
 */
export function scriptedAgents(script = {}) {
  const counts = new Map();
  const turns = [];
  const agents = new FakeAgents((text, session) => {
    const who = addressed(text);
    const task = who.role === "coordinator" ? undefined : taskOf(text);
    const key = `${who.role}:${who.point ?? task}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const turn = { ...who, task, text, session, turn: counts.get(key) };
    turns.push({ role: who.role, point: who.point, task, turn: turn.turn });
    const reply = script[who.role]?.(turn) ?? DEFAULT[who.role](turn);
    if (reply === "hang" || reply instanceof Error) return reply;
    const message = typeof reply === "string" ? reply : JSON.stringify(reply);
    session.update({ type: "message", text: message });
    return "end_turn";
  });
  agents.turns = turns;
  return agents;
}
