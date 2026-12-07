import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  WORKFLOW_TEMPLATE_LIMIT,
  type WorkflowTemplate,
  type WorkflowTemplateFields,
  type WorkflowTemplateUse,
  workflowTemplateFieldsSchema,
  workflowTemplateMatches,
} from "../bridge/index.js";
import { fileCode, readPrivateJson, writePrivateJson } from "../platform/index.js";

const maximum = 16 * 1024 * 1024;
/** The repository a template last started in, as the backend verified it at that start. */
const repositorySchema = z.strictObject({
  path: z.string().max(32_768),
  identity: z.string().max(40_000),
  gitIdentity: z.string().max(40_000),
});
export type WorkflowTemplateRepository = z.infer<typeof repositorySchema>;
const storedSchema = z.strictObject({
  id: z.uuid(),
  revision: z.number().int().positive(),
  createdAt: z.string().max(100),
  updatedAt: z.string().max(100),
  fields: workflowTemplateFieldsSchema,
  lastRepository: repositorySchema.optional(),
});
type Stored = z.infer<typeof storedSchema>;
const fileSchema = z.strictObject({
  format: z.literal(1),
  templates: z.array(storedSchema).max(WORKFLOW_TEMPLATE_LIMIT),
});

const published = (stored: Stored): WorkflowTemplate => ({
  ...structuredClone(stored.fields),
  id: stored.id,
  revision: stored.revision,
  createdAt: stored.createdAt,
  updatedAt: stored.updatedAt,
  ...(stored.lastRepository ? { lastRepositoryLabel: stored.lastRepository.path } : {}),
});

/**
 * Parameterized workflow templates kept in one private file beside the workflow registry. The
 * owner (`DesktopWorkflows`) holds the directory lock and serializes every call, so this class
 * only validates, checks revisions and writes.
 */
export class WorkflowTemplateStore {
  private templates: Stored[] = [];
  private previous: unknown;
  private loaded = false;

  constructor(private readonly file: string) {}

  /** Read the file once. A missing file is an empty store; a damaged one is an error. */
  async load(): Promise<void> {
    if (this.loaded) return;
    const raw = await readPrivateJson(this.file, maximum).catch((error: unknown) => {
      if (fileCode(error) === "ENOENT") return undefined;
      throw error;
    });
    if (raw !== undefined) {
      this.templates = structuredClone(fileSchema.parse(raw).templates);
      if (new Set(this.templates.map((template) => template.id)).size !== this.templates.length)
        throw new Error("Duplicate workflow template identities");
      this.previous = raw;
    }
    this.loaded = true;
  }

  private async write(next: Stored[]): Promise<void> {
    const normalized = JSON.parse(
      JSON.stringify(fileSchema.parse({ format: 1 as const, templates: next })),
    ) as unknown;
    await writePrivateJson(this.file, normalized, this.previous, maximum);
    this.previous = normalized;
    this.templates = next;
  }

  private current(id: string, revision: number): Stored {
    const stored = this.templates.find((template) => template.id === id);
    if (!stored) throw new Error("Unknown workflow template");
    if (stored.revision !== revision)
      throw new Error("This template changed. Reload it before saving again.");
    return stored;
  }

  list(): WorkflowTemplate[] {
    return this.templates.map(published);
  }

  /** Create a template (no id, revision 0) or replace the named revision of an existing one. */
  async save(
    id: string | undefined,
    revision: number,
    fields: WorkflowTemplateFields,
  ): Promise<WorkflowTemplate> {
    const now = new Date().toISOString();
    const clean = workflowTemplateFieldsSchema.parse(fields);
    if (id === undefined) {
      if (revision !== 0) throw new Error("A new template starts at revision 0");
      if (this.templates.length >= WORKFLOW_TEMPLATE_LIMIT)
        throw new Error(
          `Template limit of ${WORKFLOW_TEMPLATE_LIMIT} reached. Delete one you no longer use.`,
        );
      const created: Stored = {
        id: randomUUID(),
        revision: 1,
        createdAt: now,
        updatedAt: now,
        fields: clean,
      };
      await this.write([...this.templates, created]);
      return published(created);
    }
    const stored = this.current(id, revision);
    const updated: Stored = { ...stored, revision: revision + 1, updatedAt: now, fields: clean };
    await this.write(this.templates.map((entry) => (entry === stored ? updated : entry)));
    return published(updated);
  }

  /** The template a delete names, for its confirmation; throws on a stale revision. */
  named(id: string, revision: number): WorkflowTemplate {
    return published(this.current(id, revision));
  }

  async remove(id: string, revision: number): Promise<void> {
    const stored = this.current(id, revision);
    await this.write(this.templates.filter((entry) => entry !== stored));
  }

  /** The verified repository this template last started in, if it has one. */
  repository(id: string): WorkflowTemplateRepository | undefined {
    const stored = this.templates.find((template) => template.id === id);
    return stored?.lastRepository && structuredClone(stored.lastRepository);
  }

  /** Record where a template just started. A deleted template is ignored. */
  async remember(id: string, repository: WorkflowTemplateRepository): Promise<void> {
    const stored = this.templates.find((template) => template.id === id);
    if (!stored || JSON.stringify(stored.lastRepository) === JSON.stringify(repository)) return;
    const updated: Stored = { ...stored, lastRepository: structuredClone(repository) };
    await this.write(this.templates.map((entry) => (entry === stored ? updated : entry)));
  }

  /**
   * Decide `modified` for provenance the browser sent: false only when the named revision still
   * exists and its values reproduce the tasks exactly. The name comes from the stored template.
   */
  verify(use: WorkflowTemplateUse, tasks: WorkflowTemplateFields["tasks"]): WorkflowTemplateUse {
    const stored = this.templates.find((template) => template.id === use.templateId);
    const exact =
      stored !== undefined &&
      stored.revision === use.templateRevision &&
      workflowTemplateMatches(stored.fields, use.values, tasks);
    return {
      ...structuredClone(use),
      templateName: stored?.fields.name ?? use.templateName,
      modified: !exact,
    };
  }
}
