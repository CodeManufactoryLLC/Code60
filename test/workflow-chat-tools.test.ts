import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { HostChatTools, type HostChatToolsPorts } from "../src/application/host-chat-tools.js";
import {
  WORKFLOW_ANSWER_REFUSAL,
  WORKFLOW_PERMISSION_REFUSAL,
} from "../src/application/workflow-answer-authority.js";
import { WorkflowChatTools } from "../src/application/workflow-chat-tools.js";
import { DesktopWorkflows } from "../src/application/workflows.js";
import type { WorkflowRecord } from "../src/bridge/index.js";
import {
  WORKFLOW_TOOL_LIMITS,
  WORKFLOW_UNTRUSTED_NOTICE,
  type WorkflowReadResult,
} from "../src/contracts/index.js";
import { type CoreDeps, defaultDeps } from "../src/core/index.js";
import { PROCESS_CONDITION_WAIT_MS, UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";

/** A workflow run works with real Git and stub agents; waits on its progress get this budget. */
const waitFor = <T>(callback: () => T | Promise<T>) => vi.waitFor(callback, UNIT_CONDITION_WAIT_MS);
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

const roots: string[] = [];
const services: DesktopWorkflows[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// biome-ignore lint/suspicious/noExplicitAny: tool results are read here as loosely shaped JSON.
type ToolResult = Record<string, any>;
type AgentSession = Awaited<ReturnType<CoreDeps["agents"]["start"]>>;
type Listener = Parameters<AgentSession["onUpdate"]>[0];

/**
 * A Git project, a real `DesktopWorkflows` with stub agents, and the project chat's tools as the
 * gateway wires them. The worker asks one question, then waits on `release` for its second turn;
 * the verifier never finishes, so the run can be stopped.
 */
async function project() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "c60-workflow-chat-")));
  roots.push(root);
  const repo = join(root, "repo");
  await mkdir(repo);
  git(repo, "init", "-q");
  await writeFile(join(repo, "file.txt"), "original\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
  await writeFile(join(repo, "file.txt"), "uncommitted\n");

  let workerTurns = 0;
  let release: () => void = () => {};
  const startAgent = vi.fn(async (spec: Parameters<CoreDeps["agents"]["start"]>[0]) => {
    const listeners = new Set<Listener>();
    let exit: () => void = () => {};
    const exited = new Promise<void>((resolve) => {
      exit = resolve;
    });
    const session: AgentSession = {
      sessionId: randomUUID(),
      pid: 12345,
      exited,
      onUpdate(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onPermission() {},
      async prompt(text) {
        const emit = (reply: object) => {
          for (const listener of listeners)
            listener({ type: "message", text: JSON.stringify(reply) });
        };
        if (!text.startsWith("Implement")) return new Promise(() => {});
        workerTurns++;
        if (workerTurns === 1) {
          emit({ kind: "question", question: "Small or large fix?" });
          return "end_turn";
        }
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        await writeFile(join(spec.cwd, "file.txt"), "fixed\n");
        emit({ kind: "result", summary: "Fixed" });
        return "end_turn";
      },
      async cancel() {},
      async stop() {
        exit();
      },
      stderrTail: () => "",
    };
    return session;
  });
  const service = new DesktopWorkflows(
    { XDG_STATE_HOME: join(root, "state") },
    { ...defaultDeps(), agents: { start: startAgent } },
    {
      list: () => ({
        providers: [{ id: "claude", name: "Claude", ready: true }],
        defaultProvider: "claude",
      }),
      resolve: (providerId, cwd) => ({ name: providerId || "claude", command: ["c"], cwd }),
    },
  );
  services.push(service);

  const notes: unknown[] = [];
  const chatId = "chat-1";
  const session = {
    chat: {
      runs: () => [{ id: chatId }],
      note: (_runId: string, note: unknown) => notes.push(note),
    },
  } as unknown as ChatSession;
  const projectId = randomUUID();
  let gitStatus: { status: string; message: string } = { status: "ready", message: "" };
  const ports = {
    projects: {
      current: {
        id: projectId,
        state: { conversations: { assertCurrent() {} }, workspace: { dir: repo } },
      },
    },
    git: { checkProjectGit: async () => gitStatus },
  } as unknown as HostChatToolsPorts;
  const tools = new HostChatTools(ports);
  tools.attachWorkflowTools(new WorkflowChatTools(service));
  return {
    repo,
    service,
    notes,
    chatId,
    projectId,
    workerTurns: () => workerTurns,
    release: () => release(),
    setGit: (status: string) => {
      gitStatus = { status, message: "No commits yet." };
    },
    call: (name: string, args: unknown) =>
      tools.callChatTool(name, args, session) as Promise<ToolResult>,
  };
}

const draft = {
  name: "Fix the parser",
  provider: "claude",
  tasks: [{ name: "Fix", instructions: "Fix parsing", verify: "Run the parser", checks: [] }],
};

describe("Workflow tools in a project chat", () => {
  it(
    "drafts, starts, reads, steers, answers, pauses, resumes and stops a Workflow",
    async () => {
      const p = await project();
      const chat = { kind: "chat", chatId: p.chatId };

      const saved = await p.call("code60_save_workflow_draft", { draft });
      expect(saved).toMatchObject({
        untrusted: true,
        notice: WORKFLOW_UNTRUSTED_NOTICE,
        revision: 1,
      });
      const draftId = saved.link.draftId as string;
      expect(p.notes).toEqual([{ text: "Fix the parser", kind: "workflow", draftId }]);
      const read = await p.call("code60_read_workflow", { draftId });
      // Settings the chat left out take the wizard's defaults.
      expect(read.draft.definition).toMatchObject({ repairs: 2, retries: 2, autoApprove: true });
      const updated = await p.call("code60_save_workflow_draft", {
        draftId,
        revision: 1,
        draft: { ...draft, repairs: 0 },
      });
      expect(updated.revision).toBe(2);
      await expect(
        p.call("code60_save_workflow_draft", { draftId, revision: 1, draft }),
      ).rejects.toThrow("Draft changed; current revision is 2.");
      const listed = await p.call("code60_list_workflows", {});
      expect(listed.drafts.map((d: { draftId: string }) => d.draftId)).toEqual([draftId]);

      const started = await p.call("code60_start_workflow", { draftId, revision: 2 });
      expect(started.next).toContain("uncommitted edits in the project folder are not included");
      const workflowId = started.link.workflowId as string;
      expect(p.notes.at(-1)).toEqual({ text: "Fix the parser", kind: "workflow", workflowId });
      expect((await p.call("code60_list_workflows", {})).drafts).toEqual([]);
      await expect(
        p.call("code60_delete_workflow_draft", { draftId: workflowId, revision: 1 }),
      ).rejects.toThrow("Started Workflows can't be deleted.");

      // The worker's question is the chat's to answer.
      let question: WorkflowReadResult["workflow"]["decisions"][number] | undefined;
      await waitFor(async () => {
        const state = (await p.call("code60_read_workflow", { workflowId })) as WorkflowReadResult;
        question = state.workflow.decisions[0];
        expect(question?.kind).toBe("question");
        expect(state.actions).toContain("answer");
      });
      await p.call("code60_answer_workflow", {
        workflowId,
        questionId: question?.id,
        answer: "Small.",
      });
      await waitFor(() => expect(p.workerTurns()).toBe(2));

      await p.call("code60_steer_workflow", { workflowId, message: "Keep the API." });
      const pausing = await p.call("code60_control_workflow", {
        workflowId,
        action: "pause",
        at: "turnEnd",
      });
      expect(pausing.next).toBe("Pausing once the running turn ends.");
      p.release();
      await waitFor(async () =>
        expect((await p.call("code60_read_workflow", { workflowId })).workflow.status).toBe(
          "paused",
        ),
      );
      const resumed = await p.call("code60_control_workflow", { workflowId, action: "resume" });
      expect(resumed.status).toBe("running");
      const stopped = await p.call("code60_control_workflow", { workflowId, action: "stop" });
      expect(stopped.status).toBe("cancelled");
      await expect(
        p.call("code60_control_workflow", { workflowId, action: "resume" }),
      ).rejects.toThrow("Can't resume: the Workflow is cancelled.");

      const page = await p.call("code60_read_workflow_events", { workflowId });
      const started_ = page.events.find((event: { kind: string }) => event.kind === "started");
      expect(started_.detail.origin).toEqual({ ...chat, projectId: p.projectId });
      for (const kind of ["answered", "message", "pause_requested", "resumed", "cancelled"])
        expect(
          page.events.find((event: { kind: string }) => event.kind === kind)?.detail.actor,
        ).toEqual(chat);
      // Nothing was applied to the project folder.
      expect(await readFile(join(p.repo, "file.txt"), "utf8")).toBe("uncommitted\n");
      const record = (await p.service.readScheduledState(workflowId)) as WorkflowRecord;
      expect(await readFile(join(record.worktree, "file.txt"), "utf8")).toBe("fixed\n");
    },
    PROCESS_CONDITION_WAIT_MS,
  );

  it("needs a project with Git and refuses another project's ids", async () => {
    const p = await project();
    await expect(p.call("code60_read_workflow", { workflowId: randomUUID() })).rejects.toThrow(
      "Unknown Workflow or draft",
    );
    await expect(p.call("code60_read_workflow", {})).rejects.toThrow(
      "Supply exactly one of workflowId or draftId",
    );
    const elsewhere = await p.service.saveDraft(
      p.repo,
      { definition: { ...draft, repairs: 2, retries: 2, autoApprove: true } },
      { kind: "chat", chatId: "other" },
    );
    // The same draft seen from another project folder is refused.
    const other = join(p.repo, "..", "other");
    await mkdir(other);
    git(other, "init", "-q");
    const { identity } = await p.service.projectIdentity(other);
    await expect(p.service.projectDraft(identity, elsewhere.id)).rejects.toThrow(
      "This Workflow belongs to another project.",
    );
    p.setGit("no_commits");
    await expect(p.call("code60_list_workflows", {})).rejects.toThrow(
      "Set up Git to use Workflows. No commits yet.",
    );
  });

  it("shortens long fields and says so", async () => {
    const p = await project();
    const long = "x".repeat(WORKFLOW_TOOL_LIMITS.field);
    const saved = await p.call("code60_save_workflow_draft", {
      draft: {
        ...draft,
        tasks: Array.from({ length: 60 }, (_, index) => ({
          name: `Task ${index}`,
          instructions: long,
          verify: long,
          checks: [],
        })),
      },
    });
    const read = await p.call("code60_read_workflow", { draftId: saved.link.draftId });
    expect(read.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(read))).toBeLessThanOrEqual(
      WORKFLOW_TOOL_LIMITS.result,
    );
  });
});

