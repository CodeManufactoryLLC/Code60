import { expect, it } from "vitest";
import { withTemporaryFolder } from "./environment.js";

it("points every temporary-folder variable at the given folder and keeps the rest", () => {
  expect(
    withTemporaryFolder(
      { PATH: "/bin", TMPDIR: "/machine/tmp", tmp: "kept", UNSET: undefined },
      "/run/tmp",
      "linux",
    ),
  ).toEqual({ PATH: "/bin", tmp: "kept", TMPDIR: "/run/tmp", TMP: "/run/tmp", TEMP: "/run/tmp" });
});

it("drops differently cased spellings on Windows, where names match without regard to case", () => {
  expect(
    withTemporaryFolder(
      { Path: "C:\\bin", Temp: "C:\\machine", tmp: "C:\\machine", TmpDir: "C:\\machine" },
      "C:\\run\\tmp",
      "win32",
    ),
  ).toEqual({
    Path: "C:\\bin",
    TMPDIR: "C:\\run\\tmp",
    TMP: "C:\\run\\tmp",
    TEMP: "C:\\run\\tmp",
  });
});

it("does not change the environment it was given", () => {
  const env = { TMPDIR: "/machine/tmp" };
  withTemporaryFolder(env, "/run/tmp", "darwin");
  expect(env).toEqual({ TMPDIR: "/machine/tmp" });
});
