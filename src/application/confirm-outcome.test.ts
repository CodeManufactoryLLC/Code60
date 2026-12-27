import { describe, expect, it, vi } from "vitest";
import { confirmOutcome } from "./confirm-outcome.js";

describe("how a confirmation ended", () => {
  it("passes on no answer as its own outcome when the dialogs can tell", async () => {
    const confirm = vi.fn(async () => false);
    const dialogs = { confirm, confirmOutcome: vi.fn(async () => "unanswered" as const) };
    expect(await confirmOutcome(dialogs, "clear-logs", "Detail")).toBe("unanswered");
    expect(dialogs.confirmOutcome).toHaveBeenCalledWith("clear-logs", "Detail");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("reads plain dialogs as accepted or declined", async () => {
    const answers = [true, false];
    const dialogs = { confirm: vi.fn(async () => answers.shift() as boolean) };
    expect(await confirmOutcome(dialogs, "clear-logs", "Detail")).toBe("accepted");
    expect(await confirmOutcome(dialogs, "clear-logs", "Detail")).toBe("declined");
  });
});
