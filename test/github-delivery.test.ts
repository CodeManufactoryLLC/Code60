import { describe, expect, it, vi } from "vitest";
import type { GithubService } from "../src/application/github.js";
import { HostGithub, type HostGithubPorts } from "../src/application/host-github.js";
import { USER_ERROR_TEXT_BYTES } from "../src/platform/index.js";

const COMMIT = "c".repeat(40);
const BRANCH = "code60/run-01900000-0000-4000-8000-000000000001";
const SIGNED_IN = { token: "ghu_delivery", repository: { owner: "acme", name: "widgets" } };
function facade(open = true) {
  const owner = { key: "/repo", closed: !open, state: { workspace: { dir: "/repo" } } };
  const git = {
    resolveCommit: vi.fn(async () => COMMIT),
    pushBranch: vi.fn(async () => {}),
    fetchBase: vi.fn(async () => COMMIT),
  };
  const service = {
    pushCredential: vi.fn(async () => SIGNED_IN),
  };
  const run = vi.fn((_owner: unknown, act: () => unknown) => act());
  const page = new HostGithub({
    githubService: service as unknown as GithubService,
    projects: { all: () => [owner], run } as unknown as HostGithubPorts["projects"],
    knownProjects: () => [],
    git,
  });
  return { page, git, service, run };
}

describe("GitHub pushes and fetches through the application", () => {
  it("pushes the tip of the branch of an open project with the GitHub sign-in", async () => {
    const { page, git, service, run } = facade();
    expect(await page.pushBranch("/repo", BRANCH)).toBe(COMMIT);
    expect(git.resolveCommit).toHaveBeenCalledExactlyOnceWith("/repo", `refs/heads/${BRANCH}`);
    expect(service.pushCredential).toHaveBeenCalledExactlyOnceWith("/repo");
    expect(git.pushBranch).toHaveBeenCalledExactlyOnceWith(
      "/repo",
      BRANCH,
      COMMIT,
      BRANCH,
      SIGNED_IN,
    );
    expect(run).toHaveBeenCalledOnce();
  });

  it("does not push without a GitHub sign-in, and says so", async () => {
    const { page, git, service } = facade();
    service.pushCredential.mockRejectedValueOnce(
      new Error("GitHub is not connected. Ask the user to connect it on Settings → GitHub."),
    );
    await expect(page.pushBranch("/repo", BRANCH)).rejects.toThrow("not connected");
    expect(git.pushBranch).not.toHaveBeenCalled();
  });

  it("fetches the base branch with the sign-in for the open project only, keeping Git's words beside the fixed message", async () => {
    const { page, git, service } = facade();
    expect(await page.fetchBase("/repo", "main")).toBe(COMMIT);
    expect(git.fetchBase).toHaveBeenCalledExactlyOnceWith("/repo", "main", SIGNED_IN);
    git.fetchBase.mockRejectedValueOnce(
      new Error("fatal: unable to access 'https://user:SECRET@github.com/acme/widgets'"),
    );
    const error = await page.fetchBase("/repo", "main").catch((cause: unknown) => cause);
    expect((error as Error).message).toMatch(
      /^Git could not read the branch main of acme\/widgets on GitHub\./,
    );
    expect((error as Error).message).not.toContain("SECRET");
    // Git's words go beside the message, for the person, with the address's credential redacted.
    expect((error as { detail?: string }).detail).toContain("fatal: unable to access");
    expect((error as { detail?: string }).detail).not.toContain("SECRET");
    service.pushCredential.mockRejectedValueOnce(new Error("GitHub is not connected."));
    await expect(page.fetchBase("/repo", "main")).rejects.toThrow("not connected");
    expect(git.fetchBase).toHaveBeenCalledTimes(2);
    await expect(facade(false).page.fetchBase("/repo", "main")).rejects.toThrow("no longer open");
  });

  it("keeps the message fixed, and passes on what Git said only redacted and bounded, as detail", async () => {
    const { page, git } = facade();
    // The push runs with the sign-in's token in an Authorization header. Git does not
    // print it, and if any form of it did reach the output, it is redacted before it is shown.
    const token = ["ghs", "Ab9x".repeat(9)].join("_");
    const header = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
    git.pushBranch.mockRejectedValueOnce(
      new Error(
        [
          "git push failed: remote: Permission to acme/widgets.git denied.",
          `fatal: unable to access 'https://x-access-token:${token}@github.com/acme/widgets/'`,
          `http.https://github.com/.extraheader=${header}`,
          `bearer: Bearer ${token}`,
          "z".repeat(10_000),
        ].join("\n"),
      ),
    );
    const error = await page.pushBranch("/repo", BRANCH).catch((cause: unknown) => cause);
    expect((error as Error).message).toMatch(
      /^Git could not push the branch to acme\/widgets on GitHub\./,
    );
    expect((error as Error).message).not.toContain("Permission");
    const detail = (error as { detail?: string }).detail ?? "";
    expect(detail).toContain("remote: Permission to acme/widgets.git denied.");
    expect(detail).not.toContain(token);
    expect(detail).not.toContain(header.slice("Authorization: Basic ".length));
    expect(Buffer.byteLength(detail)).toBeLessThanOrEqual(USER_ERROR_TEXT_BYTES);
  });

  it("sends nothing for a project that is not open", async () => {
    for (const { page, git, service } of [facade(false)]) {
      await expect(page.pushBranch("/repo", BRANCH)).rejects.toThrow("no longer open");
      expect(git.pushBranch).not.toHaveBeenCalled();
      expect(service.pushCredential).not.toHaveBeenCalled();
    }
    const other = facade();
    await expect(other.page.pushBranch("/elsewhere", BRANCH)).rejects.toThrow("no longer open");
    expect(other.git.resolveCommit).not.toHaveBeenCalled();
  });

  it("cannot push in a build without Git's push", async () => {
    const page = new HostGithub({
      githubService: {} as GithubService,
      knownProjects: () => [],
      projects: {
        all: () => [{ key: "/repo", closed: false, state: { workspace: { dir: "/repo" } } }],
      } as unknown as HostGithubPorts["projects"],
    });
    await expect(page.pushBranch("/repo", BRANCH)).rejects.toThrow("cannot push");
  });

  it("pushes one branch to another's name on GitHub", async () => {
    const { page, git } = facade();
    const repair = "code60/run-01900000-0000-4000-8000-000000000002";
    await page.pushBranch("/repo", repair, BRANCH);
    expect(git.pushBranch).toHaveBeenCalledExactlyOnceWith(
      "/repo",
      repair,
      COMMIT,
      BRANCH,
      SIGNED_IN,
    );
  });
});
