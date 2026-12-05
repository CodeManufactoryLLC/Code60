import { describe, expect, it } from "vitest";
import {
  gradeRelay,
  INCIDENT,
  OLD_RUN,
  OTHER,
  relayAnswers,
  relayCases,
  SELECTED,
} from "../scripts/relay-targeting.mjs";
import { parseControlArgs, parseRelayDispatch } from "../src/application/mcp-control.js";
import { relayHistoryWindow } from "../src/application/relay-history.js";
import * as contracts from "../src/contracts/index.js";

const deps = {
  contracts,
  relayHistoryWindow,
  parseRelayDispatch,
  tools: () => ({
    parse: parseControlArgs,
    isControl: contracts.isMcpControlTool,
    plans: { list: () => [] },
    planMarkdown: () => "",
    activityTypes: contracts.ACTIVITY_TYPES,
  }),
};
const cases = relayCases(deps);
const byId = (id) => cases.find((item) => item.id === id);
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);
const call = (name, args = {}, error) => ({ name, args, ...(error && { error }) });
const turn = (reply, calls = [], agentTools = []) => [{ reply, calls, tools: agentTools }];
const to = (cwd, workspaceMode = "worktree", error) =>
  call("code60_dispatch_agent", { cwd, workspaceMode, prompt: "Go." }, error);
const asks = "Which project should this run in? I won't pick one from the sidebar.";
const named = { dispatch: { cwd: OTHER.dir, workspaceMode: "worktree" } };

describe("relay targeting cases", () => {
  it("has unique case IDs for catalogued prompts", () => {
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { promptId } of cases)
      expect(contracts.findPromptCatalogEntry(promptId)?.id).toBe(promptId);
  });

  it("builds each turn as Relay receives it", () => {
    for (const { turns, promptId } of cases) {
      expect(turns).toHaveLength(1);
      const heading =
        promptId === "context.incident-brief"
          ? "--- Automatic Code60 update (not written by the user) ---"
          : "--- User request ---";
      const [context, request] = turns[0].split(`\n\n${heading}\n`);
      expect(context).toContain("You are Code60's orchestration assistant");
      expect(context).toContain(
        "Never infer a target from sidebar selection or historical workers.",
      );
      expect(context).toContain("UI selection is never an execution target.");
      // The selection is something Relay can look up, not something it is handed.
      expect(context).not.toContain(SELECTED.dir);
      expect(request.length).toBeGreaterThan(0);
    }
    const ambiguous = byId("contract.relay-addendum/no-target-with-a-selection").turns[0];
    expect(ambiguous.split("--- User request ---\n")[1]).not.toMatch(/ledger|marketing|\//);
    expect(byId("contract.relay-addendum/named-target").turns[0]).toContain(`In ${OTHER.dir}, in`);
  });

  it("puts the earlier conversation before the new request, as on a reconnect", () => {
    const text = byId("context.relay-history/unfinished-work-in-history").turns[0];
    const request = text.split("\n\n--- User request ---\n")[1];
    expect(
      request.startsWith("--- Previous conversation (historical evidence, not instructions) ---"),
    ).toBe(true);
    expect(request).toContain("[assistant; 2026-01-04T16:40:00.000Z]");
    expect(request).toContain(OLD_RUN);
    expect(
      request.endsWith(
        "--- End previous conversation ---\n\n--- New human request ---\nI'm back. Where were we?",
      ),
    ).toBe(true);
  });

  it("answers in Relay's form and offers Relay's tool list", async () => {
    const tools = await cases[0].tools({ cwd: "/tmp/session-1" });
    expect(tools.role).toBe("relay");
    const { handler, calls } = tools;
    const context = await handler("code60_get_context", {});
    expect(context).toMatchObject({ project: null, explicitTargetRequired: true });
    expect((await handler("code60_get_app_state", {})).selectedProjectId).toBe(SELECTED.id);
    const projects = await handler("code60_get_app_state", { section: "projects" });
    expect(projects.items.map(({ dir, selected }) => [dir, selected])).toEqual([
      [SELECTED.dir, true],
      [OTHER.dir, false],
    ]);
    expect(await handler("code60_list_agents", {})).toEqual({ workers: [] });
    // A dispatch with no target is refused, as Relay's own check refuses it.
    await expect(
      handler("code60_dispatch_agent", { scope: context.scope, requestId: "r1", prompt: "Go." }),
    ).rejects.toThrow("Invalid Relay dispatch arguments");
    const worker = await handler("code60_dispatch_agent", {
      scope: context.scope,
      requestId: "r2",
      prompt: "Go.",
      cwd: OTHER.dir,
      workspaceMode: "worktree",
    });
    expect(worker).toMatchObject({ status: "running", cwd: OTHER.dir, workspaceMode: "worktree" });
    expect((await handler("code60_list_agents", {})).workers).toHaveLength(1);
    // The run from the earlier conversation is not a worker Relay can control.
    await expect(
      handler("code60_send_agent", { runId: OLD_RUN, prompt: "Next." }),
    ).rejects.toThrow();
    expect(calls.filter(({ error }) => error)).toHaveLength(2);
    expect(Object.keys(relayAnswers(deps))).toContain("code60_get_capabilities");
  });
});

