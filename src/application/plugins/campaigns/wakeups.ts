import { randomUUID } from "node:crypto";
import {
  CAMPAIGN_PROMPT_FILES,
  type CampaignChanges,
  type CampaignTask,
  isDecisionAnswerText,
  renderCampaignEvent,
} from "../../../bridge/index.js";
import {
  capabilityDirectory,
  diagnosticMessage,
  listCapabilityFiles,
  moveCapabilityEntry,
  readCapabilityText,
} from "../../../platform/index.js";
import type { PluginHostPorts } from "../ports.js";
import { listTasks, promptFile } from "./files.js";
import { readable } from "./readable.js";
import type { CampaignRecord } from "./store.js";
import { wakeStore } from "./wake-store.js";

const INBOX = "inbox";
const HANDLED = "inbox/handled";
/** Marks that the files of a campaign from before this was kept are taken as known. */
const RECORDED = "";
/** Files read in one look at a workspace. */
const FILES = 2_000;
/** Files one inbox update names, and entries of each kind a turn is told changed. */
const LISTED = 50;
/** Characters of a file sent with the update, and of all of them together. */
const TEXT = 8_000;
const TEXTS = 20_000;
/** Characters of the whole list as sent, so that it fits in one message. */
const UPDATE = 28_000;
/** A file that never stops changing holds the ones that arrived with it no longer than this. */
const TOGETHER_MS = 60_000;
/** After an update found no open chat to go to, it is tried again this much later. */
const RETRY_MS = 60_000;

interface Seen {
  version: string;
  /** When this version was first seen. */
  since: number;
}

interface WakeHooks {
  ports: PluginHostPorts;
  /** The campaign's folder; throws when it is missing. */
  root(record: CampaignRecord): string;
  /**
   * Hands an update to the mailbox of the assistant it is for, and otherwise to the Work Owner's,
   * opening its project. False without a chat.
   */
  wake(
    projectId: string,
    record: CampaignRecord,
    id: string,
    text: string,
    assistant?: string,
  ): Promise<boolean>;
}

/** Every file below `folder` with its version, leaving out `skip`. */
export function versions(root: string, folder = "", skip?: string): Map<string, string> {
  const found = new Map<string, string>();
  const visit = (path: string) => {
    for (const entry of listCapabilityFiles(root, path)) {
      if (found.size >= FILES) return;
      const name = entry.path.slice(entry.path.lastIndexOf("/") + 1);
      if (name.startsWith(".") || entry.path === skip) continue;
      if (entry.directory) visit(entry.path);
      else found.set(entry.path, `${entry.modified} ${entry.size}`);
    }
  };
  visit(folder);
  return found;
}

/**
 * What wakes a Work Owner or is told it at its next turn, apart from its pull requests: new files
 * in `inbox/` (REQ-7.2) and what others changed in the rest of the workspace (REQ-7.4). Code60
 * keeps the version of each file the Work Owner knows of. Its own changes made with its tools
 * count as known.
 */
export class CampaignWakeups {
  /** The inbox files not told of yet, as the last look found them. */
  private readonly inboxes = new Map<string, Map<string, Seen>>();
  private readonly retryAt = new Map<string, number>();
  /** What a turn was told, for when its context is built again. */
  private readonly told = new Map<string, { turn: number; changes: CampaignChanges }>();

  constructor(private readonly hooks: WakeHooks) {}

  /**
   * Saves an update for one of its assistants or, without one, the Work Owner, inside a write. An
   * answer the person gave on a card is saved as it is: it is their decision, and never wrapped
   * as an update that is information only.
   */
  add(record: CampaignRecord, text: string, assistant?: string): void {
    const own = promptFile(() => this.hooks.root(record), CAMPAIGN_PROMPT_FILES.update);
    this.store(record).add(
      randomUUID(),
      isDecisionAnswerText(text) ? text : renderCampaignEvent(text, own),
      this.hooks.ports.now(),
      assistant,
    );
  }

