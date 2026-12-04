import { describe, expect, it } from "vitest";
import type { PermissionRequest } from "../../src/agents/index.js";
import { answerFor, bindPermissions, denyAll } from "../../src/core/kernel/index.js";
import type { FakeSession } from "../fakes.js";
import { kernelHarness } from "../support/kernel-harness.js";

const request: PermissionRequest = {
  toolCallId: "t1",
  title: "Run tests",
  kind: "execute",
  options: [
    { optionId: "always", name: "Always allow", kind: "allow_always" },
    { optionId: "once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject_once" },
    { optionId: "never", name: "Always reject", kind: "reject_always" },
  ],
};

describe("kernel contract: permission answers (K3)", () => {
  it("passes the decider's answer through and denies when the decider fails", async () => {
    const { agents } = kernelHarness();
    await agents.start({ name: "claude", command: ["agent"], cwd: "/repo" });
    const session = agents.sessions[0] as FakeSession;
    const seen: string[] = [];
    bindPermissions(session, async (asked, signal) => {
      seen.push(`${asked.toolCallId}:${signal.aborted}`);
      if (asked.kind === "execute") throw new Error("policy crashed");
      return "allow";
    });
    await expect(session.requestPermission({ ...request, kind: "read" })).resolves.toBe("allow");
    await expect(session.requestPermission(request)).resolves.toBe("deny");
    expect(seen).toEqual(["t1:false", "t1:false"]);

    bindPermissions(session, async () => {
      throw new Error("rejected asynchronously");
    });
    await expect(session.requestPermission(request)).resolves.toBe("deny");
  });

  it("denies everything for turns that must never act", async () => {
    await expect(denyAll(request, new AbortController().signal)).resolves.toBe("deny");
  });

  it("allows only for a chosen allow_once option; always options and unknown IDs deny", () => {
    expect(answerFor(request, "once")).toBe("allow");
    for (const chosen of ["always", "reject", "never", "missing", "deny"])
      expect(answerFor(request, chosen)).toBe("deny");
    expect(answerFor({ ...request, options: [] }, "once")).toBe("deny");
    const { options: _, ...withoutOptions } = request;
    expect(answerFor(withoutOptions, "once")).toBe("deny");
  });
});
