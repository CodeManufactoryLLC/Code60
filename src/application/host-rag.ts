import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  parseRagCancel,
  parseRagIdentity,
  parseRagQuery,
  type RagIdentity,
  type RagQuery,
} from "../bridge/index.js";
import { type CoreDeps, readOrchestrationChat } from "../core/index.js";
import { ChatCheckpoints } from "./chat-checkpoints.js";
import { ChatStore } from "./chat-store.js";
import type { DesktopDialogs } from "./controller.js";
import type { Projects } from "./host-project-state.js";
import { projectChatRoot } from "./project-search-reader.js";
import type { ProjectDatabase } from "./projects.js";
import type { RagService } from "./rag-service.js";
import { mergeRagEvents, ragProjectSources } from "./rag-sources.js";
import { RAG_LIMITS } from "./rag-store.js";
import type { RagConversation } from "./rag-worker.js";

/** What the manual conversation index reads from the application host that owns it. */
export interface HostRagPorts {
  rag: RagService;
  deps: CoreDeps;
  env: Readonly<Record<string, string | undefined>>;
  dialogs: DesktopDialogs;
  projects: Projects;
  closing(): boolean;
  requireDatabase(): ProjectDatabase;
  /** Checks the database epoch a request captured. */
  assertDatabaseRequest(epoch: number | undefined): number;
}

/** Manual, database-wide and read-only conversation index (RAG) operations. */
export class HostRag {
  constructor(private readonly ports: HostRagPorts) {}

  rebuildRag(value: RagIdentity): Promise<void> {
    const request = parseRagIdentity(value);
    if (this.ports.closing()) return Promise.reject(new Error("Application is stopping"));
    this.ports.assertDatabaseRequest(request.databaseEpoch);
    const database = this.ports.requireDatabase();
    const root = join(dirname(database.path), ".code60_workspace");
    const owners = this.ports.projects.all();
    const projects = database.list().map((p) => p.path);
    const roots = [
      { root, project: null as string | null },
      ...projects.map((project) => ({ root: projectChatRoot(database.path, project), project })),
    ];
    const stores = roots.map((entry) => ({
      ...entry,
      store:
        owners.find((owner) => owner.state.chatStore?.root === entry.root)?.state.chatStore ??
        new ChatStore(entry.root),
    }));
    // Capture live arrays now. Later events belong to the next manual snapshot.
    const sessions = owners.flatMap((owner) =>
      owner.state.conversations.sessions.map((s) => ({
        saved: s.saved,
        run: s.run,
        title: s.title,
        events: s.chatEvents
          .filter((_, index) => s.checkpoints?.visible(s.run?.id ?? "", index) !== false)
          .map((e) => e.event),
        checkpoints: s.checkpoints,
        root: owner.state.chatStore?.root ?? root,
        project: owner.state.chatStore?.root === root ? null : (owner.state.workspace?.dir ?? null),
      })),
    );
    const live = new Map(
      owners.flatMap((owner) =>
        owner.state.workspace
          ? [[owner.state.workspace.dir, owner.state.events.map((e) => e.event)] as const]
          : [],
      ),
    );
    return this.ports.rag.rebuild(request, async (signal, progress) => {
      const sources: RagConversation[] = [];
      let bytes = 0;
      const add = (conversation: RagConversation) => {
        bytes += Buffer.byteLength(JSON.stringify(conversation));
        if (sources.length >= RAG_LIMITS.conversations || bytes > RAG_LIMITS.sourceBytes)
          throw new Error(
            "Conversation data exceeds the RAG snapshot limit (2,000 conversations / 128 MiB).",
          );
        sources.push(conversation);
        progress(sources.length);
      };
      const seen = new Set<string>();
      for (const { store, project } of stores) {
        signal.throwIfAborted();
        const exists = await lstat(store.root).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        if (!exists) continue;
        const saved = await store.snapshot();
        signal.throwIfAborted();
        if (saved.errors.length)
          throw new Error(
            "Some saved chats are unreadable. Repair chat storage before rebuilding RAG.",
          );
        for (const chat of saved.chats) {
          signal.throwIfAborted();
          const directory = await store.directory(chat.directoryId);
          const history = await readOrchestrationChat(
            {
              ...this.ports.deps,
              fs: {
                ...this.ports.deps.fs,
                readFile: (path) => store.readHistory(chat.directoryId, chat.runId, path),
              },
            },
            directory,
            chat.runId,
            true,
            { readOnly: true },
          );
          if (history.record.agent !== chat.provider)
            throw new Error("Saved RAG chat identity mismatch");
          const session = sessions.find((s) => s.root === store.root && s.run?.id === chat.runId);
          const checkpoints =
            session?.checkpoints ?? (await ChatCheckpoints.read(join(directory, "checkpoints")));
          add({
            source: {
              version: 1,
              kind: "conversation",
              runId: chat.runId,
              conversation: "chat",
              title: session?.title ?? chat.title ?? `Chat ${chat.runId}`,
              agent: chat.provider,
              project,
            },
            events: mergeRagEvents(
              history.events.filter((_, index) => checkpoints.visible(chat.runId, index)),
              session?.events ?? [],
            ),
          });
          seen.add(JSON.stringify([store.root, chat.runId]));
        }
      }
      for (const session of sessions) {
        if (!session.run || seen.has(JSON.stringify([session.root, session.run.id]))) continue;
        add({
          source: {
            version: 1,
            kind: "conversation",
            runId: session.run.id,
            conversation: "chat",
            title: session.title ?? `Chat ${session.run.id}`,
            agent: session.run.agent,
            project: session.project,
          },
          events: session.events,
        });
      }
      await ragProjectSources(this.ports.deps, this.ports.env, projects, live, signal, add);
      signal.throwIfAborted();
      return sources;
    });
  }

  retrieveRag(request: RagQuery) {
    if (this.ports.closing()) return Promise.reject(new Error("Application is stopping"));
    const parsed = parseRagQuery(request);
    this.ports.assertDatabaseRequest(parsed.databaseEpoch);
    return this.ports.rag.retrieve(parsed);
  }

  cancelRag(id?: string) {
    return this.ports.rag.cancel(id === undefined ? undefined : parseRagCancel(id));
  }

  clearRag(request: RagIdentity) {
    if (this.ports.closing()) return Promise.reject(new Error("Application is stopping"));
    const parsed = parseRagIdentity(request);
    this.ports.assertDatabaseRequest(parsed.databaseEpoch);
    return this.ports.rag.clear(parsed, () =>
      this.ports.dialogs.confirm(
        "clear-index",
        "Remove only the derived conversation index for this database. Original conversations and run records are kept.",
      ),
    );
  }
}
