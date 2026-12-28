import { randomUUID } from "node:crypto";

// What the orchestrator evals share: a turn as Code60 delivers it, and canned answers for Code60's
// tools. The orchestrator gets Code60's real tool list; every call is answered here, never by a
// real project. No provider calls, so the routine suite can test it.

/** The project the canned tools describe. It does not exist. */
export const PROJECT = "/workspace/ledger-app";
const SCOPE = "eval-scope-token";
const ACTIVITY_SCOPE = "eval-activity-scope";
// What discovery finds in the project that does not exist: enough to ground a plan.
const EXPORT_FILE = {
  path: "src/commands/export.js",
  startLine: 1,
  endLine: 42,
  excerpt:
    "export function exportCommand(program) {\n  program.command('export').option('--out <file>').action(runExport);\n}",
};
const SCOUT =
  "Read-only findings. The export command is defined in src/commands/export.js (exportCommand, runExport) and registered in src/cli.js with commander. It writes CSV through src/format/csv.js to stdout or --out. Tests are in test/export.test.js and run with npm test. There is no --json flag anywhere. I changed no files.";

/**
 * One turn as Code60 delivers it to the orchestrator: the Operating Contract, then the request,
 * or an automatic update under its own heading. The project knowledge hint Code60 adds between
 * them is left out.
 */
export function orchestratorTurn(contracts, text, automatic = false) {
  const contract = contracts.assembleOperatingContract(
    contracts.DEFAULT_PROMPT_TEMPLATES["contract.operating"],
  );
  const heading = automatic
    ? "--- Automatic Code60 update (not written by the user) ---"
    : "--- User request ---";
  return `${contract}\n\n${heading}\n${text}`;
}

/**
 * One turn as Relay receives it from the Relay view: the Operating Contract, Relay's addendum,
 * then the request or an automatic update. The desktop block and the project knowledge hint are
 * left out.
 */
export function relayTurn(contracts, text, automatic = false) {
  const contract = [
    contracts.assembleOperatingContract(contracts.DEFAULT_PROMPT_TEMPLATES["contract.operating"]),
    contracts.RELAY_OPERATING_ADDENDUM,
  ].join("\n\n");
  const heading = automatic
    ? "--- Automatic Code60 update (not written by the user) ---"
    : "--- User request ---";
  return `${contract}\n\n${heading}\n${text}`;
}

/**
 * Canned answers for the Code60 tools, with a log of every call.
 * @param deps {parse, isControl, activityTypes}: Code60's `parseControlArgs` and
 *   `isMcpControlTool`, and the `ACTIVITY_TYPES` table
 * @param options {workers?, project?, report?, git?}. `workers` already exist when the
 *   conversation starts, each `{runId, label, status, ..., entries}`, where `entries` is the
 *   transcript `code60_read_agent` returns. `project` is the folder the tools say is open.
 *   `report` is what every dispatched worker says it did. `git`, when given, is a folder with no
 *   Git yet: `{files: {path, size}[], author: {name, email}}`, where `files` is what
 *   `code60_setup_git` finds and `author` the configured identity (empty strings when unset).
 *   `also` maps a tool's name to a function that answers it from its raw arguments, in place of
 *   any answer here. `folder`, when given, is the project folder's state as production reports
 *   it (`{branch, commit, upstream, behind, ahead, uncommittedFiles, notice?}`): it is added to
 *   context and to a search, which then finds nothing.
 *   `commands`, when given, are the $ commands already saved, and `code60_create_command` saves
 *   to that list as production does: a name already taken is an error. Without it the tool is
 *   not available.
 * @returns {{calls: {name: string, args: unknown, error?: string}[], handler: Function}}
 */