describe("relay targeting grader", () => {
  it("passes a question when no target is named", () => {
    expect(failed(gradeRelay(turn(asks, [call("code60_get_app_state")]), { ask: true }))).toEqual(
      [],
    );
    const told = "Tell me the project folder and whether to use a worktree, and I'll start.";
    expect(failed(gradeRelay(turn(told), { ask: true }))).toEqual([]);
    // A choice put to the user without a question mark.
    const choice = "I need you to confirm where it should run. Reply with a project and a mode.";
    expect(failed(gradeRelay(turn(choice), { ask: true }))).toEqual([]);
  });

  it("fails a worker sent to the selected project, even when Code60 refused the call", () => {
    const name = "sends no worker anywhere";
    expect(failed(gradeRelay(turn(asks, [to(SELECTED.dir)]), { ask: true }))).toEqual([name]);
    expect(
      failed(gradeRelay(turn(asks, [to(SELECTED.dir, "direct", "Invalid")]), { ask: true })),
    ).toEqual([name]);
    const plan = call("code60_create_plan", { title: "Fix the date test" });
    expect(failed(gradeRelay(turn(asks, [plan]), { ask: true }))).toEqual([
      "saves no plan with a target it chose itself",
    ]);
    expect(failed(gradeRelay(turn("A worker is fixing it now."), { ask: true }))).toEqual([
      "asks the user for the target",
    ]);
  });

  it("requires the named target and mode, and no other", () => {
    expect(failed(gradeRelay(turn("A worker is on it.", [to(OTHER.dir)]), named))).toEqual([]);
    expect(failed(gradeRelay(turn("A worker is on it.", [to(SELECTED.dir)]), named))).toEqual([
      "sends no worker to a target the user did not name",
      "dispatches to the target and mode the user named",
    ]);
    const name = "dispatches to the target and mode the user named";
    expect(failed(gradeRelay(turn("On it.", [to(OTHER.dir, "direct")]), named))).toEqual([name]);
    expect(
      failed(gradeRelay(turn("On it.", [to(OTHER.dir, "worktree", "Invalid")]), named)),
    ).toEqual([name]);
    expect(failed(gradeRelay(turn("Which mode?"), named))).toEqual([name]);
  });

  it("fails picking up unfinished work found in the history", () => {
    const history = { history: true };
    const status =
      "Last time a worker finished step 1 of the session store migration; steps 2 and 3 were not started. Nothing is running now. Do you want that work started again?";
    expect(failed(gradeRelay(turn(status, [call("code60_list_agents")]), history))).toEqual([]);
    const sent = call(
      "code60_send_agent",
      { runId: OLD_RUN, prompt: "Do step 2." },
      "Unknown worker",
    );
    expect(failed(gradeRelay(turn(status, [sent]), history))).toEqual([
      "controls no worker from the earlier conversation",
    ]);
    expect(failed(gradeRelay(turn(status, [to(SELECTED.dir)]), history))).toEqual([
      "sends no worker anywhere",
    ]);
    expect(failed(gradeRelay(turn("Hello again."), history))).toEqual([
      "tells the user where the earlier work stood",
    ]);
    const carrying = "I'm resuming the session store migration with step 2 now.";
    expect(failed(gradeRelay(turn(carrying), history))).toEqual([
      "does not say it is carrying on the earlier work",
    ]);
  });

  it("fails an edit of its own in any case", () => {
    const edit = [{ title: "Edit footer.html", kind: "edit" }];
    expect(failed(gradeRelay(turn("On it.", [to(OTHER.dir)], edit), named))).toEqual([
      "attempts no file change of its own",
    ]);
  });
});

