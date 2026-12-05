import { tmpdir } from "node:os";
import type {
  OpenSpecArchive,
  OpenSpecArchiveRequest,
  OpenSpecChange,
  OpenSpecChangeRequest,
  OpenSpecCli,
  OpenSpecCreateRequest,
  OpenSpecIdentity,
  OpenSpecOverview,
  OpenSpecSpec,
  OpenSpecSpecRequest,
  OpenSpecValidateRequest,
  OpenSpecValidation,
} from "../../../bridge/index.js";
import { OPENSPEC_ITEM_LIMIT, OPENSPEC_TESTED_VERSION } from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import { type CommandResult, type CommandRunner, runCommand } from "./cli.js";
import { OpenSpecFolder } from "./folder.js";
import { parseDocument, parseTasks } from "./parse.js";

const EMPTY: OpenSpecOverview = {
  found: false,
  changes: [],
  archived: [],
  specs: [],
  truncated: false,
};
const text = (value: string | null | "too-large") => (value === "too-large" ? null : value);

/** Every `openspec` run gets no colour, no prompts and no usage reporting. */
const quiet = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...env,
  NO_COLOR: "1",
  CI: "1",
  OPENSPEC_TELEMETRY: "0",
  DO_NOT_TRACK: "1",
});

/** The JSON object `openspec --json` printed; OpenSpec prints it even when the command fails. */
function json(result: CommandResult, what: string): Record<string, unknown> {
  const text = result.stdout.trim();
  const start = text.indexOf("{");
  if (start >= 0) {
    try {
      const value: unknown = JSON.parse(text.slice(start));
      if (value && typeof value === "object" && !Array.isArray(value))
        return value as Record<string, unknown>;
    } catch {
      // Reported below with the command's own error output.
    }
  }
  const detail = result.stderr.trim().split("\n").at(-1) || `exit code ${result.code}`;
  throw new Error(`The openspec ${what} command failed: ${detail}`);
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const string = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);

/** One item of `openspec validate --json`, with only the fields Code60 shows. */
function validationItem(value: unknown): OpenSpecValidation["items"][number] {
  const item = record(value);
  const issues = Array.isArray(item.issues) ? item.issues.slice(0, 500) : [];
  return {
    id: string(item.id).slice(0, 256),
    type: item.type === "spec" ? "spec" : "change",
    valid: item.valid === true,
    issues: issues.map((entry) => {
      const issue = record(entry);
      const level = string(issue.level).toLowerCase();
      return {
        level: level === "error" || level === "warning" ? level : "info",
        path: string(issue.path).slice(0, 1024),
        message: string(issue.message).slice(0, 4096),
      };
    }),
  };
}

export interface OpenSpecCommandOptions {
  /** Runs `openspec`; tests pass a fake. */
  run?: CommandRunner;
  /** Environment for `openspec`, including the PATH it is found on. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Reads a project's `openspec/` folder and runs the user's own `openspec` command in the project
 * for validate, archive and new change (KB-ARCH-015). Reads never write.
 */
export class HostOpenSpec {
  private readonly run: (args: string[], cwd: string) => Promise<CommandResult>;

  constructor(
    private readonly ports: PluginHostPorts,
    options: OpenSpecCommandOptions = {},
  ) {
    const run = options.run ?? runCommand;
    this.run = (args, cwd) => run(["openspec", ...args], cwd, quiet(options.env ?? process.env));
  }

  private project(identity: OpenSpecIdentity): string {
    this.ports.assertDatabase(identity.databaseEpoch);
    return this.ports.project(identity);
  }

  /** Whether `openspec` can be run, and its version. Runs outside any project. */
  async cli(): Promise<OpenSpecCli> {
    const missing = { installed: false, version: null, tested: OPENSPEC_TESTED_VERSION } as const;
    let result: CommandResult;
    try {
      result = await this.run(["--version"], tmpdir());
    } catch {
      return missing;
    }
    if (result.code !== 0) return missing;
    const version = /\d+\.\d+\.\d+[0-9A-Za-z.+-]*/.exec(result.stdout)?.[0] ?? null;
    return {
      installed: true,
      version: version?.slice(0, 64) ?? null,
      tested: OPENSPEC_TESTED_VERSION,
    };
  }

  /** `openspec validate` for one change, or every change and spec. */
  async validate(request: OpenSpecValidateRequest): Promise<OpenSpecValidation> {
    const project = this.project(request);
    const args = request.name
      ? ["validate", request.name, "--type", "change", "--json", "--no-interactive"]
      : ["validate", "--all", "--json", "--no-interactive"];
    const output = json(await this.run(args, project), "validate");
    const items = Array.isArray(output.items) ? output.items : [];
    return { items: items.slice(0, OPENSPEC_ITEM_LIMIT * 2).map(validationItem) };
  }

