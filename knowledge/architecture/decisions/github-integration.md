---
id: KB-ARCH-015
title: "ADR: GitHub Integration on Octokit Behind a Code60 Port"
domain: architecture
kind: adr
status: active
summary: The GitHub integration grows on Octokit behind a Code60-owned port with the guarded fetch, a backend poller, and approved writes, never on the gh CLI.
updated: 2026-12-05
code_refs:
  - src/application/github-port.ts
  - src/application/github-octokit.ts
  - src/application/github-device.ts
  - src/application/github.ts
  - src/application/host-github.ts
  - src/application/host-chat-tools.ts
  - src/contracts/github.ts
  - SECURITY.md
  - COMPATIBILITY.md
  - test/boundaries.test.ts
related:
  - KB-ARCH-003
  - KB-ARCH-012
  - KB-ARCH-013
  - KB-REF-005
tags:
  - adr
  - github
  - integration
  - security
---

# ADR: GitHub Integration on Octokit Behind a Code60 Port

Status: accepted 2026-12-05. Steps 2 to 5 of section 2.7 are implemented; sign-in turns on once the Code60 GitHub App's Client ID is set.

## 1. Context and motivation

Before this decision the integration was a small hand-written REST client in `github-client.ts`. It sent six kinds of `GET` request to `https://api.github.com` through the injected guarded fetch, checks each response with zod, and turned failures into fixed `GithubProblem` codes. The GitHub page and the read-only agent tools share it through `GithubService`. It used no SDK and no `gh` CLI.

The integration will grow a lot: more reads (reviews, review threads, workflow runs, logs), writes (pull requests, comments, reviews, merges, reruns), fresher data, and better authentication. The hand-written client would then have to rebuild paging, rate-limit handling, GraphQL, conditional requests and typed endpoints.

Constraints that stay:

- The token is backend-owned and write-only from the browser (`SEC-4.5.1`, `SEC-4.5.2`).
- It goes only in the `Authorization` header to a fixed origin through the guarded network boundary, never to an agent, helper, terminal or Git command (`SEC-4.5.3`).
- The browser names a project only by opaque identity (`SEC-4.5.8`).
- The backend binds to `127.0.0.1` and cannot receive webhooks (`SEC-1.1.1`, `SEC-1.4.3`).
- Business calls are never replayed automatically (`SEC-4.3.6`).

## 2. Decision

### 2.1 No gh CLI in the backend

Code60 does not run `gh` for its own integration. `gh` keeps its token outside Code60's credential store, needs a separate install and login, would cross `SEC-4.5.3` as soon as Code60 handed it a token, cannot use the guarded fetch, and adds a process and an output format to pin on three operating systems. Agents may still use their own `gh` in their worktrees; that is not the integration.

### 2.2 Octokit as the adapter

- Use `@octokit/core`, pinned to an exact version. Add `@octokit/plugin-paginate-rest`, also pinned, when a read first needs more than one page. Step 3 did not need `@octokit/plugin-throttling`: the rate-limit pause lives in `GithubService` (section 2.4). Call endpoints by route string (`octokit.request("GET /repos/{owner}/{repo}/pulls")`) for types from `@octokit/openapi-types`; skip `@octokit/plugin-rest-endpoint-methods`.
- Pass the guarded fetch as `request.fetch` and the fixed origin as `baseUrl`. The guarded fetch keeps refusing redirects, bounding size and enforcing timeouts.
- No `@octokit/plugin-retry`, and no automatic retry of any request.
- Keep zod at the adapter edge. Octokit types are compile-time only, and GitHub-authored data is untrusted and bounded by `GITHUB_LIMITS`.
- `application` exclusively owns the `@octokit/*` packages in `PACKAGE_OWNERS`.

### 2.3 Layers

1. **Contracts** (`src/contracts/github.ts`): browser and tool shapes written by Code60. No Octokit type crosses this line.
2. **Port** (`GithubPort` in `application`): operations named for what Code60 does, such as `pullRequests`, `checks`, `reviewThreads`, `createPullRequest`, `comment` and `merge`. Tests replace the port or the fetch, never Octokit internals.
3. **Policy** (`GithubService`): resolves the project and repository (`SEC-4.5.6`, `SEC-4.5.8`), separates reads from writes, asks for approval, bounds results and marks untrusted text.
4. **Adapter**: the Octokit implementation of the port, and the only place that knows HTTP, GraphQL or Octokit.

The GitHub page and the agent tools keep sharing one `GithubService`.

### 2.4 Reads and freshness

