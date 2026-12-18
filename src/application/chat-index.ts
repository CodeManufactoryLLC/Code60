import { lstat } from "node:fs/promises";
import type { IndexedChat } from "../bridge/index.js";
import { ChatStore } from "./chat-store.js";
import { projectChatRoot } from "./project-search-reader.js";

/** Projects whose chats are listed without loading them, most recently opened first. */
export const INDEXED_PROJECTS = 64;
/** Chats listed for each project, most recently shown first. */
const INDEXED_CHATS = 200;
const CONCURRENCY = 4;

export interface ProjectChats {
  chats: IndexedChat[];
  /** Some saved chats could not be read; their files were left alone. */
  unreadable: boolean;
}

interface IndexedProject {
  path: string;
  openedAt: string;
}

/** A spec's chat in a project's saved chats: the spec, and the chat's directory id. */
export interface IndexedSpecChat {
  specId: string;
  chatId: string;
}

async function readChats(
  database: string,
  project: string,
): Promise<ProjectChats & { specs: IndexedSpecChat[] }> {
  const store = new ChatStore(projectChatRoot(database, project));
  const exists = await lstat(store.root).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return null;
    throw cause;
  });
  if (!exists) return { chats: [], unreadable: false, specs: [] };
  const { chats, errors } = await store.snapshot(true);
  return {
    // Every saved spec chat, open or closed, past the listing's limit: its turns count for its spec.
    specs: chats.flatMap((saved) =>
      saved.spec?.id ? [{ specId: saved.spec.id, chatId: saved.directoryId }] : [],
    ),
    chats: chats
      .map((saved) => ({
        id: saved.runId,
        ...(saved.title ? { title: saved.title } : {}),
        archived: saved.archived,
        selectedAt: saved.selectedAt,
      }))
      .sort((a, b) => b.selectedAt - a.selectedAt)
      .slice(0, INDEXED_CHATS),
    unreadable: errors.length > 0,
  };
}

/**
 * The saved chats of known projects, read from their private chat storage without loading
 * the project, so every project's chats can be listed. Reads are read-only and never repair or
 * create files. A database switch discards every entry and every read still under way.
 */
export class ChatIndex {
  private readonly entries = new Map<string, ProjectChats>();
  private readonly specs = new Map<string, IndexedSpecChat[]>();
  /** Projects whose spec chats a read is under way for, so each is asked for once. */
  private readonly specReads = new Set<string>();
  private generation = 0;
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly changed: () => void) {}

  chats(project: string): ProjectChats | undefined {
    return this.entries.get(project);
  }

  /** The spec chats, open or closed, of every indexed project's saved chats. */
  specChats(): IndexedSpecChat[] {
    return [...this.specs.values()].flat();
  }

  /**
   * Reads the spec chats of those of `projects` not yet read, past the recent projects startup
   * indexed, without listing their chats: so a spec's chat counts wherever its project is.
   */
  indexSpecChats(database: string, projects: readonly string[]): Promise<void> {
    const missing = projects.filter(
      (project) => !this.specs.has(project) && !this.specReads.has(project),
    );
    if (!missing.length) return Promise.resolve();
    for (const project of missing) this.specReads.add(project);
    return this.refresh(database, missing, true);
  }

  /** Settles once every read started so far has finished. */
  settled(): Promise<void> {
    return this.pending;
  }

  clear(): void {
    this.generation += 1;
    this.entries.clear();
    this.specs.clear();
    this.specReads.clear();
  }

  /** Indexes the most recently opened projects of a newly connected database. */
  indexRecent(database: string, projects: readonly IndexedProject[]): Promise<void> {
    this.clear();
    const recent = [...projects]
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt))
      .slice(0, INDEXED_PROJECTS)
      .map((project) => project.path);
    return this.refresh(database, recent);
  }

  /** Reads these projects' chats again, as after a project unloads with chats it changed. */
  refresh(database: string, projects: readonly string[], specsOnly = false): Promise<void> {
    const generation = this.generation;
    const queue = [...projects];
    const worker = async () => {
      for (let project = queue.shift(); project !== undefined; project = queue.shift()) {
        let result: ProjectChats & { specs: IndexedSpecChat[] };
        try {
          result = await readChats(database, project);
        } catch {
          result = { chats: [], unreadable: true, specs: [] };
        }
        if (generation !== this.generation) return;
        const { specs, ...chats } = result;
        if (!specsOnly) this.entries.set(project, chats);
        this.specs.set(project, specs);
        this.specReads.delete(project);
      }
    };
    const run = Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker),
    ).then(() => {
      if (generation === this.generation && projects.length && !specsOnly) this.changed();
    });
    this.pending = Promise.all([this.pending, run]).then(() => {});
    return run;
  }
}
