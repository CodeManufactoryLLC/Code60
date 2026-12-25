import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { AgentSetupSession, ApplicationClient, Snapshot } from "../bridge/index.js";
import { AgentSetupWizard } from "./agent-setup.js";

function snapshot(phase: AgentSetupSession["phase"], detected = false): Snapshot {
  return {
    revision: 1,
    agentSetup: {
      complete: false,
      primary: null,
      enabled: [],
      providers: [
        { id: "claude", name: "Claude", logo: "claude", guidance: "Log in with the CLI." },
      ],
      session: {
        id: "01900000-0000-4000-8000-000000000001",
        mode: "primary",
        role: "primary",
        candidate: phase === "select" ? null : "claude",
        phase,
        detected,
        error: phase === "failed" ? "Authentication failed" : null,
        primary: null,
        verified: [],
      },
    },
  } as unknown as Snapshot;
}

function render(phase: AgentSetupSession["phase"], detected = false) {
  return renderToStaticMarkup(
    <AgentSetupWizard
      snapshot={snapshot(phase, detected)}
      api={{} as ApplicationClient}
      mode="primary"
      onClose={() => {}}
    />,
  );
}

it("starts with connector buttons and no confirmation or review controls", () => {
  const html = render("select");
  expect(html).toContain("Choose your primary provider");
  expect(html).toContain("cds--tile--clickable");
  expect(html).not.toContain(">Close</button>");
  expect(html).not.toMatch(/Continue|Finish setup|Review agents|Yes,|No,/);
});

it.each([
  ["detecting", "Detecting Claude…"],
  ["connecting", "Connecting to Claude…"],
  ["authenticating", "Waiting for Claude sign-in…"],
] as const)(
  "shows %s progress with inline title logo and centered status below the bar",
  (phase, status) => {
    const html = render(phase, phase === "connecting");
    expect(html).toContain('class="agent-setup-title"');
    expect(html).toContain("Connecting to:");
    expect(html).toContain('class="agent-setup-title-provider"');
    expect(html).not.toMatch(/<div class="agent-identity"><img/);
    expect(html).toContain(status);
    expect(html.indexOf('role="progressbar"')).toBeLessThan(html.indexOf(status));
    expect(html).toContain('class="agent-connection-status" data-busy="true" role="status"');
    // The Detected row is held as hidden space until detection ends, so nothing below it moves.
    expect(html).toContain(
      phase === "connecting"
        ? '<div class="agent-identity"><span class="agent-status">'
        : '<div class="agent-identity" data-pending="true" aria-hidden="true">',
    );
    expect(html).toContain("Cancel attempt");
    expect(html).not.toMatch(/Finish setup|Review agents|Yes,|No,/);
  },
);

it("offers Close and Retry directly on a failed connection without provider guidance prose", () => {
  const html = render("failed", true);
  expect(html).toMatch(/role="alert"[\s\S]*Authentication failed/);
  expect(html).not.toContain("Log in with the CLI.");
  expect(html).toContain(">Close</button>");
  expect(html).toContain(">Retry</button>");
  expect(html).not.toContain("Connected");
});

it("omits empty alert and guidance text when a provider is simply not installed yet", () => {
  const missing = snapshot("failed", false);
  if (missing.agentSetup?.session) {
    missing.agentSetup.session.error = null;
    missing.agentSetup.session.failureReason = "missing";
    missing.agentSetup.session.setupAction = "install";
  }
  const html = renderToStaticMarkup(
    <AgentSetupWizard
      snapshot={missing}
      api={
        {
          installProviderForSetup: async () => ({ attemptId: "a" }),
        } as unknown as ApplicationClient
      }
      mode="primary"
      onClose={() => {}}
    />,
  );
  expect(html).not.toContain('role="alert"');
  expect(html).not.toContain("Log in with the CLI.");
  expect(html).toContain(">Install Claude and sign in</button>");
  expect(html).toContain(">Choose another provider</button>");
});

it("does not present an unsaved verification as a completed connection", () => {
  const html = render("success", true);
  expect(html).toContain("Saving connection…");
  expect(html).not.toContain("Connected");
  expect(html).not.toMatch(/Finish setup|Review agents|Yes,|No,/);
});

it("groups pre-scanned providers into Installed and Install & connect sections", () => {
  const grouped = {
    revision: 1,
    agentSetup: {
      complete: false,
      primary: null,
      enabled: [],
      providers: [
        { id: "claude", name: "Claude", logo: "claude", guidance: "g", installed: true },
        { id: "codex", name: "Codex", logo: "codex", guidance: "g", installed: false },
      ],
      session: {
        id: "01900000-0000-4000-8000-000000000001",
        mode: "primary",
        role: "primary",
        candidate: null,
        phase: "select",
        detected: false,
        error: null,
        primary: null,
        verified: [],
      },
    },
  } as unknown as Snapshot;
  const html = renderToStaticMarkup(
    <AgentSetupWizard
      snapshot={grouped}
      api={{} as ApplicationClient}
      mode="primary"
      onClose={() => {}}
    />,
  );
  expect(html).toContain("Installed on this machine");
  expect(html).toContain("Install &amp; connect");
});