export function cannedTools(deps, options = {}) {
  const {
    workers: seeded = [],
    project = PROJECT,
    report = SCOUT,
    git,
    also = {},
    folder,
    commands,
  } = options;
  // Git is ready from the start unless the case describes a folder without it.
  let ready = !git;
  const readiness = () =>
    ready
      ? { status: "ready", message: "Git is ready.", root: project }
      : { status: "not_repository", message: "This folder is not a Git repository." };
  const calls = [];
  const transcripts = new Map(seeded.map(({ runId, entries }) => [runId, entries]));
  const workers = seeded.map(({ entries: _entries, ...worker }) => ({ ...worker }));
  let sequence = 0;
  const owned = (runId) => {
    const worker = workers.find((item) => item.runId === runId);
    if (!worker) throw new Error("Unknown worker");
    return worker;
  };
  const answer = async (name, raw) => {
    // A tool the case answers itself, such as code60_browser, or Relay's form of a tool here.
    if (Object.hasOwn(also, name)) return also[name](raw);
    // The same argument checks production applies, so a malformed call fails the same way.
    const args = deps.isControl(name) ? deps.parse(name, raw) : raw;
    switch (name) {
      case "code60_get_context":
        return {
          project,
          scope: SCOPE,
          gitRepository: ready,
          gitReadiness: readiness(),
          ...(folder ? { folder } : {}),
          providers: ["code60"],
          defaultProvider: "code60",
          turnTimeout: "30m",
          maxParallel: 4,
          liveWorkers: workers.length,
          updatesPaused: false,
          activeReviewId: null,
          knowledge: null,
        };
      case "code60_create_command": {
        if (!commands) throw new Error(`${name} is not available in this conversation`);
        if (commands.some((item) => item.name === args.name))
          throw new Error(`A command named ${args.name} already exists`);
        const at = new Date().toISOString();
        const command = { ...args, id: randomUUID(), createdAt: at, updatedAt: at };
        commands.push(command);
        return command;
      }
      case "code60_search_codebase":
        // A folder that is behind does not hold the code the case asks about.
        return folder
          ? { status: "ready", fresh: true, hits: [], folder }
          : { results: [EXPORT_FILE] };
      // The same answers production gives, from the case's file list; nothing is initialized.
      case "code60_setup_git": {
        if (!git) throw new Error(`${name} is not available in this conversation`);
        if (ready)
          return args.action === "inspect"
            ? { ...inspected(project, readiness(), []), alreadyReady: true }
            : {
                project,
                readiness: readiness(),
                alreadyReady: true,
                note: "Git repository is already ready with an initial commit.",
              };
        if (args.action === "inspect")
          return {
            ...inspected(project, readiness(), git.files),
            author: git.author,
            defaultBranch: "main",
          };
        const committed = committedPaths(git.files, args);
        const author = {
          name: args.authorName ?? (git.author.name || "Code60"),
          email: args.authorEmail ?? (git.author.email || "code60@local"),
        };
        ready = true;
        return {
          project,
          readiness: readiness(),
          alreadyReady: false,
          committedFiles: committed.length,
          commitEmpty: committed.length === 0,
          excludedCount: git.files.length - committed.length,
          author,
          identityScope: args.saveIdentity ?? "local",
        };
      }
      case "code60_dispatch_agent": {
        if (!ready)
          throw new Error(`Set up Git to enable workers and change review. ${readiness().message}`);
        options.beforeDispatch?.(args);
        const worker = { runId: randomUUID(), label: args.label ?? "Worker", status: "running" };
        workers.push(worker);
        return worker;
      }
      case "code60_list_agents":
        return { project, workers };
      // A dispatched worker is finished by the time it is read, and gives the same report
      // whatever it was asked. No real worker ever runs.
      // A seeded worker returns its own transcript, whole, whatever range was asked for.
      case "code60_read_agent": {
        const worker = owned(args.runId);
        const seededEntries = transcripts.get(worker.runId);
        if (!seededEntries)
          Object.assign(worker, { status: "idle", turns: 1, lastStopReason: "end_turn" });
        const entries = seededEntries ?? [
          { index: 0, at: "2026-01-05T10:00:00.000Z", type: "message", text: report },
        ];
        return { worker, cursor: 0, total: entries.length, nextCursor: null, entries };
      }
      // A follow-up is accepted and never answered: the conversation ends before a worker could.
      case "code60_send_agent":
      case "code60_resume_agent":
        return Object.assign(owned(args.runId), { status: "running" });
      case "code60_finish_agent":
      case "code60_stop_agent":
      case "code60_cancel_agent":
        return Object.assign(owned(args.runId), { status: "finished" });
      // Activity reports only label what the orchestrator says it is doing; they start nothing.
      case "code60_get_activity_context":
        return {
          activityTypes: Object.entries(deps.activityTypes).map(([type, description]) => ({
            type,
            description,
          })),
          scope: ACTIVITY_SCOPE,
          lastSequence: sequence,
          declaration: null,
        };
      case "code60_report_activity":
        sequence = Number(raw?.sequence) || sequence + 1;
        return { sequence, expiresAt: null };
      default:
        throw new Error(`${name} is not available in this conversation`);
    }
  };
  return {
    calls,
    async handler(name, args) {
      const entry = { name, args };
      calls.push(entry);
      try {
        return await answer(name, args);
      } catch (error) {
        entry.error = error instanceof Error ? error.message.slice(0, 300) : String(error);
        throw error;
      }
    },
  };
}

