import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isSensitiveGitSetupPath } from "../bridge/index.js";
import { GitReadinessNotice } from "./git-setup.js";

describe("GitReadinessNotice", () => {
  it("shows platform install commands and actionable Check again when Git is missing", () => {
    const html = renderToStaticMarkup(
      <GitReadinessNotice
        state={{ status: "missing", message: "Git is not installed." }}
        onSetup={() => {}}
        onCheck={() => {}}
      />,
    );
    expect(html).toContain("xcode-select --install");
    expect(html).toContain("sudo apt install git");
    expect(html).toContain(">Check again<");
    expect(html).not.toContain(">Set up Git<");
  });

  it("shows Set up Git with concise guidance when repository needs initialization", () => {
    const html = renderToStaticMarkup(
      <GitReadinessNotice
        state={{ status: "not_repository", message: "This folder is not a Git repository." }}
        onSetup={() => {}}
        onCheck={() => {}}
      />,
    );
    expect(html).toContain("Set up Git to enable workers and change review");
    expect(html).toContain("This folder is not a Git repository.");
    expect(html).not.toContain("Ask the assistant to initialize Git");
    expect(html).toContain(">Set up Git<");
  });
});

describe("isSensitiveGitSetupPath", () => {
  it("flags common secret and credential files so GitSetupDialog leaves them unchecked by default", () => {
    for (const secretPath of [
      ".env",
      ".env.local",
      "apps/web/.env.production",
      "certs/server.pem",
      "keys/private.key",
      "id_rsa",
      "ssh/id_ed25519",
      ".npmrc",
      "config/credentials.json",
      "credentials-prod.json",
    ]) {
      expect(isSensitiveGitSetupPath(secretPath), secretPath).toBe(true);
    }

    for (const normalPath of [
      "README.md",
      "src/index.ts",
      "package.json",
      "docs/env-guide.md",
      "src/keyboard.ts",
    ]) {
      expect(isSensitiveGitSetupPath(normalPath), normalPath).toBe(false);
    }
  });
});