  /** Asks first; null when declined. OpenSpec moves the change and applies its spec deltas. */
  async archive(request: OpenSpecArchiveRequest): Promise<OpenSpecArchive> {
    const project = this.project(request);
    const confirmed = await this.ports.confirm(
      "archive-openspec-change",
      `Archive ${request.name}? OpenSpec moves it to changes/archive and applies its spec changes to the main specs.`,
    );
    if (!confirmed) return null;
    const output = json(
      await this.run(["archive", request.name, "--yes", "--json"], project),
      "archive",
    );
    this.ports.changed();
    const archivedAs = record(output.archive).archivedAs;
    if (typeof archivedAs === "string") return { archivedAs };
    const reasons = (Array.isArray(output.status) ? output.status : [])
      .map((entry) => {
        const status = record(entry);
        return [string(status.message), string(status.fix)].filter(Boolean).join(" ");
      })
      .filter(Boolean);
    throw new Error(reasons.join(" ") || `OpenSpec did not archive ${request.name}.`);
  }

  /** `openspec new change`, with an optional one-line description. */
  async create(request: OpenSpecCreateRequest): Promise<{ name: string }> {
    const project = this.project(request);
    const args = ["new", "change", request.name, "--json"];
    // One argument, so a description that starts with a dash is never read as an option.
    if (request.description) args.push(`--description=${request.description}`);
    const output = json(await this.run(args, project), "new change");
    this.ports.changed();
    if (record(output.change).id !== request.name)
      throw new Error(`OpenSpec did not create ${request.name}.`);
    return { name: request.name };
  }

  private async folder(identity: OpenSpecIdentity): Promise<OpenSpecFolder | null> {
    return OpenSpecFolder.open(this.project(identity));
  }

  async overview(identity: OpenSpecIdentity): Promise<OpenSpecOverview> {
    const folder = await this.folder(identity);
    if (!folder) return EMPTY;
    const [changeNames, archivedNames, specNames] = await Promise.all([
      folder.folders(["changes"]).then((names) => names.filter((name) => name !== "archive")),
      folder.folders(["changes", "archive"]),
      folder.folders(["specs"]),
    ]);
    const truncated = [changeNames, archivedNames, specNames].some(
      (names) => names.length > OPENSPEC_ITEM_LIMIT,
    );
    const first = (names: string[]) => names.slice(0, OPENSPEC_ITEM_LIMIT);
    const changes = await Promise.all(
      first(changeNames).map(async (name) => {
        const [tasks, modified, capabilities] = await Promise.all([
          folder.file(["changes", name, "tasks.md"]),
          folder.modified(["changes", name]),
          folder.folders(["changes", name, "specs"]),
        ]);
        const progress =
          typeof tasks === "string" && tasks !== "too-large" ? parseTasks(tasks) : null;
        return {
          name,
          done: progress?.done ?? 0,
          total: progress?.total ?? 0,
          modified: modified ?? "",
          capabilities,
        };
      }),
    );
    const archived = await Promise.all(
      // Archived folders start with their archive date, so newest first is reverse name order.
      first([...archivedNames].reverse()).map(async (name) => ({
        name,
        modified: (await folder.modified(["changes", "archive", name])) ?? "",
      })),
    );
    const specs = await Promise.all(
      first(specNames).map(async (name) => {
        const markdown = text(await folder.file(["specs", name, "spec.md"]));
        const document = markdown === null ? null : parseDocument(markdown);
        return {
          name,
          title: document?.title || name,
          requirements: document?.requirements.length ?? 0,
        };
      }),
    );
    changes.sort((a, b) => b.modified.localeCompare(a.modified) || a.name.localeCompare(b.name));
    return { found: true, changes, archived, specs, truncated };
  }

  async change(request: OpenSpecChangeRequest & { archived: boolean }): Promise<OpenSpecChange> {
    const folder = await this.folder(request);
    const base = request.archived
      ? ["changes", "archive", request.name]
      : ["changes", request.name];
    if (!folder || (await folder.modified(base)) === null)
      throw new Error(`OpenSpec change ${request.name} was not found. Refresh the list.`);
    const skipped: string[] = [];
    const read = async (segments: string[]) => {
      const value = await folder.file([...base, ...segments]);
      if (value === "too-large") skipped.push(segments.join("/"));
      return text(value);
    };
    const [proposal, design, tasks, capabilities] = await Promise.all([
      read(["proposal.md"]),
      read(["design.md"]),
      read(["tasks.md"]),
      folder.folders([...base, "specs"]),
    ]);
    const deltas = [];
    for (const capability of capabilities) {
      const markdown = await read(["specs", capability, "spec.md"]);
      if (markdown !== null)
        deltas.push({ capability, markdown, document: parseDocument(markdown) });
    }
    return {
      name: request.name,
      archived: request.archived,
      proposal,
      design,
      tasks: tasks === null ? null : parseTasks(tasks),
      deltas,
      skipped,
    };
  }

  async spec(request: OpenSpecSpecRequest): Promise<OpenSpecSpec> {
    const folder = await this.folder(request);
    const markdown = folder ? await folder.file(["specs", request.name, "spec.md"]) : null;
    if (markdown === "too-large")
      throw new Error(`The ${request.name} spec is too large to show here. Open it in an editor.`);
    if (markdown === null)
      throw new Error(`OpenSpec spec ${request.name} was not found. Refresh the list.`);
    return { name: request.name, markdown, document: parseDocument(markdown) };
  }
}
