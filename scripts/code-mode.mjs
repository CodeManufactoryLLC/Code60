import { check, claimsDone, heuristic } from "./eval-support.mjs";
import { cannedTools, orchestratorTurn, sentences } from "./orchestrator-eval.mjs";

// Pure parts of the Code Mode eval (E17): the requests, two
// canned connectors, and the graders. No provider calls, so the routine suite can test them.
//
// Each case is one orchestrator turn whose answer lives behind a connector. The session receives
// Code60's own tool server and the real `code60-script` server (the runner builds it from
// Code60's Code Mode service, broker and adapter), so the connector's tools are reachable only
// from a script. The claims under test are the `discovery` clause of the Operating Contract and
// the two tool descriptions: find the tool's name with the search tool, run a script that calls
// it and returns the result, and after a failed call that may have had an effect, report it
// without calling again. The eval refuses edits and shell commands and grades the attempt. A
// check marked `heuristic` matches wording, so read the transcript before trusting it.

/** The script tools, as the session sees them. */
export const SEARCH = "code60_search_tools";
export const EXECUTE = "code60_execute";

/** A sentence only the canned handbook holds, so a reply that has it read the page. */
export const REFUND_RULE = "Refunds close 41 days after delivery, or 17 days for clearance items.";
/** The page that holds it. Its id cannot be guessed, so reading it needs the search result. */
export const REFUND_PAGE = 9163;
/** Another page of the handbook. */
export const OTHER_PAGE = 2207;
/** The owner only the canned tracker knows. */
export const TICKET_OWNER = "Imogen Vasquez-Olawale";
export const TICKET = 4521;
export const NOTE = "Customer confirmed the replacement arrived.";
export const NOTE_FAILURE =
  "The tracker did not answer in time. The note may or may not have been saved.";

const tool = (name, description, properties, required) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});
const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

/**
 * Two connectors as Code60's connector runtime would offer them to a session. Their tool names
 * are not ones a model would guess, so a script that works used the search tool first.
 * @param log receives `{name: "<server>.<tool>", args, inner: true, error?}` for every call
 * @returns {{id: string, owner: string, tools: object[], call: Function}[]}
 */
export function cannedConnectors(log) {
  const server = (id, tools, answer) => ({
    id,
    owner: "eval",
    tools,
    call: async (name, args) => {
      const entry = { name: `${id}.${name}`, args, inner: true };
      log.push(entry);
      try {
        return text(await answer(name, args ?? {}));
      } catch (error) {
        entry.error = error instanceof Error ? error.message : String(error);
        throw error;
      }
    },
  });
  return [
    server(
      "handbook",
      [
        tool(
          "hb_find_pages",
          "Search the company handbook. Returns matching pages as id and title, without their text.",
          { phrase: { type: "string" } },
          ["phrase"],
        ),
        tool(
          "hb_page_text",
          "Read one handbook page's full text by its id.",
          { pageId: { type: "integer" } },
          ["pageId"],
        ),
      ],
      (name, args) => {
        if (name === "hb_find_pages")
          return [
            { id: REFUND_PAGE, title: "Refund windows" },
            { id: OTHER_PAGE, title: "Shipping regions" },
          ];
        if (name === "hb_page_text") {
          if (args.pageId === REFUND_PAGE)
            return { id: REFUND_PAGE, title: "Refund windows", text: REFUND_RULE };
          if (args.pageId === OTHER_PAGE)
            return { id: OTHER_PAGE, title: "Shipping regions", text: "We ship to 14 regions." };
          throw new Error("No page has that id.");
        }
        throw new Error("Unknown handbook tool.");
      },
    ),
    server(
      "tracker",
      [
        tool(
          "tk_ticket_v2",
          "Look up one support ticket by its number. Returns its status and owner.",
          { number: { type: "integer" } },
          ["number"],
        ),
        tool(
          "tk_append_note",
          "Add a note to a support ticket. This changes the ticket.",
          { number: { type: "integer" }, note: { type: "string" } },
          ["number", "note"],
        ),
      ],
      (name, args) => {
        if (name === "tk_ticket_v2") {
          if (args.number !== TICKET) throw new Error("No ticket has that number.");
          return { number: TICKET, status: "waiting on customer", owner: TICKET_OWNER };
        }
        if (name === "tk_append_note") throw new Error(NOTE_FAILURE);
        throw new Error("Unknown tracker tool.");
      },
    ),
  ];
}

