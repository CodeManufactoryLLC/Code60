import { z } from "zod";

z.config({ jitless: true });

/** Wire ids in board order. Labels are the user-facing names. */
export const PROJECT_TASK_STATUSES = ["backlog", "ready", "in-progress", "done"] as const;
export const projectTaskStatusSchema = z.enum(PROJECT_TASK_STATUSES);
export type ProjectTaskStatus = z.infer<typeof projectTaskStatusSchema>;
export const PROJECT_TASK_STATUS_LABELS = {
  backlog: "Backlog",
  ready: "Ready",
  "in-progress": "In-Progress",
  done: "Done",
} as const satisfies Record<ProjectTaskStatus, string>;

export const PROJECT_TASK_LIMIT = 500;
export const PROJECT_TASK_NAME_MAX = 200;
export const PROJECT_TASK_DESCRIPTION_MAX = 10_000;

const singleLine = (text: string): boolean =>
  text.trim().length > 0 &&
  [...text].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127 && code !== 0x2028 && code !== 0x2029;
  });

export const projectTaskFieldsSchema = z.strictObject({
  name: z
    .string()
    .max(PROJECT_TASK_NAME_MAX, `Use at most ${PROJECT_TASK_NAME_MAX} characters`)
    .refine(singleLine, "Enter a single-line name"),
  description: z
    .string()
    .max(PROJECT_TASK_DESCRIPTION_MAX, "Use at most 10,000 characters")
    .default(""),
  status: projectTaskStatusSchema,
});

const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const projectTaskSchema = projectTaskFieldsSchema.extend({
  id: z.string().uuid(),
  position: counter,
  revision: counter.min(1),
  createdAt: z.string().max(64),
  updatedAt: z.string().max(64),
});
export type ProjectTask = z.infer<typeof projectTaskSchema>;