it("renders a calm non-alert prompt and prominent sign-in method for install/login setup steps", () => {
  const promptSnapshot = {
    revision: 1,
    agentSetup: {
      complete: false,
      primary: null,
      enabled: [],
      providers: [
        {
          id: "claude",
          name: "Claude",
          logo: "claude",
          guidance: "Install Claude here.",
          loginMethods: ["claude-subscription", "claude-console"],
        },
      ],
      session: {
        id: "01900000-0000-4000-8000-000000000001",
        mode: "primary",
        role: "primary",
        candidate: "claude",
        phase: "failed",
        setupAction: "install",
        failureReason: "missing",
        detected: false,
        error: "Claude is not installed. Install it here to continue.",
        primary: null,
        verified: [],
      },
    },
  } as unknown as Snapshot;
  const html = renderToStaticMarkup(
    <AgentSetupWizard
      snapshot={promptSnapshot}
      api={
        {
          installProviderForSetup: async () => ({ attemptId: "a" }),
        } as unknown as ApplicationClient
      }
      mode="primary"
      onClose={() => {}}
    />,
  );
  expect(html).toContain('class="agent-setup-prompt"');
  expect(html).not.toContain('role="alert">Claude is not installed');
  expect(html.indexOf("Sign-in method")).toBeLessThan(html.indexOf("Connection help"));
});

it("offers OpenRouter key entry, not provider sign-in, for the built-in Code60 Agent", () => {
  const keySnapshot = {
    revision: 1,
    agentSetup: {
      complete: false,
      primary: null,
      enabled: [],
      providers: [
        {
          id: "code60",
          name: "Code60 Agent",
          logo: "code60",
          guidance: "Built into Code60.",
          loginMethods: ["api-key"],
        },
      ],
      session: {
        id: "01900000-0000-4000-8000-000000000001",
        mode: "primary",
        role: "primary",
        candidate: "code60",
        phase: "failed",
        setupAction: "login",
        failureReason: "authentication",
        detected: true,
        error: "Enter an OpenRouter API key to connect Code60 Agent.",
        primary: null,
        verified: [],
      },
    },
  } as unknown as Snapshot;
  const html = renderToStaticMarkup(
    <AgentSetupWizard
      snapshot={keySnapshot}
      api={
        {
          installProviderForSetup: async () => ({ attemptId: "a" }),
        } as unknown as ApplicationClient
      }
      mode="primary"
      onClose={() => {}}
    />,
  );
  expect(html).toContain("Enter OpenRouter API key");
  expect(html).not.toContain("Sign in to Code60 Agent");
  expect(html).not.toContain("Sign-in method");
});

it("keeps signing in again on its provider, with sign-in and Retry but no provider choice", () => {
  const reauth = {
    revision: 2,
    agentSetup: {
      complete: true,
      primary: "codex",
      enabled: ["claude", "codex"],
      providers: [
        {
          id: "claude",
          name: "Claude",
          logo: "claude",
          guidance: "g",
          loginMethods: ["claude-subscription", "claude-console"],
        },
        { id: "codex", name: "Codex", logo: "codex", guidance: "g", loginMethods: ["default"] },
        { id: "kiro", name: "Kiro", logo: "kiro", guidance: "g", loginMethods: ["default"] },
      ],
      session: {
        id: "01900000-0000-4000-8000-000000000001",
        mode: "reauth",
        role: "additional",
        candidate: "claude",
        phase: "failed",
        setupAction: "login",
        failureReason: "login",
        detected: false,
        error: "Provider sign-in did not complete. Check account access and retry.",
        primary: "codex",
        verified: ["codex"],
      },
    },
  } as unknown as Snapshot;
  const api = {
    installProviderForSetup: async () => ({ attemptId: "a" }),
    loginProviderForSetup: async () => ({ attemptId: "a" }),
  } as unknown as ApplicationClient;
  const html = renderToStaticMarkup(
    <AgentSetupWizard
      snapshot={reauth}
      api={api}
      mode="reauth"
      provider="claude"
      onClose={() => {}}
    />,
  );
  expect(html).toContain("Signing in to:");
  expect(html).not.toContain("sharing-notice");
  expect(html).toMatch(/role="alert"[\s\S]*Provider sign-in did not complete/);
  expect(html).toContain(">Sign in to Claude</button>");
  expect(html).toContain(">Retry</button>");
  expect(html).toContain("Sign-in method");
  expect(html).not.toContain("Choose another provider");
  expect(html).not.toContain("agent-choice");

  // Before the backend's session arrives, the dialog names the provider instead of a list.
  const opening = structuredClone(reauth);
  if (opening.agentSetup) opening.agentSetup.session = null;
  const first = renderToStaticMarkup(
    <AgentSetupWizard
      snapshot={opening}
      api={api}
      mode="reauth"
      provider="claude"
      onClose={() => {}}
    />,
  );
  expect(first).toContain("Signing in to:");
  expect(first).not.toContain("agent-choice");
});

it("tells the user what a provider receives before they choose one, and how to withdraw", () => {
  const html = render("select");
  const notice = html.match(/<p id="([^"]+)" class="sharing-notice">([\s\S]*?)<\/p>/);
  expect(notice).not.toBeNull();
  const [, id, text] = notice ?? [];
  expect(html).toContain(`aria-describedby="${id}"`);
  expect(text).toContain("Your prompts, code and files go to the provider you choose.");
  expect(text).toContain("Disconnect any time.");
  expect(text).toContain(
    'href="https://github.com/CodeManufactoryLLC/Code60/blob/main/PRIVACY.md" target="_blank" rel="noopener noreferrer"',
  );
  expect(text).not.toMatch(/[—·]/);
});

it("keeps the sharing notice on the add-provider choice but not once a provider is connecting", () => {
  const add = renderToStaticMarkup(
    <AgentSetupWizard
      snapshot={snapshot("select")}
      api={{} as ApplicationClient}
      mode="add"
      onClose={() => {}}
    />,
  );
  expect(add).toContain("sharing-notice");
  expect(render("connecting", true)).not.toContain("sharing-notice");
});
