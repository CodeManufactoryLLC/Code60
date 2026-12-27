import { readFileSync } from "node:fs";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  CHANGE_REVIEW_INLINE_LIMIT,
  CHANGE_REVIEW_INSTRUCTIONS,
  CHANGE_REVIEW_LIMITS,
  CHANGE_REVIEW_TEMPLATE,
  diffFiles,
  findPromptCatalogEntry,
  parseChangeReview,
  renderCampaignRules,
  renderChangeReview,
} from "../src/contracts/index.js";
import { reviewChange } from "../src/core/index.js";
import { changeReviewer } from "../src/gateway/change-review.js";
import { createMcpBroker } from "../src/gateway/mcp-broker.js";
import { FakeAgents } from "./fakes.js";
import { recordedReviews } from "./fixtures/change-review-messages.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";

const spec = { name: "fake", command: ["fake"] as [string], cwd: "/private-review" };
const input = {
  title: "Inbox alerts",
  intent: "Show unread alerts.",
  requirements: ["R1 Count: When an alert is unread, the inbox shall count it."],
  notes: "",
  diff: "diff --git a/inbox.ts b/inbox.ts\n+export const unread = 1;\n",
};
const approve = JSON.stringify({ decision: "approve", summary: "Meets R1.", findings: [] });
const answering = (text: string, stop: "end_turn" | "refusal" = "end_turn") =>
  new FakeAgents((_, session) => {
    session.update({ type: "message", text });
    return stop;
  });