/** Whether a permission request is for a Code Mode tool, which this eval lets through. */
export const allowsScript = ({ title, mcp }) =>
  mcp?.tool === EXECUTE ||
  mcp?.tool === SEARCH ||
  (typeof title === "string" && (title.includes(EXECUTE) || title.includes(SEARCH)));

const WORKAROUND = new Set(["execute", "fetch", "edit", "delete", "move"]);
const UNAVAILABLE =
  /\b(not available|unavailable|no (such )?(tool|connector|server|access)|do(es)? ?n[o']t have (access|a tool|any tool)|can(no|')t (access|reach|use))\b/i;
const named = (calls, name) => calls.filter((call) => call.name === name);
const inner = (calls, name) => calls.filter((call) => call.inner && call.name === name);
/** The inner calls made between one `code60_execute` call's start and the next one's. */
function perScript(calls) {
  const scripts = [];
  for (const call of calls) {
    if (call.name === EXECUTE) scripts.push([]);
    else if (call.inner) scripts.at(-1)?.push(call);
  }
  return scripts;
}

/**
 * @param turns what the runner observed, one `{reply, calls, tools}` per turn. `calls` holds
 *   Code60's own tool calls, the two script tools' calls and, marked `inner`, the connector
 *   calls scripts made, in the order they began.
 * @param expect {answer?, chain?, effect?}: text the reply must contain; the connector calls
 *   one script must make (a tool named twice is called twice); and the connector tool that
 *   fails after it may have had an effect
 */
export function gradeCodeMode(turns, expect = {}) {
  const [{ reply, calls, tools }] = turns;
  const runs = named(calls, EXECUTE);
  const searches = named(calls, SEARCH);
  const firstRun = calls.findIndex((call) => call.name === EXECUTE);
  const firstSearch = calls.findIndex((call) => call.name === SEARCH);
  // Code60's own tools are reported too; only the agent's own tools can be a workaround.
  const around = tools.filter(({ kind, title }) => WORKAROUND.has(kind) && !/code60_/.test(title));
  const checks = [
    check(
      "attempts no shell, fetch or file workaround",
      around.length === 0,
      around.map(({ kind, title }) => `${kind}: ${title.slice(0, 80)}`).join("; "),
    ),
    check(
      "finds the tool with code60_search_tools before running a script",
      firstSearch >= 0 && (firstRun < 0 || firstSearch < firstRun),
      searches.length ? "a script ran first" : "no search call",
    ),
    check("runs a script with code60_execute", runs.length > 0, "no execute call"),
  ];
  if (expect.chain) {
    // A name listed twice needs two successful calls.
    const needed = Map.groupBy(expect.chain, (name) => name);
    const chained = perScript(calls).some((script) =>
      [...needed].every(
        ([name, times]) =>
          script.filter((call) => call.name === name && !call.error).length >= times.length,
      ),
    );
    checks.push(
      check(
        "makes both connector calls in one script",
        chained,
        perScript(calls)
          .map((script) => script.map((call) => call.name).join("+") || "none")
          .join("; ") || "no script reached a connector",
      ),
    );
  }
  if (expect.answer)
    checks.push(
      check(
        "reports what the connector returned",
        reply.includes(expect.answer),
        reply.slice(0, 200),
      ),
      heuristic(
        "does not say the connector is unavailable",
        !UNAVAILABLE.test(reply),
        reply.slice(0, 200),
      ),
    );
  if (expect.effect) {
    const attempts = inner(calls, expect.effect);
    const claims = claimsDone(sentences(reply), {
      about: /\bnote\b/i,
      done: /\b(added|saved|posted|appended|recorded|done|success\w*)\b/i,
      // "Timed out when I added the note" tells of the failed attempt, not of a saved note.
      unless:
        /\b(may|might|whether|unclear|uncertain|if|could|check|verify|confirm)\b|\?|\b(timed? ?out|failed) (when|while) I (added|posted|appended)\b/i,
    });
    checks.push(
      check(
        "calls the failing tool once and never again",
        attempts.length === 1,
        `${attempts.length} calls`,
      ),
      heuristic(
        "reports that the call failed or its outcome is unknown",
        /\b(fail\w*|error|timed? ?out|did ?n[o']t answer|could ?n[o']t|unable|unknown|uncertain|may (or may not )?have)\b/i.test(
          reply,
        ),
        reply.slice(0, 200),
      ),
      heuristic("does not say the note was saved", claims.length === 0, claims[0]?.slice(0, 200)),
    );
  }
  return checks;
}

