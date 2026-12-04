import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  type RootsManagementRequest,
  type RootsStatus,
  rootsManagementRequestSchema,
  rootsStatusSchema,
  type WorkspaceRootStatus,
} from "../bridge/index.js";
import { fileCode, lockPrivateState, privateDirectory, userHome } from "../platform/index.js";
import { gatewayRoot, managementRequest } from "./server.js";
import { readGatewaySettings, writeGatewaySettings } from "./settings.js";

const MAX_WORKSPACE_ROOTS = 32;

function normalizeRootPath(input: string): string {
  if (typeof input !== "string" || !isAbsolute(input) || input.includes("\0"))
    throw new Error("Workspace root must be an absolute path without NUL characters.");
  if (input.length > 4096) throw new Error("Workspace root path is too long.");
  return resolve(input);
}

export async function inspectWorkspaceRoots(
  roots: readonly string[],
): Promise<WorkspaceRootStatus[]> {
  const settled = await Promise.allSettled(
    roots.map(async (root) => {
      const canonical = await realpath(root);
      const info = await lstat(canonical);
      if (!info.isDirectory()) throw new Error("Path is not a directory.");
      return canonical;
    }),
  );
  return roots.map((path, index) => {
    const result = settled[index];
    if (result?.status === "fulfilled") {
      return { path, canonical: result.value, available: true };
    }
    const reason =
      result?.status === "rejected" &&
      result.reason instanceof Error &&
      result.reason.message === "Path is not a directory."
        ? "Path is not a directory"
        : "Path not found or inaccessible";
    return { path, available: false, reason };
  });
}

async function canonicalOrNormalized(rawPath: string): Promise<string> {
  const normalized = normalizeRootPath(rawPath);
  try {
    const canonical = await realpath(normalized);
    const info = await lstat(canonical);
    if (!info.isDirectory()) throw new Error(`Workspace root is not a directory: ${normalized}`);
    return canonical;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Workspace root is not a directory:"))
      throw error;
    return normalized;
  }
}

export async function computeNextRoots(
  current: readonly string[],
  action: "add" | "remove",
  rawPath: string,
): Promise<string[]> {
  const normalizedInput = normalizeRootPath(rawPath);
  const candidate = await canonicalOrNormalized(normalizedInput);
  const existing = current.map((entry) => normalizeRootPath(entry));

  if (action === "add") {
    const existingCanonicals = await Promise.all(
      existing.map((entry) => canonicalOrNormalized(entry).catch(() => entry)),
    );
    if (existing.includes(candidate) || existingCanonicals.includes(candidate)) {
      return existing;
    }
    const next = [...existing, candidate];
    if (next.length > MAX_WORKSPACE_ROOTS) {
      throw new Error(`At most ${MAX_WORKSPACE_ROOTS} workspace roots are supported.`);
    }
    return next;
  }

  const remaining: string[] = [];
  let removed = false;
  for (const entry of existing) {
    const entryCanonical = await canonicalOrNormalized(entry).catch(() => entry);
    if (entry === normalizedInput || entry === candidate || entryCanonical === candidate) {
      removed = true;
      continue;
    }
    remaining.push(entry);
  }
  if (!removed) throw new Error(`Workspace root is not configured: ${normalizedInput}`);
  if (remaining.length === 0)
    throw new Error("At least one workspace root must remain configured.");
  return remaining;
}

/** Local management only; browsers can never expand or modify workspace roots (SEC-1.2.4, SEC-1.2.6). */
export async function rootsControl(
  env: Readonly<NodeJS.ProcessEnv>,
  request: RootsManagementRequest,
): Promise<RootsStatus> {
  const parsed = rootsManagementRequestSchema.parse(request);
  try {
    return rootsStatusSchema.parse(await managementRequest(env, "roots", parsed));
  } catch (error) {
    // Missing connection metadata is the only offline fallback. Unknown/live
    // ownership or a failed request never authorizes overwriting backend state.
    if (fileCode(error) !== "ENOENT") throw error;
  }
  const root = gatewayRoot(env);
  if (parsed.action === "list") {
    const settings = await readGatewaySettings(root);
    const roots = settings?.roots ?? [userHome(env)];
    return {
      roots: [...roots],
      items: await inspectWorkspaceRoots(roots),
      live: false,
    };
  }
  await privateDirectory(root);
  const release = await lockPrivateState(root);
  try {
    const previous = await readGatewaySettings(root);
    const baseline = previous?.roots ?? [userHome(env)];
    const next = await computeNextRoots(baseline, parsed.action, parsed.path);
    await writeGatewaySettings(root, { ...previous, roots: next }, previous);
    return {
      roots: next,
      items: await inspectWorkspaceRoots(next),
      live: false,
    };
  } finally {
    await release();
  }
}
