import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PromptResponse } from "@agentclientprotocol/sdk";
import {
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UNIT_CONDITION_WAIT_MS } from "../support/budgets.js";
import { createHarness, type Harness } from "./harness.js";

const image = {
  type: "image" as const,
  mimeType: "image/png" as const,
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};
const url = `data:${image.mimeType};base64,${image.data}`;
const text = (value: string) => ({ type: "text" as const, text: value });

let h: Harness;
let file: string;

beforeEach(async () => {
  h = await createHarness({ diskSessions: true });
  ({ sessionFile: file } = await h.ext("state"));
});

afterEach(async () => {
  await h?.cleanup();
});

function sendImage(caption: string) {
  return h.agent.request<PromptResponse>("session/prompt", {
    sessionId: h.sessionId,
    prompt: [text(caption), image],
  });
}

/** The replies pi saved. The person's own message keeps the image they sent. */
function savedReplies(): string {
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.type === "message" && entry.message.role === "assistant")
    .map((entry) => JSON.stringify(entry.message))
    .join("\n");
}

/** Assistant messages in a model request. */
function replies(messages: readonly { role: string }[]): string {
  return JSON.stringify(messages.filter((message) => message.role === "assistant"));
}

async function resume() {
  const { sessionId, dir: cwd } = h;
  await h.agent.request("session/close", { sessionId });
  h.updates.length = 0;
  await h.agent.request("session/resume", { sessionId, cwd, mcpServers: [] });
  await vi.waitFor(() => expect(h.ofType("available_commands_update")).toHaveLength(1), {
    timeout: UNIT_CONDITION_WAIT_MS,
  });
}

it("keeps echoed image bytes and data URLs out of saved replies and later requests", async () => {
  let next = "";
  h.faux.setResponses([
    fauxAssistantMessage([
      fauxThinking(`Checking ${image.data}`),
      fauxText(`Before ${url} between ${image.data.slice(0, 35)}`),
      fauxText(`${image.data.slice(35)} after`),
    ]),
    (context) => {
      next = replies(context.messages);
      return fauxAssistantMessage("follow-up answer");
    },
  ]);
  expect((await sendImage("describe")).stopReason).toBe("end_turn");
  const saved = savedReplies();
  await resume();
  await h.prompt("continue");
  for (const output of [saved, next]) {
    expect(output).not.toContain(image.data.slice(0, 35));
    expect(output).not.toContain(image.data.slice(35));
    expect(output).not.toContain("data:image/png;base64,");
    expect(output).toContain("Before [image omitted] between [image omitted] after");
    expect(output).toContain("Checking [image omitted]");
  }
  expect(savedReplies()).toContain("follow-up answer");
});

it("omits a data URL a refusal cut off mid-echo", async () => {
  const prefix = image.data.slice(0, 46);
  h.faux.setResponses([
    fauxAssistantMessage(`Useful detail data:image/png;base64,${prefix}`, {
      stopReason: "error",
      errorMessage: `Unsupported ${url}`,
    }),
  ]);
  await expect(sendImage("inspect")).rejects.toThrow("Could not send images");
  const saved = savedReplies();
  expect(saved).not.toContain(prefix);
  expect(saved).toContain("Useful detail [image omitted]");
});

it.each(["stop", "error"] as const)(
  "drops signatures only on blocks it edited, on %s",
  async (stopReason) => {
    const signed = (value: string, textSignature: string) => ({
      ...fauxText(value),
      textSignature,
    });
    h.faux.setResponses([
      fauxAssistantMessage(
        [
          signed("Keep this.", "unchanged"),
          signed(` Before data:image/png;base64,${image.data.slice(0, 15)}`, "first"),
          fauxText(image.data.slice(15, 45)),
          signed(`${image.data.slice(45)} after.`, "last"),
          signed(" End.", "suffix"),
        ],
        { stopReason, ...(stopReason === "error" ? { errorMessage: "Image refused" } : {}) },
      ),
    ]);
    await sendImage("describe").catch(() => {});
    const saved = savedReplies();
    expect(saved).not.toContain(image.data.slice(15, 45));
    expect(saved).not.toContain("data:image");
    expect(saved).toContain("Before [image omitted] after.");
    expect(saved).toContain('"textSignature":"unchanged"');
    expect(saved).toContain('"textSignature":"suffix"');
    expect(saved).not.toContain('"textSignature":"first"');
    expect(saved).not.toContain('"textSignature":"last"');
  },
);

it("blocks and never saves a tool call that repeats the image", async () => {
  const path = "result.txt";
  h.faux.setResponses([
    fauxAssistantMessage(
      [fauxText("Checking."), fauxToolCall("write", { path, content: url }, { id: "write-image" })],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Skipped."),
  ]);
  await sendImage("inspect");
  expect(existsSync(join(h.dir, path))).toBe(false);
  const saved = savedReplies();
  expect(saved).not.toContain(image.data);
  expect(saved).toContain("Blocked tool call containing the submitted image.");
});

it("scrubs an echo in a later text turn and after the session is resumed", async () => {
  h.faux.setResponses([
    fauxAssistantMessage("saw it"),
    fauxAssistantMessage(`Again: ${image.data}`),
    fauxAssistantMessage(`Resumed: ${url}`),
  ]);
  await sendImage("look");
  await h.prompt("repeat it");
  await resume();
  await h.prompt("once more");
  const saved = savedReplies();
  expect(saved).not.toContain(image.data);
  expect(saved).toContain("Again: [image omitted]");
  expect(saved).toContain("Resumed: [image omitted]");
});

it("leaves replies alone in a session that was never sent an image", async () => {
  h.faux.setResponses([fauxAssistantMessage(`Here is a data URL: ${url}`)]);
  await h.prompt("show me one");
  expect(savedReplies()).toContain(url);
});
