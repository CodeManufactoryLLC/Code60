import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  type AssistantHandle,
  type CustomAgent,
  customAgentSchema,
  generateAssistantHandle,
  withCampaignKey,
} from "../bridge/index.js";
import { privateDirectory } from "../platform/index.js";
import {
  lockRelay,
  readRelayState,
  storageCode,
  verifyRelayStorage,
  writeRelayState,
} from "./relay-storage.js";

const entrySchema = customAgentSchema
  .omit({ instructions: true })
  .extend({ definition: z.string().uuid() });
/**
 * Format 3 adds an assistant's campaign; it is written only once one has it. Format 4 adds when an
 * archived assistant was archived, written only once one has that. Format 5 adds that one is
 * paused and the model it starts with, written only once one has either. Format 2
 * was never released and named a campaign a workstream.
 */
const FORMATS = [1, 2, 3, 4, 5] as const;
const schema = z
  .strictObject({
    format: z.literal(FORMATS),
    agents: z.array(z.preprocess(withCampaignKey, entrySchema)).max(64),
  })
  .refine((s) => new Set(s.agents.map((a) => a.id)).size === s.agents.length);
const newerSchema = z.looseObject({ format: z.number().int().gt(5) });
const definitionSchema = customAgentSchema.pick({ name: true, instructions: true });
const LIMIT = 65_536;
/** The lowest format that holds these assistants. */
const formatOf = (agents: readonly z.infer<typeof entrySchema>[]) =>
  agents.some((a) => a.paused || a.model)
    ? 5
    : agents.some((a) => a.archivedAt)
      ? 4
      : agents.some((a) => a.campaign)
        ? 3
        : 1;
const DEFINITION_LIMIT = 256 * 1024;

