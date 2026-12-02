import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  baselineFrom,
  RULES,
  scanRepository,
  scanSource,
  seamFailures,
} from "../scripts/check-platform-seam.mjs";

const clean = Object.fromEntries(Object.keys(RULES).map((rule) => [rule, 0]));

describe("scanning production sources for operating-system constructs", () => {
  it("counts each kind of construct", () => {
    expect(
      scanSource('if (process.platform === "darwin" || os.arch() === "x64") {}').platform,
    ).toBe(2);
    expect(scanSource('child.kill("SIGKILL"); process.once("SIGTERM", stop);').signal).toBe(2);
    expect(scanSource("await mkdir(path, { mode: 0o700 }); if (stat.mode & 0o077n) {}").mode).toBe(
      2,
    );
    expect(scanSource("if (process.getuid?.() === 0) {} await chmod(path, mode);").identity).toBe(
      2,
    );
    expect(
      scanSource('open(p, constants.O_NOFOLLOW); spawn("/bin/sh"); process.kill(pid, 0);').posix,
    ).toBe(3);
    expect(scanSource('execFile("launchctl"); execFile("systemctl");').service).toBe(2);
  });

  it("ignores port calls, ordinary numbers, comments and passing an owner to the port", () => {
    for (const source of [
      "hostPlatform().forceStop(child);",
      "if (!hostPlatform().ownedByCurrentUser(path, info)) throw new Error();",
      "await mkdir(path, { mode: PRIVATE_DIRECTORY_MODE });",
      "const limit = 600; const port = 6060;",
      '// process.platform === "win32" and "SIGTERM" are discussed here\n/* 0o600 */',
      'const url = "https://example.com/usr/bin/";',
    ])
      expect(scanSource(source), source).toEqual(clean);
  });
});

describe("baseline comparison", () => {
  const baseline = { version: 1, signal: { "src/a/x.ts": 2 } };

  it("passes while counts stay at the baseline", () => {
    expect(seamFailures({ "src/a/x.ts": { ...clean, signal: 2 } }, baseline)).toEqual([]);
  });

  it("fails when a file gains a construct or a new file has one", () => {
    expect(seamFailures({ "src/a/x.ts": { ...clean, signal: 3 } }, baseline)).toEqual([
      expect.stringContaining("src/a/x.ts: 3 signal occurrence(s), baseline 2"),
    ]);
    expect(
      seamFailures(
        { "src/a/x.ts": { ...clean, signal: 2 }, "src/b/y.ts": { ...clean, mode: 1 } },
        baseline,
      ),
    ).toEqual([expect.stringContaining("src/b/y.ts: 1 mode occurrence(s), baseline 0")]);
  });

  it("requires the baseline to be lowered when constructs are removed", () => {
    expect(seamFailures({ "src/a/x.ts": { ...clean, signal: 1 } }, baseline)).toEqual([
      expect.stringContaining("baseline 2 is higher than the 1 found"),
    ]);
    expect(seamFailures({}, baseline)).toEqual([
      expect.stringContaining("baseline 2 is higher than the 0 found"),
    ]);
  });

  it("derives a baseline that lists only files with findings", () => {
    const derived = baselineFrom({
      "src/a/x.ts": { ...clean, signal: 2 },
      "src/a/y.ts": clean,
    });
    expect(derived.signal).toEqual({ "src/a/x.ts": 2 });
    expect(derived.mode).toEqual({});
  });
});

describe("the repository", () => {
  it("matches its checked-in baseline and never scans the platform module or tests", () => {
    const findings = scanRepository();
    const baseline = JSON.parse(
      readFileSync(new URL("./platform-seam-baseline.json", import.meta.url), "utf8"),
    );
    expect(seamFailures(findings, baseline)).toEqual([]);
    const files = Object.keys(findings);
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((file) => file.startsWith("src/platform/"))).toBe(false);
    expect(files.some((file) => /\.test\./.test(file))).toBe(false);
  });

  it("allows operating-system constructs only in the two standalone child entry points", () => {
    const baseline = JSON.parse(
      readFileSync(new URL("./platform-seam-baseline.json", import.meta.url), "utf8"),
    );
    const allowed = new Set(["src/agents/mcp-adapter.ts", "src/commuter/index.ts"]);
    for (const rule of Object.keys(RULES))
      for (const file of Object.keys(baseline[rule] ?? {}))
        expect(allowed.has(file), file).toBe(true);
  });
});
