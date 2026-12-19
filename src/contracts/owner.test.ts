import { describe, expect, it } from "vitest";
import {
  formatOwner,
  nextStep,
  type OwnerAddress,
  ownerAddressSchema,
  parseOwner,
} from "./owner.js";

const SPEC = "3f2a8c1e-5b4d-4e6f-9a7b-1c2d3e4f5a6b";

describe("owner addresses", () => {
  it.each([
    ["relay", { kind: "relay" }],
    ["assistant:reviewer-1", { kind: "assistant", id: "reviewer-1" }],
    ["chat:run_42", { kind: "chat", runId: "run_42" }],
    [`spec:${SPEC}`, { kind: "spec", specId: SPEC }],
  ] as const)("parses and formats %s", (address, parsed) => {
    expect(parseOwner(address)).toEqual(parsed);
    expect(formatOwner(parsed)).toBe(address);
    expect(ownerAddressSchema.safeParse(address).success).toBe(true);
  });

  it.each([
    "",
    "person",
    "Relay",
    "relay:1",
    "assistant:",
    "chat:",
    "chat:../x",
    "spec:not-a-uuid",
    `spec:${SPEC}:extra`,
    `chat:${"a".repeat(200)}`,
  ])("rejects %j", (address) => {
    expect(ownerAddressSchema.safeParse(address).success).toBe(false);
    expect(() => parseOwner(address)).toThrow(/Owner must be/);
  });

  it("rejects non-strings and ids that do not fit", () => {
    expect(ownerAddressSchema.safeParse(7).success).toBe(false);
    expect(() => formatOwner({ kind: "chat", runId: "a b" })).toThrow(/Owner must be/);
  });

  it("takes Relay as the owner's owner of a Work Owner and the person after everyone else", () => {
    expect(nextStep(`spec:${SPEC}`)).toBe("relay");
    const last: OwnerAddress[] = ["relay", "assistant:a", "chat:r1"];
    for (const address of last) expect(nextStep(address)).toBeNull();
  });
});
