import { z } from "zod";
import { GITHUB_LIMITS } from "../bridge/index.js";
import { GithubError } from "./github-port.js";

/** The only origin GitHub sign-in talks to (SEC-4.5.3). No token is ever sent here. */
const LOGIN = "https://github.com/login";
const TOKEN = /^[\x21-\x7e]+$/;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/**
 * A GitHub App user token and what renews it. Times are milliseconds since the epoch; null
 * when the app does not expire its tokens, in which case nothing renews them.
 */
export interface GithubAppCredential {
  kind: "app";
  accessToken: string;
  expiresAt: number | null;
  refreshToken: string | null;
  refreshExpiresAt: number | null;
}

/** A started sign-in: the user enters `userCode` on GitHub; `deviceCode` stays in the backend. */
export interface GithubDeviceCode {
  deviceCode: string;
  userCode: string;
  /** Seconds to wait between polls. */
  interval: number;
  expiresAt: number;
}

export type GithubDevicePoll =
  | { state: "pending" }
  | { state: "slow-down"; interval: number }
  | { state: "denied" }
  | { state: "expired" }
  | { state: "done"; credential: GithubAppCredential };

const secret = z.string().min(1).max(GITHUB_LIMITS.token).regex(TOKEN);
const seconds = z
  .number()
  .int()
  .positive()
  .max(366 * 24 * 60 * 60);
const deviceCode = z.object({
  device_code: z.string().min(1).max(200).regex(TOKEN),
  user_code: z.string().regex(/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/),
  expires_in: z.number().int().positive().max(3600),
  interval: z.number().int().positive().max(60).optional(),
});
const granted = z.object({
  access_token: secret,
  expires_in: seconds.optional(),
  refresh_token: secret.optional(),
  refresh_token_expires_in: seconds.optional(),
});
const refused = z.object({
  error: z.string().max(100),
  interval: z.number().int().positive().max(300).optional(),
});

/**
 * GitHub sign-in through a GitHub App's device flow, and renewal of the token it grants. Only
 * the app's public Client ID is sent: the device flow and token renewal need no client secret.
 * Every request is one POST to the fixed login origin through the guarded fetch; nothing here
 * is retried, and no response text leaves this file.
 */
export function githubDeviceLogin(network: typeof fetch, clientId: string, now: () => number) {
  const post = async (path: string, form: Record<string, string>, signal?: AbortSignal) => {
    let response: Response;
    try {
      response = await network(`${LOGIN}/${path}`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
          "user-agent": "Code60",
        },
        body: new URLSearchParams({ client_id: clientId, ...form }).toString(),
        redirect: "error",
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new GithubError("network");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new GithubError(response.status >= 500 ? "network" : "invalid-response");
    }
    try {
      return (await response.json()) as unknown;
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new GithubError("invalid-response");
    }
  };
  const credential = (value: z.infer<typeof granted>): GithubAppCredential => {
    const at = now();
    return {
      kind: "app",
      accessToken: value.access_token,
      expiresAt: value.expires_in === undefined ? null : at + value.expires_in * 1000,
      refreshToken: value.refresh_token ?? null,
      refreshExpiresAt:
        value.refresh_token_expires_in === undefined
          ? null
          : at + value.refresh_token_expires_in * 1000,
    };
  };
  return {
    /** Ask GitHub for a code the user enters on `GITHUB_DEVICE_URL`. */
    async start(signal?: AbortSignal): Promise<GithubDeviceCode> {
      const parsed = deviceCode.safeParse(await post("device/code", {}, signal));
      if (!parsed.success) throw new GithubError("invalid-response");
      return {
        deviceCode: parsed.data.device_code,
        userCode: parsed.data.user_code,
        interval: parsed.data.interval ?? 5,
        expiresAt: now() + parsed.data.expires_in * 1000,
      };
    },
    /** Ask once whether the user has entered the code. */
    async poll(code: string, signal?: AbortSignal): Promise<GithubDevicePoll> {
      const value = await post(
        "oauth/access_token",
        { device_code: code, grant_type: DEVICE_GRANT },
        signal,
      );
      const done = granted.safeParse(value);
      if (done.success) return { state: "done", credential: credential(done.data) };
      const error = refused.safeParse(value);
      if (!error.success) throw new GithubError("invalid-response");
      switch (error.data.error) {
        case "authorization_pending":
          return { state: "pending" };
        case "slow_down":
          return { state: "slow-down", interval: error.data.interval ?? 10 };
        case "access_denied":
          return { state: "denied" };
        case "expired_token":
          return { state: "expired" };
        default:
          throw new GithubError("invalid-response");
      }
    },
    /**
     * Renew the token. GitHub replaces the refresh token too, so the old one is spent once this
     * succeeds. A refused renewal is `unauthorized`: the user signs in again.
     */
    async refresh(refreshToken: string, signal?: AbortSignal): Promise<GithubAppCredential> {
      const value = await post(
        "oauth/access_token",
        { grant_type: "refresh_token", refresh_token: refreshToken },
        signal,
      );
      const done = granted.safeParse(value);
      if (done.success) return credential(done.data);
      if (refused.safeParse(value).success) throw new GithubError("unauthorized");
      throw new GithubError("invalid-response");
    },
  };
}
