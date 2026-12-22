import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import type { AgentSession, AgentUpdate, PermissionHandler, StopReason } from "../agents/index.js";
import { createFakeHost, DEV_TELEMETRY_FILE, startDevTelemetry } from "../platform/index.js";
import { DEFAULT_CONFIG, defaultDeps, prepareOrchestrationChat, type RunEvent } from "./index.js";
import { createProcesses } from "./processes.js";

async function imageRun() {
  const dir = await mkdtemp(join(tmpdir(), "code60-run-images-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  // Exercise Run independently of the ACP client's optional acknowledgement callback.
  let update!: (value: AgentUpdate) => void;
  let permission!: PermissionHandler;
  let endTurn: ((reason: StopReason) => void) | undefined;
  const finish = (reason: StopReason) => {
    endTurn?.(reason);
    endTurn = undefined;
  };
  const provider: AgentSession = {
    pid: 12,
    sessionId: "test",
    imageSupported: true,
    exited: new Promise(() => {}),
    prompt: () =>
      new Promise((resolve) => {
        endTurn = resolve;
      }),
    async cancel() {
      finish("cancelled");
    },
    async stop() {
      finish("cancelled");
    },
    stderrTail: () => "",
    onUpdate(listener) {
      update = listener;
      return () => {};
    },
    onPermission(handler) {
      permission = handler;
    },
  };
  const orch = await prepareOrchestrationChat(
    {
      ...defaultDeps(),
      agents: { start: async () => provider },
      processes: createProcesses(createFakeHost()),
      newRunId: () => "run",
    },
    dir,
    "claude",
    DEFAULT_CONFIG,
    { orchestrationAutoApproval: () => false },
  );
  onTestFinished(() => orch.shutdown(true));
  const events: RunEvent[] = [];
  orch.onEvent((event) => events.push(event));
  const idle = () =>
    vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "status", status: "idle" }));
  orch.start();
  await idle();
  const data = Buffer.from("image bytes").toString("base64");
  const send = () =>
    orch.reply("run", "Inspect", undefined, undefined, [{ mimeType: "image/png", data }]);
  const prompts = () => events.filter((event) => event.type === "prompt");
  const started = () => vi.waitFor(() => expect(endTurn).toBeDefined());
  return { update, permission, finish, started, orch, send, idle, prompts, events, data, dir };
}

const tool = { toolCallId: "t", title: "Edit", kind: "edit" as const };
const gateway = { name: "edit", input: { sha256: "0".repeat(64), chars: 0 }, durationMs: 1 };

it("keeps a refused image unsent after denial, then accepts a successful retry", async () => {
  const { update, permission, finish, started, orch, send, idle, prompts, events } =
    await imageRun();
  const receipt = send();
  await started();
  update({ type: "toolCall", ...tool, status: "completed", statusInherited: true });
  update({ type: "toolCall", ...tool, status: "pending" });
  const answer = permission(tool, new AbortController().signal);
  const ask = orch.runs()[0]?.pending[0];
  if (!ask) throw new Error("Missing permission request");
  expect(orch.answerPermission(ask.id, "deny")).toBe(true);
  expect(await answer).toBe("deny");
  update({ type: "toolCall", ...tool, status: "failed" });
  update({ type: "message", text: "Refusing" });
  finish("refusal");
  expect(await receipt).toBe(false);
  await idle();
  expect(prompts()).toEqual([]);
  expect(events.some((event) => event.type === "message")).toBe(false);
  expect(events).toContainEqual(
    expect.objectContaining({ type: "permission", decision: "denied" }),
  );
  const retry = send();
  await started();
  finish("end_turn");
  expect(await retry).toBe(true);
  await idle();
  expect(prompts()).toHaveLength(1);
});

it("does not accept a rejected gateway call as image delivery", async () => {
  const { finish, started, orch, send, prompts, idle, events, data, dir } = await imageRun();
  const directory = join(dir, "telemetry");
  const handle = startDevTelemetry({ env: { CODE60_DEV_TELEMETRY: "1" }, directory, proc: "test" });
  onTestFinished(() => handle.stop());
  const receipt = send();
  await started();
  orch.toolCalled("run", { ...gateway, outcome: "error", error: `Denied ${data}` });
  finish("refusal");
  expect(await receipt).toBe(false);
  await idle();
  expect(prompts()).toEqual([]);
  expect(events).toContainEqual(
    expect.objectContaining({ type: "code60Tool", error: "Denied [image omitted]" }),
  );
  await handle.telemetry.flush();
  const files = (await readdir(directory)).filter((name) => DEV_TELEMETRY_FILE.test(name));
  const logs = (
    await Promise.all(files.map((name) => readFile(join(directory, name), "utf8")))
  ).join("");
  expect(logs).toContain("code60Tool");
  expect(logs).not.toContain(data);
});

it.each(["in_progress", "completed", "gateway"])(
  "preserves image delivery after %s work and cancellation",
  async (status) => {
    const { update, started, orch, send, prompts, idle, events } = await imageRun();
    const receipt = send();
    await started();
    update({ type: "message", text: "Starting" });
    if (status === "gateway") orch.toolCalled("run", { ...gateway, outcome: "ok" });
    else update({ type: "toolCall", ...tool, status });
    expect(await receipt).toBe(true);
    expect(orch.cancelTurn("run")).toBe(true);
    await idle();
    expect(prompts()).toHaveLength(1);
    expect(
      events
        .filter(
          (event) =>
            event.type === "message" || event.type === "prompt" || event.type === "turnEnd",
        )
        .map((event) => event.type),
    ).toEqual(["prompt", "message", "turnEnd"]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "turnEnd", stopReason: "cancelled" }),
    );
  },
);
