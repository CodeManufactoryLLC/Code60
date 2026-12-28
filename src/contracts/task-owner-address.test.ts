import { expect, it } from "vitest";
import { parseTaskOwnerAddress, taskOwnerAddressSchema } from "./plugins/campaigns.js";

const id = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";

it("names a task's owner as work_owner, assistant:<id>, side:<id> or worker:<run id>", () => {
  for (const address of ["work_owner", `assistant:${id}`, `side:${id}`, "worker:run-1"])
    expect(taskOwnerAddressSchema.safeParse(address).success).toBe(true);
  expect(taskOwnerAddressSchema.safeParse(`chat:${id}`).success).toBe(false);
  expect(taskOwnerAddressSchema.safeParse("side:").success).toBe(false);
});

it("keeps a side chat as the owner an assistant is, by its id", () => {
  // A Work Owner is told side:<id>, so it may assign by it; the stored owner stays as it was.
  expect(parseTaskOwnerAddress(`side:${id}`)).toEqual({ kind: "assistant", id });
  expect(parseTaskOwnerAddress(`assistant:${id}`)).toEqual({ kind: "assistant", id });
  expect(parseTaskOwnerAddress("worker:run-1")).toEqual({ kind: "worker", id: "run-1" });
  expect(parseTaskOwnerAddress("work_owner")).toEqual({ kind: "work_owner" });
});
