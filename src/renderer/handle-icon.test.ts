import { describe, expect, it } from "vitest";
import { AGENT_HANDLE_ANIMALS, AGENT_HANDLE_COLORS } from "../bridge/index.js";
import { handleIconPartProps, handleIconUrl } from "./handle-icon.js";

describe("handle-icon", () => {
  it("bundles an SVG icon for every animal and color combination (153 total)", () => {
    for (const animal of AGENT_HANDLE_ANIMALS) {
      for (const color of AGENT_HANDLE_COLORS) {
        const url = handleIconUrl({ animal, color });
        expect(url, `missing icon for ${animal}-${color}`).toBeTruthy();
      }
    }
  });

  it("returns data-handle-icon, data-tooltip, and CSS logo variable without data-agent", () => {
    const props = handleIconPartProps({
      name: "humble-dragonfly",
      animal: "dragonfly",
      color: "red",
    });
    expect(props["data-handle-icon"]).toBe("");
    expect(props["data-tooltip"]).toBe("humble-dragonfly");
    expect(props).not.toHaveProperty("data-agent");
    expect((props.style as Record<string, string>)["--chat-history-agent-logo"]).toMatch(
      /^url\(".+"\)$/,
    );
  });

  it("returns empty props when handle is undefined", () => {
    expect(handleIconPartProps(undefined)).toEqual({});
  });
});
