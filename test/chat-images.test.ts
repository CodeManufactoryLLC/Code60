import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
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

it(
  "keeps queued images private across Relay and project chat, restores Undo and accepts a fresh resend",
  async () => {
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
    try {
      const path = code60Paths(env).configFile;
      await mkdir(dirname(path), { recursive: true });
      const command = [process.execPath, resolve("test/fixtures/fake-agent.mjs"), "--images"];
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
      for (const chat of [
        () => relayChat(host.snapshot()),
        () => projectChat(host.snapshot(), projectId),
      ]) {
        const replies = () =>
          chat()?.events.flatMap(({ event }) => (event.type === "message" ? [event.text] : [])) ??
          [];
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
        await expect(act({ ...send, text: "refuse this image" })).rejects.toThrow(
          "Could not send images",
        );
        await idle();
        expect(chat()?.checkpoint).toBeFalsy();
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
        await act({ ...send, id: nextId });
        await idle();
        expect(receipts()).toHaveLength(1);
        expect(JSON.stringify(host.snapshot())).not.toContain(image.data);
      }
    } finally {
      await host.shutdown(true);
      await cleanup();
    }
  },
  PROCESS_CONDITION_WAIT_MS,
);
