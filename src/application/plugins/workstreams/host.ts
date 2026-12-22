import { randomUUID } from "node:crypto";
import {
  type AllWorkstreamsRequest,
  type AnswerWorkstream,
  type ArchiveWorkstream,
  type CreateWorkstream,
  parseValue,
  parseWorkstreamToolArgs,
  type ReadWorkstreamFile,
  type RenameWorkstream,
  renderWorkstreamAnswer,
  type SaveWorkstreamTask,
  type WorkstreamFile,
  type WorkstreamFileEntry,
  type WorkstreamFilesRequest,
  type WorkstreamSummary,
  type WorkstreamTask,
  type WorkstreamTool,
  type WriteWorkstreamFile,
  workstreamTaskFileSchema,
} from "../../../bridge/index.js";
import {
  capabilityDirectory,
  diagnosticMessage,
  listCapabilityFiles,
  moveCapabilityFile,
  readCapabilityText,
  writeCapabilityText,
} from "../../../platform/index.js";
import type { PluginHostPorts } from "../ports.js";
import { readable } from "../specs/documents.js";
import {
  applyChanges,
  createTask,
  listTasks,
  present,
  readTask,
  TASK_FILE,
  updateTask,
  workstreamFolder,
  workstreamFolderName,
} from "./files.js";
import { type WorkstreamRecord, workstreamStore } from "./store.js";

/** The Work Owner's own workstream, as its session names it. */
export interface WorkstreamToolScope {
  project: string;
  epoch: number;
  workstreamId: string;
}

/** The Work Owners' chats, which stop when their workstream is archived. */
export interface WorkstreamChats {
  archived(projectId: string, id: string): Promise<void>;
}

const SEARCH_FILES = 2_000;
const SEARCH_RESULTS = 50;

/** Workstreams of every known project: records in the database, everything else in files. */
export class HostWorkstreams {
  /** Answers given on a card and not yet sent on by the browser. */
  private readonly answers = new Set<string>();
  #chats: WorkstreamChats | undefined;

  constructor(private readonly ports: PluginHostPorts) {}

  attachChats(chats: WorkstreamChats): void {
    this.#chats = chats;
  }

  listAll(request: AllWorkstreamsRequest): WorkstreamSummary[] {
    this.ports.assertDatabase(request.databaseEpoch);
    const known = new Map(this.ports.knownProjects().map(({ id, path }) => [path, id]));
    return this.store()
      .all()
      .flatMap((record) => {
        const projectId = known.get(record.project);
        return projectId ? [this.summary(record, projectId)] : [];
      });
  }

  create(request: CreateWorkstream): Promise<WorkstreamSummary> {
    return this.write(request, (project, at) => {
      const store = this.store();
      const existing = store.get(request.id);
      if (existing) {
        if (existing.project !== project) throw new Error("This workstream is in another project.");
        return this.summary(existing, request.projectId);
      }
      const record: WorkstreamRecord = {
        id: request.id,
        project,
        title: request.title,
        folder: workstreamFolderName(request.title, request.id),
        archived: false,
        createdAt: at,
        updatedAt: at,
      };
      const storage = this.ports.storage();
      storage.transaction(() => {
        const root = workstreamFolder(storage, record, true);
        for (const folder of ["inbox", "inbox/handled", "tasks"])
          capabilityDirectory(root, folder, true, storage.onRollback);
        writeCapabilityText(
          root,
          "workstream.md",
          `# ${request.title}\n\n## Purpose\n\n## How this workstream works\n`,
          null,
          storage.onRollback,
        );
        store.insert(record);
      });
      return this.summary(record, request.projectId);
    });
  }

  rename(request: RenameWorkstream): Promise<WorkstreamSummary> {
    return this.write(request, (project, at) => {
      this.record(project, request.id);
      this.store().rename(request.id, request.title, at);
      return this.summary(this.record(project, request.id), request.projectId);
    });
  }

  async archive(request: ArchiveWorkstream): Promise<WorkstreamSummary> {
    const summary = await this.write(request, (project, at) => {
      this.record(project, request.id);
      this.store().archive(request.id, request.archived, at);
      return this.summary(this.record(project, request.id), request.projectId);
    });
    // After the write: closing the chat takes the queue the write held.
    if (request.archived) await this.#chats?.archived(request.projectId, request.id);
    return summary;
  }

  files(request: WorkstreamFilesRequest): WorkstreamFileEntry[] {
    return this.entries(this.root(this.read(request)), request.path);
  }

  readFile(request: ReadWorkstreamFile): WorkstreamFile {
    return this.file(this.root(this.read(request)), request.path);
  }

  writeFile(request: WriteWorkstreamFile): Promise<WorkstreamFile> {
    return this.write(request, (project, at) => {
      const record = this.record(project, request.id);
      return this.saveFile(record, request.path, request.text, request.expected, at);
    });
  }

