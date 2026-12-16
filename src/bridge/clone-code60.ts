import { z } from "zod";

z.config({ jitless: true });

/** Fixed contributor source. Never a request field: browsers cannot choose a remote or path. */
export const CODE60_REPOSITORY_URL = "https://github.com/CodeManufactoryLLC/code60.git";
/** Fixed checkout directory name inside the first usable workspace root. */
export const CODE60_CLONE_DIRECTORY = "code60";

const cloneCode60RequestSchema = z.strictObject({
  action: z.enum(["status", "clone"]),
});
export type CloneCode60Request = z.infer<typeof cloneCode60RequestSchema>;

export function parseCloneCode60Request(value: unknown): CloneCode60Request {
  return cloneCode60RequestSchema.parse(value);
}

type CloneCode60State =
  /** Not running in a Code60 container, or no workspace root can hold a checkout. */
  | "unavailable"
  | "ready"
  | "cloning"
  | "cloned"
  /** The destination exists but is not a Git checkout; Code60 never overwrites it. */
  | "blocked"
  | "failed";

export interface CloneCode60Status {
  state: CloneCode60State;
  repositoryUrl: string;
  /** Absolute checkout path inside the workspace root, or null when unavailable. */
  destination: string | null;
  /** Fixed, allowlisted message. */
  message: string | null;
  /**
   * For a failed clone: Git's own words, redacted and bounded by the backend (SEC-1.2.11), for
   * the person on this page only. Null when there are none.
   */
  detail: string | null;
}
