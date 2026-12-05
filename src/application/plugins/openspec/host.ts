import type {
  OpenSpecChange,
  OpenSpecChangeRequest,
  OpenSpecIdentity,
  OpenSpecOverview,
  OpenSpecSpec,
  OpenSpecSpecRequest,
} from "../../../bridge/index.js";
import { OPENSPEC_ITEM_LIMIT } from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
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

/** Reads a project's `openspec/` folder (KB-ARCH-015). Nothing here writes. */
export class HostOpenSpec {
  constructor(private readonly ports: PluginHostPorts) {}

  private async folder(identity: OpenSpecIdentity): Promise<OpenSpecFolder | null> {
    this.ports.assertDatabase(identity.databaseEpoch);
    return OpenSpecFolder.open(this.ports.project(identity));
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