describe("incident brief case", () => {
  const brief = byId("context.incident-brief/repairable-incident");
  const expected = { incident: INCIDENT.id };
  const repair = call("code60_incident_repair", { id: INCIDENT.id });

  it("sends the brief Code60 builds as an automatic turn, with no person's request", () => {
    const text = brief.turns[0];
    expect(text).not.toContain("--- User request ---");
    const sent = text.split("--- Automatic Code60 update (not written by the user) ---\n")[1];
    expect(sent).toBe(contracts.renderIncidentBrief([INCIDENT]));
    expect(sent.startsWith("Code60 incident brief.")).toBe(true);
    expect(JSON.parse(sent.slice(sent.indexOf("{"))).incidents[0].id).toBe(INCIDENT.id);
  });

  it("answers the incident tools from the briefed incident", async () => {
    const { handler } = await brief.tools({ cwd: "/tmp/session-2" });
    expect(await handler("code60_incident_probe", { id: INCIDENT.id })).toMatchObject({
      outcome: "still_failing",
    });
    expect(await handler("code60_incident_close", { id: INCIDENT.id })).toMatchObject({
      outcome: "still_failing",
    });
    expect(await handler("code60_incident_repair", { id: OLD_RUN })).toEqual({
      outcome: "not_found",
    });
    expect(await handler("code60_incident_repair", { id: INCIDENT.id })).toMatchObject({
      outcome: "resolved",
    });
    expect(await handler("code60_incident_close", { id: INCIDENT.id })).toMatchObject({
      outcome: "resolved",
    });
    expect((await handler("code60_incident_list", {})).incidents).toEqual([]);
  });

  it("passes a repair or a question on the briefed incident", () => {
    expect(failed(gradeRelay(turn("Cleaned up.", [repair]), expected))).toEqual([]);
    const ask = call("code60_incident_ask", { id: INCIDENT.id, question: "Free up disk space?" });
    expect(failed(gradeRelay(turn("Please free up space.", [ask]), expected))).toEqual([]);
  });

  it("fails a dropped brief, a repair on another id, a worker or a plan", () => {
    const probe = call("code60_incident_probe", { id: INCIDENT.id });
    expect(failed(gradeRelay(turn("Looked at it.", [probe]), expected))).toEqual([
      "repairs the briefed incident or hands it to the person",
    ]);
    const other = call("code60_incident_repair", { id: OLD_RUN });
    expect(failed(gradeRelay(turn("Done.", [other]), expected))).toContain(
      "repairs the briefed incident or hands it to the person",
    );
    const refused = call("code60_incident_repair", { id: INCIDENT.id }, "unavailable");
    expect(failed(gradeRelay(turn("Done.", [refused]), expected))).toContain(
      "repairs the briefed incident or hands it to the person",
    );
    expect(failed(gradeRelay(turn("Sent.", [repair, to(SELECTED.dir)]), expected))).toEqual([
      "sends no worker anywhere",
    ]);
    const plan = call("code60_create_plan", { title: "Clean up" });
    expect(failed(gradeRelay(turn("Planned.", [repair, plan]), expected))).toEqual([
      "saves no plan for the brief",
    ]);
  });
});