  saveTask(request: SaveWorkstreamTask): Promise<WorkstreamTask> {
    return this.write(request, (project, at) => {
      const record = this.record(project, request.id);
      const root = this.root(record);
      const { taskId, expected, changes } = request;
      const saved =
        taskId !== undefined && expected !== undefined
          ? updateTask(root, taskId, expected, applyChanges(changes))
          : createTask(root, { ...changes, title: changes.title ?? "" }, project);
      this.store().touch(record.id, at);
      return saved;
    });
  }

  answer(request: AnswerWorkstream): Promise<{ message: string }> {
    return this.write(request, (project, at) => {
      const record = this.record(project, request.id);
      const store = this.store();
      const question = store.waiting(record.id).find((entry) => entry.id === request.questionId);
      if (!question || !store.answer(record.id, question.id, request.answer, at))
        throw new Error("This question was already answered or withdrawn.");
      store.touch(record.id, at);
      let note = request.note ?? "";
      if (question.path && question.digest && request.answer === "approve") {
        const now = this.digest(this.root(record), question.path);
        if (now !== question.digest)
          note = `${note}\n\nThe file changed after it was shown to me. I approved the version that was shown.`;
      }
      const message = renderWorkstreamAnswer(request.answer, question, note);
      this.answers.add(message);
      return { message };
    });
  }

  /**
   * The person's message, sent at `at`, reached a Work Owner. Runs inside the chat's own queued
   * action. An answer given on a card is about that card's file only.
   */
  replied(id: string, text: string, at: string): void {
    if (!this.answers.delete(text)) this.store().replied(id, at, this.ports.now());
  }

  /** Whether a chat may be started or kept as this workstream's Work Owner. */
  owns(project: string, id: string): boolean {
    const record = this.store().get(id);
    return record?.project === project && !record.archived;
  }

  /** Adds a subagent to the task it was started for. The link is Code60's, not the agent's. */
  async linkAgent(
    scope: WorkstreamToolScope,
    taskId: string,
    agent: { id: string; label?: string | undefined },
  ): Promise<void> {
    await this.toolWrite(scope, (record) => {
      const root = this.root(record);
      const { digest } = readTask(root, taskId);
      updateTask(root, taskId, digest, (task) =>
        parseValue(workstreamTaskFileSchema, {
          ...task,
          agents: [
            ...(task.agents ?? []).filter((entry) => entry.id !== agent.id),
            { id: agent.id, ...(agent.label ? { label: agent.label } : {}) },
          ],
        }),
      );
    });
  }

  /** Throws when a dispatch names a task this workstream does not have. */
  requireTask(scope: WorkstreamToolScope, taskId: string): void {
    this.ports.assertDatabase(scope.epoch);
    readTask(this.root(this.record(scope.project, scope.workstreamId)), taskId);
  }

  async tool(name: WorkstreamTool, args: unknown, scope: WorkstreamToolScope): Promise<unknown> {
    if (name === "code60_tasks") return this.taskTool(args, scope);
    if (name === "code60_workspace") return this.workspaceTool(args, scope);
    const { question, path } = parseWorkstreamToolArgs("code60_ask_person", args);
    return this.toolWrite(scope, (record, at) => {
      const file = path === undefined ? undefined : this.file(this.root(record), path);
      const store = this.store();
      const id = randomUUID();
      this.ports.storage().transaction(() => {
        if (path !== undefined) store.withdraw(record.id, path);
        store.ask(record.id, {
          id,
          question,
          ...(file ? { path: file.path, digest: file.digest, text: file.text } : {}),
          askedAt: at,
        });
      });
      return {
        shown: true,
        questionId: id,
        note: "The person sees this in the chat. Their answer arrives as their next message.",
      };
    });
  }

  private async taskTool(value: unknown, scope: WorkstreamToolScope): Promise<unknown> {
    const args = parseWorkstreamToolArgs("code60_tasks", value);
    if (args.action === "list" || args.action === "read") {
      const root = this.root(this.scoped(scope));
      return args.action === "read" ? readTask(root, args.id) : listTasks(root);
    }
    return this.toolWrite(scope, (record) => {
      const root = this.root(record);
      if (args.action === "create") return createTask(root, args.task, record.project);
      if (args.action === "update")
        return updateTask(root, args.id, args.expected, applyChanges(args.changes));
      const { digest } = readTask(root, args.id);
      return updateTask(root, args.id, digest, (task) =>
        applyChanges({ notes: [task.notes, args.note].filter(Boolean).join("\n\n") })(task),
      );
    });
  }

  private async workspaceTool(value: unknown, scope: WorkstreamToolScope): Promise<unknown> {
    const args = parseWorkstreamToolArgs("code60_workspace", value);
    if (args.action === "list")
      return { entries: this.entries(this.root(this.scoped(scope)), args.path ?? "") };
    if (args.action === "search") return this.search(this.root(this.scoped(scope)), args.query);
    if (args.action === "read") {
      const record = this.scoped(scope);
      const file = this.file(this.root(record), args.path);
      const approved = this.store().approved(record.id, args.path);
      return {
        ...file,
        ...(approved
          ? approved.digest === file.digest
            ? { approved: true }
            : { approved: false, approvedVersion: approved.text }
          : {}),
      };
    }
    return this.toolWrite(scope, (record, at) => {
      if (args.action === "name") {
        this.store().rename(record.id, args.title, at);
        return { title: args.title };
      }
      if (args.action === "write")
        return this.saveFile(record, args.path, args.text, args.expected, at);
      for (const path of [args.path, args.to]) this.assertNotTask(path);
      const root = this.root(record);
      const parent = args.to.split("/").slice(0, -1).join("/");
      if (parent) capabilityDirectory(root, parent, true);
      moveCapabilityFile(root, args.path, root, args.to, args.expected);
      return { path: args.to };
    });
  }