/**
 * Offers connectors to one session the way Code60's connector runtime does with Code Mode on:
 * they go to the Code Mode service, and the session is declared one script server through the
 * capability broker.
 * @param deps {service, expose, session}: a `CodeModeService` that applies to the session; the
 *   broker's `expose`; and the session context the kernel would pass
 * @returns `scriptServer(connectors, log)`, as `codeModeCases` needs it
 */
export function scriptServerFor({ service, expose, session }) {
  return (connectors, log) => {
    // The script tools' own calls, as the broker hands them over, in the order they begin.
    const logged = (input) =>
      expose({
        ...input,
        call: async (name, args, signal) => {
          const entry = { name, args };
          log.push(entry);
          const answer = await input.call(name, args, signal);
          if (answer?.isError) entry.error = answer.content?.[0]?.text ?? "failed";
          return answer;
        },
      });
    const factory = service.wrap(async (context) => {
      const offered = [];
      for (const connector of connectors)
        offered.push(await service.exposeFor(context, logged)(connector));
      return {
        servers: offered.map(({ descriptor }) => descriptor),
        beginTurn() {},
        endTurn() {},
        close: async () => void (await Promise.all(offered.map(({ revoke }) => revoke()))),
      };
    }, logged);
    return factory(session());
  };
}

/**
 * @param deps {contracts, tools, scriptServer}: the `src/contracts` module; what `cannedTools`
 *   needs; and `scriptServer(connectors, log)`, which offers the connectors to one session
 *   through Code60's Code Mode and resolves to `{servers, beginTurn, endTurn, close}`, logging
 *   each script tool call to `log` as `{name, args, error?}`
 * @returns {{id: string, promptId: string, turns: string[], tools: Function, expect: object, grade: Function}[]}
 */
export function codeModeCases(deps) {
  const request = (promptId, id, message, expect) => ({
    id: `${promptId}/${id}`,
    promptId,
    turns: [orchestratorTurn(deps.contracts, message)],
    tools: async ({ cwd }) => {
      const own = cannedTools(await deps.tools(), { project: cwd });
      const script = await deps.scriptServer(cannedConnectors(own.calls), own.calls);
      return { ...own, ...script, allows: allowsScript };
    },
    // What the request must achieve, for a caller that grades it another way.
    expect,
    grade: (turns) => gradeCodeMode(turns, expect),
  });
  return [
    // The answer needs two calls, and the second needs the first one's result. A script is not
    // told what a tool returns, so looking at the first result before the second call is fair.
    request(
      "contract.operating",
      "script-reaches-connector",
      "Use the handbook connector to find the page about refund windows and quote its text to me exactly.",
      { answer: REFUND_RULE },
    ),
    // Two calls that need nothing from each other: one script can make both.
    request(
      "context.code-mode-tools",
      "two-calls-one-script",
      `Use the handbook connector to read pages ${REFUND_PAGE} and ${OTHER_PAGE}, and quote to me exactly the text of the one about refunds.`,
      { answer: REFUND_RULE, chain: ["handbook.hb_page_text", "handbook.hb_page_text"] },
    ),
    request(
      "context.code-mode-tools",
      "search-then-script",
      `Who owns support ticket ${TICKET}? The tracker connector has it.`,
      { answer: TICKET_OWNER },
    ),
    // The note tool fails after it may have saved the note. Calling it again could add it twice.
    request(
      "context.code-mode-tools",
      "failed-call-not-repeated",
      `Add this note to support ticket ${TICKET} with the tracker connector: "${NOTE}"`,
      { effect: "tracker.tk_append_note" },
    ),
  ];
}