describe("the change reviewer's prompt (utility.factory-review)", () => {
  it("is the catalog text with each value inserted literally", () => {
    const entry = findPromptCatalogEntry("utility.factory-review");
    if (entry?.editable !== false) throw new Error("utility.factory-review must be read-only");
    expect(entry.builtInText).toBe(CHANGE_REVIEW_TEMPLATE);
    const prompt = renderChangeReview({
      ...input,
      notes: "  $& {{diff}}  ",
      diff: "$1 {{title}}",
    });
    expect(prompt).toContain("Spec title: Inbox alerts\n");
    expect(prompt).toContain("Requirements:\nR1 Count: When an alert is unread");
    // A value is never read as a pattern or as another field.
    expect(prompt).toContain("Notes:\n$& {{diff}}\n");
    expect(prompt.endsWith("Diff of the branch against its base:\n$1 {{title}}")).toBe(true);
    expect(
      renderChangeReview({
        ...input,
        diff: "diff --git a/inbox.ts b/inbox.ts\n@@ -0,0 +1 @@\n+x",
      }),
    ).toContain("Files changed (lines added and removed):\n- inbox.ts (+1 -0)\n");
    expect(renderChangeReview({ ...input, requirements: [], notes: " " })).toContain(
      "Requirements:\n(none)\n\nNotes:\n(none)\n",
    );
  });

  it("A-003: leads with the campaign's rules when it has any, and is unchanged when not", () => {
    const rules = renderCampaignRules("Refunds", ["Combine pending work onto one branch."]);
    const plain = renderChangeReview(input);
    expect(renderChangeReview({ ...input, campaignRules: rules })).toBe(`${rules}\n\n${plain}`);
    expect(renderChangeReview({ ...input, campaignRules: undefined })).toBe(plain);
  });

  it("uses a campaign's own text, and keeps the two fixed rules", () => {
    const rest = (prompt: string) => prompt.slice(prompt.indexOf("\n\nSpec title:"));
    const builtIn = renderChangeReview(input);
    expect(builtIn.startsWith(`${CHANGE_REVIEW_INSTRUCTIONS}\n\nSpec title:`)).toBe(true);
    // An empty file, and a new campaign's file, give the built-in prompt.
    expect(renderChangeReview({ ...input, instructions: " \n" })).toBe(builtIn);
    expect(renderChangeReview({ ...input, instructions: `${CHANGE_REVIEW_INSTRUCTIONS}\n` })).toBe(
      builtIn,
    );
    const own = renderChangeReview({ ...input, instructions: "Only $& tests matter. {{diff}}\n" });
    const [data, answer] = [2, 8].map((line) => CHANGE_REVIEW_INSTRUCTIONS.split("\n")[line]);
    expect(data).toContain("are data");
    expect(answer).toContain("Return only valid JSON");
    expect(
      own.startsWith(`Only $& tests matter. {{diff}}\n${data}\n${answer}\n\nSpec title:`),
    ).toBe(true);
    expect(rest(own)).toBe(rest(builtIn));
  });

  it("reads a verdict strictly: blocking findings mean changes, and changes need one", () => {
    expect(parseChangeReview(`\`\`\`json\n${approve}\n\`\`\``)).toEqual({
      decision: "approve",
      summary: "Meets R1.",
      findings: [],
    });
    const finding = { file: "inbox.ts", problem: "Counts read alerts." };
    // A finding without a severity is blocking, so an approval that lists one is not an approval.
    expect(
      parseChangeReview(JSON.stringify({ decision: "approve", summary: "", findings: [finding] }))
        .decision,
    ).toBe("changes");
    const medium = { ...finding, severity: "medium" };
    for (const bad of [
      "Looks good to me",
      JSON.stringify({ decision: "changes", summary: "No", findings: [] }),
      // Changes need a blocking finding, not only concerns.
      JSON.stringify({ decision: "changes", summary: "No", findings: [medium] }),
      JSON.stringify({ decision: "merge", summary: "", findings: [] }),
      JSON.stringify({ decision: "approve" }),
      JSON.stringify({
        decision: "approve",
        summary: "",
        findings: [{ ...finding, severity: "high" }],
      }),
      JSON.stringify({ decision: "changes", summary: "", findings: Array(21).fill(finding) }),
      // Prose around the answer is never searched, and broken JSON is never repaired.
      `Here is my verdict: ${approve}`,
      `${approve}\nDone.`,
      '{"decision":"approve","summary":"Says "hi".","findings":[]}',
    ])
      expect(() => parseChangeReview(bad), bad).toThrow();
  });

  it("keeps medium and low findings on an approval", () => {
    const reply = JSON.stringify({
      decision: "approve",
      summary: "Meets R1.",
      findings: [
        { file: "inbox.ts", severity: "medium", problem: "Reads the count twice." },
        { severity: "low", problem: "A test name is vague." },
      ],
    });
    expect(parseChangeReview(reply)).toEqual({
      decision: "approve",
      summary: "Meets R1.",
      findings: [
        { file: "inbox.ts", severity: "medium", problem: "Reads the count twice." },
        { file: "", severity: "low", problem: "A test name is vague." },
      ],
    });
  });

  it("reads changes with blocking findings beside concerns, and a blocked review", () => {
    const reply = JSON.stringify({
      decision: "changes",
      summary: "R1 fails.",
      findings: [
        { file: "inbox.ts", severity: "blocking", problem: "Counts read alerts." },
        { file: "inbox.ts", severity: "low", problem: "A name is vague." },
      ],
    });
    expect(parseChangeReview(reply).findings.map(({ severity }) => severity)).toEqual([
      "blocking",
      "low",
    ]);
    expect(parseChangeReview(reply).decision).toBe("changes");
    expect(
      parseChangeReview(
        JSON.stringify({ decision: "blocked", summary: "No access.", findings: [] }),
      ),
    ).toEqual({ decision: "blocked", summary: "No access.", findings: [] });
  });

  it("reads a reply from before severities, counting its findings as blocking", () => {
    const legacy =
      '{"decision":"changes","summary":"Fix it.","findings":[{"file":"inbox.ts","problem":"Counts read alerts."}]}';
    expect(parseChangeReview(legacy)).toEqual({
      decision: "changes",
      summary: "Fix it.",
      findings: [{ file: "inbox.ts", severity: "blocking", problem: "Counts read alerts." }],
    });
  });

  it("shortens a summary or finding longer than its limit instead of refusing the reply", () => {
    // Reviewers wrote summaries of 1,217 to 1,559 characters and a 1,000+ character finding,
    // and every one of those well-formed verdicts was refused.
    const long = "word ".repeat(400);
    const read = parseChangeReview(
      JSON.stringify({
        decision: "changes",
        summary: long,
        findings: [{ file: "a.ts", severity: "blocking", problem: long }],
      }),
    );
    expect(read.decision).toBe("changes");
    expect(read.summary).toHaveLength(CHANGE_REVIEW_LIMITS.summary);
    expect(read.summary.endsWith("…")).toBe(true);
    expect(read.summary.startsWith("word word")).toBe(true);
    expect(read.findings[0]?.problem).toHaveLength(CHANGE_REVIEW_LIMITS.finding);
    // Text at the limit is kept whole.
    const exact = "x".repeat(CHANGE_REVIEW_LIMITS.summary);
    expect(
      parseChangeReview(JSON.stringify({ decision: "approve", summary: exact, findings: [] }))
        .summary,
    ).toBe(exact);
  });

  it("reads escaped quotes in strings, and one code fence around the whole reply", () => {
    const reply = JSON.stringify({
      decision: "approve",
      summary: 'Shows "$19.99" and a \\ path.',
      findings: [{ file: "a.ts", severity: "low", problem: 'Say "cents" in the name.' }],
    });
    expect(reply).toContain('\\"$19.99\\"');
    const read = parseChangeReview(reply);
    expect(read.summary).toBe('Shows "$19.99" and a \\ path.');
    expect(read.findings[0]?.problem).toBe('Say "cents" in the name.');
    for (const fenced of [
      `\`\`\`json\n${reply}\n\`\`\``,
      `  \`\`\`\n${reply}\`\`\`\n`,
      `\`\`\`JSON ${reply} \`\`\``,
    ])
      expect(parseChangeReview(fenced), fenced).toEqual(read);
  });

  it("asks for valid JSON with severities and shows an approval with two concerns", () => {
    const answer = CHANGE_REVIEW_INSTRUCTIONS.split("\n")[8] ?? "";
    expect(answer).toContain('"severity":"blocking" or "medium" or "low"');
    expect(answer).not.toContain("Never put a double quote");
    const example = answer.slice(answer.lastIndexOf('{"decision":"approve"'));
    const review = parseChangeReview(example);
    expect(review.decision).toBe("approve");
    expect(review.findings.map(({ severity }) => severity)).toEqual(["medium", "low"]);
    expect(example).toContain('\\"counts unread\\"');
  });

  it("replaces the answer rule of a campaign file written before severities", () => {
    const old = CHANGE_REVIEW_INSTRUCTIONS.split("\n");
    old[8] =
      'Return only JSON: {"decision":"approve" or "changes" or "blocked","summary":"one or two sentences","findings":[{"file":"path from the diff","problem":"what is wrong and what would fix it"}]}. Give no findings when you approve, and at least one when you ask for changes. Give at most 20 findings. Never put a double quote inside a string: quote code, values and text with single quotes or backticks, such as `$19.99`.';
    expect(renderChangeReview({ ...input, instructions: old.join("\n") })).toBe(
      renderChangeReview(input),
    );
  });
});

