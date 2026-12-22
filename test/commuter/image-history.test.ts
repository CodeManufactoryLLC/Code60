import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PromptResponse } from "@agentclientprotocol/sdk";
import {
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/compat";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openSession } from "../../src/agents/acp-client.js";
import { UNIT_CONDITION_WAIT_MS } from "../support/budgets.js";
import { createHermeticEnvironment, type HermeticEnvironment } from "../support/hermetic-env.js";
import { createHarness, type Harness } from "./harness.js";

const image = {
  type: "image" as const,
  mimeType: "image/png" as const,
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};
const text = (value: string) => ({ type: "text" as const, text: value });

let home: HermeticEnvironment;
let h: Harness;
let file: string;

beforeEach(async () => {
  home = await createHermeticEnvironment();
  for (const [name, value] of Object.entries(home.env)) vi.stubEnv(name, value);
  vi.stubEnv("PI_CODING_AGENT_DIR", join(home.home, "pi"));
  vi.stubEnv("CODE60_USAGE_LOG", undefined);
  h = await createHarness({ diskSessions: true, env: home.env, permissionPolicy: "ask" });
  ({ sessionFile: file } = await h.ext("state"));
  expect(file.startsWith(home.home)).toBe(true);
});

afterEach(async () => {
  await h?.cleanup();
  vi.unstubAllEnvs();
  await home.cleanup();
});

function sendImage(caption: string) {
  return h.agent.request<PromptResponse>("session/prompt", {
    sessionId: h.sessionId,
    prompt: [text(caption), image],
  });
}

function checkFile(...captions: string[]) {
  const raw = readFileSync(file, "utf8");
  expect(raw.includes(image.data)).toBe(false);
  const entries = raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const users = entries.filter((e) => e.type === "message" && e.message.role === "user");
  expect(users.map((e) => e.message.content)).toEqual(captions.map((caption) => [text(caption)]));
  return raw;
}

async function resume(whileClosed?: () => void) {
  const { sessionId, dir: cwd } = h;
  await h.agent.request("session/close", { sessionId });
  whileClosed?.();
  h.updates.length = 0;
  await h.agent.request("session/resume", { sessionId, cwd, mcpServers: [] });
  await vi.waitFor(() => expect(h.ofType("available_commands_update")).toHaveLength(1), {
    timeout: UNIT_CONDITION_WAIT_MS,
  });
}

it("delivers native images once and keeps the text on disk and across resume", async () => {
  const requests: unknown[] = [];
  let history: unknown;
  h.faux.setResponses(
    ["first answer", "second answer", "resumed answer"].map((answer) => (context) => {
      history = context.messages;
      requests.push(context.messages.filter((m) => m.role === "user").map((m) => m.content));
      return fauxAssistantMessage(answer);
    }),
  );
  await sendImage("describe");
  expect(requests).toEqual([[[text("describe"), image]]]);
  expect(checkFile("describe")).toContain("first answer");
  await h.prompt("more");
  expect(requests[1]).toEqual([[text("describe")], [text("more")]]);
  await resume();
  checkFile("describe", "more");
  await h.prompt("continue");
  expect(requests[2]).toEqual([[text("describe")], [text("more")], [text("continue")]]);
  expect(JSON.stringify(history)).toContain("first answer");
  expect(JSON.stringify(history)).not.toContain(image.data);
  expect(checkFile("describe", "more", "continue")).toContain("resumed answer");
  await expect(h.ext("export_html", { path: join(h.dir, "export.html") })).rejects.toThrow(
    "Use Export transcript",
  );
});

it.each([
  { outcome: "success", expected: "end_turn" },
  { outcome: "partial refusal", expected: "Could not send images" },
])("removes image echoes on $outcome while retaining other text", async ({ outcome, expected }) => {
  const url = `data:${image.mimeType};base64,${image.data}`;
  let next = "";
  h.faux.setResponses([
    fauxAssistantMessage(
      [
        fauxThinking(`Checking ${image.data}`),
        fauxText(`Before ${url} between ${image.data.slice(0, 35)}`),
        fauxText(`${image.data.slice(35)} after`),
      ],
      outcome === "success" ? {} : { stopReason: "error", errorMessage: `Refused ${url}` },
    ),
    (context) => {
      next = JSON.stringify(context.messages);
      return fauxAssistantMessage("follow-up answer");
    },
  ]);
  const result = await sendImage("describe").then(
    (response) => response.stopReason,
    (error: Error) => error.message,
  );
  expect(result).toContain(expected);
  const saved = readFileSync(file, "utf8");
  const reply = h.agentText();
  expect(h.ofType("agent_thought_chunk").map((u) => u.content)).toEqual([
    text("Checking [image omitted]"),
  ]);
  await resume();
  await h.prompt("continue");
  for (const output of [saved, next, reply]) {
    expect(output).not.toContain(image.data);
    expect(output).not.toContain("data:image/png;base64,");
    expect(output).toContain("Before [image omitted] between [image omitted] after");
  }
  expect(saved).toContain("Checking [image omitted]");
  expect(checkFile("describe", "continue")).toContain("follow-up answer");
});

it("redacts a data URL interrupted mid-echo by a refusal", async () => {
  const prefix = image.data.slice(0, 46);
  h.faux.setResponses([
    fauxAssistantMessage(`Useful detail data:image/png;base64,${prefix}`, {
      stopReason: "error",
      errorMessage: "Unsupported image",
    }),
  ]);
  await expect(sendImage("inspect")).rejects.toThrow("Could not send images");
  const saved = checkFile("inspect");
  expect(saved).not.toContain(prefix);
  expect(saved).toContain("Useful detail [image omitted]");
  expect(h.agentText()).toBe("Useful detail [image omitted]");
});

it.each(["stop", "error"] as const)(
  "scrubs echoes spanning signed blocks on %s",
  async (stopReason) => {
    const signed = (value: string, textSignature: string) => ({
      ...fauxText(value),
      textSignature,
    });
    let resumed = "";
    h.faux.setResponses([
      fauxAssistantMessage(
        [
          { ...fauxThinking(`Looking ${image.data.slice(0, 15)}`), thinkingSignature: "old" },
          fauxThinking(image.data.slice(15)),
          signed("Keep this.", "unchanged"),
          signed(` Before data:image/png;base64,${image.data.slice(0, 15)}`, "first"),
          fauxText(image.data.slice(15, 45)),
          signed(`${image.data.slice(45)} after.`, "last"),
          signed(" End.", "suffix"),
        ],
        { stopReason, ...(stopReason === "error" ? { errorMessage: "Image refused" } : {}) },
      ),
      (context) => {
        resumed = JSON.stringify(context.messages);
        return fauxAssistantMessage("continued");
      },
    ]);
    const outcome = await sendImage("describe").then(
      (response) => response.stopReason,
      (error: Error) => error.message,
    );
    expect(outcome).toContain(stopReason === "error" ? "Could not send images" : "end_turn");
    const saved = checkFile("describe");
    const reply = h.agentText();
    expect(h.ofType("agent_thought_chunk").map((update) => update.content)).toEqual([
      text("Looking [image omitted]"),
    ]);
    await resume();
    await h.prompt("continue");
    for (const output of [saved, resumed, reply]) {
      expect(output).not.toContain(image.data.slice(0, 15));
      expect(output).not.toContain(image.data.slice(15, 45));
      expect(output).not.toContain(image.data.slice(45));
      expect(output).not.toContain("data:image");
      expect(output).toContain("Before [image omitted] after.");
    }
    expect(reply).toBe("Keep this. Before [image omitted] after. End.");
    for (const history of [saved, resumed]) {
      expect(history).toContain('"textSignature":"unchanged"');
      expect(history).toContain('"textSignature":"suffix"');
      expect(history).not.toContain('"thinkingSignature":"old"');
      expect(history).not.toContain('"textSignature":"first"');
      expect(history).not.toContain('"textSignature":"last"');
    }
    expect(checkFile("describe", "continue")).toContain("continued");
  },
);

it.each(["ask", "auto"])(
  "blocks image-bearing tools before %s permission and allows a clean retry",
  async (policy) => {
    await h.agent.request("session/set_config_option", {
      sessionId: h.sessionId,
      configId: "permissions",
      value: policy,
    });
    const path = "result.txt";
    const target = join(h.dir, path);
    const clean = { path, content: "literal [image omitted] and text\n" };
    let followUp = "";
    let resumed = "";
    h.faux.setResponses([
      fauxAssistantMessage(
        [
          fauxText("Checking."),
          fauxToolCall(
            "write",
            { path, content: `data:image/png;base64,${image.data}` },
            { id: "write-image" },
          ),
          fauxToolCall(
            "edit",
            { path, edits: [{ oldText: "before", newText: image.data }] },
            { id: "nested" },
          ),
          {
            ...fauxToolCall("write", {}, { id: "invalid" }),
            argumentsError: `Invalid: ${image.data}`,
          },
        ],
        { stopReason: "toolUse" },
      ),
      (context) => {
        followUp = JSON.stringify(context.messages);
        return fauxAssistantMessage("Skipped.");
      },
      (context) => {
        resumed = JSON.stringify(context.messages);
        return fauxAssistantMessage(fauxToolCall("write", clean), { stopReason: "toolUse" });
      },
      fauxAssistantMessage("Saved."),
    ]);
    await sendImage("inspect");
    const saved = readFileSync(file, "utf8");
    const emitted = JSON.stringify([h.updates, h.extNotifications, h.permissionRequests]);
    expect(existsSync(target)).toBe(false);
    expect(h.permissionRequests).toEqual([]);
    expect(h.agentText()).toBe("Checking.Skipped.");
    expect(h.ofType("tool_call_update").map((update) => update.status)).toEqual([
      "failed",
      "failed",
      "failed",
    ]);
    await resume();
    await h.prompt("retry with text");
    for (const output of [saved, followUp, resumed, emitted]) {
      expect(output).not.toContain(image.data);
      expect(output).toContain("Blocked");
      expect(output).not.toContain("data:image");
    }
    expect(h.permissionRequests.map((request) => request.toolCall.rawInput)).toEqual([clean]);
    expect(readFileSync(target, "utf8")).toBe(clean.content);
    expect(checkFile("inspect", "retry with text")).toContain("Saved.");
  },
);

it("keeps clean tool input intact and protects the rest of the turn through refusal", async () => {
  const clean = { path: "safe.txt", content: "Keep these spaces  \nand this newline.\n" };
  const blocked = { path: "unsafe.txt", content: image.data };
  let followUp = "";
  let resumed = "";
  h.faux.setResponses([
    {
      ...fauxAssistantMessage([fauxToolCall("write", blocked), fauxToolCall("write", clean)], {
        stopReason: "toolUse",
        responseId: image.data,
      }),
      diagnostics: [{ type: "warning", timestamp: 1, details: { input: image.data } }],
    },
    (context) => {
      followUp = JSON.stringify(context.messages);
      return fauxAssistantMessage(
        [
          { ...fauxText("Partial reply."), textSignature: image.data },
          fauxToolCall("write", blocked),
        ],
        { stopReason: "error", errorMessage: `Refused ${image.data}` },
      );
    },
    (context) => {
      resumed = JSON.stringify(context.messages);
      return fauxAssistantMessage("Recovered.");
    },
  ]);
  await expect(sendImage("inspect")).rejects.toThrow("Could not send images");
  expect(h.permissionRequests.map((request) => request.toolCall.rawInput)).toEqual([clean]);
  expect(readFileSync(join(h.dir, clean.path), "utf8")).toBe(clean.content);
  expect(existsSync(join(h.dir, blocked.path))).toBe(false);
  expect(h.agentText()).toBe("Partial reply.");
  const saved = readFileSync(file, "utf8");
  const emitted = JSON.stringify([h.updates, h.extNotifications]);
  await resume();
  await h.prompt("continue");
  for (const output of [saved, emitted, followUp, resumed]) {
    expect(output).not.toContain(image.data);
    expect(output).toContain("safe.txt");
  }
  expect(checkFile("inspect", "continue")).toContain("Recovered.");
});

it("keeps an image-only turn valid on a later text turn and after resume", async () => {
  const requests: unknown[] = [];
  h.faux.setResponses(
    ["saw it", "more detail", "resumed"].map((answer) => (context) => {
      requests.push(context.messages.filter((m) => m.role === "user").map((m) => m.content));
      return fauxAssistantMessage(answer);
    }),
  );
  await h.agent.request("session/prompt", { sessionId: h.sessionId, prompt: [image] });
  const saved = readFileSync(file, "utf8");
  await h.prompt("more");
  await resume();
  await h.prompt("continue");
  expect(requests).toEqual([
    [[text(""), image]],
    [[text("[image omitted]")], [text("more")]],
    [[text("[image omitted]")], [text("more")], [text("continue")]],
  ]);
  expect(saved).not.toContain(image.data);
  expect(checkFile("[image omitted]", "more", "continue")).toContain("resumed");
});

it("acknowledges an image only after a gated tool is allowed to run through ACP", async () => {
  const client = await openSession(h.agentApp, { cwd: h.dir, agentName: "code60" });
  try {
    const events: string[] = [];
    let allow = false;
    client.onPermission(async () => {
      events.push(allow ? "allow" : "deny");
      return allow ? "allow" : "deny";
    });
    const send = () => {
      h.faux.setResponses([
        fauxAssistantMessage(fauxToolCall("write", { path: "result.txt", content: "done" }), {
          stopReason: "toolUse",
        }),
        fauxAssistantMessage([], { stopReason: "error", errorMessage: "Model stopped" }),
      ]);
      return client.prompt("inspect", [image], () => events.push("accepted"));
    };
    const result = join(h.dir, "result.txt");
    await expect(send()).rejects.toThrow("ACP request failed");
    expect(existsSync(result)).toBe(false);
    expect(events).toEqual(["deny"]);
    allow = true;
    await expect(send()).rejects.toThrow("ACP request failed");
    expect(readFileSync(result, "utf8")).toBe("done");
    expect(events).toEqual(["deny", "allow", "accepted"]);
    h.faux.setResponses([fauxAssistantMessage("still here")]);
    await expect(client.prompt("continue")).resolves.toBe("end_turn");
  } finally {
    client.close();
  }
});

it("keeps a refused image out of the session file and the next request", async () => {
  let received: unknown;
  let resumed: unknown;
  h.faux.setResponses([
    (context) => {
      received = context.messages.at(-1)?.content;
      return fauxAssistantMessage([], {
        stopReason: "error",
        errorMessage: `Unsupported image: ${image.data}`,
      });
    },
    (context) => {
      resumed = context.messages;
      return fauxAssistantMessage("recovered");
    },
  ]);
  await expect(sendImage("inspect")).rejects.toThrow("Could not send images");
  expect(received).toEqual([text("inspect"), image]);
  checkFile("inspect");
  await resume();
  await h.prompt("try text");
  expect(JSON.stringify(resumed)).not.toContain(image.data);
  expect(checkFile("inspect", "try text")).toContain("recovered");
});

it("preserves authentication errors without persisting the rejected payload", async () => {
  h.faux.setResponses([
    fauxAssistantMessage([], {
      stopReason: "error",
      errorMessage: `401 Unauthorized: ${image.data}`,
    }),
  ]);
  await expect(sendImage("sign in")).rejects.toMatchObject({ code: -32000 });
  checkFile("sign in");
});

it("does not record or deliver images refused before a model request", async () => {
  h.faux.setResponses([fauxAssistantMessage("hello")]);
  await h.prompt("hi");
  await h.ext("set_budget", { maxSessionCostUsd: 1e-9, enforce: true });
  await expect(sendImage("over budget")).resolves.toMatchObject({ stopReason: "refusal" });
  checkFile("hi");
  await h.ext("set_model", { model: `${h.model.provider}/faux-free` });
  await expect(sendImage("text only")).rejects.toThrow("Choose a model that accepts images");
  checkFile("hi");
  expect(h.faux.state.callCount).toBe(1);
  await resume();
  h.faux.setResponses([fauxAssistantMessage("still here")]);
  await h.prompt("next");
  expect(checkFile("hi", "next")).toContain("still here");
});

it.each(["steer", "follow-up"])("protects an image queued with %s", async (mode) => {
  await h.agent.request("session/set_config_option", {
    sessionId: h.sessionId,
    configId: "queue_mode",
    value: mode,
  });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let received: unknown;
  let duringRequest = "";
  h.faux.setResponses([
    async () => {
      await gate;
      return fauxAssistantMessage("ready");
    },
    (context) => {
      received = context.messages.filter((m) => m.role === "user").map((m) => m.content);
      duringRequest = readFileSync(file, "utf8");
      return fauxAssistantMessage("done");
    },
  ]);
  const first = h.prompt("same caption");
  await vi.waitFor(() => expect(h.faux.state.callCount).toBe(1), {
    timeout: UNIT_CONDITION_WAIT_MS,
  });
  const second = sendImage("same caption");
  try {
    const queue = mode === "steer" ? "steering" : "followUp";
    await vi.waitFor(
      async () => expect((await h.ext("state")).pending[queue]).toEqual(["same caption"]),
      {
        timeout: UNIT_CONDITION_WAIT_MS,
      },
    );
  } finally {
    release();
  }
  await Promise.all([first, second]);
  expect(received).toEqual([[text("same caption")], [text("same caption"), image]]);
  expect(duringRequest).toContain("ready");
  expect(duringRequest).not.toContain(image.data);
  expect(checkFile("same caption", "same caption")).toContain("done");
});

it("omits inline images from older sessions when resuming and still blocks HTML export", async () => {
  h.faux.setResponses([fauxAssistantMessage("before")]);
  await h.prompt("first");
  await resume(() => {
    SessionManager.open(file).appendMessage({
      role: "user",
      content: [text("old caption"), image],
      timestamp: Date.now(),
    });
    expect(readFileSync(file, "utf8")).toContain(image.data);
  });
  let received: unknown;
  h.faux.setResponses([
    (context) => {
      received = context.messages.filter((m) => m.role === "user").map((m) => m.content);
      return fauxAssistantMessage("after");
    },
  ]);
  await h.prompt("next");
  expect(received).toEqual([[text("first")], [text("old caption")], [text("next")]]);
  await expect(h.ext("export_html", { path: join(h.dir, "export.html") })).rejects.toThrow(
    "Use Export transcript",
  );
});