/** A compact locked catalog references immutable definitions, read only on demand. */
export class CustomAgentStore {
  private closing: Promise<void> | undefined;
  private constructor(
    readonly root: string,
    private state: z.infer<typeof schema>,
    /** The catalog as it is on disk, which the next write must still find there. */
    private stored: unknown,
    private readonly release: () => Promise<void>,
  ) {}
  static async open(root: string): Promise<CustomAgentStore> {
    const release = await lockRelay(root);
    try {
      let state: unknown;
      try {
        state = await readRelayState(join(root, "agents.json"), LIMIT);
      } catch (error) {
        if (storageCode(error) !== "ENOENT") throw error;
        if ((await readdir(root)).some((name) => name !== ".writer"))
          throw new Error("Custom assistant metadata is missing. Existing data was preserved.");
        state = { format: 1, agents: [] };
        await writeRelayState(join(root, "agents.json"), state, undefined, LIMIT);
      }
      if (newerSchema.safeParse(state, { jitless: true }).success)
        throw new Error("A newer version of Code60 wrote the assistants. Update Code60.");
      const store = new CustomAgentStore(root, schema.parse(state), state, release);
      await store.backfillHandles();
      return store;
    } catch (error) {
      await release();
      throw error;
    }
  }
  list() {
    return this.state.agents.map(({ definition: _, ...agent }) => ({ ...agent }));
  }
  private entry(id: string, revision?: number) {
    const agent = this.state.agents.find((a) => a.id === id);
    if (!agent) throw new Error("Custom assistant is unavailable");
    if (revision !== undefined && agent.revision !== revision)
      throw new Error("This assistant changed. Reopen it before saving.");
    return agent;
  }
  async get(id: string, revision?: number): Promise<CustomAgent> {
    const { definition, ...agent } = this.entry(id, revision);
    const directory = join(this.root, "definitions");
    await verifyRelayStorage(directory, true);
    const content = definitionSchema.parse(
      await readRelayState(join(directory, `${definition}.json`), DEFINITION_LIMIT),
    );
    if (content.name !== agent.name)
      throw new Error("Custom assistant definition changed. Existing data was preserved.");
    return { ...content, ...agent };
  }
  /** A provider or model left out of `value` is the default; a paused one stays paused. */
  async save(
    value: Pick<CustomAgent, "name" | "instructions" | "campaign" | "model">,
    id?: string,
    revision?: number,
  ) {
    const previous = id ? this.entry(id, revision) : undefined;
    // An assistant stays in the campaign it was made in.
    const campaign = previous ? previous.campaign : value.campaign;
    const handle = previous?.handle ?? generateAssistantHandle(this.usedHandles());
    const agent = customAgentSchema.parse({
      name: value.name,
      instructions: value.instructions,
      id: id ?? randomUUID(),
      revision: (previous?.revision ?? 0) + 1,
      archived: previous?.archived ?? false,
      ...(previous?.archivedAt ? { archivedAt: previous.archivedAt } : {}),
      ...(campaign ? { campaign } : {}),
      handle,
      ...(previous?.paused ? { paused: previous.paused } : {}),
      ...(value.model ? { model: value.model } : {}),
    });
    const { instructions, ...summary } = agent;
    const definition = randomUUID();
    const next = this.next({ ...summary, definition });
    const directory = join(this.root, "definitions");
    await privateDirectory(directory);
    await verifyRelayStorage(directory, true);
    // Publish immutable content before the catalog. Interrupted content is never replayed or removed.
    await writeRelayState(
      join(directory, `${definition}.json`),
      { name: agent.name, instructions },
      undefined,
      DEFINITION_LIMIT,
    );
    await this.commit(next);
    return agent;
  }
  async archive(id: string, revision: number, archived: boolean, at = new Date().toISOString()) {
    const { archivedAt: _, ...previous } = this.entry(id, revision);
    await this.commit(
      this.next({
        ...previous,
        archived,
        ...(archived ? { archivedAt: at } : {}),
        revision: previous.revision + 1,
      }),
    );
  }
  /** Pauses or resumes one: paused, its schedules do not run and it takes no messages. */
  async setPaused(id: string, revision: number, paused: CustomAgent["paused"]) {
    const { paused: _, ...previous } = this.entry(id, revision);
    const next = { ...previous, ...(paused ? { paused } : {}) };
    await this.commit(this.next({ ...next, revision: previous.revision + 1 }));
    return this.get(id);
  }
  /**
   * Removes an archived assistant from the catalog for good, and the definition it uses. Earlier
   * definitions are not named by the catalog, so they stay. An assistant of `campaign` goes with
   * that campaign whether or not it is archived. Returns what could not be removed.
   */
  async remove(id: string, campaign?: string | true): Promise<string[]> {
    const entry = this.entry(id);
    // True: the person deleted this one itself, archived or not.
    if (
      campaign !== true &&
      !entry.archived &&
      (campaign === undefined || entry.campaign !== campaign)
    )
      throw new Error("Archive this assistant before deleting it.");
    const agents = this.state.agents.filter((agent) => agent.id !== id);
    await this.commit(schema.parse({ format: formatOf(agents), agents }));
    const notRemoved: string[] = [];
    for (const path of [
      join(this.root, "definitions", `${entry.definition}.json`),
      join(this.root, entry.id),
    ])
      await rm(path, { recursive: true, force: true }).catch(() =>
        notRemoved.push(`Some of ${entry.name}'s saved files could not be removed.`),
      );
    return notRemoved;
  }
  private usedHandles(): AssistantHandle[] {
    return this.state.agents.flatMap((agent) => (agent.handle ? [agent.handle] : []));
  }
  private async backfillHandles() {
    if (!this.state.agents.some((agent) => !agent.handle)) return;
    const used = this.usedHandles();
    const agents = this.state.agents.map((agent) => {
      if (agent.handle) return agent;
      const handle = generateAssistantHandle(used);
      used.push(handle);
      return { ...agent, handle };
    });
    const next = schema.parse({ format: this.state.format, agents });
    await this.commit(next);
  }
  private next(agent: z.infer<typeof entrySchema>) {
    const agents = this.state.agents.some((a) => a.id === agent.id)
      ? this.state.agents.map((a) => (a.id === agent.id ? agent : a))
      : [...this.state.agents, agent];
    return schema.parse({ format: formatOf(agents), agents });
  }
  private async commit(next: z.infer<typeof schema>) {
    await writeRelayState(join(this.root, "agents.json"), next, this.stored, LIMIT);
    this.state = next;
    this.stored = next;
  }
  close() {
    this.closing ??= this.release();
    return this.closing;
  }
}
