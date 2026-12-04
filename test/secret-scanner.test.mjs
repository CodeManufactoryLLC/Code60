import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ARCHIVES,
  downloadArchive,
  safeFindings,
  scan,
  VERSION,
  validateSince,
  verifyArchive,
  verifyScopedHistory,
} from "../scripts/scan-secrets.mjs";

let directory;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "code60-scanner-test-"));
});
afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

describe("pinned secret scanner", () => {
  it("pins checksums for supported platforms and rejects tampered downloads", () => {
    expect(VERSION).toBe("8.30.1");
    for (const [asset, digest] of Object.values(ARCHIVES)) {
      expect(asset).toMatch(/\.(tar\.gz|zip)$/);
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
    }
    const bytes = Buffer.from("synthetic archive");
    const digest = createHash("sha256").update(bytes).digest("hex");
    expect(() => verifyArchive(bytes, digest)).not.toThrow();
    expect(() => verifyArchive(Buffer.from("tampered"), digest)).toThrow(/checksum mismatch/);
  });

  it("retries a server failure once through the same official asset and verifies its checksum", async () => {
    const bytes = Buffer.from("synthetic archive");
    const asset = ["linux_x64.tar.gz", createHash("sha256").update(bytes).digest("hex")];
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response("unavailable", { status: 504 }))
      .mockResolvedValueOnce(new Response(bytes));
    expect(await downloadArchive(asset, request)).toEqual(bytes);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      `https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/gitleaks_${VERSION}_linux_x64.tar.gz`,
      `https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/gitleaks_${VERSION}_linux_x64.tar.gz?download=1`,
    ]);
    for (const [, options] of request.mock.calls)
      expect(options.signal).toBeInstanceOf(AbortSignal);
  });
  it("never accepts changed bytes or retries indefinitely or on missing assets", async () => {
    const asset = ["linux_x64.tar.gz", createHash("sha256").update("expected").digest("hex")];
    const tampered = vi.fn().mockResolvedValue(new Response("changed"));
    await expect(downloadArchive(asset, tampered)).rejects.toThrow("checksum mismatch");
    expect(tampered).toHaveBeenCalledTimes(1);
    for (const [status, count] of [
      [404, 1],
      [504, 2],
    ]) {
      const failed = vi.fn(async () => new Response("unavailable", { status }));
      await expect(downloadArchive(asset, failed)).rejects.toThrow(`HTTP ${status}`);
      expect(failed).toHaveBeenCalledTimes(count);
    }
  });

  it("scans only the commits in a --since range, still without bypasses", async () => {
    const run = vi.fn(async (_binary, args) => {
      await writeFile(args[args.indexOf("--report-path") + 1], "[]");
    });
    await scan("/scanner", "git", directory, directory, run, "abc123");
    await scan("/scanner", "dir", directory, directory, run, "abc123");
    expect(run.mock.calls[0][1]).toContain("--log-opts=abc123..HEAD");
    expect(run.mock.calls[0][1]).not.toContain("--log-opts=--all --full-history");
    expect(run.mock.calls[0][1]).toContain("--ignore-gitleaks-allow");
    expect(run.mock.calls[1][1].some((arg) => arg.startsWith("--log-opts"))).toBe(false);
  });

  it("rejects an explicitly empty --since before downloading or running any scanner", async () => {
    const script = fileURLToPath(new URL("../scripts/scan-secrets.mjs", import.meta.url));
    const result = await promisify(execFile)(process.execPath, [script, "--since", ""], {
      timeout: 10_000,
    }).then(
      () => ({ code: 0 }),
      (error) => error,
    );
    expect(result.code).toBe(2);
    expect(result.stdout ?? "").not.toContain("gitleaks");
  });

  describe("scoped history completeness", () => {
    const git = (cwd, ...args) => promisify(execFile)("git", args, { cwd });
    async function source() {
      const origin = join(directory, "origin");
      await mkdir(origin);
      await git(origin, "init", "-q", "-b", "main");
      for (const [key, value] of [
        ["user.email", "t@example.test"],
        ["user.name", "t"],
        ["commit.gpgsign", "false"],
      ])
        await git(origin, "config", key, value);
      for (const name of ["base", "one", "two"]) {
        await writeFile(join(origin, `${name}.txt`), name);
        await git(origin, "add", ".");
        await git(origin, "commit", "-q", "-m", name);
      }
      const base = (await git(origin, "rev-parse", "HEAD~2")).stdout.trim();
      return { origin, base };
    }

    it("accepts a complete clone and rejects missing base, shallow gaps, and unrelated bases", async () => {
      const { origin, base } = await source();
      const full = join(directory, "full");
      await git(directory, "clone", "-q", `file://${origin}`, full);
      await expect(verifyScopedHistory(full, base)).resolves.toBeUndefined();
      await expect(verifyScopedHistory(full, "0".repeat(40))).rejects.toThrow("complete history");

      // Shallow head whose base commit is fetched separately: intervening commits are missing.
      const shallow = join(directory, "shallow");
      await git(directory, "clone", "-q", "--depth", "1", `file://${origin}`, shallow);
      await git(shallow, "fetch", "-q", "--depth", "1", "origin", base);
      await expect(verifyScopedHistory(shallow, base)).rejects.toThrow("complete history");

      // Shallow clone deep enough to include the base reaches it without a boundary in range.
      const deep = join(directory, "deep");
      await git(directory, "clone", "-q", "--depth", "10", `file://${origin}`, deep);
      await expect(verifyScopedHistory(deep, base)).resolves.toBeUndefined();

      // A base with no common history with HEAD cannot bound the range.
      const other = join(directory, "other");
      await mkdir(other);
      await git(other, "init", "-q", "-b", "main");
      for (const [key, value] of [
        ["user.email", "t@example.test"],
        ["user.name", "t"],
        ["commit.gpgsign", "false"],
      ])
        await git(other, "config", key, value);
      await writeFile(join(other, "x.txt"), "x");
      await git(other, "add", ".");
      await git(other, "commit", "-q", "-m", "x");
      await git(full, "fetch", "-q", other, "main");
      const unrelated = (await git(full, "rev-parse", "FETCH_HEAD")).stdout.trim();
      await expect(verifyScopedHistory(full, unrelated)).rejects.toThrow("complete history");
    });
  });

  it("accepts only plain revisions for --since", () => {
    expect(validateSince("0123abcd")).toBe("0123abcd");
    expect(validateSince("origin/main")).toBe("origin/main");
    for (const bad of ["--all", "a..b", "-x", "a b", "", "a;b"])
      expect(() => validateSince(bad)).toThrow("Invalid --since revision");
  });

  it("scans all history and current files without inline or fingerprint bypasses", async () => {
    const run = vi.fn(async (_binary, args) => {
      const report = args[args.indexOf("--report-path") + 1];
      await writeFile(report, "[]");
    });
    expect(await scan("/scanner", "git", directory, directory, run)).toEqual([]);
    expect(await scan("/scanner", "dir", directory, directory, run)).toEqual([]);
    expect(run.mock.calls[0][1]).toContain("--log-opts=--all --full-history");
    for (const [, args, options] of run.mock.calls) {
      expect(args).toContain("--redact=100");
      expect(args).toContain("--ignore-gitleaks-allow");
      expect(args).toContain("--gitleaks-ignore-path");
      expect(args).not.toContain("--baseline-path");
      expect(options.timeout).toBeGreaterThan(0);
    }
  });

  it("retains only safe finding locations even when scanner data contains a secret", async () => {
    const finding = {
      RuleID: "synthetic-rule",
      File: ".env.local",
      StartLine: 1,
      Commit: "",
      Secret: "never print",
      Match: "never print",
      Author: "private author",
      Email: "private email",
      Message: "private message",
    };
    const run = async (_binary, args) => {
      await writeFile(args[args.indexOf("--report-path") + 1], JSON.stringify([finding]));
      throw Object.assign(new Error("private stderr"), { code: 10 });
    };
    expect(await scan("/scanner", "dir", directory, directory, run)).toEqual([
      {
        source: "dir",
        rule: "synthetic-rule",
        file: ".env.local",
        line: 1,
        commit: "",
      },
    ]);
    expect(JSON.stringify(safeFindings([finding], "git"))).not.toMatch(/private|never print/);
  });

  it("fails closed for execution errors, missing/invalid reports, and inconsistent status", async () => {
    await expect(
      scan("/scanner", "git", directory, directory, async () => {
        throw Object.assign(new Error("private stderr"), { code: 2 });
      }),
    ).rejects.toThrow("could not complete");
    await expect(scan("/scanner", "git", directory, directory, async () => {})).rejects.toThrow();
    await writeFile(join(directory, "git-report.json"), "{}");
    await expect(scan("/scanner", "git", directory, directory, async () => {})).rejects.toThrow();
    await writeFile(join(directory, "git-report.json"), "[]");
    await expect(
      scan("/scanner", "git", directory, directory, async () => {
        throw Object.assign(new Error("private stderr"), { code: 10 });
      }),
    ).rejects.toThrow(/disagree/);
  });

  it("excludes generated artifacts, not tests or environment files", async () => {
    const config = await readFile(new URL("../.gitleaks.toml", import.meta.url), "utf8");
    expect(config).toContain("useDefault = true");
    expect(config).toContain("node_modules");
    expect(config).not.toMatch(/disabledRules|stopwords|commits\s*=|\.env|tests?\//);
  });
});