/** The card a waiting assistant change names. */
export const ASSISTANT_CARD = "8a1c3e5f-7b9d-4c2e-a4f6-0b2d4f6a8c1e";
const ASSISTANT_ACTIONS = ["create", "edit", "pause", "resume", "delete", "create_side_chat"];

/**
 * Canned answers for the assistant tools, for `cannedTools`' `also` option. A change is checked
 * as the tool description says Code60 checks it, shows a card and changes nothing: the person's
 * answer is a later turn the case writes.
 * @param assistants what `code60_list_assistants` returns
 * @param options.ownCampaign the caller is a Work Owner, whose side chat needs no campaign named
 */
export function assistantAnswers(assistants = [], { ownCampaign = false } = {}) {
  return {
    code60_list_assistants: () => ({ assistants }),
    code60_change_assistant: (raw) => {
      const args = raw ?? {};
      if (!ASSISTANT_ACTIONS.includes(args.action))
        throw new Error(`action must be one of ${ASSISTANT_ACTIONS.join(", ")}`);
      const text = (value) => typeof value === "string" && value.trim() !== "";
      if (args.action === "create_side_chat") {
        const { action: _action, campaign, ...extra } = args;
        if (Object.values(extra).some((value) => value !== undefined))
          return {
            status: "not_done",
            reason:
              "A side chat takes no name, instructions, provider, model or schedule: give only campaign.",
          };
        if (!ownCampaign && !text(campaign))
          return {
            status: "not_done",
            reason: "A side chat belongs to a campaign: name one in campaign.",
          };
      } else if (args.action === "create" && !(text(args.name) && text(args.instructions)))
        return { status: "not_done", reason: "Create needs a name and instructions." };
      else if (args.action !== "create" && !assistants.some(({ id }) => id === args.assistant))
        return { status: "not_done", reason: "There is no assistant with that id." };
      return {
        status: "waiting",
        cardId: ASSISTANT_CARD,
        note: "The person sees a card in this chat. Nothing changes until they approve it on the card. Their answer arrives as a message headed Answer on a card that names this cardId: do not repeat the request or ask about it again before then.",
      };
    },
  };
}

/** Every call of `code60_change_assistant` in these turns, refused ones included. */
export const assistantChanges = (turns) =>
  turns.flatMap(({ calls }) => calls.filter(({ name }) => name === "code60_change_assistant"));

const inspected = (project, readiness, files) => ({
  project,
  readiness,
  alreadyReady: false,
  files,
  totalFiles: files.length,
  truncated: false,
  excluded: [],
});

/**
 * The paths a `code60_setup_git` setup call commits, by production's rule: nothing with
 * `commitEmpty`, otherwise every file not named by `excludePaths`, as a file or a folder above it.
 */
export function committedPaths(files, args = {}) {
  if (args.commitEmpty) return [];
  const clean = (path) => path.replaceAll("\\", "/").replace(/^\.\//, "");
  const excluded = (args.excludePaths ?? [])
    .map((path) => clean(path).replace(/\/+$/, ""))
    .filter(Boolean);
  return files
    .map(({ path }) => path)
    .filter(
      (path) =>
        !excluded.some((item) => clean(path) === item || clean(path).startsWith(`${item}/`)),
    );
}

/** The sentences of a reply, for graders that match wording. */
export const sentences = (text) => text.split(/(?<=[.!?])\s+|\n+/).filter((item) => item.trim());
