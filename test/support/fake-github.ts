import type { CredentialStorePort } from "../../src/platform/index.js";

/**
 * In-memory keychain keyed by service and account like the real one; a status other than
 * "available" simulates a missing or locked keychain.
 */
export function fakeKeychain(status: "available" | "unavailable" | "locked" = "available") {
  const secrets = new Map<string, string>();
  const state = { status };
  const port: CredentialStorePort = async (request) => {
    if (state.status !== "available") return { status: state.status };
    const key = `${request.service}:${request.account}`;
    if (request.action === "set") secrets.set(key, request.secret);
    if (request.action === "delete") secrets.delete(key);
    return request.action === "get"
      ? { status: "available", secret: secrets.get(key) ?? null }
      : { status: "available" };
  };
  /** The GitHub token as stored, or null. */
  const secret = () =>
    [...secrets].find(([key]) => key.startsWith("code60.integration.github:"))?.[1] ?? null;
  return { port, secret, secrets, state };
}

type Route = (request: { url: URL; token: string | null }) => Response | Promise<Response>;

export const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/**
 * The GitHub REST API as the integration's only replaced boundary (TEST-1.1.1). Routes are
 * keyed by path without the query; an unknown path answers 404 as GitHub does.
 */
export function fakeGithub(validToken: string, routes: Record<string, Route> = {}) {
  const requests: { method: string; url: URL; authorization: string | null; headers: Headers }[] =
    [];
  const state = { offline: false, routes };
  const network: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const authorization = headers.get("authorization");
    requests.push({ method: init?.method ?? "GET", url, authorization, headers });
    if (state.offline) throw new Error("Network request failed or outcome is uncertain");
    const token = authorization?.replace(/^Bearer /, "") ?? null;
    if (token !== validToken) return json({ message: "Bad credentials" }, 401);
    const route = state.routes[url.pathname];
    return route ? route({ url, token }) : json({ message: "Not Found" }, 404);
  };
  return { network, requests, state };
}

export const pullFixture = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: `Pull ${number}`,
  user: { login: "octo" },
  draft: false,
  head: { ref: `feature-${number}`, sha: `sha${number}` },
  base: { ref: "main", sha: "base" },
  updated_at: "2026-11-05T15:00:00Z",
  body: "Body text",
  html_url: "https://evil.example/ignored",
  ...extra,
});

export const issueFixture = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: `Issue ${number}`,
  user: { login: "octo" },
  labels: [{ name: "bug" }, "help"],
  comments: 2,
  updated_at: "2026-11-04T15:00:00Z",
  body: "Issue body",
  ...extra,
});
