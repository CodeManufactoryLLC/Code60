import type { ConfirmationId, ProjectRequestIdentity } from "../../bridge/index.js";
import type { PluginStore } from "./store.js";

/** How a plugin request names a project: by its stored ID or its loaded runtime's ID. */
export type PluginProjectIdentity = ProjectRequestIdentity;

/**
 * Everything a plugin host may ask of the application. Plugins never see the
 * application host itself; `test/boundaries.test.ts` keeps them to `bridge` and `platform`.
 */
export interface PluginHostPorts {
  /** Canonical path of the addressed known project; throws when it is forgotten or stale. */
  project(identity: PluginProjectIdentity): string;
  /** Every project the connected database knows: its stored ID and canonical path. */
  knownProjects(): readonly { id: string; path: string }[];
  /** Checks the database epoch for reads. */
  assertDatabase(epoch: number | undefined): void;
  /** Serialized, epoch-checked database write. */
  write<T>(epoch: number | undefined, operation: () => Promise<T>): Promise<T>;
  /** The connected database; throws when none is connected. */
  storage(): PluginStore;
  confirm(id: ConfirmationId, message: string): Promise<boolean>;
  now(): string;
  /** Bumps this plugin's revision and publishes a new snapshot. */
  changed(): void;
  /**
   * The UTF-8 text of a file inside `project`, by a path relative to it. Throws, with a sentence
   * a person can read, for a file outside the project's real path (a symlink out included), a
   * file over `maxBytes` without a large-file capture callback, or content that is not text.
   */
  readProjectText(
    project: string,
    relativePath: string,
    maxBytes: number,
    captureLarge?: (descriptor: number, size: number) => string,
  ): Promise<string>;
}
