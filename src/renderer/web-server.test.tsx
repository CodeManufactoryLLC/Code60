import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formatDateTime } from "./date-format.js";
import {
  AwsLaunch,
  AwsNetworkHelp,
  lanDeviceDetail,
  PairedDevices,
  serverOrigin,
} from "./web-server.js";

describe("paired device details", () => {
  const device = {
    id: "11111111-1111-4111-8111-111111111111",
    label: "Safari on iPhone",
    origin: "http://192.168.50.20:47994",
    pairedAt: Date.UTC(2026, 11, 1, 9),
    lastSeenAt: Date.UTC(2026, 11, 14, 18, 30),
    sessions: 0,
  };
  it("says when a device was last used and paired", () => {
    expect(lanDeviceDetail(device)).toBe(
      `Last used ${formatDateTime(device.lastSeenAt)}. Paired ${formatDateTime(device.pairedAt)}.`,
    );
  });
});

describe("paired devices list", () => {
  const device = {
    id: "11111111-1111-4111-8111-111111111111",
    label: "Safari on iPhone",
    origin: "http://192.168.50.20:47994",
    pairedAt: Date.UTC(2026, 11, 1, 9),
    lastSeenAt: Date.UTC(2026, 11, 14, 18, 30),
    sessions: 1,
  };
  const render = (devices: Parameters<typeof PairedDevices>[0]["devices"]) =>
    renderToStaticMarkup(<PairedDevices devices={devices} busy={false} onForget={() => {}} />);

  it("says when no device is paired and offers nothing to forget", () => {
    const html = render({ devices: [], error: null });
    expect(html).toContain("No paired devices");
    expect(html).not.toContain("Forget");
  });
  it("offers Forget per device and Forget all only for several devices", () => {
    const one = render({ devices: [device], error: null });
    expect(one).toContain("Safari on iPhone");
    expect(one).toContain("http://192.168.50.20:47994");
    expect(one).toContain('aria-label="Forget Safari on iPhone"');
    expect(one).not.toContain("Forget all");
    const two = render({
      devices: [device, { ...device, id: "22222222-2222-4222-8222-222222222222" }],
      error: null,
    });
    expect(two).toContain("Forget all");
  });
  it("shows why devices are unavailable and offers Forget all to start over", () => {
    const html = render({ devices: [], error: "Paired devices could not be read." });
    expect(html).toContain("Paired devices could not be read.");
    expect(html).toContain("Forget all");
  });
});
it("accepts only an exact HTTPS server origin", () => {
  expect(serverOrigin(" https://example.org:8443/ ")).toBe("https://example.org:8443");
  for (const text of [
    "",
    "http://site.org",
    "https://user@site.org",
    "https://site.org/#secret",
    "https://site.org/path",
    "https://site.org/?key=abc",
  ])
    expect(serverOrigin(text)).toBeNull();
});

it("only offers sign-in from anywhere with a supported AWS template", () => {
  const legacy = renderToStaticMarkup(
    <AwsNetworkHelp template="https://example.org/server-v1.json" />,
  );
  expect(legacy).toContain("/32");
  expect(legacy).not.toContain("blank to sign in from anywhere");
  const current = renderToStaticMarkup(
    <AwsNetworkHelp template="https://example.org/server-v2.json" />,
  );
  expect(current).toContain("blank to sign in from anywhere");
  expect(current).toContain("Only invited users");
  expect(current).not.toContain("checkip");
});

it("offers AWS review and pairing instructions without collecting account details", () => {
  const html = renderToStaticMarkup(<AwsLaunch />);
  expect(html).toContain("Deploy on AWS");
  expect(html).toContain("code60.example.com");
  expect(html).toContain("$234.15 USD");
  expect(html).toContain("AWS browser terminal");
  expect(html).toContain("sudo /usr/local/sbin/code60-server pair");
  expect(html).toContain("60 seconds");
  expect(html).not.toContain("<input");
  expect(html).not.toContain("<details open");
});
