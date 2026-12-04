import { describe, expect, it } from "vitest";
import { agentLogoPartProps, agentLogoSource } from "./agent-logo.js";

describe("agent logo sources", () => {
  it("resolves bundled provider artwork case-insensitively", () => {
    const source = agentLogoSource("Claude");
    expect(source.key).toBe("claude");
    expect(source.url).not.toBe(agentLogoSource("unknown-provider").url);
  });

  it("falls back to the terminal mark for providers without artwork", () => {
    const source = agentLogoSource("unknown-provider");
    expect(source.key).toBe("terminal");
    expect(source.url.startsWith("data:image/svg+xml,")).toBe(true);
    expect(decodeURIComponent(source.url)).toContain('viewBox="0 0 32 32"');
  });

  it("builds history item attributes only when a provider is known", () => {
    expect(agentLogoPartProps(undefined)).toEqual({});
    const props = agentLogoPartProps("codex");
    expect(props["data-agent"]).toBe("codex");
    const value = (props.style as Record<string, string>)["--chat-history-agent-logo"];
    expect(value).toMatch(/^url\("[^"]+"\)$/);
  });
});
