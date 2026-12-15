import { describe, expect, it } from "vitest";
import { splitProjectArgument } from "./mcp-tools.js";

describe("a project tool call Relay makes", () => {
  it("takes the project folder out of the arguments, and refuses arguments that are not an object", () => {
    expect(splitProjectArgument({ project: "/repo", specId: "s" })).toEqual({
      project: "/repo",
      args: { specId: "s" },
    });
    expect(() => splitProjectArgument([])).toThrow("Arguments must be an object");
    expect(() => splitProjectArgument({ specId: "s" })).toThrow(
      "Name the project's absolute folder",
    );
  });
});
