import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { automaticSender } from "../src/application/host-messages.js";
import { projectWorkerFrame, relayWorkerFrame } from "../src/application/mail/frames.js";
import { mailSender } from "../src/application/mail/senders.js";
import { formatWorkerUpdate, type WorkerUpdate } from "../src/application/mcp-control.js";
import {
  DEFAULT_PROMPT_TEMPLATES,
  type IncidentBrief,
  MAIL_ROUTE_IDS,
  MAIL_ROUTES,
  type MailRouteId,
  mailReceiver,
  type OwnerAddress,
  type PromptSender,
  parseOwner,
  promptSender,
  renderAgentMessage,
  renderAgentReply,
  renderPrompt,
  renderRelayAcceptedPlanPrompt,
  renderRelayFeedbackPrefix,
  renderScheduleRun,
  renderSpecChatBuildQuestion,
  renderSpecChatDecision,
  renderSpecChatFactoryNote,
  renderSpecGateRequest,
  renderSpecWriteStep,
  renderWorkstreamEvent,
  systemActor,
} from "../src/contracts/index.js";
import {
  agentMessageSender,
  briefSender,
  personActionSender,
  reviewSender,
  scheduleRunSender,
  specChatSender,
  workerUpdatesSender,
  workstreamEventSender,
} from "../src/core/index.js";
import { formatRelayBrief } from "../src/debugger/index.js";

/**
 * Goldens of every automatic route as today's code delivers it: the text and the `PromptSender`
 * for fixed inputs, each built exactly as its call site builds it today. Captured before any route
 * moves to the mailbox (REQ-2.1, REQ-2.2, REQ-2.3), so a moved route must still produce these.
 *
 * `review.feedback` to a project chat sends the text `ReviewStore.feedback` returns unchanged
 * (`host-reviews.ts`), so its golden text is a stand-in; `reviews.test.ts` covers that renderer.
 */

const TEMPLATES = DEFAULT_PROMPT_TEMPLATES;
const TASK = "task-1";
const SPEC = "0b6f7f5e-2c1a-4c1e-9b7a-3f1d2e4c5a6b";
const MESSAGE = "01900000-0000-4000-8000-00000000c0a1";
const REPLY = "01900000-0000-4000-8000-00000000c0a2";
/** The stamped sender of each message between agents, which its mail's sender key carries. */
const AGENT_FROM = {
  "agent.message": { type: "relay" },
  "agent.reply": { type: "spec", specId: SPEC },
} as const;

const update: WorkerUpdate = {
  taskId: TASK,
  runId: "worker-1",
  provider: "claude",
  status: "idle",
  turn: 2,
  stopReason: "end_turn",
  excerpt: "Tests pass.",
};
const ended: WorkerUpdate = {
  taskId: TASK,
  runId: "worker-2",
  provider: "codex",
  status: "failed",
  turn: 1,
  reason: "The worker process exited",
  excerpt: "",
};
const stalled: WorkerUpdate = {
  taskId: TASK,
  runId: "worker-3",
  provider: "claude",
  // A permission stall is reported only while the worker waits (coordinator and Relay alike).
  status: "waiting",
  turn: 4,
  excerpt: "Waiting",
  stall: { kind: "permission", minutes: 10 },
};

const run = {
  scheduleId: "sched-1",
  name: "Nightly check",
  when: "every day at 02:00",
  brief: "Run the test suite and report.",
  eachRunDoneWhen: "The report is recorded",
  dueAt: "2026-12-19T02:00:00.000Z",
  since: "2026-12-18T02:00:00.000Z",
  merged: 1,
  changes: [],
  onlyIfChanged: false,
};

const question = {
  workflowId: "11111111-2222-4333-8444-555555555555",
  workflow: "Build spec",
  questionId: "q-1",
  task: "T1",
  question: "Which base branch?",
};

const brief: IncidentBrief = {
  id: "case-1",
  title: "Provider sign-in expired",
  subject: "provider",
  owner: "relay",
  openedAt: "2026-12-19T00:00:00.000Z",
  symptoms: [
    {
      source: "health-check",
      code: "provider-auth",
      summary: "Claude is signed out",
      observedAt: "2026-12-19T00:00:00.000Z",
    },
  ],
  attempts: [],
  repair: null,
  floor: true,
  briefsLeft: 2,
} as IncidentBrief;

interface Golden {
  route: string;
  to: string;
  text: string;
  sender: PromptSender;
}

