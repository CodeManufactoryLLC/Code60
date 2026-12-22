import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import sharp from "sharp";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import type { OrchestrationChatAction } from "../src/bridge/index.js";
import { defaultDeps, loadConfig } from "../src/core/index.js";
import { code60Paths } from "../src/platform/index.js";
import { verifiedAgents } from "./fixtures/verified-agents.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";
import { createHermeticEnvironment } from "./support/hermetic-env.js";
import { projectChat, relayChat } from "./support/host-view.js";

async function setup(kind: "relay" | "project") {
  const { home, env, cleanup } = await createHermeticEnvironment({ tools: ["node", "git"] });
  const deps = defaultDeps();
  const preferences = filePreferences(join(home, "desktop.json"));
  const host = new ApplicationHost(
    deps,
    env,
    { confirm: async () => true },
    {
      preferences,
      openDatabase: openProjectDatabase,
      detectAgent: async () => {},
    },
  );
  onTestFinished(async () => {
    await host.shutdown(true);
    await cleanup();
  });
  const path = code60Paths(env).configFile;
  await mkdir(dirname(path), { recursive: true });
  const disableImages = join(home, "text-only");
  const command = [
    process.execPath,
    resolve("test/fixtures/fake-agent.mjs"),
    "--images",
    "--disable-images-if",
    disableImages,
  ];
  await writeFile(path, JSON.stringify({ agents: { claude: { command } } }));
  const config = await loadConfig(deps.fs, env);
  await preferences.setAgentSetup?.(verifiedAgents(config, "claude"));
  await host.restore();
  await host.connect(join(home, "projects.sqlite"), true);
  const project = join(home, "project");
  await mkdir(project);
  const projectId = await host.open(project);
  const act = (action: OrchestrationChatAction) => host.chats.orchestrationChatAction(action);
  await act({ type: "new", projectId });
  const data = await sharp({
    create: { width: 32, height: 16, channels: 3, background: "blue" },
  })
    .jpeg({ progressive: true })
    .toBuffer();
  const image = {
    name: "photo.jpg",
    mimeType: "image/jpeg" as const,
    data: data.toString("base64"),
  };
  const chat = () =>
    kind === "relay" ? relayChat(host.snapshot()) : projectChat(host.snapshot(), projectId);
  const replies = () =>
    chat()?.events.flatMap(({ event }) => (event.type === "message" ? [event.text] : [])) ?? [];
  const receipts = () =>
    replies().filter((text) =>
      text.includes(`Received 1 image(s): image/jpeg ${data.length} bytes.`),
    );
  const idle = () =>
    vi.waitFor(() => expect(chat()?.run?.status).toBe("idle"), {
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
  await idle();
  const id = chat()?.run?.id;
  if (!id) throw new Error("Missing chat run");
  const send = { type: "send" as const, id, text: "", images: [image] };
  const prompts = () => chat()?.events.filter(({ event }) => event.type === "prompt") ?? [];
  const running = () =>
    vi.waitFor(() => expect(chat()?.run?.status).toBe("running"), {
      timeout: PROCESS_CONDITION_WAIT_MS,
    });
  return {
    host,
    home,
    projectId,
    chat,
    act,
    id,
    send,
    image,
    disableImages,
    idle,
    running,
    prompts,
    replies,
    receipts,
  };
}

it(
  "leaves a Work Owner question open on refusal and answers it on an accepted image",
  async () => {
    const { host, home, act, projectId, send } = await setup("project");
    const databaseEpoch = host.snapshot().databaseEpoch;
    if (databaseEpoch === undefined) throw new Error("Missing database epoch");
    const workstream = { id: randomUUID() };
    await host.plugins.invoke("workstreams", "create", {
      projectId,
      databaseEpoch,
      ...workstream,
      title: "Layout",
    });
    const opened = await act({ type: "new", projectId, workstream });
    if (opened?.type !== "chat-opened") throw new Error("Missing Work Owner");
    const id = opened.id;
    const idle = () =>
      vi.waitFor(
        () => expect(projectChat(host.snapshot(), projectId, id)?.run?.status).toBe("idle"),
        { timeout: PROCESS_CONDITION_WAIT_MS },
      );
    await idle();
    await host.plugins.workstreams.tool(
      "code60_ask_person",
      { question: "Which layout?" },
      {
        project: join(home, "project"),
        epoch: databaseEpoch,
        workstreamId: workstream.id,
      },
    );
    const questions = async () =>
      (await host.plugins.invoke("workstreams", "listAll", { databaseEpoch }))[0]?.questions;
    await expect(act({ ...send, id, text: "refuse this image" })).rejects.toThrow(
      "Could not send images",
    );
    await idle();
    expect(await questions()).toHaveLength(1);
    await act({ ...send, id });
    await idle();
    expect(await questions()).toEqual([]);
  },
  PROCESS_CONDITION_WAIT_MS,
);

describe.each(["relay", "project"] as const)("%s image delivery", (kind) => {
  it(
    "discards provisional text on refusal but records a turn that used a tool",
    async () => {
      const { chat, act, send, idle, prompts, replies } = await setup(kind);
      await expect(act({ ...send, text: "refuse this image" })).rejects.toThrow(
        "Could not send images",
      );
      await idle();
      expect(chat()?.checkpoint).toBeFalsy();
      expect(prompts()).toHaveLength(0);
      expect(replies()).not.toContain("I cannot read this image.");
      expect(chat()?.events.filter(({ event }) => event.type === "thought")).toEqual([]);
      await act({ ...send, text: "image tool update" });
      await idle();
      expect(prompts()).toHaveLength(1);
      expect(chat()?.checkpoint).toBeTruthy();
    },
    PROCESS_CONDITION_WAIT_MS,
  );

  it(
    "allows unrelated actions, Stop and Send now while a provider is silent",
    async () => {
      const { host, projectId, chat, act, id, send, image, idle, running, prompts } =
        await setup(kind);
      const silent = () =>
        act({ ...send, text: "silent image" }).then(
          () => "sent",
          () => "not sent",
        );
      const stopped = silent();
      await running();
      expect(chat()?.checkpoint).toBeFalsy();
      const projectRun = projectChat(host.snapshot(), projectId)?.run?.id;
      if (!projectRun) throw new Error("Missing project conversation");
      const title = `Renamed during ${chat()?.kind} delivery`;
      await act({ type: "rename", id: projectRun, title });
      expect(projectChat(host.snapshot(), projectId)?.title).toBe(title);
      expect(chat()?.run?.status).toBe("running");
      await act({ ...send, text: "held screenshot" });
      await act({ type: "cancel", id });
      expect(await stopped).toBe("not sent");
      await idle();
      expect(prompts()).toHaveLength(0);
      await expect(act({ ...send, text: "refuse this image" })).rejects.toThrow(
        "Could not send images",
      );
      await idle();
      expect(chat()?.queued).toMatchObject([{ text: "held screenshot", state: "held" }]);
      await act({ type: "clear-queue", id });
      const interrupted = silent();
      await running();
      await act({ ...send, text: "refuse this image" });
      const refusedId = chat()?.queued?.[0]?.id;
      if (!refusedId) throw new Error("Missing queued refusal");
      await expect(act({ type: "send-queued-now", id, itemId: refusedId })).rejects.toThrow(
        "Could not send images",
      );
      expect(await interrupted).toBe("not sent");
      await idle();
      expect(chat()?.queued).toMatchObject([{ id: refusedId, state: "failed" }]);
      expect(prompts()).toHaveLength(0);
      await act({ type: "send", id, text: "Follow up without retrying" });
      await idle();
      expect(chat()?.queued).toMatchObject([{ id: refusedId, state: "failed" }]);
      await vi.waitFor(() => expect(prompts()).toHaveLength(1), {
        timeout: PROCESS_CONDITION_WAIT_MS,
      });
      expect(await act({ type: "edit-queued", id, itemId: refusedId })).toMatchObject({
        item: { images: [image], text: "refuse this image" },
      });
    },
    PROCESS_CONDITION_WAIT_MS,
  );

  it(
    "holds a refused automatic queue delivery for explicit editing",
    async () => {
      const { host, home, chat, act, id, send, image, running, prompts, receipts } =
        await setup(kind);
      const gate = join(home, "ready");
      const first = act({ ...send, text: `hold image until ${gate}` });
      await running();
      await act({ ...send, text: "refuse this image" });
      const itemId = chat()?.queued?.[0]?.id;
      if (!itemId) throw new Error("Missing queued image");
      await writeFile(gate, "");
      await first;
      await vi.waitFor(
        () => expect(chat()?.queued).toMatchObject([{ id: itemId, state: "failed" }]),
        { timeout: PROCESS_CONDITION_WAIT_MS },
      );
      expect(chat()?.queueHeld).toBe(true);
      expect(prompts()).toHaveLength(1);
      expect(receipts()).toHaveLength(1);
      expect(JSON.stringify(host.snapshot())).not.toContain(image.data);
      expect(await act({ type: "edit-queued", id, itemId })).toMatchObject({
        item: { images: [image] },
      });
      expect(chat()?.queued).toBeUndefined();
    },
    PROCESS_CONDITION_WAIT_MS,
  );

  it(
    "keeps the conversation visible after failed Undo resends and accepts a fresh retry",
    async () => {
      const { host, chat, act, id, send, image, disableImages, idle, replies, receipts } =
        await setup(kind);
      await act({
        type: "send",
        id,
        text: JSON.stringify([{ message: "Waiting" }, { hang: "cancellable" }]),
      });
      await vi.waitFor(() => expect(replies()).toContain("Waiting"), {
        timeout: PROCESS_CONDITION_WAIT_MS,
      });
      await act(send);
      const itemId = chat()?.queued?.[0]?.id;
      if (!itemId) throw new Error("Missing queued image");
      expect(JSON.stringify(host.snapshot())).not.toContain(image.data);
      await act({ type: "send-queued-now", id, itemId });
      await idle();
      expect(chat()?.queued).toBeUndefined();
      const checkpointId = chat()?.checkpoint?.id;
      if (!checkpointId) throw new Error("Missing image checkpoint");
      expect(receipts()).toHaveLength(1);
      await writeFile(disableImages, "");
      expect(
        await act({ type: "undo-request", id, checkpointId, replacesDraft: false }),
      ).toMatchObject({ type: "rewound", text: "", images: [image] });
      await vi.waitFor(
        () => expect(chat()?.restored || chat()?.run?.status === "idle").toBe(true),
        { timeout: PROCESS_CONDITION_WAIT_MS },
      );
      expect(receipts()).toHaveLength(0);
      const nextId = chat()?.run?.id;
      if (!nextId) throw new Error("Missing restored run");
      await expect(act({ ...send, id: nextId })).rejects.toThrow("Could not send images");
      expect(chat()?.run?.id).toBe(nextId);
      expect(receipts()).toHaveLength(0);
      await unlink(disableImages);
      if (kind === "relay") {
        await act({ type: "restart", id: nextId });
        await idle();
      }
      const retryId = chat()?.run?.id;
      if (!retryId) throw new Error("The conversation disappeared");
      await expect(act({ ...send, id: retryId, text: "refuse this image" })).rejects.toThrow(
        "Could not send images",
      );
      expect(chat()?.run?.id).toBe(retryId);
      expect(receipts()).toHaveLength(0);
      await vi.waitFor(
        () => expect(chat()?.restored || chat()?.run?.status === "idle").toBe(true),
        { timeout: PROCESS_CONDITION_WAIT_MS },
      );
      await act({ ...send, id: retryId });
      // The image receipt covers the prompt and its buffered response, even after a fresh handoff.
      expect(receipts()).toHaveLength(1);
      await idle();
      expect(JSON.stringify(host.snapshot())).not.toContain(image.data);
    },
    PROCESS_CONDITION_WAIT_MS,
  );
});
