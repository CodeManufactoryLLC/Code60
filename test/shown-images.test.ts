import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { imageContents } from "../src/agents/acp-client.js";
import { ImageRedactor } from "../src/agents/image-redaction.js";
import { showImageResources } from "../src/application/show-image-tool.js";
import { SHOWN_IMAGE_LIMITS } from "../src/contracts/index.js";
import { DEFAULT_PERMISSIONS } from "../src/core/config.js";
import { type RunEvent, type SessionResourceFactory, shownImageStore } from "../src/core/index.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import { chatTranscriptMarkdown } from "../src/renderer/chat-export.js";
import { chatHistory } from "../src/renderer/chat-timeline.js";
import { transcript } from "../src/renderer/transcript.js";
import {
  FakeAgents,
  FakeClock,
  FakeGit,
  FakeProcesses,
  type FakeSession,
  MemoryStore,
} from "./fakes.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";

type Call = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

async function setup() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "code60-shown-run-")));
  onTestFinished(() => rm(base, { recursive: true, force: true }));
  const work = join(base, "work");
  await mkdir(work);
  const images = shownImageStore(join(base, "chat-images"));
  const agents = new FakeAgents(() => "hang");
  const store = new MemoryStore();
  let call: Call | undefined;
  const sessionResources: SessionResourceFactory | undefined = showImageResources(async (input) => {
    call = input.call;
    return {
      descriptor: { type: "http", name: input.id, url: "http://127.0.0.1/mcp", headers: [] },
      revoke: async () => {},
    };
  });
  const orch = await createOrchestrator(
    {
      agents,
      git: new FakeGit(),
      store,
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: 42,
      newRunId: () => "r1",
      images,
    },
    {
      mode: "interactive",
      prompt: "take a screenshot",
      agents: [{ name: "fixture", config: { command: ["fixture"] } }],
      base: "",
      repoDir: work,
      worktreeRoot: work,
      directory: work,
      turnTimeoutMs: 120_000,
      maxParallel: 1,
      policy: DEFAULT_PERMISSIONS,
      ...(sessionResources ? { sessionResources } : {}),
    },
  );
  onTestFinished(() => orch.shutdown(true));
  orch.start();
  const session = () =>
    vi.waitFor(
      () => {
        const found = agents.sessions[0];
        if (!found?.turnActive) throw new Error("No turn yet");
        return found as FakeSession;
      },
      { timeout: UNIT_CONDITION_WAIT_MS },
    );
  const shown = () =>
    store.events.filter(
      (event): event is Extract<RunEvent, { type: "image" }> => event.type === "image",
    );
  /** Calls the tool now, whether or not a turn runs. */
  const invoke = async (args: Record<string, unknown>) => {
    if (!call) throw new Error("The image tool was not offered");
    return (await call("code60_show_image", args, new AbortController().signal)) as {
      content: { text: string }[];
      isError: boolean;
    };
  };
  /** Calls the tool during a turn. */
  const tool = async (args: Record<string, unknown>) => {
    await session();
    return invoke(args);
  };
  return { orch, store, images, work, session, shown, tool, invoke };
}

const png = (width: number, height: number, background = "teal") =>
  sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toBuffer();

