import { expect, it } from "vitest";
import { shortTemporaryRoot, withTemporaryFolder } from "./environment.js";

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

it("keeps a short temporary folder and moves a long one to /tmp, so socket paths fit", () => {
  const present = () => true;
  expect(shortTemporaryRoot({ TMPDIR: "/tmp" }, "linux", present)).toBe("/tmp");
  expect(shortTemporaryRoot({ TMPDIR: "/run/user/1000" }, "linux", present)).toBe("/run/user/1000");
  // The folder macOS gives each user is half of a socket path by itself.
  const macos = "/var/folders/6j/w48989z961j7r8kg4br7_8q80000gn/T/";
  expect(shortTemporaryRoot({ TMPDIR: macos }, "darwin", present)).toBe("/tmp");
  // Without /tmp the machine's folder is still better than none.
  expect(shortTemporaryRoot({ TMPDIR: macos }, "darwin", () => false)).toBe(macos);
});

it("leaves the temporary folder on Windows alone, where named pipes have no such limit", () => {
  const long = "C:\\Users\\someone\\AppData\\Local\\Temp";
  expect(shortTemporaryRoot({ TEMP: long }, "win32", () => true)).toBe(long);
});

it("falls back to the process's temporary folder when the environment names none", () => {
  expect(shortTemporaryRoot({}, "win32")).not.toBe("");
  expect(shortTemporaryRoot({}, "linux", () => false)).not.toBe("");
});
