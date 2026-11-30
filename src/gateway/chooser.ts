import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, lstat, mkdir, opendir, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type {
  Choice,
  ChoiceRestriction,
  Choices,
  ChooserDiagnostic,
  ChooserRootSummary,
  PickKind,
} from "../bridge/index.js";
import { stateHome } from "../core/index.js";
import { fileCode, userHome } from "../platform/index.js";

type Selection = {
  path: string;
  device: bigint;
  inode: bigint;
  directory: boolean;
  symlinkPath?: string;
};

export interface HostChooserOptions {
  env?: Readonly<NodeJS.ProcessEnv>;
  initialDirectory?: string;
  openProjectPaths?: readonly string[];
  autoApproveEnabled?: boolean;
  platform?: NodeJS.Platform;
  execPath?: string;
}

export interface ChooserListOptions {
  showHidden?: boolean;
  offset?: number;
  rootsView?: boolean;
}

export interface RestrictedClassification {
  level: ChoiceRestriction;
  reason?: string;
}

/** Folder-like pickers: projects (any folder) and repositories (Git roots only). */
const projectLike = (kind: PickKind) => kind === "folder" || kind === "repository";

const PAGE_SIZE = 200;
const MAX_RAW_ENTRIES = 50_000;
const MAX_CANDIDATES = 5_000;
const SELECTION_HIGH_WATER = 2048;
const SELECTION_LOW_WATER = 1536;
const MAX_TRAIL_IDS = 64;
const MAX_REJECTED_IDS = 512;

const filename = (name: string) => {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    [...name].some((character) => (character.codePointAt(0) ?? 0) < 32) ||
    /[/\\]/.test(name)
  )
    throw new Error("Use a filename without path separators.");
  return name;
};

const contained = (root: string, path: string) => {
  const child = relative(root, path);
  return (
    child === "" || (child !== ".." && !child.startsWith(`..${sep}`) && !child.startsWith(sep))
  );
};