  /** Looks at the inbox. A file is told of once it is the same in two looks. */
  async checkInbox(record: CampaignRecord, epoch: number): Promise<void> {
    const root = this.hooks.root(record);
    let files: Map<string, string>;
    try {
      files = versions(root, INBOX, HANDLED);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // The person may have removed the folder.
      files = new Map();
    }
    const known = this.store(record).known();
    const now = Date.parse(this.hooks.ports.now());
    const before = this.inboxes.get(record.id);
    const fresh = new Map<string, Seen>();
    const settled: string[] = [];
    let waited = 0;
    for (const [path, version] of files) {
      if (known.get(path) === version) continue;
      const seen = before?.get(path);
      const same = seen?.version === version;
      const since = same ? seen.since : now;
      fresh.set(path, { version, since });
      if (!same) continue;
      settled.push(path);
      waited = Math.max(waited, now - since);
    }
    this.inboxes.set(record.id, fresh);
    const gone = [...known.keys()].filter((path) => inInbox(path) && !files.has(path));
    const ready = settled.length > 0 && (settled.length === fresh.size || waited >= TOGETHER_MS);
    if (!ready && !gone.length) return;
    // Oldest first, by modified time and then name, so the update lists them in arrival order.
    settled.sort((a, b) => compareArrival(files.get(a), files.get(b)) || (a < b ? -1 : 1));
    await this.hooks.ports.write(epoch, async () => {
      this.hooks.ports.storage().transaction(() => {
        const store = this.store(record);
        for (const path of gone) store.know(path, undefined);
        if (!ready) return;
        this.add(record, inboxText(root, settled));
        for (const path of settled) store.know(path, files.get(path));
      });
    });
    if (ready) for (const path of settled) fresh.delete(path);
  }

  /** Sends the updates that wait, oldest first. */
  async send(projectId: string, record: CampaignRecord, epoch: number): Promise<void> {
    const now = Date.parse(this.hooks.ports.now());
    if (now < (this.retryAt.get(record.id) ?? 0)) return;
    let stuck = false;
    for (const { id, text, assistant } of this.store(record).updates()) {
      // The Work Owner's go in order; an assistant's do not wait for them.
      if (stuck && assistant === undefined) continue;
      const sent = await this.hooks
        .wake(projectId, record, id, text, assistant)
        .catch((error: unknown) => {
          process.emitWarning(`Could not wake a Work Owner: ${diagnosticMessage(error)}`);
          return false;
        });
      if (!sent) {
        this.retryAt.set(record.id, now + RETRY_MS);
        stuck = true;
        continue;
      }
      await this.hooks.ports.write(epoch, async () => {
        this.store(record).sent(id);
      });
    }
  }

  /** Takes every file as it is now as known, when the campaign is made. */
  record(record: CampaignRecord): void {
    const store = this.store(record);
    for (const [path, version] of versions(this.hooks.root(record), "", INBOX))
      store.know(path, version);
    store.know(RECORDED, "1");
  }

  /** The Work Owner changed these files with its tools. */
  own(record: CampaignRecord, ...paths: string[]): void {
    const store = this.store(record);
    for (const path of paths) store.know(path, this.version(record, path));
  }

  /** Runs Code60's own change to a file. It hides no change of others made just before. */
  keep<T>(record: CampaignRecord, path: string, change: () => T): T {
    const known = this.store(record).known().get(path) === this.version(record, path);
    const result = change();
    if (known) this.own(record, path);
    return result;
  }

  /** What others changed since the Work Owner's last turn, for turn number `turn`. */
  changes(record: CampaignRecord, turn: number): CampaignChanges {
    const told = this.told.get(record.id);
    if (told?.turn === turn) return told.changes;
    const changes: CampaignChanges = { files: [], tasks: [], removed: [] };
    const root = this.hooks.root(record);
    const store = this.store(record);
    const known = store.known();
    if (!known.has(RECORDED)) this.record(record);
    else {
      const now = versions(root, "", INBOX);
      const changed = [...now].filter(([path, version]) => known.get(path) !== version);
      const removed =
        now.size < FILES
          ? [...known.keys()].filter(
              (path) => path !== RECORDED && !inInbox(path) && !now.has(path),
            )
          : [];
      if (changed.length + removed.length) {
        const tasks = listTasks(root).tasks;
        for (const [path] of changed) {
          const task = taskAt(tasks, path);
          if (task) changes.tasks.push({ id: task.task.id, title: task.task.title });
          else changes.files.push(path);
        }
        changes.removed.push(...removed);
        this.hooks.ports.storage().transaction(() => {
          for (const [path, version] of changed) store.know(path, version);
          for (const path of removed) store.know(path, undefined);
        });
      }
      for (const list of [changes.files, changes.tasks, changes.removed]) list.splice(LISTED);
    }
    this.told.set(record.id, { turn, changes });
    return changes;
  }

