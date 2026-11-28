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
    expect(html).toContain("Cancel attempt");
    expect(html).not.toMatch(/Finish setup|Review agents|Yes,|No,/);
  },
);

it("offers Close and Retry directly on a failed connection without provider guidance prose", () => {
  const html = render("failed", true);
  expect(html).toContain('role="alert">Authentication failed');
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
