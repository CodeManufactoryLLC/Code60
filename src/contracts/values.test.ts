import { describe, expect, it } from "vitest";
import { isAbsoluteLocalPath, isWindowsFileName } from "./values.js";

describe("isAbsoluteLocalPath", () => {
  it("accepts the absolute forms of every Code60 host", () => {
    for (const path of ["/", "/home/ann", "C:\\Users\\ann", "c:/Users/ann", "D:\\"])
      expect(isAbsoluteLocalPath(path), path).toBe(true);
  });

  it("refuses relative, drive-relative and empty paths", () => {
    for (const path of [
      "",
      "relative",
      "./here",
      "C:",
      "C:relative",
      "\\rooted",
      "1:\\x",
      "C:\\a:s",
    ])
      expect(isAbsoluteLocalPath(path), path).toBe(false);
  });
});

describe("isWindowsFileName", () => {
  it("accepts ordinary names, Unicode included", () => {
    for (const name of ["readme.md", "雪.ts", ".gitignore", "a b", "console.log", "com10"])
      expect(isWindowsFileName(name), name).toBe(true);
  });

  it("refuses device names, reserved characters and trailing dots or spaces", () => {
    for (const name of ["", "con", "CON.txt", "nul", "com1", "lpt9.log", "a?b", "name:stream"])
      expect(isWindowsFileName(name), name).toBe(false);
    for (const name of ["a<b", 'a"b', "a|b", "a*b", "tab\tname", "trailing.", "space "])
      expect(isWindowsFileName(name), name).toBe(false);
  });
});
