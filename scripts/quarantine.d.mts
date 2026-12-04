export interface QuarantineEntry {
  file: string;
  owner: string;
  issue: string;
  added: string;
  expires: string;
  reason?: string;
}
export function loadQuarantine(root?: string): QuarantineEntry[];
export function quarantineMode(env?: NodeJS.ProcessEnv): "" | "exclude" | "only";
export function quarantinedFiles(entries: QuarantineEntry[]): string[];
export function applyQuarantine<T>(
  items: T[],
  toPath: (item: T) => string,
  files: string[],
  mode: "" | "exclude" | "only",
): T[];
