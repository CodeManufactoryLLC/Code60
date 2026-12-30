// Browser rehearsal against an isolated local TLS edge. No public tunnel or mailbox.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { tsImport } from "tsx/esm/api";
import { GATEWAY_LIMITS } from "../dist/bridge/index.js";
import { startGateway } from "../dist/gateway/server.js";

const { onboard, openChat, openSettingsPage } = await tsImport(
  "../test/fixtures/browser-actions.ts",
  import.meta.url,
);
const root = await realpath(await mkdtemp(join(tmpdir(), "c60-link-")));
const host = "desktop-example.trycloudflare.com";
const origin = "https://" + host;
const key = join(root, "key"),
  cert = join(root, "cert");
let gateway, browser, edge, target, helperHost;
try {
  execFileSync(
    process.env.OPENSSL_BIN ?? "openssl",
    [
      "req",
      "-x509",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-subj",
      "/CN=" + host,
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
    ],
    { stdio: "ignore" },
  );
  const env = {
    HOME: root,
    PATH: process.env.PATH,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
  };
  const prompts = join(root, "prompts");
  await mkdir(prompts);
  const command = [
    process.execPath,
    resolve("test/fixtures/fake-agent.mjs"),
    "--relay",
    "--session-info",
    "--prompt-log",
    prompts,
  ];
  await mkdir(join(env.XDG_CONFIG_HOME, "code60"), { recursive: true });
  await writeFile(
    join(env.XDG_CONFIG_HOME, "code60", "config.json"),
    JSON.stringify({ agents: { claude: { command } } }),
  );
  gateway = await startGateway({
    env,
    roots: [root],
    internetTunnel: async (port, email, privateHost) => {
      helperHost = privateHost;
      expect(email).toEqual("owner@example.org");
      target = port;
      const done = Promise.withResolvers();
      return {
        origin: Promise.resolve(origin),
        exited: done.promise,
        stop: async () => {
          done.resolve();
          target = undefined;
        },
      };
    },
  });
  let expireLogin = true;
  let streamSocket, streamPeer;
  let pairedView = false;
  const lateModules = new Set();
  edge = createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    if (!target) return res.writeHead(503).end();
    if (pairedView && /\.(js|css)$/.test(req.url)) {
      lateModules.add(req.url);
      return res.writeHead(302, { Location: "https://login.trycloudflare.com/authorize" }).end();
    }
    if (expireLogin && req.method === "POST") return res.writeHead(401).end("Unauthorized");
    if (expireLogin && (req.url === "/api/connection" || req.url === "/api/session"))
      return res.writeHead(302, { Location: "https://login.trycloudflare.com/authorize" }).end();
    if (req.url === "/") res.setHeader("Set-Cookie", "edge=test; Secure; HttpOnly; SameSite=Lax");
    else if (!req.headers.cookie?.includes("edge=test")) return res.writeHead(401).end();
    if (helperHost) {
      req.headers["x-forwarded-host"] = req.headers.host;
      req.headers.host = helperHost;
    }
    const relay = request(
      { host: "127.0.0.1", port: target, method: req.method, path: req.url, headers: req.headers },
      (response) => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      },
    );
    relay.on("error", () => res.destroy());
    req.pipe(relay);
  });
  edge.on("upgrade", (req, socket, head) => {
    if (!target || !req.headers.cookie?.includes("edge=test")) return socket.destroy();
    if (expireLogin) return socket.destroy();
    if (helperHost) {
      req.headers["x-forwarded-host"] = req.headers.host;
      req.headers.host = helperHost;
    }
    streamSocket = socket;
    const peer = connect(target, "127.0.0.1", () => {
      peer.write(
        "GET " +
          req.url +
          " HTTP/1.1\r\n" +
          Object.entries(req.headers)
            .map(([name, value]) => name + ": " + value)
            .join("\r\n") +
          "\r\n\r\n",
      );
      peer.write(head);
      peer.pipe(socket).pipe(peer);
    });
    streamPeer = peer;
    peer.on("error", () => socket.destroy());
    socket.on("error", () => peer.destroy());
    socket.on("close", () => peer.destroy());
  });
  edge.listen(0, "127.0.0.1");
  await once(edge, "listening");
  browser = await chromium.launch({
    args: [
      "--no-proxy-server",
      "--host-resolver-rules=MAP " +
        host +
        " 127.0.0.1:" +
        edge.address().port +
        ", MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  const local = await browser.newPage();
  await local.goto(gateway.origin);
  await local
    .locator(".agent-setup-dialog")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await local.getByRole("button", { name: "Remote Access (Beta)", exact: true }).click();
  const byEmail = local.getByRole("checkbox", { name: /first browser pair/ });
  await expect(byEmail).toBeChecked();
  await local.getByLabel("Your email address").fill("owner@example.org");
  await local.getByRole("button", { name: "Start secure link" }).click();
  await expect(local.getByRole("link", { name: origin })).toBeVisible();
  const first = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
  });
  await first.goto(origin);
  await expect(first.getByText(/Email verification is required/)).toBeVisible();
  await expect(local.getByText(/first browser can pair/)).toBeVisible();
  expireLogin = false;
  await first.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(first.getByRole("button", { name: "Take control", exact: true })).toBeVisible();
  await expect(first.getByLabel("Access key", { exact: true })).toHaveCount(0);
  await expect(local.getByText(/One browser has paired by email/)).toBeVisible();
  await expect(local.getByLabel("Request number")).toHaveCount(0);
  await first.close();
  // Follow the normal link after email verification. No key or in-browser
  // camera permission is necessary for Desktop approval.
  expireLogin = false;
  const phone = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
  });
  await phone.goto(origin);
  const ask = async () => {
    await phone.getByRole("button", { name: "Request access", exact: true }).click();
    const number = phone.getByLabel("Request number");
    await expect(number).toHaveText(/^\d{6}$/);
    await expect(local.getByLabel("Request number")).toHaveText(await number.textContent());
    await expect(phone.getByRole("button", { name: "Take control" })).toHaveCount(0);
  };
  await ask();
  await phone.getByRole("button", { name: "Cancel request" }).click();
  await expect(local.getByLabel("Request number")).toHaveCount(0);
  await ask();
  await local.getByRole("button", { name: "Deny", exact: true }).click();
  await expect(phone.getByText(/Desktop declined/)).toBeVisible();
  await ask();
  await local.getByRole("button", { name: "Allow", exact: true }).click();
  await phone.getByRole("button", { name: "Take control", exact: true }).click();
  await expect(phone.locator(".agent-setup-dialog")).toBeVisible();
  await local.getByRole("button", { name: "Take control", exact: true }).click();
  await local
    .locator(".agent-setup-dialog")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await local.getByRole("button", { name: "Remote Access (Beta)", exact: true }).click();
  await expect(local.getByLabel("Request number")).toHaveCount(0);
  await phone.close();
  expireLogin = true;
  const remote = await browser.newPage({ ignoreHTTPSErrors: true });
  let largeReplies = 0;
  remote.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload === "string" && Buffer.byteLength(payload) > GATEWAY_LIMITS.streamBytes)
        largeReplies++;
    });
  });
  const login = async () => {
    await expect(remote.getByText(/Email verification is required/)).toBeVisible();
    expireLogin = false;
    await remote.getByRole("button", { name: "Reload", exact: true }).click();
  };
  await remote.goto(origin);
  await login();
  await remote.getByRole("button", { name: "Use an access key instead" }).click();
  await expect(remote.getByLabel("Access key", { exact: true })).toBeVisible();
  await local.getByRole("button", { name: "Generate access key" }).click();
  await local.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await expect(local.getByLabel("Internet access key")).toContainText("••••");
  await expect(local.locator(".access-pair figure svg")).toBeVisible();
  await local.getByRole("button", { name: "Copy link" }).click();
  await expect.poll(() => local.evaluate(() => navigator.clipboard.readText())).toBe(origin);
  await local.getByRole("button", { name: "Copy key" }).click();
  await expect
    .poll(() => local.evaluate(() => navigator.clipboard.readText()))
    .toMatch(/^[a-f0-9]{32}$/);
  const original = await local.evaluate(() => navigator.clipboard.readText());
  const replace = local.getByRole("button", { name: "Replace key", exact: true });
  await replace.click();
  const dialog = local.getByRole("dialog", { name: "Replace access key?" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await replace.click();
  await dialog.getByRole("button", { name: "Replace key" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(local.getByLabel("Internet access key")).toContainText("••••");
  await local.getByRole("button", { name: "Copy key" }).click();
  await expect.poll(() => local.evaluate(() => navigator.clipboard.readText())).not.toBe(original);
  const proof = await local.evaluate(() => navigator.clipboard.readText());
  await local.getByRole("button", { name: "Show key", exact: true }).click();
  await expect(local.getByLabel("Internet access key")).toHaveText(proof);
  await local.getByRole("button", { name: "Hide key" }).click();
  await expect(local.getByLabel("Internet access key")).not.toHaveText(proof);
  // Feed the actual Desktop QR to a simulated phone camera. Nothing leaves the fixture.
  const pair = async () => {
    await remote.setViewportSize({ width: 390, height: 844 });
    const scan = remote.getByRole("button", { name: "Scan access key" });
    await remote.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => {
          throw new DOMException("Denied", "NotAllowedError");
        },
      });
    });
    await scan.click();
    await expect(remote.getByText(/Could not use the camera/)).toBeVisible();
    await expect(remote.getByLabel("Access key", { exact: true })).toBeEditable();
    const cameraFrame = async (locator) => {
      const svg = await locator.evaluate((node) => new XMLSerializer().serializeToString(node));
      await remote.evaluate(async (source) => {
        const image = new Image();
        const url = URL.createObjectURL(new Blob([source], { type: "image/svg+xml" }));
        image.src = url;
        await image.decode();
        URL.revokeObjectURL(url);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 480;
        canvas.getContext("2d").drawImage(image, 0, 0, 480, 480);
        Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
          configurable: true,
          value: async (constraints) => {
            if (constraints.audio !== false) throw Error("Unexpected audio request");
            const stream = canvas.captureStream(8);
            window.cameraStream = stream;
            const draw = () => {
              if (!stream.active) return;
              canvas.getContext("2d").drawImage(image, 0, 0, 480, 480);
              requestAnimationFrame(draw);
            };
            draw();
            return window.cameraStream;
          },
        });
      }, svg);
    };
    const stopped = () =>
      expect
        .poll(() =>
          remote.evaluate(() =>
            window.cameraStream.getTracks().every((t) => t.readyState === "ended"),
          ),
        )
        .toBe(true);
    await cameraFrame(local.locator(".access-pair figure svg"));
    await scan.click();
    await expect(remote.getByText(/That QR code has no access key/)).toBeVisible();
    await remote.getByRole("button", { name: "Cancel scan" }).click();
    await stopped();
    await local.getByRole("button", { name: "Show key QR" }).click();
    const qr = local.locator(".access-key-qr");
    await expect(qr).toBeVisible();
    await cameraFrame(qr);
    await scan.click();
    await expect(remote.getByLabel("Access key", { exact: true })).toHaveValue(proof);
    await stopped();
    await expect(remote.getByText(/Check the key/)).toHaveCount(0);
    await remote.getByRole("button", { name: "Connect to Code60" }).click();
    await expect(qr).toHaveCount(0);
    await remote.setViewportSize({ width: 1280, height: 720 });
  };
  pairedView = true;
  // The login can expire while the owner copies a key. Refuse all new
  // upgrades and POSTs, but leave the verified tab's original socket open.
  expireLogin = true;
  await remote.getByLabel("Access key", { exact: true }).fill(original);
  await remote.getByRole("button", { name: "Connect to Code60" }).click();
  await expect(remote.getByText(/Check the key/)).toBeVisible();
  await pair();
  await expect(local.getByRole("button", { name: "Generate access key" })).toBeVisible();
  await remote.getByRole("button", { name: "Take control", exact: true }).click();
  const connected = () =>
    expect
      .poll(() =>
        remote.evaluate(async () =>
          Boolean(window.code60 && (await window.code60.webServerStatus()).canManage === false),
        ),
      )
      .toBe(true);
  await expect(remote.locator(".agent-setup-dialog")).toBeVisible();
  await connected();
  await onboard(remote);
  await openChat(remote);
  const chat = remote.locator(".orchestration-chat-page:visible");
  const composer = chat.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Ask one thing");
  await composer.press("Enter");
  const single = remote.getByRole("form", { name: "Which date format?" });
  await expect(single).toBeVisible();
  await expect(chat).toContainText("One decision left.");
  // Lose the response after the agent receives the answer. No action may
  // be submitted a second time during re-verification or resynchronization.
  const before = (await readdir(prompts)).length;
  streamPeer.pause();
  await single.getByRole("button", { name: "You decide", exact: true }).click();
  await expect.poll(async () => (await readdir(prompts)).length).toBe(before + 1);
  expect([...lateModules]).toEqual([]);
  pairedView = false;
  expireLogin = true;
  streamSocket.destroy();
  await expect(remote.getByText(/check the chat before sending/)).toBeVisible();
  await login();
  await connected();
  await openChat(remote);
  await expect(chat).toContainText("I decided it myself.");
  expect(await readdir(prompts)).toHaveLength(before + 1);
  const verifiedSocket = streamSocket;
  expireLogin = true;
  pairedView = true;
  await composer.fill("Ask how to export");
  await composer.press("Enter");
  await expect(chat).toContainText("I need three decisions.");
  const card = remote.getByRole("form", { name: "Export format" });
  const next = card.getByRole("button", { name: "Next", exact: true });
  await card.getByText("Order number", { exact: true }).click();
  await next.click();
  await card.getByText("In the background (recommended)").click();
  await next.click();
  // Multibyte agent activity exceeds the live event limit but fits a scoped read.
  await card
    .getByRole("textbox", { name: "What should the file be called?" })
    .fill("large-export.csv");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  await expect(chat).toContainText("Building the export with your answers.");
  expect(largeReplies).toBeGreaterThan(0);
  const priorReplies = largeReplies;
  await composer.fill(JSON.stringify([{ message: "Still connected." }]));
  await composer.press("Enter");
  await expect(chat.getByText("Still connected.", { exact: true })).toBeVisible();
  expect(largeReplies).toBeGreaterThan(priorReplies);
  await connected();
  expect(streamSocket).toBe(verifiedSocket);
  expect([...lateModules]).toEqual([]);
  await local.getByRole("button", { name: "Take control", exact: true }).click();
  await openSettingsPage(local, "Remote Access (Beta)");
  await local.getByRole("button", { name: "Stop internet access" }).click();
  await expect(local.getByRole("button", { name: "Start secure link" })).toBeVisible();
  expect(target).toBeUndefined();

  // Opting out applies only to the link being created. Even the first
  // verified browser must ask Desktop or supply a key for that link.
  pairedView = false;
  expireLogin = false;
  await expect(byEmail).toBeChecked();
  await byEmail.press("Space");
  await expect(byEmail).not.toBeChecked();
  await local.getByLabel("Your email address").fill("owner@example.org");
  await local.getByRole("button", { name: "Start secure link" }).click();
  await expect(local.getByRole("link", { name: origin })).toBeVisible();
  const restricted = await browser.newPage({ ignoreHTTPSErrors: true });
  await restricted.goto(origin);
  await expect(
    restricted.getByRole("button", { name: "Request access", exact: true }),
  ).toBeVisible();
  await expect(restricted.getByRole("button", { name: "Take control", exact: true })).toHaveCount(
    0,
  );
  await restricted.close();
  await local.getByRole("button", { name: "Stop internet access" }).click();
  await expect(byEmail).toBeChecked();
  expect(target).toBeUndefined();
  console.log(
    "Desktop link paired, delivered large card replies, reconnected without replay and stopped.",
  );
} finally {
  await browser?.close();
  edge?.close();
  await gateway?.stop();
  await rm(root, { recursive: true, force: true });
}
