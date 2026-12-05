import type { ConfirmationId, ProjectRequestIdentity } from "../../bridge/index.js";
import type { PluginStore } from "./store.js";

/** How a plugin request names a project: an open project by id, or a recent one by path. */
export type PluginProjectIdentity = ProjectRequestIdentity & { projectPath?: string | undefined };

/**
 * Everything a plugin host may ask of the application (KB-ARCH-015). Plugins never see the
 * application host itself; `test/boundaries.test.ts` keeps them to `bridge` and `platform`.
 */
export interface PluginHostPorts {
  /** Canonical path of the addressed open or recent project; throws when it is closed or stale. */
  project(identity: PluginProjectIdentity): string;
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
}
