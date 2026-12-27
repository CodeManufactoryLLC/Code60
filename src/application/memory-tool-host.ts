import type {
  ConfirmationId,
  ConfirmOutcome,
  MemoryToolRead,
  MemoryToolRecords,
  MemoryToolStatus,
  MemoryToolWrite,
} from "../bridge/index.js";
import {
  CONFIRM_UNANSWERED_NOTE,
  type MemoryTool,
  memoryToolRecord,
  parseMemoryToolArgs,
} from "../bridge/index.js";
import { confirmOutcome, type OutcomeDialogs } from "./confirm-outcome.js";
import { type ChatSession, chatMemoryKey } from "./conversation-coordinator.js";
import { scrub } from "./memory-runtime.js";
import type { MemoryService, MemoryTarget } from "./memory-service.js";

type Scope = { cid: string; projectId: string | null; targets: MemoryTarget[] };

/**
 * The explicit memory tools, for every orchestrator that is offered them: project chats, Custom
 * Assistants and the built-in Relay. One implementation, because the two tool
 * dispatchers must not drift on who may touch what.
 *
 * Three rules live here rather than in either dispatcher. Scope is derived from the live runtime,
 * so a tool call reaches only the caller's own conversation, its project and what is shared
 * globally. Agent text is scrubbed of anything that looks like a credential before it is stored.
 * Promotion and forgetting ask the person through the confirmation port, and a pinned record is
 * refused before they are even asked; storage repeats that refusal as a backstop.
 */
export class MemoryToolHost {
  constructor(
    private readonly memory: MemoryService,
    private readonly ask: (presentation: ConfirmationId, detail: string) => Promise<ConfirmOutcome>,
  ) {}

  /** For an edit, which asks nobody today; a question it ever asks counts only when accepted. */
  private readonly confirm = async (presentation: ConfirmationId, detail: string) =>
    (await this.ask(presentation, detail)) === "accepted";

  /**
   * Runs an action the person must confirm. When it was not applied, says whether they declined
   * or nobody answered: a timeout or a missing page is never reported as their refusal.
   */
  private async confirmed(
    action: Parameters<MemoryService["action"]>[0],
  ): Promise<true | MemoryToolWrite> {
    let outcome: ConfirmOutcome = "declined";
    const applied = await this.memory.action(action, async (presentation, detail) => {
      outcome = await this.ask(presentation, detail);
      return outcome === "accepted";
    });
    if (applied) return true;
    return (outcome as ConfirmOutcome) === "unanswered"
      ? { outcome: "unanswered", note: CONFIRM_UNANSWERED_NOTE }
      : { outcome: "declined" };
  }

  async call(name: MemoryTool, args: unknown, key: string): Promise<unknown> {
    const scope = await this.memory.toolScope(key);
    switch (name) {
      case "code60_search_memories":
        return this.search(scope, args);
      case "code60_list_memories":
        return this.list(scope, args);
      case "code60_read_memory":
        return this.read(scope, args);
      case "code60_memory_status":
        return this.status(scope, args);
      case "code60_remember":
        return this.remember(scope, args);
      case "code60_update_memory":
        return this.update(scope, args);
      case "code60_promote_memory":
        return this.promote(scope, args);
      case "code60_forget_memory":
        return this.forget(scope, args);
    }
  }

  private async search(scope: Scope, args: unknown): Promise<MemoryToolRecords> {
    const { query } = parseMemoryToolArgs("code60_search_memories", args);
    const hits = await this.memory.searchMemories(scope.cid, scrub(query), scope.targets);
    // Recall keeps `lastUsedAt` honest, and an explicit search is a use like any other.
    if (hits.records.length)
      await this.memory.markMemoriesUsed(hits.records.map((record) => record.id)).catch(() => {});
    return {
      enabled: this.memory.settings.enabled,
      records: hits.records.map(memoryToolRecord),
      ...(hits.warning ? { warning: hits.warning } : {}),
    };
  }

  private async list(scope: Scope, args: unknown): Promise<MemoryToolRecords> {
    const query = parseMemoryToolArgs("code60_list_memories", args);
    const page = await this.memory.visibleMemories(scope.cid, scope.targets, {
      ...(query.type ? { type: query.type } : {}),
      ...(query.state ? { state: query.state } : {}),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });
    return {
      enabled: this.memory.settings.enabled,
      records: page.records.map(memoryToolRecord),
      next: page.next,
    };
  }

  private async read(scope: Scope, args: unknown): Promise<MemoryToolRead> {
    const { id } = parseMemoryToolArgs("code60_read_memory", args);
    const detail = await this.require(scope, id);
    return {
      record: memoryToolRecord(detail.record),
      revisions: detail.revisions,
    };
  }