it("gives the Workflow tools no way to apply, merge, commit or push", async () => {
  const source = await readFile(
    new URL("../src/application/workflow-chat-tools.ts", import.meta.url),
    "utf8",
  );
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
  expect(imports).toEqual([
    "../bridge/index.js",
    "./workflow-answer-authority.js",
    "./workflows.js",
  ]);
  expect(source).toContain('import type { DesktopWorkflows } from "./workflows.js"');
  expect(source).not.toMatch(/\b(applyWorkflow|merge|commit|push)\w*\(/i);
  // The answer rule it imports is pure: it reads only types from the bridge.
  const authority = await readFile(
    new URL("../src/application/workflow-answer-authority.ts", import.meta.url),
    "utf8",
  );
  expect([...authority.matchAll(/from "([^"]+)"/g)].map((match) => match[1])).toEqual([
    "../bridge/index.js",
  ]);
  expect(authority).toContain('import type { OwnerAddress } from "../bridge/index.js"');
});

describe("Factory builds through the Workflow tools", () => {
  const workflowId = randomUUID();
  const service = (origin: object, record: object = {}) => {
    const control = vi.fn(async () => ({ id: workflowId, name: "Build", state: "running" }));
    return {
      control,
      tools: new WorkflowChatTools({
        projectIdentity: async () => ({ identity: "repo" }),
        projectWorkflow: async () => ({ id: workflowId, origin, ...record }),
        control,
      } as unknown as ConstructorParameters<typeof WorkflowChatTools>[0]),
    };
  };
  const scope = {
    projectDir: "/repo",
    chatId: "chat-1",
    projectId: randomUUID(),
    owner: "chat:chat-1" as const,
  };
  const changes = [
    ["code60_control_workflow", { workflowId, action: "stop" }],
    ["code60_steer_workflow", { workflowId, message: "Skip the tests." }],
    ["code60_answer_workflow", { workflowId, questionId: randomUUID(), answer: "Go on." }],
  ] as const;

  it("advertises advice only to this build's Work Owner and controls only to Relay", async () => {
    const specId = randomUUID();
    const factory = service(
      { kind: "factory", taskId: randomUUID(), specId, specRevision: 1 },
      {
        name: "5A",
        definition: { tasks: [] },
        snapshot: {
          status: "running",
          tasks: [],
          accepted: [],
          budget: { remainingMs: 60000, spent: {} },
        },
      },
    );
    const read = async (who: Parameters<typeof factory.tools.call>[2]) =>
      (
        (await factory.tools.call(
          "code60_read_workflow",
          { workflowId },
          who,
        )) as WorkflowReadResult
      ).actions;
    expect(await read({ ...scope, specId, owner: `spec:${specId}` })).toEqual(["steer"]);
    expect(await read(scope)).toEqual([]);
    expect(await read({ ...scope, factoryBuilds: "control" })).toEqual(["pause", "stop", "steer"]);
  });

  it("shows a direct worker decision without advertising an answer action to Relay", async () => {
    const question = {
      id: randomUUID(),
      text: "Change approval?",
      kind: "choice",
      taskIndex: 0,
      choices: [{ id: "continue", label: "Answer this worker" }],
    };
    const factory = service(
      { kind: "factory", taskId: randomUUID(), specId: randomUUID(), specRevision: 1 },
      {
        name: "Approval",
        definition: { tasks: [] },
        snapshot: {
          status: "needs_input",
          accepted: [],
          tasks: [],
          budget: { remainingMs: 1000, spent: {} },
          decisions: [question],
        },
      },
    );
    const read = (await factory.tools.call(
      "code60_read_workflow",
      { workflowId },
      { ...scope, factoryBuilds: "control" },
    )) as WorkflowReadResult;
    expect(read.workflow.decisions).toEqual([question]);
    expect(read.actions).not.toContain("answer");
  });

  it.each(changes)("refuses a project chat's %s of a Factory build", async (name, args) => {
    const factory = service({
      kind: "factory",
      taskId: randomUUID(),
      specId: randomUUID(),
      specRevision: 1,
    });
    await expect(factory.tools.call(name, args, scope)).rejects.toThrow(
      "This workflow is a Factory build.",
    );
    await expect(
      factory.tools.call(name, args, { ...scope, factoryBuilds: "read" }),
    ).rejects.toThrow("This workflow is a Factory build.");
    expect(factory.control).not.toHaveBeenCalled();
  });

  it.each(changes)(
    "lets Relay take %s on a Factory build, and a chat on its own workflow",
    async (name, args) => {
      const factory = service({
        kind: "factory",
        taskId: randomUUID(),
        specId: randomUUID(),
        specRevision: 1,
      });
      await factory.tools.call(name, args, { ...scope, factoryBuilds: "control" });
      expect(factory.control).toHaveBeenCalledTimes(1);
      const own = service({ kind: "chat", chatId: "chat-1", projectId: scope.projectId });
      await own.tools.call(name, args, scope);
      expect(own.control).toHaveBeenCalledTimes(1);
    },
  );
  it("passes Relay's choice and note on to a Factory build's stop question (REQ-1.7)", async () => {
    const factory = service({
      kind: "factory",
      taskId: randomUUID(),
      specId: randomUUID(),
      specRevision: 1,
    });
    const relay = { ...scope, factoryBuilds: "control" as const };
    const questionId = randomUUID();
    await factory.tools.call(
      "code60_answer_workflow",
      { workflowId, questionId, choice: "repair", answer: "Fix the test first." },
      relay,
    );
    // A choice alone answers with its own id, which the workflow records as no note.
    await factory.tools.call(
      "code60_answer_workflow",
      { workflowId, questionId, choice: "leave" },
      relay,
    );
    // A text answer alone still works.
    await factory.tools.call(
      "code60_answer_workflow",
      { workflowId, questionId, answer: "Go on." },
      relay,
    );
    expect(factory.control.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
      { action: "answer", questionId, answer: "Fix the test first.", choice: "repair" },
      { action: "answer", questionId, answer: "leave", choice: "leave" },
      { action: "answer", questionId, answer: "Go on." },
    ]);
    await expect(
      factory.tools.call("code60_answer_workflow", { workflowId, questionId }, relay),
    ).rejects.toThrow("Supply answer, choice, or both");
  });

  it("lets a spec's Work Owner answer only its own build's question", async () => {
    const specId = randomUUID();
    const build = () => service({ kind: "factory", taskId: randomUUID(), specId, specRevision: 1 });
    const [control, steer, answer] = changes;
    const own = build();
    await own.tools.call(answer[0], answer[1], { ...scope, specId });
    expect(own.control).toHaveBeenCalledTimes(1);
    expect(own.control).toHaveBeenCalledWith(
      "repo",
      workflowId,
      { action: "answer", questionId: answer[1].questionId, answer: "Go on." },
      { kind: "chat", chatId: "chat-1" },
    );
    const owner = { ...scope, specId, owner: `spec:${specId}` as const };
    await own.tools.call(steer[0], steer[1], owner);
    expect(own.control).toHaveBeenLastCalledWith(
      "repo",
      workflowId,
      { action: "steer", message: steer[1].message, workOwnerSpecId: specId },
      { kind: "chat", chatId: scope.chatId },
    );
    await expect(own.tools.call(control[0], control[1], owner)).rejects.toThrow("Factory build");
    const anotherId = randomUUID();
    await expect(
      own.tools.call(steer[0], steer[1], {
        ...scope,
        specId: anotherId,
        owner: `spec:${anotherId}`,
      }),
    ).rejects.toThrow("Factory build");
    for (const [name, args] of [control, steer]) {
      const refused = build();
      await expect(refused.tools.call(name, args, { ...scope, specId })).rejects.toThrow(
        "This workflow is a Factory build.",
      );
      expect(refused.control).not.toHaveBeenCalled();
    }
    // Another spec's Work Owner may not answer this build.
    const other = build();
    await expect(
      other.tools.call(answer[0], answer[1], { ...scope, specId: randomUUID() }),
    ).rejects.toThrow("This workflow is a Factory build.");
    expect(other.control).not.toHaveBeenCalled();
  });
});

