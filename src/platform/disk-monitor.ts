import { statfsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { fileCode } from "./private-state.js";

/**
 * Computes disk utilization percentage (0–100%, rounded to 1 decimal place)
 * from total blocks and non-root available blocks (`statfs.blocks` / `statfs.bavail`).
 */
export function computeDiskUsedPercent(
  blocks: number | bigint,
  bavail: number | bigint,
): number | null {
  const total = Number(blocks);
  const available = Number(bavail);
  if (!Number.isFinite(total) || !Number.isFinite(available) || total <= 0) return null;
  const clampedAvailable = Math.max(0, Math.min(total, available));
  const usedPercent = ((total - clampedAvailable) / total) * 100;
  return Math.max(0, Math.min(100, Math.round(usedPercent * 10) / 10));
}

function resolveExistingAncestorSync(target: string): string | null {
  let current = target;
  for (let depth = 0; depth < 32; depth++) {
    try {
      statSync(current);
      return current;
    } catch (error) {
      if (fileCode(error) !== "ENOENT") return null;
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
  return null;
}

/** Reads local filesystem used percentage (0–100%) for the volume backing `targetPath`. */
export function readDiskUsedPercent(targetPath: string): number | null {
  const probePath = resolveExistingAncestorSync(targetPath);
  if (!probePath) return null;
  try {
    const info = statfsSync(probePath);
    return computeDiskUsedPercent(info.blocks, info.bavail);
  } catch {
    return null;
  }
}