  private async status(scope: Scope, args: unknown): Promise<MemoryToolStatus> {
    parseMemoryToolArgs("code60_memory_status", args);
    const snapshot = await this.memory.snapshot();
    return {
      enabled: snapshot.settings.enabled,
      retentionDays: snapshot.settings.retentionDays,
      count: snapshot.count,
      project: scope.projectId !== null,
      targets: scope.targets.length,
      ...(snapshot.warning ? { warning: snapshot.warning } : {}),
    };
  }

  private async remember(scope: Scope, args: unknown): Promise<MemoryToolWrite> {
    const input = parseMemoryToolArgs("code60_remember", args);
    this.assertWritable();
    const text = scrub(input.text);
    const condition = scrub(input.condition ?? "");
    // The same two rules a generated lesson obeys (`validateMemoryGeneration`). An agent citing
    // itself can never supply the human evidence an unconditional lesson needs.
    if (input.type === "lesson" && !condition.trim())
      throw new Error("A lesson needs a condition saying when it applies.");
    if (input.type === "lesson" && /\balways\b/i.test(text))
      throw new Error(
        "An unconditional lesson needs a person to state it. Say when it applies instead of 'always'.",
      );
    const stored = await this.memory.rememberMemory(scope.cid, {
      type: input.type,
      text,
      subject: scrub(input.subject),
      condition,
      correction: false,
    });
    return stored
      ? { outcome: "stored", record: memoryToolRecord(stored) }
      : { outcome: "duplicate" };
  }

  private async update(scope: Scope, args: unknown): Promise<MemoryToolWrite> {
    const { id, text } = parseMemoryToolArgs("code60_update_memory", args);
    this.assertWritable();
    const detail = await this.require(scope, id);
    await this.memory.action(
      {
        type: "edit",
        id,
        revision: detail.record.revision,
        text: scrub(text),
        // Storage keeps the stored value whatever this says; sending it keeps the two agreed.
        pinned: detail.record.pinned,
        actor: "agent",
      },
      this.confirm,
    );
    return this.written(scope, id, "updated");
  }

  private async promote(scope: Scope, args: unknown): Promise<MemoryToolWrite> {
    const { id } = parseMemoryToolArgs("code60_promote_memory", args);
    this.assertWritable();
    const detail = await this.require(scope, id);
    if (detail.record.scope === "global") return this.written(scope, id, "promoted");
    const applied = await this.confirmed({
      type: "promote",
      id,
      revision: detail.record.revision,
    });
    return applied === true ? this.written(scope, id, "promoted") : applied;
  }

  private async forget(scope: Scope, args: unknown): Promise<MemoryToolWrite> {
    const { id } = parseMemoryToolArgs("code60_forget_memory", args);
    this.assertWritable();
    const detail = await this.require(scope, id);
    // Refused before the person is asked, so nobody confirms a deletion that cannot happen.
    if (detail.record.pinned)
      throw new Error(
        "This memory is pinned, so only a person can forget it. Correct it with code60_update_memory, or ask the person to unpin it.",
      );
    const applied = await this.confirmed({
      type: "forget",
      id,
      revision: detail.record.revision,
      actor: "agent",
    });
    return applied === true ? { outcome: "forgotten" } : applied;
  }

  private assertWritable() {
    if (!this.memory.settings.enabled)
      throw new Error(
        "Memory is off, so memories cannot be stored or changed. A person can turn it on in Settings > Memory.",
      );
  }

  /** A record outside the caller's scope reads the same as one that never existed. */
  private async require(scope: Scope, id: string) {
    const detail = await this.memory.scopedMemory(scope.cid, scope.targets, id);
    if (!detail) throw new Error("That memory is unavailable in this conversation.");
    return detail;
  }

  /** Reports the record as it now stands, so an agent sees what its own write produced. */
  private async written(
    scope: Scope,
    id: string,
    outcome: MemoryToolWrite["outcome"],
  ): Promise<MemoryToolWrite> {
    const detail = await this.memory.scopedMemory(scope.cid, scope.targets, id);
    return {
      outcome,
      ...(detail ? { record: memoryToolRecord(detail.record) } : {}),
    };
  }
}

/**
 * The explicit memory tools for project chats, each call scoped to that chat's own memory
 * conversation under the `chatMemoryKey` every chat is attached with. The write tools ask the
 * person through the host's dialogs, which say when nobody answered.
 */
export function chatMemoryTools(
  ports: () => { memory: MemoryService; dialogs: OutcomeDialogs },
  assertCurrent: (session: ChatSession) => void,
) {
  let host: MemoryToolHost | undefined;
  return (name: MemoryTool, args: unknown, session: ChatSession): Promise<unknown> => {
    assertCurrent(session);
    if (!session.chatDirectory) throw new Error("This chat's memory is unavailable.");
    host ??= new MemoryToolHost(ports().memory, (presentation, detail) =>
      confirmOutcome(ports().dialogs, presentation, detail),
    );
    return host.call(
      name,
      args,
      `project:${chatMemoryKey(session.chatDirectory, session.checkpoints?.revision)}`,
    );
  };
}