describe("ACP image content", () => {
  it("reads images from message chunks and tool results, once per tool call", () => {
    const seen = new Set<string>();
    expect(
      imageContents({
        sessionUpdate: "agent_message_chunk",
        content: { type: "image", mimeType: "image/png", data: "AAAA" },
      }),
    ).toEqual([{ type: "imageContent", mimeType: "image/png", data: "AAAA" }]);
    const update = {
      sessionUpdate: "tool_call_update" as const,
      toolCallId: "t1",
      content: [
        { type: "content" as const, content: { type: "text" as const, text: "done" } },
        {
          type: "content" as const,
          content: { type: "image" as const, mimeType: "image/jpeg", data: "BBBB" },
        },
      ],
    };
    expect(imageContents(update, seen)).toHaveLength(1);
    // A later update of the same call resends its content; the image is not shown twice.
    expect(imageContents({ ...update, status: "completed" }, seen)).toHaveLength(0);
    expect(imageContents({ ...update, toolCallId: "t2" }, seen)).toHaveLength(1);
    expect(
      imageContents({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "hello" },
      }),
    ).toEqual([]);
  });

  it("never shows an image the redactor replaced, and keeps the agent's own images whole", async () => {
    const sent = (await png(30, 20, "purple")).toString("base64");
    const own = (await png(31, 20, "olive")).toString("base64");
    const redactor = new ImageRedactor([{ mimeType: "image/png", data: sent }]);
    expect(redactor.sent(sent)).toBe(true);
    // Unrelated images share fragments, so the agent's own is checked whole, never scrubbed.
    expect(redactor.sent(own)).toBe(false);
    const block = (data: string) => ({
      sessionUpdate: "agent_message_chunk" as const,
      content: { type: "image" as const, mimeType: "image/png", data },
    });
    // A marker left by redaction is not base64, so nothing is shown for it.
    expect(imageContents(redactor.update(block(sent)))).toEqual([]);
    expect(imageContents(block("[image omitted]"))).toEqual([]);
  });

  it("shows an image block in the agent's turn and keeps only its hash in the record", async () => {
    const { store, images, session, shown } = await setup();
    const data = (await png(64, 32)).toString("base64");
    const turn = await session();
    turn.update({ type: "message", text: "Here is the page:" });
    turn.update({ type: "imageContent", mimeType: "image/png", data });
    turn.update({ type: "message", text: " done." });
    turn.endTurn("end_turn");
    await vi.waitFor(() => expect(store.events.some((e) => e.type === "turnEnd")).toBe(true), {
      timeout: UNIT_CONDITION_WAIT_MS,
    });
    const [event] = shown();
    expect(event).toMatchObject({ source: "agent", mimeType: "image/png", width: 64, height: 32 });
    // The image is recorded before its turn ends, so it reads as part of that turn.
    const types = store.events.map((e) => e.type);
    expect(types.indexOf("image")).toBeLessThan(types.indexOf("turnEnd"));
    // The bytes are saved privately and never in an event.
    expect(JSON.stringify(store.events)).not.toContain(data.slice(0, 40));
    expect(await images.read(event?.sha256 ?? "")).toEqual({ mimeType: "image/png", data });
    // The chat shows the image after the reply, and an export keeps only the text.
    const blocks = transcript(store.events);
    expect(blocks.find((block) => block.type === "image")?.image?.sha256).toBe(event?.sha256);
    expect(
      chatHistory({ events: store.events, status: "idle" }).items.map((i) => i.kind),
    ).toContain("image");
    const markdown = chatTranscriptMarkdown("Shot", blocks, new Date("2026-12-24T00:00:00Z"));
    expect(markdown).not.toContain(event?.sha256);
    expect(markdown).not.toContain(data.slice(0, 40));
  });

  it("leaves a note for an image block it cannot show", async () => {
    const { store, session, shown } = await setup();
    const turn = await session();
    turn.update({
      type: "imageContent",
      mimeType: "image/png",
      data: Buffer.from("<svg/>").toString("base64"),
    });
    turn.endTurn("end_turn");
    await vi.waitFor(
      () =>
        expect(store.events.find((e) => e.type === "note")).toMatchObject({
          text: "Could not show an image from the agent. Use a PNG, JPEG, GIF or WebP file.",
        }),
      { timeout: UNIT_CONDITION_WAIT_MS },
    );
    expect(shown()).toEqual([]);
  });
});

describe("code60_show_image", () => {
  it("shows a file from the working folder with its caption and tells the agent only that", async () => {
    const { work, tool, shown, images } = await setup();
    const data = await png(20, 10, "orange");
    await writeFile(join(work, "shot.png"), data);
    const result = await tool({ path: "shot.png", caption: "Login <b>page</b>" });
    expect(result).toEqual({
      content: [{ type: "text", text: "Shown in the chat." }],
      isError: false,
    });
    const [event] = shown();
    expect(event).toMatchObject({ source: "tool", caption: "Login <b>page</b>", width: 20 });
    expect((await images.read(event?.sha256 ?? ""))?.data).toBe(data.toString("base64"));
  });

  it("refuses a file whose signature is not an image, whatever its name", async () => {
    const { work, tool, shown } = await setup();
    await writeFile(join(work, "fake.png"), "GIF? no, plain text");
    expect(await tool({ path: "fake.png" })).toEqual({
      content: [
        { type: "text", text: "Could not show the image. Use a PNG, JPEG, GIF or WebP file." },
      ],
      isError: true,
    });
    expect(shown()).toEqual([]);
  });

  it("shows at most the per-turn limit, then starts again next turn", async () => {
    const { orch, work, tool, invoke, shown, session } = await setup();
    for (let i = 0; i < SHOWN_IMAGE_LIMITS.perTurn + 1; i++)
      await writeFile(join(work, `shot-${i}.png`), await png(4 + i, 4));
    const results = [];
    for (let i = 0; i < SHOWN_IMAGE_LIMITS.perTurn + 1; i++)
      results.push(await tool({ path: `shot-${i}.png` }));
    expect(results.filter((result) => !result.isError)).toHaveLength(SHOWN_IMAGE_LIMITS.perTurn);
    expect(results.at(-1)?.content[0]?.text).toBe(
      `Could not show the image. A turn can show at most ${SHOWN_IMAGE_LIMITS.perTurn} images.`,
    );
    expect(shown()).toHaveLength(SHOWN_IMAGE_LIMITS.perTurn);
    (await session()).endTurn("end_turn");
    await vi.waitFor(() => expect(orch.runs()[0]?.status).toBe("idle"), {
      timeout: UNIT_CONDITION_WAIT_MS,
    });
    // Between turns nothing can be shown.
    expect((await invoke({ path: "shot-0.png" })).content[0]?.text).toBe(
      "Could not show the image. Images can be shown only during your turn.",
    );
    await orch.reply("r1", "another");
    expect((await tool({ path: "shot-0.png" })).isError).toBe(false);
    expect(shown()).toHaveLength(SHOWN_IMAGE_LIMITS.perTurn + 1);
  });
});