- The GitHub page keeps its own polling, about once a minute while it shows. The backend shares reads instead of running its own timer: one overview read per token and repository answers every page, tab and poll while it is in flight and for 15 seconds after it ends. A caller that leaves does not cancel the read for others. No push channel is added.
- The overview is one GraphQL query (`GITHUB_OVERVIEW_QUERY`) for open pull requests with check counts and open issues, instead of up to 12 REST calls. Check counts come from the head commit's status check rollup, so commit statuses count as well as check runs. A rollup the token cannot read leaves only that pull request without a summary. Review state waits until the page shows it.
- REST reads send `If-None-Match` with the ETag of the last answer for the same token, and a `304`, which GitHub does not count against the rate limit, is answered from memory.
- A rate limit pauses the token until GitHub's reset time, at most an hour; nothing is sent with it before then.
- `SEC-4.5.4` now allows `POST` of a fixed query to `/graphql` and forbids mutations. `SEC-4.5.9` keeps shared answers, ETags and the pause in backend memory, keyed by a hash of the token and dropped when it changes or is rejected.

### 2.5 Writes

- Every write is a named port operation on an allowlist; there is no general request passthrough.
- A write from the GitHub page is the user's own click; merge and close also ask for confirmation in the page.
- A write from an agent tool is an ask that Code60 itself adds to the run's pending approvals (`Run.askUser`), so the user is asked whatever the agent or provider decides. Only the user answers it: no provider rule and not the general auto-approval. A separate "Auto-approve GitHub changes by agents" setting, off by default, skips it. Denied when headless or when the tool call is withdrawn, and kept on the run record. Tools stay on project chat orchestrators only (`SEC-4.5.7`).
- Writes are never retried automatically. After a network failure the result is reported as unknown and the next read shows what happened.
- Git pushes stay out of the integration: the token is never given to Git (`SEC-4.5.3` unchanged).

### 2.6 Authentication

- Keep the personal access token. The page recommends fine-grained tokens, names the token's type, and shows GitHub's expiry (`github-authentication-token-expiration`), warning a week ahead. Done.
- The service reads the credential for every request and renews a sign-in there; no separate `TokenProvider` was needed.
- GitHub App sign-in, evaluated 2026-12-05:
  - The web flow needs the client secret to exchange the code and to refresh, even with PKCE (supported since July 2025). A desktop app cannot keep a secret, so it is out.
  - The device flow needs no secret, for sign-in or refresh. User tokens last 8 hours; refresh tokens last 6 months and rotate on each use.
  - Costs: one registered GitHub App that each user installs; a second origin, `github.com/login/*`; the refresh token in the keychain; a renewal with no answer may spend the refresh token, so the user signs in again. Device flow is easier to phish than a redirect.
  - Decided 2026-12-05: device flow beside the token, in `github-device.ts`. `GITHUB_APP` holds the public Client ID and slug; sign-in shows once it is set (`SEC-4.5.10`).
  - The keychain entry holds the token or the sign-in. The service renews about five minutes before expiry, once for all callers, and stores the rotated pair first.
- GitHub Enterprise Server and more than one account stay out of scope. The port allows a per-connection origin later, but that needs its own change to `SEC-4.5.3`.

### 2.7 Sequence

1. This ADR and draft `SEC-4.5` changes.
2. Port (`github-port.ts`) and Octokit adapter (`github-octokit.ts`) replace `github-client.ts`, same behavior, reads only. Done.
3. Shared reads, ETags, rate-limit pause and GraphQL overview. Done.
4. Writes (comment, merge at the shown head, close or reopen, rerun failed checks) from the page, then from agent tools behind Code60's own ask. Done.
5. Authentication upgrade: token type and expiry, and GitHub App device-flow sign-in with renewal (section 2.6). Done.

## 3. Tradeoffs

### 3.1 Pros

- Paging, rate limits, GraphQL and endpoint types come from a maintained library, not from Code60.
- The token, network and trust rules stay where they are, because the guarded fetch and zod edge do not change.
- The port keeps Octokit replaceable and keeps page and tool behavior in one policy layer.

### 3.2 Cons

- New dependencies to pin, audit and upgrade (`CON-7.1.*`).
- Writes make the integration able to change shared state on GitHub. Approvals reduce this risk; they do not remove it.
- Polling is slower and costlier than webhooks, which a localhost-only backend cannot receive.
- GraphQL needs its own query allowlist and its own response checks.

## 4. Verification and code boundaries

- `test/boundaries.test.ts` gives `application` exclusive ownership of `@octokit/*` (`CON-3.1.2`).
- Hermetic adapter tests use a fake fetch; none reaches GitHub (`TEST-1.5` to `TEST-1.7`).
- Security tests cover: token absent from every response, snapshot, log and tool result; no redirect followed; no write retried; writes outside the allowlist refused; agent write denied without approval and when headless.
- Amended `SEC-4.5` stipulations land with their tests in the same pull request as the code (`CON-4.1.3`).
- `COMPATIBILITY.md` states the GitHub REST API version (`GITHUB_REST_API_VERSION` in `src/contracts/compatibility.ts`) and the Octokit core pin; `test/compatibility-matrix.test.ts` checks both.
- New or changed agent tool descriptions are catalogued and evaluated (`EVAL-*`, `KB-GOV-005`).
- `src/contracts/knowledge.ts` and `KB-REF-005` are regenerated when capabilities change.
