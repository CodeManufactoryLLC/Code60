import { describe, expect, it } from "vitest";
import { renderWorkstreamBrief } from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import { BriefReader } from "./brief-reader.js";

const read = (events: object[]) => {
  const reader = new BriefReader();
  return events.map((event) => reader.event(event as RunEvent)).filter(Boolean);
};
const asked = { type: "prompt", turn: 2, origin: "automatic", text: renderWorkstreamBrief({}) };
const say = (text: string) => ({ type: "message", text });
const call = (toolCallId: string, status = "pending") => ({ type: "toolCall", toolCallId, status });
const end = (stopReason = "end_turn") => ({ type: "turnEnd", turn: 2, stopReason });

describe("a Work Owner's brief", () => {
  it("is the last message of the turn that was asked for it", () => {
    const events = [asked, say("I look first."), call("a"), say("All "), call("a", "completed")];
    expect(read([...events, say("done."), end(), say("Later"), end()])).toEqual(["All done."]);
  });

  it("is not taken from another turn, a stopped one or an empty one", () => {
    // A person can paste the same words; only Code60 asks for a brief.
    expect(read([{ ...asked, origin: undefined }, say("Hi"), end()])).toEqual([]);
    expect(read([asked, say("Half"), end("cancelled")])).toEqual([]);
    expect(read([asked, say("Before"), call("a"), end()])).toEqual([]);
  });
});