const quoteShellArg = (value: string) =>
  /^[A-Za-z0-9_./:@+-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

function dataHomePath(env: Readonly<NodeJS.ProcessEnv>): string {
  const configured = env.XDG_DATA_HOME;
  if (configured && configured.startsWith("/") && !configured.includes("\0")) {
    return resolve(configured);
  }
  return join(userHome(env), ".local", "share");
}

async function canonicalOrResolve(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

interface PolicyPaths {
  homeDir: string;
  code60StateDir: string;
  code60DataDir: string;
  code60DatabasesDir: string;
  sensitiveDirs: { path: string; reason: string }[];
  tccDirs: string[];
}

async function resolvePolicyPaths(env: Readonly<NodeJS.ProcessEnv>): Promise<PolicyPaths> {
  const homeDir = await canonicalOrResolve(userHome(env));
  const code60StateDir = await canonicalOrResolve(join(stateHome(env), "code60"));
  const code60DataDir = await canonicalOrResolve(join(dataHomePath(env), "code60"));
  const code60DatabasesDir = await canonicalOrResolve(join(code60DataDir, "databases"));
  const sensitiveSpecs: [string, string][] = [
    [join(homeDir, ".ssh"), "Contains SSH keys and private credentials."],
    [join(homeDir, ".aws"), "Contains AWS credentials and configuration."],
    [join(homeDir, ".gnupg"), "Contains GPG private keys."],
    [join(homeDir, ".kube"), "Contains Kubernetes cluster credentials."],
    [join(homeDir, "Library"), "Contains macOS application data, keychains, and system files."],
    [join(homeDir, ".Trash"), "System Trash folder."],
  ];
  const sensitiveDirs = await Promise.all(
    sensitiveSpecs.map(async ([path, reason]) => ({
      path: await canonicalOrResolve(path),
      reason,
    })),
  );
  const tccDirs = await Promise.all(
    [
      join(homeDir, "Desktop"),
      join(homeDir, "Documents"),
      join(homeDir, "Downloads"),
      join(homeDir, "Library"),
      "/Volumes",
    ].map((path) => canonicalOrResolve(path)),
  );
  return {
    homeDir,
    code60StateDir,
    code60DataDir,
    code60DatabasesDir,
    sensitiveDirs,
    tccDirs,
  };
}

function classifyWithPolicy(
  canonicalPath: string,
  policy: PolicyPaths,
  kind: PickKind,
): RestrictedClassification {
  const segments = canonicalPath.split(sep).filter(Boolean);
  if (segments.includes(".git")) {
    return {
      level: "blocked",
      reason: "Git metadata directory (.git) cannot be opened as a project.",
    };
  }
  if (segments.includes(".code60_workspace")) {
    return {
      level: "blocked",
      reason: "Code60 internal workspace directory cannot be opened as a project.",
    };
  }
  if (contained(policy.code60StateDir, canonicalPath)) {
    return {
      level: "blocked",
      reason: "Code60 internal state directory cannot be opened as a project.",
    };
  }
  if (contained(policy.code60DataDir, canonicalPath)) {
    const isDatabasePicker = kind === "database-open" || kind === "database-create";
    const allowedDatabasePath =
      isDatabasePicker &&
      (canonicalPath === policy.code60DataDir ||
        contained(policy.code60DatabasesDir, canonicalPath));
    if (!allowedDatabasePath) {
      return {
        level: "blocked",
        reason: "Code60 internal data directory cannot be opened as a project.",
      };
    }
  }
  if (!projectLike(kind)) {
    return { level: "none" };
  }
  if (canonicalPath === "/") {
    return {
      level: "warn",
      reason: "Opening the filesystem root exposes the entire machine to unsandboxed agents.",
    };
  }
  if (canonicalPath === policy.homeDir) {
    return {
      level: "warn",
      reason:
        "Opening your home directory exposes personal files, configs, and credentials to unsandboxed agents.",
    };
  }
  for (const sensitive of policy.sensitiveDirs) {
    if (contained(sensitive.path, canonicalPath)) {
      return { level: "warn", reason: sensitive.reason };
    }
  }
  return { level: "none" };
}

/** Shared backend policy for restricted or sensitive project directories (Decision 2A). */
export async function classifyRestrictedDirectory(
  directoryPath: string,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  kind: PickKind = "folder",
): Promise<RestrictedClassification> {
  const canonical = await canonicalOrResolve(directoryPath);
  const policy = await resolvePolicyPaths(env);
  return classifyWithPolicy(canonical, policy, kind);
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function isReadableDirectory(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.R_OK | fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** A chooser owns its opaque selections. Paths from the browser are never accepted. */
export class HostChooser {
  private readonly selections = new Map<string, Selection>();
  private readonly rejected = new Map<string, string>();
  private readonly rootIds = new Set<string>();
  private readonly trailIds: string[] = [];
  private currentPageIds = new Set<string>();
  private currentBreadcrumbIds = new Set<string>();
  private rootsLoaded = false;
  private roots: string[] = [];
  private rootSummaries: ChooserRootSummary[] = [];
  private policy: PolicyPaths | undefined;
  private openProjectSet = new Set<string>();
  private readonly env: Readonly<NodeJS.ProcessEnv>;
  private readonly platform: NodeJS.Platform;
  private readonly execPath: string;

  constructor(
    private readonly configuredRoots: readonly string[],
    readonly kind: PickKind,
    private readonly options: HostChooserOptions = {},
  ) {
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.execPath = options.execPath ?? process.execPath;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.rootsLoaded) return;
    this.policy = await resolvePolicyPaths(this.env);
    const settled = await Promise.allSettled(
      this.configuredRoots.map(async (root) => {
        const canonical = await realpath(root);
        const info = await lstat(canonical);
        if (!info.isDirectory()) throw new Error("not-a-directory");
        return canonical;
      }),
    );
    const healthy = new Set<string>();
    const summaries: ChooserRootSummary[] = [];
    for (let index = 0; index < this.configuredRoots.length; index++) {
      const configured = this.configuredRoots[index] ?? "";
      const outcome = settled[index];
      if (outcome?.status === "fulfilled") {
        healthy.add(outcome.value);
        summaries.push({ path: outcome.value, available: true });
      } else {
        const notDir =
          outcome?.status === "rejected" &&
          outcome.reason instanceof Error &&
          outcome.reason.message === "not-a-directory";
        summaries.push({
          path: configured,
          available: false,
          reason: notDir ? "Path is not a directory" : "Path not found or inaccessible",
        });
      }
    }
    this.roots = [...healthy];
    this.rootSummaries = summaries;
    const openCanonicals = await Promise.allSettled(
      (this.options.openProjectPaths ?? []).map((path) => realpath(path)),
    );
    this.openProjectSet = new Set(
      openCanonicals.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])),
    );
    this.rootsLoaded = true;
  }

  private rememberTrail(id: string) {
    const existing = this.trailIds.indexOf(id);
    if (existing !== -1) this.trailIds.splice(existing, 1);
    this.trailIds.push(id);
    while (this.trailIds.length > MAX_TRAIL_IDS) this.trailIds.shift();
  }

  private rememberRejected(reason: string): string {
    const id = randomUUID();
    this.rejected.set(id, reason);
    while (this.rejected.size > MAX_REJECTED_IDS) {
      const oldest = this.rejected.keys().next().value;
      if (oldest !== undefined) this.rejected.delete(oldest);
      else break;
    }
    return id;
  }

  private pruneSelections() {
    if (this.selections.size <= SELECTION_HIGH_WATER) return;
    const pinned = new Set<string>([
      ...this.rootIds,
      ...this.trailIds,
      ...this.currentPageIds,
      ...this.currentBreadcrumbIds,
    ]);
    for (const key of this.selections.keys()) {
      if (this.selections.size <= SELECTION_LOW_WATER) break;
      if (!pinned.has(key)) this.selections.delete(key);
    }
  }

  private async capture(path: string, symlinkPath?: string): Promise<string> {
    const canonical = await realpath(path);
    if (!this.roots.some((root) => contained(root, canonical)))
      throw new Error("This selection is outside the configured workspace roots.");
    const info = await lstat(canonical, { bigint: true });
    if (!info.isDirectory() && !info.isFile()) throw new Error("Unsupported selection.");
    this.pruneSelections();
    const id = randomUUID();
    this.selections.set(id, {
      path: canonical,
      device: info.dev,
      inode: info.ino,
      directory: info.isDirectory(),
      ...(symlinkPath ? { symlinkPath } : {}),
    });
    return id;
  }

  private async selection(id: string): Promise<Selection> {
    const rejectedReason = this.rejected.get(id);
    if (rejectedReason) throw new Error(rejectedReason);
    const selected = this.selections.get(id);
    if (!selected) throw new Error("Selection expired. Choose it again.");
    if (selected.symlinkPath) {
      let resolvedTarget: string;
      try {
        resolvedTarget = await realpath(selected.symlinkPath);
      } catch {
        throw new Error("Selection changed. Choose it again.");
      }
      if (resolvedTarget !== selected.path) throw new Error("Selection changed. Choose it again.");
    }
    const canonical = await realpath(selected.path);
    const info = await lstat(canonical, { bigint: true });
    if (
      canonical !== selected.path ||
      info.dev !== selected.device ||
      info.ino !== selected.inode ||
      info.isDirectory() !== selected.directory
    )
      throw new Error("Selection changed. Choose it again.");
    // Recheck containment, including a replaced ancestor, after every await.
    if (!this.roots.some((root) => contained(root, canonical)))
      throw new Error("Selection is outside the workspace roots.");
    return selected;
  }

  private classify(canonicalPath: string): RestrictedClassification {
    if (!this.policy) return { level: "none" };
    return classifyWithPolicy(canonicalPath, this.policy, this.kind);
  }

  private classifyAccessError(canonicalPath: string, error: unknown): ChooserDiagnostic | null {
    const code = fileCode(error);
    if (code !== "EPERM" && code !== "EACCES") return null;
    const folderLabel = basename(canonicalPath) || canonicalPath;
    const isMacTcc =
      this.platform === "darwin" &&
      Boolean(this.policy?.tccDirs.some((dir) => contained(dir, canonicalPath)));
    if (isMacTcc) {
      return {
        category: "macos-tcc",
        message:
          "macOS blocked access to this protected folder. Open System Settings > Privacy & Security > Files and Folders (or Full Disk Access) and allow the Node runtime registered for Code60.",
        runtimePath: this.execPath,
        folderLabel,
      };
    }
    return {
      category: "posix-permission",
      message:
        "Permission denied reading this folder. Verify directory ownership and read/execute permissions for the user running Code60.",
      runtimePath: this.execPath,
      folderLabel,
    };
  }

  private hasMultipleOrUnavailableRoots(): boolean {
    return this.rootSummaries.length > 1 || this.rootSummaries.some((root) => !root.available);
  }

  private async listRootsView(needle: string, showHidden: boolean): Promise<Choices> {
    const pageIds = new Set<string>();
    const entries: Choice[] = [];
    for (const summary of this.rootSummaries) {
      if (needle && !summary.path.toLowerCase().includes(needle)) continue;
      if (!summary.available) {
        const reason = summary.reason ?? "Path not found or inaccessible";
        entries.push({
          id: this.rememberRejected(`Workspace root is unavailable: ${reason}.`),
          name: summary.path,
          directory: true,
          kind: "directory",
          unavailable: true,
          unavailableReason: reason,
        });
        continue;
      }
      const id = await this.capture(summary.path);
      this.rootIds.add(id);
      pageIds.add(id);
      const restriction = this.classify(summary.path);
      const readable = await isReadableDirectory(summary.path);
      entries.push({
        id,
        name: summary.path,
        directory: true,
        kind: "directory",
        access: readable ? "ok" : "denied",
        restriction: restriction.level,
        ...(restriction.reason ? { restrictionReason: restriction.reason } : {}),
        ...(projectLike(this.kind)
          ? { isGitRepo: readable && (await exists(join(summary.path, ".git"))) }
          : {}),
        ...(this.kind === "folder" && this.openProjectSet.has(summary.path)
          ? { alreadyOpen: true }
          : {}),
      });
    }
    this.currentPageIds = pageIds;
    this.currentBreadcrumbIds = new Set();
    return {
      directory: "Workspace roots",
      isRootsView: true,
      truncated: false,
      showHidden,
      roots: [...this.rootSummaries],
      entries,
      ...(this.kind === "folder" && this.options.autoApproveEnabled !== undefined
        ? { autoApproveEnabled: this.options.autoApproveEnabled }
        : {}),
    };
  }

  private async listDirectory(
    selected: Selection,
    selectedId: string,
    needle: string,
    showHidden: boolean,
    offset: number,
  ): Promise<Choices> {
    const matchingRoot = [...this.roots]
      .filter((root) => contained(root, selected.path))
      .sort((a, b) => b.length - a.length)[0];
    const breadcrumbs: NonNullable<Choices["breadcrumbs"]> = [];
    const breadcrumbIds = new Set<string>();
    if (this.hasMultipleOrUnavailableRoots()) {
      breadcrumbs.push({ label: "Workspace roots" });
    }
    if (matchingRoot) {
      const rootCrumbId = await this.capture(matchingRoot);
      this.rootIds.add(rootCrumbId);
      breadcrumbIds.add(rootCrumbId);
      breadcrumbs.push({ id: rootCrumbId, label: matchingRoot });
      const rel = relative(matchingRoot, selected.path);
      if (rel) {
        let cursor = matchingRoot;
        for (const segment of rel.split(sep).filter(Boolean)) {
          cursor = join(cursor, segment);
          const crumbId = await this.capture(cursor);
          breadcrumbIds.add(crumbId);
          breadcrumbs.push({ id: crumbId, label: segment });
        }
      }
    }
    const pageIds = new Set<string>();
    const entries: Choice[] = [];
    const currentRestriction = this.classify(selected.path);
    const currentId = await this.capture(selected.path, selected.symlinkPath);
    pageIds.add(currentId);
    this.rememberTrail(currentId);
    const [currentIsGitRepo, currentHasMcp] = projectLike(this.kind)
      ? await Promise.all([
          exists(join(selected.path, ".git")),
          exists(join(selected.path, ".mcp.json")),
        ])
      : [false, false];
    const currentEntry: Choice = {
      id: currentId,
      name: ".",
      directory: true,
      kind: "directory",
      access: "ok",
      restriction: currentRestriction.level,
      ...(currentRestriction.reason ? { restrictionReason: currentRestriction.reason } : {}),
      ...(projectLike(this.kind)
        ? { isGitRepo: currentIsGitRepo, hasMcpConfig: currentHasMcp }
        : {}),
      ...(this.kind === "folder" && this.openProjectSet.has(selected.path)
        ? { alreadyOpen: true }
        : {}),
    };
    const parent = dirname(selected.path);
    let parentEntry: Choice | undefined;
    if (
      offset === 0 &&
      parent !== selected.path &&
      this.roots.some((root) => contained(root, parent))
    ) {
      const parentId = await this.capture(parent);
      pageIds.add(parentId);
      parentEntry = { id: parentId, name: "..", directory: true, kind: "directory" };
    }

    let directoryHandle: Awaited<ReturnType<typeof opendir>>;
    try {
      directoryHandle = await opendir(selected.path);
    } catch (error) {
      const diagnostic = this.classifyAccessError(selected.path, error);
      if (diagnostic) {
        this.currentPageIds = pageIds;
        this.currentBreadcrumbIds = breadcrumbIds;
        return {
          directory: selected.path,
          isRootsView: false,
          breadcrumbs,
          entries: [{ ...currentEntry, access: "denied" }, ...(parentEntry ? [parentEntry] : [])],
          truncated: false,
          totalCount: 0,
          showHidden,
          roots: [...this.rootSummaries],
          diagnostic,
          ...(currentRestriction.level !== "none" && currentRestriction.reason
            ? {
                currentRestriction: {
                  level: currentRestriction.level,
                  reason: currentRestriction.reason,
                },
              }
            : {}),
          ...(this.kind === "folder" && this.options.autoApproveEnabled !== undefined
            ? { autoApproveEnabled: this.options.autoApproveEnabled }
            : {}),
        };
      }
      throw error;
    }

    type Candidate = {
      name: string;
      isDirectory: boolean;
      isSymbolicLink: boolean;
    };
    const candidates: Candidate[] = [];
    let rawExamined = 0;
    let scanCapped = false;
    try {
      for await (const entry of directoryHandle) {
        if (++rawExamined > MAX_RAW_ENTRIES) {
          scanCapped = true;
          break;
        }
        const isDir = entry.isDirectory();
        const isSym = entry.isSymbolicLink();
        const isDbFile =
          !isDir &&
          !isSym &&
          this.kind === "database-open" &&
          /\.(?:db|sqlite3?)$/i.test(entry.name);
        if (!isDir && !isSym && !isDbFile) continue;
        if (!showHidden && entry.name.startsWith(".")) continue;
        if (needle && !entry.name.toLowerCase().includes(needle)) continue;
        if (candidates.length >= MAX_CANDIDATES) {
          scanCapped = true;
          break;
        }
        candidates.push({ name: entry.name, isDirectory: isDir, isSymbolicLink: isSym });
      }
    } catch (error) {
      const diagnostic = this.classifyAccessError(selected.path, error);
      if (diagnostic) {
        this.currentPageIds = pageIds;
        this.currentBreadcrumbIds = breadcrumbIds;
        return {
          directory: selected.path,
          isRootsView: false,
          breadcrumbs,
          entries: [{ ...currentEntry, access: "denied" }, ...(parentEntry ? [parentEntry] : [])],
          truncated: false,
          totalCount: 0,
          showHidden,
          roots: [...this.rootSummaries],
          diagnostic,
          ...(currentRestriction.level !== "none" && currentRestriction.reason
            ? {
                currentRestriction: {
                  level: currentRestriction.level,
                  reason: currentRestriction.reason,
                },
              }
            : {}),
          ...(this.kind === "folder" && this.options.autoApproveEnabled !== undefined
            ? { autoApproveEnabled: this.options.autoApproveEnabled }
            : {}),
        };
      }
      throw error;
    }

    candidates.sort(
      (a, b) =>
        Number(b.isDirectory || b.isSymbolicLink) - Number(a.isDirectory || a.isSymbolicLink) ||
        a.name.localeCompare(b.name),
    );

    const page = candidates.slice(offset, offset + PAGE_SIZE);
    for (const candidate of page) {
      const entryPath = join(selected.path, candidate.name);
      if (candidate.isSymbolicLink) {
        try {
          const targetCanonical = await realpath(entryPath);
          const targetInfo = await lstat(targetCanonical, { bigint: true });
          const targetIsDir = targetInfo.isDirectory();
          const targetIsDbFile =
            !targetIsDir &&
            targetInfo.isFile() &&
            this.kind === "database-open" &&
            /\.(?:db|sqlite3?)$/i.test(candidate.name);
          if (!targetIsDir && !targetIsDbFile) continue;
          const insideRoots = this.roots.some((root) => contained(root, targetCanonical));
          if (!insideRoots) {
            const hint = `Points outside configured roots. Run: code60 roots add ${quoteShellArg(targetCanonical)}`;
            entries.push({
              id: this.rememberRejected(hint),
              name: candidate.name,
              directory: targetIsDir,
              kind: "symlink-outside-root",
              symlinkHint: hint,
            });
            continue;
          }
          const restriction = targetIsDir
            ? this.classify(targetCanonical)
            : { level: "none" as const };
          const id = await this.capture(targetCanonical, entryPath);
          pageIds.add(id);
          const readable = targetIsDir ? await isReadableDirectory(targetCanonical) : true;
          const [isGitRepo, hasMcpConfig] =
            targetIsDir && projectLike(this.kind) && readable
              ? await Promise.all([
                  exists(join(targetCanonical, ".git")),
                  exists(join(targetCanonical, ".mcp.json")),
                ])
              : [false, false];
          entries.push({
            id,
            name: candidate.name,
            directory: targetIsDir,
            kind: "symlink-in-root",
            access: readable ? "ok" : "denied",
            restriction: restriction.level,
            ...(restriction.reason ? { restrictionReason: restriction.reason } : {}),
            ...(targetIsDir && projectLike(this.kind) ? { isGitRepo, hasMcpConfig } : {}),
            ...(targetIsDir && this.kind === "folder" && this.openProjectSet.has(targetCanonical)
              ? { alreadyOpen: true }
              : {}),
          });
        } catch {
          /* Broken or unreadable symlinks are skipped. */
        }
        continue;
      }

      try {
        const canonicalEntry = await realpath(entryPath);
        if (!this.roots.some((root) => contained(root, canonicalEntry))) continue;
        const id = await this.capture(canonicalEntry);
        pageIds.add(id);
        if (candidate.isDirectory) {
          const restriction = this.classify(canonicalEntry);
          const readable = await isReadableDirectory(canonicalEntry);
          const [isGitRepo, hasMcpConfig] =
            projectLike(this.kind) && readable
              ? await Promise.all([
                  exists(join(canonicalEntry, ".git")),
                  exists(join(canonicalEntry, ".mcp.json")),
                ])
              : [false, false];
          entries.push({
            id,
            name: candidate.name,
            directory: true,
            kind: "directory",
            access: readable ? "ok" : "denied",
            restriction: restriction.level,
            ...(restriction.reason ? { restrictionReason: restriction.reason } : {}),
            ...(projectLike(this.kind) ? { isGitRepo, hasMcpConfig } : {}),
            ...(this.kind === "folder" && this.openProjectSet.has(canonicalEntry)
              ? { alreadyOpen: true }
              : {}),
          });
        } else {
          entries.push({
            id,
            name: candidate.name,
            directory: false,
            kind: "file",
            access: "ok",
            restriction: "none",
          });
        }
      } catch {
        /* Replaced and out-of-root entries are not selectable. */
      }
    }

    await this.selection(selectedId);
    entries.sort(
      (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
    );
    const finalEntries: Choice[] = [
      currentEntry,
      ...(parentEntry ? [parentEntry] : []),
      ...entries,
    ];
    this.currentPageIds = offset === 0 ? pageIds : new Set([...this.currentPageIds, ...pageIds]);
    this.currentBreadcrumbIds = breadcrumbIds;
    const nextOffset = offset + page.length < candidates.length ? offset + page.length : undefined;
    const truncated = nextOffset !== undefined || scanCapped;
    return {
      directory: selected.path,
      isRootsView: false,
      breadcrumbs,
      entries: finalEntries,
      truncated,
      ...(nextOffset !== undefined ? { nextOffset } : {}),
      totalCount: candidates.length,
      showHidden,
      roots: [...this.rootSummaries],
      ...(currentRestriction.level !== "none" && currentRestriction.reason
        ? {
            currentRestriction: {
              level: currentRestriction.level,
              reason: currentRestriction.reason,
            },
          }
        : {}),
      ...(this.kind === "folder" && this.options.autoApproveEnabled !== undefined
        ? { autoApproveEnabled: this.options.autoApproveEnabled }
        : {}),
    };
  }

  async list(
    id?: string,
    createDirectory?: string,
    filter?: string,
    options: ChooserListOptions = {},
  ): Promise<Choices> {
    await this.ensureInitialized();
    const needle = filter?.trim().toLowerCase() ?? "";
    const showHidden = options.showHidden ?? !projectLike(this.kind);
    const offset = Math.max(0, options.offset ?? 0);

    if (options.rootsView) {
      return this.listRootsView(needle, showHidden);
    }

    if (!id) {
      // Try validated initialDirectory first (remembered parent or default databases dir).
      if (this.options.initialDirectory) {
        try {
          const initialCanonical = await realpath(this.options.initialDirectory);
          const info = await lstat(initialCanonical);
          if (
            info.isDirectory() &&
            this.roots.some((root) => contained(root, initialCanonical)) &&
            this.classify(initialCanonical).level !== "blocked"
          ) {
            const initialId = await this.capture(initialCanonical);
            const initialSelection = await this.selection(initialId);
            return this.listDirectory(initialSelection, initialId, needle, showHidden, offset);
          }
        } catch {
          /* Fall back to sole root or roots view when initialDirectory is absent or invalid. */
        }
      }
      // Auto-enter the sole root when exactly one root is configured and healthy.
      if (this.roots.length === 1 && !this.hasMultipleOrUnavailableRoots() && this.roots[0]) {
        const rootId = await this.capture(this.roots[0]);
        this.rootIds.add(rootId);
        const rootSelection = await this.selection(rootId);
        return this.listDirectory(rootSelection, rootId, needle, showHidden, offset);
      }
      return this.listRootsView(needle, showHidden);
    }

    let selected = await this.selection(id);
    if (!selected.directory) throw new Error("Choose a directory.");
    let targetId = id;
    if (createDirectory) {
      const path = join(selected.path, filename(createDirectory));
      await mkdir(path, { mode: 0o700 });
      targetId = await this.capture(path);
      selected = await this.selection(targetId);
    }
    return this.listDirectory(selected, targetId, needle, showHidden, offset);
  }

  async resolve(
    id: string,
    name?: string,
    options: { acknowledgeWarning?: boolean } = {},
  ): Promise<string> {
    await this.ensureInitialized();
    const selected = await this.selection(id);
    if (projectLike(this.kind)) {
      if (!selected.directory || name) throw new Error("Choose a folder.");
      const restriction = this.classify(selected.path);
      if (restriction.level === "blocked") {
        throw new Error(restriction.reason ?? "This folder cannot be opened as a project.");
      }
      if (restriction.level === "warn" && !options.acknowledgeWarning) {
        throw new Error(
          restriction.reason
            ? `Explicit confirmation is required for this folder: ${restriction.reason}`
            : "Explicit confirmation is required for this restricted folder.",
        );
      }
      if (this.kind === "repository" && !(await exists(join(selected.path, ".git"))))
        throw new Error("Choose a Git repository root.");
      return selected.path;
    }
    if (this.kind === "database-open") {
      if (selected.directory || name) throw new Error("Choose a database file.");
      return selected.path;
    }
    if (!selected.directory || !name) throw new Error("Choose a folder and database filename.");
    const target = join(selected.path, filename(name));
    const existsAlready = await lstat(target).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return false;
      },
    );
    if (existsAlready)
      throw new Error(`A file named ${basename(target)} already exists. Open it instead.`);
    await this.selection(id);
    return target;
  }
}