/** Each route as its call site builds it today, by receiver. */
function todaysRoutes(): Golden[] {
  const projectUpdates = TEMPLATES["worker.updates.project"];
  const planProject = TEMPLATES["plan.accepted.project"];
  return [
    {
      // ConversationCoordinator.deliverUpdates -> controller formatUpdates -> sendAutomatic.
      route: "worker.updates",
      to: "chat:run-1",
      text: renderPrompt("worker.updates.project", projectUpdates, {
        updates: [update, ended].map(formatWorkerUpdate).join("\n"),
      }),
      sender: automaticSender("worker.updates", projectUpdates, TASK),
    },
    {
      // RelayService.scheduleDelivery, worker results lane.
      route: "worker.updates",
      to: "relay",
      text: [
        `Worker results for originating task ${TASK}. Target labels are authoritative provenance, not completion proof.`,
        ...[update, ended].map(formatWorkerUpdate),
      ].join("\n"),
      sender: workerUpdatesSender("worker.updates.relay", undefined, TASK),
    },
    {
      // WorkerStallWatch -> ConversationCoordinator.stalled: a worker update with `stall`.
      route: "worker.stall",
      to: "chat:run-1",
      text: renderPrompt("worker.updates.project", projectUpdates, {
        updates: formatWorkerUpdate(stalled),
      }),
      sender: automaticSender("worker.updates", projectUpdates, TASK),
    },
    {
      // RelayService.workerStalled: a stall pushed to the worker results lane.
      route: "worker.stall",
      to: "relay",
      text: [
        `Worker results for originating task ${TASK}. Target labels are authoritative provenance, not completion proof.`,
        formatWorkerUpdate(stalled),
      ].join("\n"),
      sender: workerUpdatesSender("worker.updates.relay", undefined, TASK),
    },
    {
      route: "spec.decision",
      to: `spec:${SPEC}`,
      text: renderSpecChatDecision("question", "decision-1", '{"plan":"..."}'),
      sender: automaticSender("spec.decision", projectUpdates, undefined),
    },
    {
      route: "spec.build-question",
      to: `spec:${SPEC}`,
      text: renderSpecChatBuildQuestion("spec", question),
      sender: automaticSender("spec.build-question", projectUpdates, undefined),
    },
    {
      route: "spec.build-question",
      to: "chat:run-1",
      text: renderSpecChatBuildQuestion("chat", question),
      sender: automaticSender("spec.build-question", projectUpdates, undefined),
    },
    {
      // RelayService.workflowQuestion, through the system lane.
      route: "spec.build-question",
      to: "relay",
      text: renderSpecChatBuildQuestion("chat", question),
      sender: specChatSender("build-question"),
    },
    {
      route: "spec.gate-request",
      to: `spec:${SPEC}`,
      text: renderSpecGateRequest({
        gate: "Design",
        project: "/work/project",
        specId: SPEC,
        request: renderSpecWriteStep({ specId: SPEC, title: "Mail routes", step: "design" }),
      }),
      sender: automaticSender("spec.gate-request", projectUpdates, undefined),
    },
    {
      route: "spec.factory-note",
      to: `spec:${SPEC}`,
      text: renderSpecChatFactoryNote("Building", "Two tasks merged."),
      sender: automaticSender("spec.factory-note", projectUpdates, undefined),
    },
    {
      // AgentMessages.send: Relay's code60_send to a Work Owner (Agent Comms Part 4).
      route: "agent.message",
      to: `spec:${SPEC}`,
      text: renderAgentMessage({
        id: MESSAGE,
        from: { type: "relay" },
        kind: "request",
        text: "Please rebase onto main.",
      }),
      sender: agentMessageSender({ type: "relay" }, "message"),
    },
    {
      // AgentMessages.reply: the Work Owner's code60_reply, back to Relay.
      route: "agent.reply",
      to: "relay",
      text: renderAgentReply({
        id: REPLY,
        from: { type: "spec", specId: SPEC },
        kind: "request",
        text: "Rebased.",
        answers: MESSAGE,
      }),
      sender: agentMessageSender({ type: "spec", specId: SPEC }, "reply"),
    },
    {
      route: "agent.message",
      to: "relay",
      text: renderAgentMessage({
        id: MESSAGE,
        from: AGENT_FROM["agent.reply"],
        kind: "question",
        text: "What changed upstream?",
      }),
      sender: agentMessageSender(AGENT_FROM["agent.reply"], "message"),
    },
    {
      route: "agent.reply",
      to: `spec:${SPEC}`,
      text: renderAgentReply({
        id: REPLY,
        from: AGENT_FROM["agent.message"],
        kind: "question",
        text: "The filename rules changed.",
        answers: MESSAGE,
      }),
      sender: agentMessageSender(AGENT_FROM["agent.message"], "reply"),
    },
    {
      // ConversationSchedules.take (no notices) -> ConversationCoordinator.deliverSchedules.
      route: "schedule.run",
      to: "chat:run-1",
      text: renderScheduleRun([run]),
      sender: automaticSender("schedule.run", projectUpdates, undefined),
    },
    {
      route: "schedule.run",
      to: "relay",
      text: renderScheduleRun([run]),
      sender: scheduleRunSender(),
    },
    {
      // HostPlans: plan.accepted.project through sendTask.
      route: "plan.accepted",
      to: "chat:run-1",
      text: renderPrompt("plan.accepted.project", planProject, { planId: "plan-1" }),
      sender: personActionSender("plan.accepted.project", planProject),
    },
    {
      route: "plan.accepted",
      to: "relay",
      text: renderRelayAcceptedPlanPrompt("plan-1", 3, "# Plan\n- one"),
      sender: personActionSender("plan.accepted.relay"),
    },
    {
      // HostReviews: sendTask with no origin, so the person is recorded as the sender.
      route: "review.feedback",
      to: "chat:run-1",
      text: "Review feedback: (ReviewStore.feedback text, passed through unchanged)",
      sender: promptSender(undefined),
    },
    {
      route: "review.feedback",
      to: "relay",
      text: renderRelayFeedbackPrefix(TASK, "Rename the helper."),
      sender: reviewSender("review.feedback-prefix.relay"),
    },
    {
      // Debugger.briefRelay -> ApplicationAgents.briefRelay -> RelayService.systemBrief.
      route: "relay.brief",
      to: "relay",
      text: formatRelayBrief([brief]),
      sender: briefSender(systemActor("supervisor")),
    },
    {
      // WorkstreamDeliveries.review -> workstreamChats.notify, for a workstream's Work Owner.
      route: "workstream.event",
      to: "chat:run-1",
      text: renderWorkstreamEvent("Independent review of code60/a at commit 1: approve"),
      sender: workstreamEventSender(),
    },
  ];
}

