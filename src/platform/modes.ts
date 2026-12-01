import { chmodSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { chmod } from "node:fs/promises";

/**
 * File modes used across Code60. On POSIX hosts they are passed to the filesystem as they are. A
 * host without POSIX modes ignores them and keeps private data private through its own adapter.
 */

/** A file only its owner can read or write. */
export const PRIVATE_FILE_MODE = 0o600;
/** A directory only its owner can list, enter or change. */
export const PRIVATE_DIRECTORY_MODE = 0o700;
/** An executable only its owner can read, write or run. */
export const PRIVATE_EXECUTABLE_MODE = 0o700;
/** An ordinary file others may read. */
export const SHARED_FILE_MODE = 0o644;
/** An executable or directory others may read and enter. */
export const SHARED_EXECUTABLE_MODE = 0o755;
/** The permission bits of a `stat` mode, without the file-type bits. */
export const PERMISSION_BITS = 0o777;
/** Every bit that grants something to the group or to others. */
export const GROUP_AND_OTHER_BITS = 0o077;
/** The bits that let the group or others write. */
const GROUP_AND_OTHER_WRITE_BITS = 0o022;
/** The bits that let anyone execute. */
const EXECUTE_BITS = 0o111;

/** Set-user, set-group and sticky bits, plus the bits that let the group or others write. */
const SPECIAL_OR_SHARED_WRITE_BITS = 0o7022;

/** The bit that lets the owner write. */
const OWNER_WRITE_BIT = 0o200;
/** The bits that let anyone read. */
const READ_BITS = 0o444;
/** Permissions a new file gets before the process creation mask is applied. */
const NEW_FILE_BITS = 0o666;

const has = (mode: number | bigint, bits: number): boolean => (BigInt(mode) & BigInt(bits)) !== 0n;

/** The permission bits of a mode, without the file-type bits. */
export const permissionBits = (mode: number | bigint): number =>
  Number(BigInt(mode) & BigInt(PERMISSION_BITS));
/** Whether a mode lets anyone execute the file. */
export const isExecutableMode = (mode: number | bigint): boolean => has(mode, EXECUTE_BITS);
/** Whether a mode lets the group or others write. */
export const writableByOthers = (mode: number | bigint): boolean =>
  has(mode, GROUP_AND_OTHER_WRITE_BITS);
/** Whether a mode grants anything to the group or to others. */
export const sharedWithOthers = (mode: number | bigint): boolean => has(mode, GROUP_AND_OTHER_BITS);
/** Whether a mode lets the owner write. */
export const ownerWritable = (mode: number | bigint): boolean => has(mode, OWNER_WRITE_BIT);
/** The permissions a newly created file receives under this process's creation mask. */
export const newFilePermissions = (): number => NEW_FILE_BITS & ~process.umask();
/**
 * `permissions` with the execute bits set for everyone who can read (as Git does for an executable
 * file) or cleared for everyone.
 */
export const withExecutable = (permissions: number, executable: boolean): number =>
  (permissions & ~EXECUTE_BITS) | (executable ? (permissions & READ_BITS) >> 2 : 0);
/** Whether a mode has set-user, set-group or sticky bits, or lets the group or others write. */
export const specialOrSharedWrite = (mode: number | bigint): boolean =>
  (BigInt(mode) & BigInt(SPECIAL_OR_SHARED_WRITE_BITS)) !== 0n;

/** Applies a mode to a path. A host without POSIX modes keeps only what it can represent. */
export const setPathMode = (path: string, mode: number): Promise<void> => chmod(path, mode);
/** Synchronous form of {@link setPathMode}. */
export const setPathModeSync = (path: string, mode: number): void => chmodSync(path, mode);
/** Applies a mode through an open handle, so a swapped path cannot receive it. */
export const setHandleMode = (handle: FileHandle, mode: number): Promise<void> =>
  handle.chmod(mode);