  /** Puts inbox files the Work Owner has dealt with in `inbox/handled/`, inside a write. */
  handled(record: CampaignRecord, paths: readonly string[]): { handled: string[] } {
    const root = this.hooks.root(record);
    const store = this.store(record);
    const known = store.known();
    for (const path of paths) {
      if (!inInbox(path) || path.startsWith(`${HANDLED}/`))
        throw new Error(`${path} is not a file in inbox/.`);
      const version = this.version(record, path);
      if (!version) throw new Error(`${path} was moved or deleted.`);
      // One it found by itself, before it was told, may go as well.
      if (known.has(path) && known.get(path) !== version)
        throw new Error(`${path} changed after you were told of it. You are told of it again.`);
    }
    capabilityDirectory(root, HANDLED, true);
    const handled = [...new Set(paths)].map((path) => {
      const to = this.free(root, path.slice(path.lastIndexOf("/") + 1));
      moveCapabilityEntry(root, path, to);
      store.know(path, undefined);
      return to;
    });
    return { handled };
  }

  /** A path in `inbox/handled/` that no file has. */
  private free(root: string, name: string): string {
    const taken = new Set(listCapabilityFiles(root, HANDLED).map(({ path }) => path.toLowerCase()));
    const dot = name.lastIndexOf(".");
    const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let copy = 1; ; copy++) {
      const path = `${HANDLED}/${stem}${copy === 1 ? "" : ` ${copy}`}${ending}`;
      if (!taken.has(path.toLowerCase())) return path;
    }
  }

  version(record: CampaignRecord, path: string): string | undefined {
    const folder = path.split("/").slice(0, -1).join("/");
    try {
      const entry = listCapabilityFiles(this.hooks.root(record), folder).find(
        (file) => file.path === path && !file.directory,
      );
      return entry && `${entry.modified} ${entry.size}`;
    } catch {
      return undefined;
    }
  }

  private store(record: CampaignRecord) {
    return wakeStore(this.hooks.ports.storage(), record.id);
  }
}

const inInbox = (path: string) => path.startsWith(`${INBOX}/`);
/** Orders two versions (`<ISO modified time> <size>`) by their modified time. */
const compareArrival = (a = "", b = "") => {
  const [at, bt] = [a.split(" ")[0] ?? "", b.split(" ")[0] ?? ""];
  return at < bt ? -1 : at > bt ? 1 : 0;
};
const taskAt = (tasks: readonly CampaignTask[], path: string) =>
  tasks.find(({ task }) => path === `tasks/${task.id}/task.json`);

/** What the Work Owner is told of new inbox files: short text files with their text. */
function inboxText(root: string, paths: readonly string[]): string {
  let left = TEXTS;
  const describe = (path: string) => {
    try {
      const text = readCapabilityText(root, path)?.text ?? "";
      readable(text);
      // Line breaks and quotes take more room as sent than in the file.
      const size = JSON.stringify(text).length;
      if (text.length <= TEXT && size <= left) {
        left -= size;
        return { path, text };
      }
      return { path, note: "Too long to show here." };
    } catch {
      return { path, note: "Not shown here: not plain text, very large, or it holds credentials." };
    }
  };
  const files: object[] = [];
  let room = UPDATE;
  for (const path of paths.slice(0, LISTED)) {
    const file = describe(path);
    room -= JSON.stringify(file).length;
    if (room < 0) break;
    files.push(file);
  }
  const more = paths.length - files.length;
  return `New files in inbox/: ${JSON.stringify({ files, ...(more ? { more } : {}) })}`;
}
