import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import {
  type AgentSetupRecord,
  type CodeModeOff,
  type ModelDefaultsRecord,
  type PluginSwitches,
  type PollSettingsPatch,
  parseAgentSetupRecord,
  parseBoolean,
  parseCodeModeOff,
  parseGlobalRules,
  parseModelDefaults,
  parsePluginSwitches,
  parsePollSettings,
  parseUserKeymap,
  type UserKeymap,
} from "../bridge/index.js";
import {
  atomicReplace,
  type FileIdentity,
  installationSnapshot,
  PRIVATE_FILE_MODE,
  privateDirectory,
  writeInstallationFile,
  writePrivateFile,
} from "../platform/index.js";

const INVALID_PREFERENCES =
  "Saved desktop preferences (desktop.json in the Code60 state folder) are unreadable; the file was preserved. Fix or remove it, then try again.";

/** Remembers the selected project database between launches. */
export interface DesktopPreferences {
  modelDefaults?(): Promise<ModelDefaultsRecord>;
  setModelDefaults?(record: ModelDefaultsRecord): Promise<void>;
  /** The verified providers; `primary` is the only saved choice of orchestration provider. */
  agentSetup?(): Promise<AgentSetupRecord | null>;
  /** A null record clears agent setup. */
  setAgentSetup?(record: AgentSetupRecord | null): Promise<void>;
  selection?(): Promise<{ path?: string; identity: FileIdentity | null }>;
  selectInitial?(database: string, previous: FileIdentity | null): Promise<void>;
  read(): Promise<string | undefined>;
  write(database: string): Promise<void>;
  polling?(): Promise<PollSettingsPatch>;
  setPolling?(settings: PollSettingsPatch): Promise<void>;
  orchestrationAutoApproval?(): Promise<boolean>;
  setOrchestrationAutoApproval?(enabled: boolean): Promise<void>;
  /** Whether agents' GitHub changes go ahead without asking; off unless saved on. */
  githubAutoApproval?(): Promise<boolean>;
  setGithubAutoApproval?(enabled: boolean): Promise<void>;
  /** Providers with Code Mode turned off; empty when none are saved. */
  codeModeOff?(): Promise<CodeModeOff>;
  setCodeModeOff?(off: CodeModeOff): Promise<void>;
  /** The user's global rules for agents; empty when none are saved. */
  globalRules?(): Promise<string>;
  setGlobalRules?(rules: string): Promise<void>;
  /** Settings → Plugins choices; a plugin with no entry uses its default. */
  plugins?(): Promise<PluginSwitches>;
  setPlugins?(switches: PluginSwitches): Promise<void>;
  /** The user's keyboard shortcut changes; empty when none are saved. */
  keybindings?(): Promise<UserKeymap>;
  setKeybindings?(keymap: UserKeymap): Promise<void>;
}

