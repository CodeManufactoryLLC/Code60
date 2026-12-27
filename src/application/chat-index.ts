import { lstat } from "node:fs/promises";
import type { IndexedChat } from "../bridge/index.js";
import { savedArchived } from "./chat-saved.js";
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
  /** Some saved chats were left out by the total size limit; they are not broken. */
  notLoaded?: boolean;
}

interface IndexedProject {
  path: string;
  openedAt: string;
}

async function readChats(database: string, project: string): Promise<ProjectChats> {
  const store = ChatStore.at(projectChatRoot(database, project));
  const exists = await lstat(store.root).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return null;
    throw cause;
  });
  if (!exists) return { chats: [], unreadable: false };
  const { chats, errors, notLoaded } = await store.snapshot(true);
  return {
    chats: chats
      .map((saved) => ({
        id: saved.runId,
        ...(saved.title ? { title: saved.title } : {}),
        ...(saved.handle ? { handle: saved.handle } : {}),
        archived: savedArchived(saved),
        selectedAt: saved.selectedAt,
      }))
      .sort((a, b) => b.selectedAt - a.selectedAt)
      .slice(0, INDEXED_CHATS),
    unreadable: errors.length > notLoaded,
    ...(notLoaded > 0 ? { notLoaded: true } : {}),
  };
}

/**
 * The saved chats of known projects, read from their private chat storage without loading
 * the project, so every project's chats can be listed. Reads are read-only and never repair or
 * create files. A database switch discards every entry and every read still under way.
 */
export class ChatIndex {
  private readonly entries = new Map<string, ProjectChats>();
  private generation = 0;
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly changed: () => void) {}

  chats(project: string): ProjectChats | undefined {
    return this.entries.get(project);
  }

  /** Settles once every read started so far has finished. */
  settled(): Promise<void> {
    return this.pending;
  }

  clear(): void {
    this.generation += 1;
    this.entries.clear();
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
  refresh(database: string, projects: readonly string[]): Promise<void> {
    const generation = this.generation;
    const queue = [...projects];
    const worker = async () => {
      for (let project = queue.shift(); project !== undefined; project = queue.shift()) {
        let result: ProjectChats;
        try {
          result = await readChats(database, project);
        } catch {
          result = { chats: [], unreadable: true };
        }
        if (generation !== this.generation) return;
        this.entries.set(project, result);
      }
    };
    const run = Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker),
    ).then(() => {
      if (generation === this.generation && projects.length) this.changed();
    });
    this.pending = Promise.all([this.pending, run]).then(() => {});
    return run;
  }
}
