import { describe, expect, it } from "vitest";
import { isAbsoluteLocalPath } from "./values.js";

describe("isAbsoluteLocalPath", () => {
  it("accepts the absolute forms of every Code60 host", () => {
    for (const path of ["/", "/home/ann", "C:\\Users\\ann", "c:/Users/ann", "D:\\"])
      expect(isAbsoluteLocalPath(path), path).toBe(true);
  });

  it("refuses relative, drive-relative and empty paths", () => {
    for (const path of ["", "relative", "./here", "C:", "C:relative", "\\rooted", "1:\\x"])
      expect(isAbsoluteLocalPath(path), path).toBe(false);
  });
});
