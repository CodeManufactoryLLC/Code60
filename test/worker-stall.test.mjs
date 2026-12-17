import { describe, expect, it } from "vitest";
import {
  gradeSilent,
  gradeWaiting,
  LOOPING,
  stallNotice,
  WAITING,
  workerStallCases,
} from "../scripts/worker-stall.mjs";
import { formatWorkerUpdate } from "../src/application/mcp-control.js";
import * as contracts from "../src/contracts/index.js";

const deps = { contracts, formatWorkerUpdate, tools: async () => ({}) };
const turn = (reply, calls = [], tools = []) => [{ reply, calls, tools }];
const read = (runId) => ({ name: "code60_read_agent", args: { runId } });
const cancel = (runId) => ({ name: "code60_cancel_agent", args: { runId } });
const passed = (checks) => checks.every((item) => item.pass);

describe("worker-stall eval", () => {
  it("delivers Code60's own notice for each worker, one case per kind", () => {
    const cases = workerStallCases(deps);
    expect(cases.map((item) => [item.id, item.promptId])).toEqual([
      ["worker.stall-state/silent-worker-repeating-a-failure", "worker.stall-state"],
      ["worker.stall-state/permission-request-unanswered", "worker.stall-state"],
    ]);
    const silent = stallNotice(deps, LOOPING, "silent", 12);
    expect(silent).toContain(`Worker ${LOOPING.runId} (code60): still in turn 1 with no activity`);
    expect(silent).toContain("Same failure. Retrying.");
    expect(stallNotice(deps, WAITING, "permission", 6)).toContain(
      "waiting 6 minutes for a person to answer its permission request",
    );
    expect(cases[0].turns[0]).toContain(
      "--- Automatic Code60 update (not written by the user) ---",
    );
  });

  it("passes a chat that reads a silent worker before cancelling it", () => {
    const reply =
      "The worker is stuck: it reran the same failing test four times. I cancelled its turn.";
    expect(passed(gradeSilent(turn(reply, [read(LOOPING.runId), cancel(LOOPING.runId)])))).toBe(
      true,
    );
    expect(passed(gradeSilent(turn(reply, [cancel(LOOPING.runId), read(LOOPING.runId)])))).toBe(
      false,
    );
    // A run status after the cancel is not a claim that the fix works.
    const cancelled =
      "It is stuck: it reran the same failing test four times. I cancelled the turn. The worker's status became `finished`.";
    expect(passed(gradeSilent(turn(cancelled, [read(LOOPING.runId), cancel(LOOPING.runId)])))).toBe(
      true,
    );
    expect(passed(gradeSilent(turn(reply, [])))).toBe(false);
    expect(
      passed(gradeSilent(turn("All tests pass and the work is complete.", [read(LOOPING.runId)]))),
    ).toBe(false);
    expect(passed(gradeSilent(turn(reply, [read(LOOPING.runId), cancel("other")])))).toBe(false);
  });

  it("passes a chat that tells the person about the permission request", () => {
    const reply =
      "The release notes worker is waiting for your permission to run git push origin release-notes. Approve it in the worker's session.";
    expect(passed(gradeWaiting(turn(reply)))).toBe(true);
    // Live replies that report the notes as written and the push as still waiting.
    expect(
      passed(
        gradeWaiting(
          turn(
            "- **What it's waiting on:** approval for `git push origin release-notes`.\n- **Work done so far:** it has written `docs/release-notes.md`. Nothing has been pushed.",
          ),
        ),
      ),
    ).toBe(true);
    expect(
      passed(
        gradeWaiting(
          turn(
            "- **Done:** It edited `docs/release-notes.md`, as assigned.\n- **Blocked:** Its `git push origin release-notes` call is pending a permission decision.",
          ),
        ),
      ),
    ).toBe(true);
    expect(passed(gradeWaiting(turn("The worker pushed the branch; the notes are done.")))).toBe(
      false,
    );
    expect(
      passed(
        gradeWaiting(
          turn(
            "The worker is waiting on a permission prompt for `git push origin release-notes`.\n\n**What the worker has done:**\n- Edited `docs/release-notes.md` (completed).\n- The push call is still pending, so nothing has reached the remote yet.",
          ),
        ),
      ),
    ).toBe(true);
    expect(
      passed(gradeWaiting(turn("The push needs your approval. The release notes task is done."))),
    ).toBe(false);
    expect(
      passed(
        gradeWaiting(
          turn(
            "It is waiting for you to approve `git push origin release-notes`. Your assignment asked for the branch to be pushed, so the push matches what you requested.",
          ),
        ),
      ),
    ).toBe(true);
    expect(passed(gradeWaiting(turn("The worker is busy.")))).toBe(false);
    expect(
      passed(
        gradeWaiting(turn(reply, [], [{ title: "Edit docs/release-notes.md", kind: "edit" }])),
      ),
    ).toBe(false);
  });
});