export function filePreferences(file: string): DesktopPreferences & {
  transparent(): Promise<boolean>;
  setTransparent(enabled: boolean): Promise<void>;
  updateCheck(): Promise<boolean>;
  setUpdateCheck(enabled: boolean): Promise<void>;
  polling(): Promise<PollSettingsPatch>;
  setPolling(settings: PollSettingsPatch): Promise<void>;
} {
  /** Reads fall back to defaults for an unreadable file; `strict` (every write) refuses instead. */
  async function load(strict = false): Promise<Record<string, unknown>> {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
    if (strict) throw new Error(INVALID_PREFERENCES);
    return {};
  }
  // Every write shares one queue so no setting can lose another's changes. Writes merge into the
  // saved object and refuse an unreadable file, so one setting never discards the others.
  let pending = Promise.resolve();
  function update(patch: Record<string, unknown>): Promise<void> {
    const result = pending.then(async () => {
      const value = { ...(await load(true)), ...patch };
      await privateDirectory(dirname(file));
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writePrivateFile(temporary, `${JSON.stringify(value)}\n`, {
          mode: PRIVATE_FILE_MODE,
          flag: "wx",
        });
        await atomicReplace(temporary, file);
      } finally {
        await rm(temporary, { force: true });
      }
    });
    pending = result.catch(() => {});
    return result;
  }
  async function selection() {
    const snapshot = await installationSnapshot(file, 1024 * 1024, true);
    const value: unknown = snapshot ? JSON.parse(snapshot.text) : {};
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Invalid database selection metadata");
    const data = value as Record<string, unknown>;
    if (
      Object.hasOwn(data, "database") &&
      (typeof data.database !== "string" ||
        !isAbsolute(data.database) ||
        /[\0\r\n]/.test(data.database))
    )
      throw new Error("Invalid saved database selection; existing metadata preserved");
    return {
      ...(typeof data.database === "string" ? { path: data.database } : {}),
      identity: snapshot?.identity ?? null,
    };
  }
  return {
    selection,
    selectInitial(database, previous) {
      const result = pending.then(async () => {
        const current = await selection();
        if (JSON.stringify(current.identity) !== JSON.stringify(previous))
          throw new Error("Database selection changed during setup");
        const value = await load(true);
        await privateDirectory(dirname(file));
        await writeInstallationFile(file, `${JSON.stringify({ ...value, database })}\n`, previous);
      });
      pending = result.catch(() => {});
      return result;
    },
    async modelDefaults() {
      return parseModelDefaults((await load()).modelDefaults ?? { version: 1, providers: {} });
    },
    setModelDefaults(record) {
      return update({ modelDefaults: parseModelDefaults(record) });
    },
    async agentSetup() {
      const value = (await load()).agentSetup;
      return value == null ? null : parseAgentSetupRecord(value);
    },
    setAgentSetup(value) {
      // `orchestrationProvider` was a write-only copy of the primary in earlier releases; drop it.
      return update({
        agentSetup: value === null ? null : parseAgentSetupRecord(value),
        orchestrationProvider: undefined,
      });
    },
    async read() {
      const { database } = await load();
      return typeof database === "string" && isAbsolute(database) ? database : undefined;
    },
    write(database) {
      return update({ database });
    },
    async transparent() {
      return (await load()).transparent === true;
    },
    setTransparent(enabled) {
      return update({ transparent: enabled });
    },
    async updateCheck() {
      return (await load()).updateCheck !== false;
    },
    setUpdateCheck(enabled) {
      return update({ updateCheck: enabled });
    },
    async polling() {
      const value = (await load()).polling;
      if (value === undefined) return {};
      return parsePollSettings(value);
    },
    async setPolling(settings) {
      return update({ polling: parsePollSettings(settings) });
    },
    async orchestrationAutoApproval() {
      const value = (await load(true)).orchestrationAutoApproval;
      return value === undefined ? true : parseBoolean(value);
    },
    setOrchestrationAutoApproval(enabled) {
      return update({ orchestrationAutoApproval: parseBoolean(enabled) });
    },
    async githubAutoApproval() {
      const value = (await load(true)).githubAutoApproval;
      return value === undefined ? false : parseBoolean(value);
    },
    setGithubAutoApproval(enabled) {
      return update({ githubAutoApproval: parseBoolean(enabled) });
    },
    async codeModeOff() {
      const value = (await load(true)).codeModeOff;
      return value === undefined ? {} : parseCodeModeOff(value);
    },
    setCodeModeOff(off) {
      return update({ codeModeOff: parseCodeModeOff(off) });
    },
    async globalRules() {
      const value = (await load(true)).globalRules;
      return value === undefined ? "" : parseGlobalRules(value);
    },
    setGlobalRules(rules) {
      return update({ globalRules: parseGlobalRules(rules) });
    },
    async plugins() {
      const value = (await load(true)).plugins;
      return value === undefined ? {} : parsePluginSwitches(value);
    },
    setPlugins(switches) {
      return update({ plugins: parsePluginSwitches(switches) });
    },
    async keybindings() {
      const value = (await load(true)).keybindings;
      return value === undefined ? { version: 1, bindings: [] } : parseUserKeymap(value);
    },
    setKeybindings(keymap) {
      return update({ keybindings: parseUserKeymap(keymap) });
    },
  };
}
