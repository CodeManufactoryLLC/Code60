import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SessionState } from "../core/index.js";
import { contextUsage, SessionInfo } from "./session-info.js";
import { transcript } from "./transcript.js";
import { replyTurns } from "./unread.js";

const at = "2026-11-07T12:00:00.000Z";
const state: SessionState = {
  model: { id: "m1", name: "Model One", reportedAt: at },
  usage: { used: 53000, size: 200000, reportedAt: at },
  modes: {
    source: "config",
    confirmed: true,
    reportedAt: at,
    controls: [
      {
        id: "mode",
        name: "Mode",
        currentValue: "ask",
        options: [
          { value: "ask", name: "Ask", group: "Standard" },
          { value: "full", name: "Full Access", group: "Standard" },
        ],
      },
    ],
  },
};
const render = (overrides: Partial<Parameters<typeof SessionInfo>[0]> = {}) =>
  renderToStaticMarkup(
    <SessionInfo
      harness="droid"
      sessionId="session-one"
      state={state}
      ended={false}
      editable
      changing={false}
      onMode={() => {}}
      {...overrides}
    />,
  );

describe("session information", () => {
  it("shows provider logo before model, context, and harness mode without auto-approval toggle", () => {
    const html = render();
    expect(html).toContain('aria-label="Current provider: Droid"');
    expect(html.indexOf('aria-label="Current provider: Droid"')).toBeLessThan(
      html.indexOf('aria-label="Model"'),
    );
    expect(html).toContain('class="mode-value">Model One</span>');
    expect(html).toContain("26.5%");
    expect(html).toContain("Harness mode");
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('width="20"');
    expect(html).toContain('stroke-dasharray="26.5 100"');
    expect(html).not.toContain("Code60 auto-approval");
    expect(html).toContain('aria-disabled="false"');
    expect(html).not.toContain("<select");
  });
  it("disables changes while busy and renders historical values as read-only", () => {
    expect(render({ changing: true })).toContain('aria-disabled="true"');
    expect(render({ editable: false })).toContain('aria-disabled="true"');
    const html = render({ ended: true });
    expect(html).toContain("Last reported");
    expect(html).toContain("Ask");
    expect(html).not.toContain("<select");
  });
  it("offers advertised model settings, identifies unconfirmed reports and explains read-only states", () => {
    const settings = {
      confirmed: true,
      reportedAt: at,
      controls: [
        {
          id: "model",
          category: "model",
          name: "Model",
          currentValue: "m1",
          options: [{ value: "m1", name: "Model One" }],
        },
      ],
    };
    const html = render({ state: { ...state, settings } });
    expect(html).toContain('aria-label="Model"');
    expect(html).not.toContain("Not advertised by this connector");
    expect(render({ state: { ...state, settings: { ...settings, confirmed: false } } })).toContain(
      "Model unconfirmed",
    );
    expect(render({ editable: false, state: { ...state, settings } })).toContain(
      "Available after this turn",
    );
    expect(render()).toContain("Not advertised by this connector");
  });
  it("handles absent values and zero capacity without estimating", () => {
    expect(render({ state: undefined })).toContain("Default");
    expect(render({ state: undefined, connecting: true })).toContain("Connecting…");
    expect(contextUsage(null)).toBe("N/A");
    expect(contextUsage({ used: 0, size: 0, reportedAt: at })).toBe("0 / 0 tokens");
  });
  it("clamps the visual fraction and falls back for unknown harnesses", () => {
    const over = { ...state, usage: { used: 300, size: 200, reportedAt: at } };
    expect(render({ state: over })).toContain('stroke-dasharray="100 100"');
    const unknown = render({ harness: "custom-agent" });
    expect(unknown).toContain("Current provider: custom-agent");
    expect(unknown).not.toContain("<img");
    expect(render({ state: undefined })).toContain('data-reported="false"');
    if (!state.modes) throw new Error("Missing fixture modes");
    const emptyModes = { ...state, modes: { ...state.modes, controls: [] } };
    expect(render({ state: emptyModes })).toContain("Harness mode: Default");
  });
  it("shows advertised controls together and preserves unconfirmed state", () => {
    const multiple = structuredClone(state);
    if (!multiple.modes) throw new Error("Missing fixture modes");
    multiple.modes.controls.push({
      id: "execution",
      name: "Execution",
      currentValue: "build",
      options: [{ value: "build", name: "Build" }],
    });
    expect(render({ state: multiple })).toContain("Ask, Build");
    multiple.modes.confirmed = false;
    expect(render({ state: multiple })).toContain("Unconfirmed");
    expect(render({ state: multiple })).toContain('aria-haspopup="menu"');
  });
  it("keeps metadata out of streamed messages and unread counts", () => {
    const events = [
      { runId: "r1", at, type: "prompt" as const, turn: 1, text: "hi" },
      { runId: "r1", at, type: "message" as const, text: "one" },
      { runId: "r1", at, type: "sessionState" as const, state },
      { runId: "r1", at, type: "message" as const, text: "two" },
    ];
    expect(transcript(events).map((block) => block.text)).toEqual(["hi", "onetwo"]);
    expect(replyTurns(events)).toEqual([1]);
  });
  it("renders a provider dropdown trigger when switching is enabled and disables it with a single connected provider", () => {
    const one = render({
      harness: "claude",
      providers: [{ id: "claude", name: "Claude", logo: "claude" }],
      onSwitchProvider: () => {},
    });
    expect(one).toContain('aria-label="Current provider: Claude"');
    expect(one).toContain("Connect another provider on the Providers page to switch");
    expect(one).toContain("composer-harness-trigger");
    expect(one).toMatch(/aria-label="Current provider: Claude"[^>]*aria-disabled="true"/);

    const two = render({
      harness: "claude",
      providers: [
        { id: "claude", name: "Claude", logo: "claude" },
        { id: "codex", name: "Codex", logo: "codex" },
      ],
      onSwitchProvider: () => {},
    });
    expect(two).toContain("Claude (Switch provider)");
    expect(two).toMatch(/aria-label="Current provider: Claude"[^>]*aria-disabled="false"/);

    const busy = render({
      harness: "claude",
      providers: [
        { id: "claude", name: "Claude", logo: "claude" },
        { id: "codex", name: "Codex", logo: "codex" },
      ],
      providerEditable: false,
      onSwitchProvider: () => {},
    });
    expect(busy).toContain("Claude (Available after this turn)");
    expect(busy).toMatch(/aria-label="Current provider: Claude"[^>]*aria-disabled="true"/);

    const switching = render({
      harness: "claude",
      providers: [
        { id: "claude", name: "Claude", logo: "claude" },
        { id: "codex", name: "Codex", logo: "codex" },
      ],
      switchingProvider: true,
      onSwitchProvider: () => {},
    });
    expect(switching).toContain("Switching provider…");
  });
});
