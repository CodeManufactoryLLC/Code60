import { lstat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { GITHUB_LIMITS } from "../bridge/index.js";
import {
  fileCode,
  privateDirectory,
  readPrivateJson,
  verifyPrivatePath,
  writePrivateJson,
} from "../platform/index.js";
import type { GithubAppCredential } from "./github-device.js";

/** Format of the container's GitHub sign-in file (VER-4.1.1). */
export const GITHUB_SIGN_IN_FORMAT = 1;
/** The file's name inside its private directory (`code60Paths(env).githubSignIn`). */
const GITHUB_SIGN_IN_FILE = "sign-in.json";
/** Two bounded tokens and two times fit well inside this. */
const MAXIMUM_BYTES = 4096;

const token = z
  .string()
  .min(1)
  .max(GITHUB_LIMITS.token)
  .regex(/^[\x21-\x7e]+$/);
const time = z.number().nullable();
const stored = z.strictObject({
  format: z.literal(GITHUB_SIGN_IN_FORMAT),
  accessToken: token,
  expiresAt: time,
  refreshToken: token.nullable(),
  refreshExpiresAt: time,
});

/** Why the container's sign-in file could not be used; the message never carries its contents. */
class GithubSignInFileError extends Error {}

const NEWER =
  "A newer version of Code60 kept the GitHub sign-in in this container. Update Code60, or remove the sign-in.";
const UNSAFE =
  "The GitHub sign-in in this container's private storage is not a private file of this user. Remove the sign-in, then sign in again.";

type GithubSignInFileRead =
  | { state: "absent" }
  | { state: "stored"; credential: GithubAppCredential }
  /** A link, a file others can reach, a malformed file, or one in a format this release cannot read. */
  | { state: "unusable"; newer: boolean };

const newerFormat = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  "format" in value &&
  typeof value.format === "number" &&
  value.format > GITHUB_SIGN_IN_FORMAT;

/**
 * The GitHub sign-in kept in a private file of a Code60 container's persistent home, for a
 * container with no usable keychain and only after the person's consent (SEC-4.5.1). The
 * directory and the file are private to the backend's user, the file is opened without following
 * a link, checked to be a single private file of this user, and replaced atomically. It holds the
 * access token, the refresh token and when each expires, nothing else. Every program running as
 * this user can read it, as it can read the providers' own sign-ins in the same home (SEC-4.2.7).
 */
export function githubSignInFile(directory: string) {
  const path = join(directory, GITHUB_SIGN_IN_FILE);

  /** The parsed file, or why it cannot be used. Reading changes nothing. */
  async function load(): Promise<
    | { state: "absent" }
    | { state: "present"; value: unknown }
    | { state: "malformed" }
    | { state: "unsafe" }
  > {
    try {
      await verifyPrivatePath(directory, true);
      return { state: "present", value: await readPrivateJson(path, MAXIMUM_BYTES) };
    } catch (error) {
      if (fileCode(error) === "ENOENT") return { state: "absent" };
      // A private file of this user that is not JSON: unusable, but this backend may replace it.
      if (error instanceof SyntaxError) return { state: "malformed" };
      return { state: "unsafe" };
    }
  }

  async function read(): Promise<GithubSignInFileRead> {
    const loaded = await load();
    if (loaded.state === "absent") return { state: "absent" };
    if (loaded.state !== "present") return { state: "unusable", newer: false };
    const parsed = stored.safeParse(loaded.value);
    if (!parsed.success) return { state: "unusable", newer: newerFormat(loaded.value) };
    const { format: _format, ...credential } = parsed.data;
    return { state: "stored", credential: { kind: "app", ...credential } };
  }

  /**
   * Whether a sign-in may be written: refused for a file in a newer format, which this release
   * must not change (VER-4.2.1), and for one that is not a private file of this user.
   */
  async function check(): Promise<void> {
    const loaded = await load();
    if (loaded.state === "unsafe") throw new GithubSignInFileError(UNSAFE);
    if (loaded.state === "present" && newerFormat(loaded.value))
      throw new GithubSignInFileError(NEWER);
  }

  return {
    read,
    check,
    /** Replace the file atomically with `credential`, creating the private directory first. */
    async write(credential: GithubAppCredential): Promise<void> {
      const value: z.infer<typeof stored> = {
        format: GITHUB_SIGN_IN_FORMAT,
        accessToken: credential.accessToken,
        expiresAt: credential.expiresAt,
        refreshToken: credential.refreshToken,
        refreshExpiresAt: credential.refreshExpiresAt,
      };
      try {
        await privateDirectory(directory);
      } catch {
        throw new GithubSignInFileError(
          "Could not keep the GitHub sign-in in this container's private storage.",
        );
      }
      await check();
      try {
        const loaded = await load();
        // A private file that is not JSON is this backend's own, damaged: the new one replaces it.
        if (loaded.state === "malformed") await unlink(path);
        const previous = loaded.state === "present" ? loaded.value : undefined;
        await writePrivateJson(path, value, previous, MAXIMUM_BYTES);
      } catch {
        throw new GithubSignInFileError(
          "Could not keep the GitHub sign-in in this container's private storage.",
        );
      }
    },
    /**
     * Remove the file. A link at the directory or the file is removed itself, never what it
     * points to.
     */
    async remove(): Promise<void> {
      try {
        const info = await lstat(directory).catch((error: unknown) => {
          if (fileCode(error) === "ENOENT") return null;
          throw error;
        });
        if (!info) return;
        if (!info.isDirectory()) {
          await unlink(directory);
          return;
        }
        await unlink(path).catch((error: unknown) => {
          if (fileCode(error) !== "ENOENT") throw error;
        });
      } catch {
        throw new GithubSignInFileError(
          "Could not remove the GitHub sign-in from this container's private storage.",
        );
      }
    },
  };
}
export type GithubSignInFile = ReturnType<typeof githubSignInFile>;