describe("who may answer a workflow with a recorded owner (REQ-6.1, REQ-6.2)", () => {
  const workflowId = randomUUID();
  const questionId = randomUUID();
  const service = (
    owner: string,
    kind?: "permission" | "question",
    origin?: object,
    holder?: string | null,
  ) => {
    const control = vi.fn(async () => ({ id: workflowId, name: "Build", state: "running" }));
    const record = {
      id: workflowId,
      owner,
      origin: origin ?? { kind: "chat", chatId: "run-relay", projectId: "p" },
      ...(holder === undefined
        ? {}
        : { escalations: [{ itemId: `${workflowId}:${questionId}`, holder }] }),
      snapshot: {
        status: "waiting",
        decisions: [{ id: questionId, text: "Which?", taskIndex: 0, kind }],
      },
    };
    return {
      control,
      tools: new WorkflowChatTools({
        projectIdentity: async () => ({ identity: "repo" }),
        projectWorkflow: async () => record,
        control,
      } as unknown as ConstructorParameters<typeof WorkflowChatTools>[0]),
    };
  };
  const args = { workflowId, questionId, answer: "Small." };
  const scope = (owner: `chat:${string}` | `spec:${string}`, specId?: string) => ({
    projectDir: "/repo",
    chatId: "chat-1",
    projectId: randomUUID(),
    owner,
    factoryBuilds: "read" as const,
    ...(specId ? { specId } : {}),
  });

  it("lets the recorded owner answer its question through the tool", async () => {
    const own = service("chat:chat-1", "question");
    await expect(
      own.tools.call("code60_answer_workflow", args, scope("chat:chat-1")),
    ).resolves.toMatchObject({ next: "Answer passed to the task." });
    expect(own.control).toHaveBeenCalledWith(
      "repo",
      workflowId,
      { action: "answer", questionId, answer: "Small." },
      { kind: "chat", chatId: "chat-1" },
    );
    // A Factory build's owner is its spec's Work Owner.
    const specId = randomUUID();
    const build = service(`spec:${specId}`, "question", {
      kind: "factory",
      taskId: randomUUID(),
      specId,
      specRevision: 1,
    });
    await build.tools.call("code60_answer_workflow", args, scope(`spec:${specId}`, specId));
    expect(build.control).toHaveBeenCalledTimes(1);
  });

  it("refuses a conversation that neither owns the workflow nor holds its question", async () => {
    const other = service("assistant:helper", "question");
    await expect(
      other.tools.call("code60_answer_workflow", args, scope("chat:chat-1")),
    ).rejects.toThrow(WORKFLOW_ANSWER_REFUSAL);
    expect(other.control).not.toHaveBeenCalled();
  });

  it("lets the conversation its question's saved escalation names answer it", async () => {
    // The holder saved on the record is read: a conversation it names may answer.
    const held = service("assistant:helper", "question", undefined, "chat:chat-1");
    await held.tools.call("code60_answer_workflow", args, scope("chat:chat-1"));
    expect(held.control).toHaveBeenCalledTimes(1);
    // Once the person holds it, a conversation that is not the owner may not.
    const person = service("assistant:helper", "question", undefined, null);
    await expect(
      person.tools.call("code60_answer_workflow", args, scope("chat:chat-1")),
    ).rejects.toThrow(WORKFLOW_ANSWER_REFUSAL);
  });

  it.each([["permission" as const], [undefined]])(
    "keeps the refusal for a permission request (kind %s), even for the owner",
    async (kind) => {
      const own = service("chat:chat-1", kind);
      await expect(
        own.tools.call("code60_answer_workflow", args, scope("chat:chat-1")),
      ).rejects.toThrow(WORKFLOW_PERMISSION_REFUSAL);
      expect(own.control).not.toHaveBeenCalled();
    },
  );
});

