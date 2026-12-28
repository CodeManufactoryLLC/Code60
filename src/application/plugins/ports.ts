import type {
  ConfirmationId,
  HtmlPreview,
  OpenWithApps,
  OpenWithChoice,
  OpenWithOutcome,
  ProjectRequestIdentity,
} from "../../bridge/index.js";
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
   * Open and Open with for items a plugin names by their paths inside `root`, a folder the
   * plugin owns. The application checks each path is inside it. Absent where nothing can open.
   */
  openWith?: {
    apps(root: string, paths: readonly string[]): Promise<OpenWithApps>;
    open(
      root: string,
      paths: readonly string[],
      choice: OpenWithChoice,
      confirmed: boolean,
    ): Promise<OpenWithOutcome>;
    /** Lets the gateway serve an HTML file, with the files beside it, as a page. */
    preview(root: string, path: string): Promise<HtmlPreview>;
  };
}