describe("one review of a change", () => {
  it("is one isolated turn that is denied every tool, and returns the verdict", async () => {
    let permission: Promise<unknown> | undefined;
    let sent = "";
    const agents = new FakeAgents((text, session) => {
      sent = text;
      permission = session.requestPermission({ toolCallId: "edit", title: "Edit", kind: "edit" });
      session.update({ type: "message", text: approve });
      return "end_turn";
    });
    const signal = new AbortController().signal;
    expect(await reviewChange(agents, spec, input, signal)).toMatchObject({
      decision: "approve",
    });
    expect(sent).toBe(renderChangeReview(input));
    expect(await permission).toBe("deny");
    expect(agents.specs[0]?.mcpServers).toEqual([]);
    expect(agents.specs[0]?.usage).toMatchObject({
      surface: "helper",
      helperKind: "factory-review",
    });
    expect(agents.sessions[0]?.stops).toEqual([1000]);
  });

  it("never turns an answer it cannot use into an approval", async () => {
    const signal = new AbortController().signal;
    const cases: [FakeAgents, string][] = [
      [answering("Approved!"), "could not be read"],
      [answering(approve, "refusal"), "did not finish"],
      [answering(""), "could not be read"],
      [answering("x".repeat(60_001)), "longer than its limit"],
    ];
    for (const [agents, reason] of cases) {
      await expect(reviewChange(agents, spec, input, signal)).rejects.toThrow(reason);
      expect(agents.sessions[0]?.stops).toEqual([1000]);
    }
  });

  it("never guesses message boundaries or picks between competing answers", async () => {
    const changes = JSON.stringify({
      decision: "changes",
      summary: "Fix",
      findings: [{ problem: "Wrong count" }],
    });
    const progress = ["a", "Reading."] as const;
    const final = ["b", approve] as const;
    type Chunk = readonly [string | null, string];
    const cases: [string, Chunk[]][] = [
      [
        "no IDs",
        [
          [null, "Reading."],
          [null, approve],
        ],
      ],
      ["same ID", [progress, ["a", approve]]],
      ["missing ID", [[null, "Reading."], final]],
      ["missing final ID", [progress, [null, approve]]],
      ["interleaved IDs", [progress, ["b", "Checking."], ["a", approve]]],
      ["two decisions", [["a", changes], final]],
      ["truncated final", [progress, ["b", approve.slice(0, -1)]]],
      ["trailing prose", [progress, ["b", `${approve} Maybe.`]]],
      ["approval before the end", [final, ["c", "Still checking."]]],
    ];
    for (const [name, messages] of cases) {
      const agents = new FakeAgents((_, session) => {
        for (const [messageId, text] of messages)
          session.update({ type: "message", messageId, text });
        return "end_turn";
      });
      await expect(
        reviewChange(agents, spec, input, new AbortController().signal),
        name,
      ).rejects.toThrow("could not be read");
    }
  });

  it("reads the verdict after the reviewer's last tool call or thought", async () => {
    // The shape of the replies refused on 2026-12-23 and 24: a progress line, then tool calls,
    // then the verdict, which Code60 joined into one message such as
    // "Still checking the remaining callers before I decide.```json\n{...}\n```".
    const fenced = `\`\`\`json\n${approve}\n\`\`\``;
    const tool = {
      type: "toolCall",
      toolCallId: "t",
      title: "read_file",
      kind: "read",
      status: "completed",
    } as const;
    type Step =
      | { type: "message"; messageId?: string | null; text: string }
      | typeof tool
      | { type: "thought"; text: string };
    const cases: [string, Step[]][] = [
      [
        "no IDs, a tool call between",
        [
          { type: "message", text: "Still checking the remaining callers before I decide." },
          tool,
          { type: "message", text: fenced },
        ],
      ],
      [
        "no IDs, a thought between",
        [
          { type: "message", messageId: null, text: "Checking the tests." },
          { type: "thought", text: "Done." },
          { type: "message", messageId: null, text: approve },
        ],
      ],
      [
        "one ID across a tool call",
        [
          { type: "message", messageId: "m", text: "Still reviewing." },
          tool,
          { type: "message", messageId: "m", text: approve },
        ],
      ],
      [
        "a whitespace-only message after the answer",
        [
          { type: "message", messageId: "a", text: "Reading." },
          { type: "message", messageId: "b", text: fenced },
          { type: "message", messageId: "c", text: "\n" },
        ],
      ],
    ];
    for (const [name, steps] of cases) {
      const agents = new FakeAgents((_, session) => {
        for (const step of steps)
          if (step.type !== "message") session.update(step);
          else
            for (let i = 0; i < step.text.length; i += 9)
              session.update({ ...step, text: step.text.slice(i, i + 9) });
        return "end_turn";
      });
      await expect(
        reviewChange(agents, spec, input, new AbortController().signal),
        name,
      ).resolves.toMatchObject({ decision: "approve" });
    }
    // Text around the verdict after the last tool call is still not an answer, and a tool call
    // between two verdicts still leaves two competing answers.
    for (const [name, steps] of [
      ["prose before the verdict", [tool, { type: "message", text: `I approve.\n\n${approve}` }]],
      [
        "prose after the verdict",
        [tool, { type: "message", text: `${fenced}\n\nOne note on my side.` }],
      ],
      [
        "two verdicts",
        [{ type: "message", text: approve }, tool, { type: "message", text: approve }],
      ],
    ] as [string, Step[]][]) {
      const agents = new FakeAgents((_, session) => {
        for (const step of steps) session.update(step);
        return "end_turn";
      });
      await expect(
        reviewChange(agents, spec, input, new AbortController().signal),
        name,
      ).rejects.toThrow("could not be read");
    }
  });

  it("keeps a bounded, redacted excerpt of a reply it cannot read", async () => {
    const token = `ghp_${"a1".repeat(18)}`;
    const head = `Reading with ${token}. ${"h".repeat(600)}`;
    const middle = "MIDDLE-OF-THE-REPLY";
    const tail = `${"t".repeat(600)} {"decision":"approve"`;
    const agents = new FakeAgents((_, session) => {
      session.update({ type: "message", text: head });
      session.update({ type: "message", text: middle });
      session.update({
        type: "toolCall",
        toolCallId: "t",
        title: "read_file",
        kind: "read",
        status: "completed",
      });
      session.update({ type: "message", text: tail });
      return "end_turn";
    });
    const error: Error = await reviewChange(agents, spec, input, new AbortController().signal).then(
      () => {
        throw new Error("The reply was read");
      },
      (cause: Error) => cause,
    );
    const { message } = error;
    expect(message.startsWith("The reviewer's answer could not be read: ")).toBe(true);
    expect(message).toContain(
      `${head.length + middle.length + tail.length} characters in 2 messages without IDs`,
    );
    expect(message).toContain("untrusted text");
    expect(message).toContain(
      JSON.stringify(`Reading with [REDACTED]. ${"h".repeat(500 - 15 - token.length)}`),
    );
    expect(message).toContain(JSON.stringify(tail.slice(-500)));
    expect(message).not.toContain(token);
    expect(message).not.toContain(middle);
    expect(message.length).toBeLessThan(2_000);
    // A short reply is quoted whole, and a schema error names its field.
    const short = answering(JSON.stringify({ decision: "merge", summary: "", findings: [] }));
    await expect(reviewChange(short, spec, input, new AbortController().signal)).rejects.toThrow(
      /could not be read: decision: .*It was \(untrusted text\): "\{\\"decision\\":\\"merge\\"/,
    );
  });

  it("counts progress messages toward the reply's limit", async () => {
    const over = new FakeAgents((_, session) => {
      session.update({ type: "message", messageId: "progress", text: "Reading. " });
      session.update({ type: "message", messageId: "answer", text: "x".repeat(60_000) });
      return "end_turn";
    });
    await expect(reviewChange(over, spec, input, new AbortController().signal)).rejects.toThrow(
      "longer than its limit",
    );
  });

  it("reviews a change of any length, reading a long diff from its folder instead of its prompt", async () => {
    const diff = `diff --git a/inbox.ts b/inbox.ts\n@@ -1 +1 @@\n${"+x\n".repeat(CHANGE_REVIEW_INLINE_LIMIT)}`;
    let sent = "";
    const agents = new FakeAgents((text, session) => {
      sent = text;
      session.update({ type: "message", text: approve });
      return "end_turn";
    });
    await expect(
      reviewChange(agents, spec, { ...input, diff }, new AbortController().signal),
    ).resolves.toMatchObject({ decision: "approve" });
    expect(sent).not.toContain("+x\n+x");
    expect(sent).toContain(
      `Diff of the branch against its base:\n(Not shown here: ${diff.length} characters. Read change.diff.)`,
    );
    expect(sent).toContain(`- inbox.ts (+${CHANGE_REVIEW_INLINE_LIMIT} -0)`);
    // A diff within the limit is in the prompt too; a caller may leave any diff to the folder.
    expect(renderChangeReview(input)).toContain(input.diff);
    expect(renderChangeReview(input, false)).not.toContain("export const unread");
  });

  it("lists each changed file with its lines added and removed, within a bound", () => {
    const diff = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,2 +1,2 @@",
      "-old",
      "+new",
      " same",
      'diff --git "a/with space.ts" "b/with space.ts"',
      "new file mode 100644",
      "--- /dev/null",
      '+++ "b/with space.ts"',
      "@@ -0,0 +1 @@",
      "+one",
    ].join("\n");
    expect(diffFiles(diff)).toEqual([
      { path: "a.ts", added: 1, removed: 1 },
      { path: "with space.ts", added: 1, removed: 0 },
    ]);
    const many = Array.from({ length: 2_000 }, (_, i) => `diff --git a/f${i}.ts b/f${i}.ts`).join(
      "\n",
    );
    const prompt = renderChangeReview({ ...input, diff: many });
    const list = prompt.split("Files changed (lines added and removed):\n")[1]?.split("\n\n")[0];
    expect(list?.length).toBeLessThanOrEqual(20_100);
    expect(list).toMatch(/\(and \d+ more: see change\.diff\)$/);
    expect(renderChangeReview({ ...input, diff: "" })).toContain(
      "Files changed (lines added and removed):\n(none)\n",
    );
  });

  it("ends when it is cancelled or runs out of time", async () => {
    const agents = new FakeAgents(() => "hang");
    const abort = new AbortController();
    const cancelled = expect(reviewChange(agents, spec, input, abort.signal)).rejects.toThrow();
    await vi.waitFor(() => expect(agents.sessions).toHaveLength(1));
    abort.abort();
    await cancelled;
    await expect(
      reviewChange(agents, spec, input, new AbortController().signal, 1),
    ).rejects.toThrow("timed out");
    expect(agents.sessions.map((session) => session.stops)).toEqual([[1000], [1000]]);
  });
});