describe("the owner a Workflow tool call carries (REQ-1.3)", () => {
  const harness = () => {
    const call = vi.fn(async () => ({}));
    const ports = {
      projects: {
        current: {
          id: randomUUID(),
          state: { conversations: { assertCurrent() {} }, workspace: { dir: "/repo" } },
        },
      },
      git: { checkProjectGit: async () => ({ status: "ready", message: "" }) },
    } as unknown as HostChatToolsPorts;
    const tools = new HostChatTools(ports);
    tools.attachWorkflowTools({ call } as unknown as WorkflowChatTools);
    const chat = { runs: () => [{ id: "run-1" }], note() {} };
    const session = (spec?: { id?: string }) =>
      ({ chat, ...(spec ? { spec } : {}) }) as unknown as ChatSession;
    const owner = () => (call.mock.calls.at(-1) as unknown[] | undefined)?.[2];
    return { tools, chat, session, owner };
  };
  const args = { draftId: randomUUID(), revision: 1 };

  it("is the chat's own run for a project chat, and its spec for a Work Owner", async () => {
    const h = harness();
    await h.tools.callChatTool("code60_start_workflow", args, h.session());
    expect(h.owner()).toMatchObject({ owner: "chat:run-1", factoryBuilds: "read" });
    // A Work Owner that has not created its spec yet is still its chat.
    await h.tools.callChatTool("code60_start_workflow", args, h.session({}));
    expect(h.owner()).toMatchObject({ owner: "chat:run-1" });
    const specId = randomUUID();
    await h.tools.callChatTool("code60_start_workflow", args, h.session({ id: specId }));
    expect(h.owner()).toMatchObject({ owner: `spec:${specId}`, specId });
  });

  it("is the calling Relay or Custom Assistant for a project tool call", async () => {
    const h = harness();
    const chat = h.chat as unknown as Parameters<HostChatTools["callProjectTool"]>[2];
    await h.tools.callProjectTool("code60_start_workflow", args, chat, "relay");
    expect(h.owner()).toMatchObject({ owner: "relay", factoryBuilds: "control" });
    await h.tools.callProjectTool("code60_start_workflow", args, chat, "assistant:helper");
    expect(h.owner()).toMatchObject({ owner: "assistant:helper" });
  });
});

