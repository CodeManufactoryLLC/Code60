import type { ConfirmationId, ProjectRequestIdentity } from "../../bridge/index.js";
import type { PluginStore } from "./store.js";

/** How a plugin request names a project: by its stored ID or its loaded runtime's ID. */
export type PluginProjectIdentity = ProjectRequestIdentity;

/**
 * Everything a plugin host may ask of the application (KB-ARCH-016). Plugins never see the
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
}
