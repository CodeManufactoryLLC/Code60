import { z } from "zod";
import { runIdSchema } from "../contracts/index.js";
import { pairedProjectIdentity, projectRequestFields } from "./project-identity.js";

const chatChangesActionSchema = z
  .strictObject({
    project: z.string().min(1).max(4096),
    ...projectRequestFields,
    /** The conversation's run ID. */
    chatId: runIdSchema,
    type: z.enum(["status", "apply", "undo", "recover", "resolve"]),
  })
  .refine(pairedProjectIdentity);
export type ChatChangesAction = z.infer<typeof chatChangesActionSchema>;

/** Where one conversation's working tree stands against the project folder. */
export interface ChatChangesView {
  /** False until the conversation has dispatched a worker in a Git project. */
  available: boolean;
  /** The conversation's own working tree and branch. */
  worktree?: string;
  branch?: string;
  /** Files changed in the working tree since the last application, at most 200 paths. */
  pending: string[];
  pendingCount: number;
  /** Set by the application that just ran. */
  applied?: number;
  /** True when the latest application can be undone. */
  undoable: boolean;
  /** Paths the last attempt could not merge into the project folder. Nothing was written. */
  conflicts: { path: string; reason: string }[];
  /** An interrupted application must be recovered before anything else. */
  recovery: boolean;
}

export function parseChatChangesAction(value: unknown): ChatChangesAction {
  const result = chatChangesActionSchema.safeParse(value, { jitless: true });
  if (!result.success) throw new Error("Invalid conversation changes request");
  return result.data;
}