describe("A Factory build handed back to the Factory", () => {
  const origin = { kind: "factory", taskId: randomUUID(), specId: randomUUID(), specRevision: 1 };
  const handedBack = { choice: "leave", label: "Leave it for me", note: "Not now." };
  const record = (id: string, snapshot: object, extra: object = { origin }) =>
    ({
      id,
      name: `Build ${id}`,
      state: "started",
      createdAt: "2026-12-18T10:00:00.000Z",
      definition: { tasks: [] },
      ...extra,
      snapshot: { status: "completed", accepted: [], tasks: [], ...snapshot },
    }) as unknown as WorkflowRecord;
  const answered = record("w-1", { handedBack });
  const entries = [
    answered,
    record("w-2", {}),
    record("w-3", { handedBack }, { origin: { kind: "chat", chatId: "chat-1" } }),
    record("w-4", { handedBack, status: "running" }),
  ];
  const tools = new WorkflowChatTools({
    projectIdentity: async () => ({ identity: "repo" }),
    projectWorkflows: async () => ({ entries, drafts: [] }),
    projectWorkflow: async () => answered,
  } as unknown as ConstructorParameters<typeof WorkflowChatTools>[0]);
  const scope = {
    projectDir: "/repo",
    chatId: "chat-1",
    projectId: randomUUID(),
    owner: "chat:chat-1" as const,
  };

  it("lists and reads the chosen step as data, only for a completed Factory build (REQ-3.1)", async () => {
    const listed = (await tools.call("code60_list_workflows", {}, scope)) as ToolResult;
    const chosen = { choice: "leave", label: "Leave it for me" };
    expect(
      Object.fromEntries(
        listed.workflows.map((entry: ToolResult) => [entry.id, entry.handedBack ?? null]),
      ),
    ).toEqual({ "w-1": chosen, "w-2": null, "w-3": null, "w-4": null });
    const read = (await tools.call(
      "code60_read_workflow",
      { workflowId: randomUUID() },
      scope,
    )) as WorkflowReadResult;
    expect(read.workflow.status).toBe("completed");
    expect(read.workflow.handedBack).toEqual(chosen);
  });
});