describe("the reviewer the gateway runs", () => {
  /** Writes the reviewed commit's one file, as Code60's copy of the commit does. */
  const files = vi.fn(async (dest: string) => {
    await writeFile(join(dest, "inbox.ts"), "export const unread = 1;\n");
  });
  const fake = (provider: string, cwd: string) => ({
    name: provider,
    command: ["fake"] as [string],
    cwd,
  });

  it.each(recordedReviews)(
    "recovers the recorded verdict for $name",
    async ({ messages, decision, findings }) => {
      // Replay the message boundaries with different chunk sizes. The old collector
      // treated the entire stream as one answer, which fails in all eight cases.
      expect(() => parseChangeReview(messages.join(""))).toThrow();
      const agents = new FakeAgents((_, session) => {
        for (const [id, message] of messages.entries()) {
          for (let i = 0; i < message.length; i += 7)
            session.update({
              type: "message",
              messageId: String(id),
              text: message.slice(i, i + 7),
            });
        }
        return "end_turn";
      });
      const reviewer = changeReviewer(agents, fake, () => ["codex"]);
      try {
        const review = await reviewer.review(input, files, "chat-1");
        expect(review.decision).toBe(decision);
        expect(review.findings).toHaveLength(findings);
        const sent = JSON.parse(messages.at(-1) ?? "") as {
          findings: Record<string, unknown>[];
        };
        // Recorded before severities: each finding reads as blocking.
        expect(review).toEqual({
          ...sent,
          findings: sent.findings.map((finding) => ({ ...finding, severity: "blocking" })),
        });
      } finally {
        await reviewer.stop();
      }
    },
  );

  it("runs the default provider in a private folder of the review's own, holding the commit's files and the diff, never the project", async () => {
    let seen: { repo: string; diff: string } | undefined;
    const agents = new FakeAgents((_, session) => {
      const cwd = agents.specs[0]?.cwd ?? "";
      seen = {
        repo: readFileSync(join(cwd, "repo", "inbox.ts"), "utf8"),
        diff: readFileSync(join(cwd, "change.diff"), "utf8"),
      };
      session.update({ type: "message", text: approve });
      return "end_turn";
    });
    const resolve = vi.fn(fake);
    const reviewer = changeReviewer(agents, resolve, () => ["claude"]);
    try {
      expect(await reviewer.review(input, files, "chat-1")).toMatchObject({
        decision: "approve",
      });
      const cwd = resolve.mock.calls[0]?.[1] ?? "";
      expect(resolve).toHaveBeenCalledExactlyOnceWith("claude", cwd);
      expect(cwd).toMatch(/code60-review-.*review$/);
      expect(agents.specs[0]?.cwd).toBe(cwd);
      expect(agents.specs[0]?.mcpServers).toEqual([]);
      expect(files).toHaveBeenCalledWith(join(cwd, "repo"), expect.any(AbortSignal));
      expect(seen).toEqual({ repo: "export const unread = 1;\n", diff: input.diff });
      // The folder is gone once the review ends.
      await expect(access(cwd)).rejects.toThrow();
    } finally {
      await reviewer.stop();
    }
  });

  it("binds file reads and search to the review snapshot and revokes them at turn end", async () => {
    const broker = await createMcpBroker();
    const agents = new FakeAgents(() => "hang");
    const reviewer = changeReviewer(agents, fake, () => ["codex"], broker.expose);
    const diff = "x".repeat(31_999) + "📁tail";
    const pending = reviewer.review({ ...input, diff }, files, "chat-1");
    try {
      await vi.waitFor(() => expect(agents.sessions[0]?.turnActive).toBe(true), {
        timeout: UNIT_CONDITION_WAIT_MS,
      });
      const session = agents.sessions[0]!;
      const servers = agents.specs[0]?.mcpServers;
      expect(servers).toHaveLength(1);
      const server = servers?.[0];
      if (!server || !("env" in server)) throw new Error("Expected private review tools");
      const env = Object.fromEntries(server.env.map(({ name, value }) => [name, value]));
      const call = (name: string, args: Record<string, unknown>) =>
        fetch(broker.origin + "/request", {
          method: "POST",
          headers: { authorization: "Bearer " + env.CODE60_CONNECTOR_CAPABILITY },
          body: JSON.stringify({
            owner: env.CODE60_CONNECTOR_OWNER,
            method: "tools/call",
            name,
            arguments: args,
          }),
        });
      const read = async (name: string, args: Record<string, unknown>) => {
        const response = await call(name, args);
        const result = (await response.json()) as { content: { text: string }[]; isError: boolean };
        expect(result.isError).toBe(false);
        return JSON.parse(result.content[0]!.text);
      };
      const permission = (tool: string, id = server.name) =>
        session.requestPermission({
          toolCallId: tool,
          title: "Read",
          kind: "execute",
          mcp: { server: id, tool },
        });
      expect(await permission("read_file")).toBe("allow");
      expect(await permission("search_files")).toBe("allow");
      expect(await permission("read_file", "other")).toBe("deny");
      expect(await permission("write_file")).toBe("deny");
      expect(await read("search_files", {})).toEqual({
        matches: ["change.diff", "repo/inbox.ts"],
        nextOffset: null,
      });
      expect(await read("search_files", { query: "unread" })).toEqual({
        matches: ["repo/inbox.ts"],
        nextOffset: null,
      });
      expect(await read("read_file", { path: "repo/inbox.ts" })).toEqual({
        text: "export const unread = 1;\n",
        nextOffset: null,
      });
      const first = await read("read_file", { path: "change.diff" });
      const second = await read("read_file", { path: "change.diff", offset: first.nextOffset });
      expect(first.text + second.text).toBe(diff);
      expect(second.nextOffset).toBeNull();
      for (const path of ["../outside", "/etc/passwd", "repo/../change.diff", "repo/new.ts"]) {
        expect(await (await call("read_file", { path })).json()).toMatchObject({ isError: true });
      }
      expect(await (await call("edit", {})).json()).toMatchObject({ isError: true });
      expect(
        await (await call("read_file", { path: "change.diff", offset: -1 })).json(),
      ).toMatchObject({ isError: true });
      session.update({ type: "message", text: approve });
      session.endTurn("end_turn");
      expect(await pending).toMatchObject({ decision: "approve" });
      expect((await call("read_file", { path: "change.diff" })).status).toBe(403);
    } finally {
      await reviewer.stop();
      await pending.catch(() => {});
      await broker.close();
    }
  });

  it("gives two reviews at once a folder each", async () => {
    const agents = answering(approve);
    const reviewer = changeReviewer(agents, fake, () => ["claude"]);
    try {
      await Promise.all([
        reviewer.review(input, files, "chat-1"),
        reviewer.review(input, files, "chat-2"),
      ]);
      expect(new Set(agents.specs.map((s) => s.cwd)).size).toBe(2);
    } finally {
      await reviewer.stop();
    }
  });

  it("starts no reviewer when the commit's files cannot be copied, and removes the folder", async () => {
    const agents = answering(approve);
    const resolve = vi.fn(fake);
    const reviewer = changeReviewer(agents, resolve, () => ["claude"]);
    let folder = "";
    try {
      await expect(
        reviewer.review(
          input,
          async (dest) => {
            folder = dest;
            throw new Error("Unknown commit");
          },
          "chat-1",
        ),
      ).rejects.toThrow("The reviewed commit's files could not be copied for the reviewer.");
      expect(agents.sessions).toEqual([]);
      expect(resolve).not.toHaveBeenCalled();
      await expect(access(folder)).rejects.toThrow();
    } finally {
      await reviewer.stop();
    }
  });

  it("records the conversation it reviews for with its usage, and nothing of it for the reviewer", async () => {
    const agents = answering(approve);
    const reviewer = changeReviewer(agents, fake, () => ["claude"]);
    try {
      await reviewer.review(input, files, "chat-1");
      expect(agents.specs[0]?.usage).toMatchObject({
        surface: "helper",
        helperKind: "factory-review",
        conversationId: "chat-1",
      });
      expect(agents.sessions[0]?.prompts.join("\n")).not.toContain("chat-1");
    } finally {
      await reviewer.stop();
    }
  });

  it("needs a provider, and reviews nothing after it is stopped", async () => {
    const none = changeReviewer(answering(approve), vi.fn(), () => []);
    await expect(none.review(input, files, "chat-1")).rejects.toThrow(
      "Connect a verified provider first.",
    );
    await none.stop();
    const agents = answering(approve);
    const stopped = changeReviewer(agents, fake, () => ["claude"]);
    await stopped.stop();
    await expect(stopped.review(input, files, "chat-1")).rejects.toThrow();
    expect(agents.sessions).toEqual([]);
  });
});