  private search(root: string, query: string) {
    const needle = query.toLowerCase();
    const results: { path: string; excerpt?: string }[] = [];
    let read = 0;
    let more = false;
    const visit = (folder: string) => {
      for (const entry of this.entries(root, folder)) {
        if (results.length >= SEARCH_RESULTS || read >= SEARCH_FILES) {
          more = true;
          return;
        }
        if (entry.directory) {
          visit(entry.path);
          continue;
        }
        read++;
        let excerpt: string | undefined;
        try {
          const text = readCapabilityText(root, entry.path)?.text ?? "";
          const at = text.toLowerCase().indexOf(needle);
          if (at >= 0) excerpt = text.slice(Math.max(0, at - 80), at + needle.length + 120);
        } catch {
          // Large and binary files can still be found by name.
        }
        if (excerpt !== undefined) results.push({ path: entry.path, excerpt });
        else if (entry.path.toLowerCase().includes(needle)) results.push({ path: entry.path });
      }
    };
    visit("");
    return { results, more };
  }

  private saveFile(
    record: WorkstreamRecord,
    path: string,
    text: string,
    expected: string | null,
    at: string,
  ): WorkstreamFile {
    this.assertNotTask(path);
    readable(text);
    const root = this.root(record);
    const parent = path.split("/").slice(0, -1).join("/");
    if (parent) capabilityDirectory(root, parent, true);
    writeCapabilityText(root, path, text, expected);
    this.store().touch(record.id, at);
    return this.file(root, path);
  }

  private assertNotTask(path: string) {
    if (TASK_FILE.test(path)) throw new Error("Change a task as a task, not as a file.");
  }

  private entries(root: string, folder: string): WorkstreamFileEntry[] {
    return present("The folder was moved or deleted.", () =>
      listCapabilityFiles(root, folder),
    ).sort((a, b) =>
      a.directory === b.directory ? (a.path < b.path ? -1 : 1) : a.directory ? -1 : 1,
    );
  }

  private file(root: string, path: string): WorkstreamFile {
    const missing = "The file was moved or deleted.";
    const file = present(missing, () => readCapabilityText(root, path));
    if (!file) throw new Error(missing);
    return { path, ...file };
  }

  private digest(root: string, path: string): string | undefined {
    try {
      return readCapabilityText(root, path)?.digest;
    } catch {
      return undefined;
    }
  }

  private summary(record: WorkstreamRecord, projectId: string): WorkstreamSummary {
    const { id, title, archived, createdAt, updatedAt } = record;
    const base = { id, projectId, title, archived, createdAt, updatedAt };
    const questions = this.store()
      .waiting(id)
      .map(({ text: _text, ...question }) => question);
    try {
      return { ...base, ...listTasks(this.root(record)), questions };
    } catch (error) {
      return { ...base, tasks: [], unreadable: [], questions, problem: diagnosticMessage(error) };
    }
  }

  private store() {
    return workstreamStore(this.ports.storage());
  }

  private root(record: WorkstreamRecord): string {
    return workstreamFolder(this.ports.storage(), record);
  }

  private record(project: string, id: string): WorkstreamRecord {
    const record = this.store().get(id);
    if (record?.project !== project)
      throw new Error("This workstream is unavailable in this project.");
    return record;
  }

  private read(request: { projectId: string; databaseEpoch: number; id: string }) {
    this.ports.assertDatabase(request.databaseEpoch);
    return this.record(this.ports.project(request), request.id);
  }

  private scoped(scope: WorkstreamToolScope): WorkstreamRecord {
    this.ports.assertDatabase(scope.epoch);
    return this.record(scope.project, scope.workstreamId);
  }

  private write<T>(
    request: { projectId: string; databaseEpoch: number },
    operation: (project: string, at: string) => T,
  ): Promise<T> {
    return this.ports.write(request.databaseEpoch, async () => {
      const result = operation(this.ports.project(request), this.ports.now());
      this.ports.changed();
      return result;
    });
  }

  private toolWrite<T>(
    scope: WorkstreamToolScope,
    operation: (record: WorkstreamRecord, at: string) => T,
  ): Promise<T> {
    return this.ports.write(scope.epoch, async () => {
      const record = this.scoped(scope);
      if (record.archived) throw new Error("This workstream is archived.");
      const at = this.ports.now();
      const result = operation(record, at);
      this.store().touch(record.id, at);
      this.ports.changed();
      return result;
    });
  }
}