describe("automatic route goldens", () => {
  it("delivers the same text and sender as today for fixed inputs", async () => {
    await expect(`${JSON.stringify(todaysRoutes(), null, 2)}\n`).toMatchFileSnapshot(
      "./goldens/mail-routes.json",
    );
  });

  it("builds every golden sender and trust mark from the route table", () => {
    const template = (id: string) => (TEMPLATES as unknown as Record<string, string>)[id];
    for (const golden of todaysRoutes()) {
      const route = golden.route as MailRouteId;
      const to = golden.to as OwnerAddress;
      const taskId = route.startsWith("worker.") ? TASK : undefined;
      const from =
        route === "agent.message" || route === "agent.reply"
          ? to === "relay"
            ? AGENT_FROM["agent.reply"]
            : AGENT_FROM["agent.message"]
          : undefined;
      // An undefined sender is passed on as `origin: undefined`, which `promptSender` reads.
      expect(
        promptSender(mailSender(route, to, { template, taskId, from })),
        `${route} to ${to}`,
      ).toEqual(golden.sender);
      const receiver = mailReceiver(route, parseOwner(to).kind);
      const authority = golden.sender.part?.authority;
      expect(MAIL_ROUTES[route].trust, `${route} trust`).toBe(
        authority === "data-only" ? "data" : "act",
      );
      const promptId = golden.sender.part?.promptId;
      if (promptId) expect(receiver?.promptIds).toContain(promptId);
      // Every automatic turn is labelled Code60's, except the one route recorded as the person's.
      expect(golden.sender.automatic === true || receiver?.sender.builder === "person").toBe(true);
    }
  });

  it("has a golden for every route and receiver in the table", () => {
    const covered = new Set(todaysRoutes().map((golden) => `${golden.route}@${golden.to}`));
    const sample = { relay: "relay", assistant: "relay", chat: "chat:run-1", spec: `spec:${SPEC}` };
    for (const route of MAIL_ROUTE_IDS)
      for (const kind of Object.keys(MAIL_ROUTES[route].receivers) as (keyof typeof sample)[]) {
        // A Work Owner is a project chat and a Custom Assistant runs Relay's code: same senders.
        const stand = kind === "spec" && !covered.has(`${route}@${sample.spec}`) ? "chat" : kind;
        expect(covered, `${route} to ${kind}`).toContain(`${route}@${sample[stand]}`);
      }
  });

  it("frames joined worker results exactly as today", () => {
    const lines = [update, ended].map(formatWorkerUpdate).map((text) => ({ text, taskId: TASK }));
    const goldens = todaysRoutes();
    const text = (route: string, to: string) =>
      goldens.find((golden) => golden.route === route && golden.to === to)?.text;
    expect(projectWorkerFrame()(lines, "chat:run-1")).toBe(text("worker.updates", "chat:run-1"));
    expect(relayWorkerFrame(lines, "relay")).toBe(text("worker.updates", "relay"));
    const stall = [{ text: formatWorkerUpdate(stalled), taskId: TASK }];
    expect(projectWorkerFrame()(stall, "chat:run-1")).toBe(text("worker.stall", "chat:run-1"));
    expect(relayWorkerFrame(stall, "relay")).toBe(text("worker.stall", "relay"));
  });

  it("builds the Relay worker results header only in the route's frame", () => {
    // relay-service.ts posts each result as `worker.updates`; the frame adds the header.
    const source = readFileSync(
      new URL("../src/application/relay-service.ts", import.meta.url),
      "utf8",
    );
    const header = relayWorkerFrame([{ text: "", taskId: "" }], "relay").split("\n")[0] ?? "";
    expect(header).toMatch(/^Worker results for originating task /);
    expect(source).not.toContain("Worker results for originating task");
    expect(source).toContain('postAutomatic("worker.updates"');
  });
});
