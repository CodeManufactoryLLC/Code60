import { execFile } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Agent, request } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium, expect, type Locator, test } from "@playwright/test";
import { onboard, openCampaigns, openProject } from "./fixtures/browser-actions.js";
import {
  CAMPAIGN_JOURNEY_BUDGET_MS,
  PROCESS_CONDITION_WAIT_MS,
  SERVER_BUILD_BUDGET_MS,
} from "./support/budgets.js";

const execute = promisify(execFile);

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  await new Promise<void>((done) => server.close(() => done()));
  if (!address || typeof address === "string") throw new Error("No TCP port");
  return String(address.port);
}

test("private Server: pair over TLS, take over a campaign and reopen it after recreation", async () => {
  const remote = test.info().project.name === "caddy";
  let operator = generateKeyPairSync("ed25519");
  const source = `code60-test-${randomUUID()}`;
  let project = source;
  const destination = `${source}-copy`;
  const recovery = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
  const directory = await mkdtemp(join(tmpdir(), "code60-server-"));
  const port = await freePort();
  const hostname = remote ? "local.playwright" : "server.test";
  const origin = `https://${hostname}:${port}`;
  const key = join(directory, "key.pem");
  const cert = join(directory, "cert.pem");
  const composeOverride = join(directory, "offline.yaml");
  const tag = `${project}:preview`;
  const env = {
    ...process.env,
    CODE60_SERVER_IMAGE: "",
    CODE60_SERVER_NAME: "Test workshop",
    CODE60_OPERATOR_PUBLIC_KEY: operator.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    CODE60_CLIENT_CA: join(directory, "client.pem"),
    CODE60_SERVER_IP: "127.0.0.1",
    CODE60_HOST_PORT: port,
    CODE60_ORIGIN: origin,
    CODE60_TLS_KEY: key,
    CODE60_TLS_CERT: cert,
    OPENROUTER_API_KEY: "",
  };
  const docker = async (...args: string[]) => {
    const process = execute("docker", args, {
      env,
      timeout: args.includes("build") ? SERVER_BUILD_BUDGET_MS : CAMPAIGN_JOURNEY_BUDGET_MS,
    });
    if (args.includes("storage")) process.child.stdin?.end(recovery);
    if (args.includes("code60-gateway"))
      process.child.stdin?.end(operator.privateKey.export({ type: "pkcs8", format: "pem" }));
    try {
      return (await process).stdout.trim();
    } catch (error) {
      if (args.includes("storage"))
        throw new Error(String((error as { stdout: string }).stdout) || String(error));
      throw error;
    }
  };
  const compose = (...args: string[]) =>
    docker(
      "compose",
      "--env-file",
      "/dev/null",
      "-p",
      project,
      "-f",
      "docker/server/compose.yaml",
      ...(remote ? ["-f", "docker/server/remote.yaml"] : []),
      "-f",
      composeOverride,
      "--profile",
      "server",
      ...args,
    );
  const drain = async (id: string, seconds: number) => {
    const keyFile = join(directory, "operator.pem");
    await writeFile(keyFile, operator.privateKey.export({ type: "pkcs8", format: "pem" }));
    const result = await execute(
      "sh",
      [
        "-ec",
        `
      server_compose() {
        docker compose --env-file /dev/null -p "$PROJECT" -f docker/server/compose.yaml -f "$OVERRIDE" --profile server "$@"
      }
      server_access() {
        server_compose exec -T code60 /usr/local/bin/code60-gateway "$@" < "$OPERATOR"
      }
      . docker/server/operations.sh
      server_drain "$1" "$2"
    `,
        "server-drain",
        id,
        String(seconds),
      ],
      {
        env: { ...env, PROJECT: project, OVERRIDE: composeOverride, OPERATOR: keyFile },
        timeout: CAMPAIGN_JOURNEY_BUDGET_MS,
      },
    );
    return JSON.parse(result.stdout);
  };
  const inside = (...args: string[]) => compose("exec", "-T", "code60", ...args);
  const access = async (...args: string[]) => JSON.parse(await inside("code60-gateway", ...args));
  const volumes = [`${project}-home`, `${project}-projects`, `${project}-control`];
  const storage = async (...args: string[]) =>
    JSON.parse(
      await compose(
        "run",
        "--rm",
        "-T",
        "--no-deps",
        "-v",
        `${directory}/transfer:/transfer`,
        "storage",
        ...args,
      ),
    );
  await writeFile(
    composeOverride,
    JSON.stringify({
      networks: { outbound: { internal: true } },
      services: {
        code60: {
          volumes: ["fake-agent.mjs", "fake-agent-app.mjs"].map(
            (file) => `${resolve("test/fixtures", file)}:/opt/code60/${file}:ro`,
          ),
        },
      },
    }),
  );
  try {
    await mkdir(join(directory, "transfer"));
    const config = join(directory, "cert.conf");
    await writeFile(
      config,
      `[req]
distinguished_name=dn
prompt=no
x509_extensions=ext
[dn]
CN=${hostname}
[ext]
subjectAltName=DNS:${hostname},DNS:localhost
`,
    );
    await execute("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-config",
      config,
      "-keyout",
      key,
      "-out",
      cert,
    ]);
    const ca = await readFile(cert);
    const clientKey = join(directory, "client-key.pem");
    await execute("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=Code60 test owner",
      "-keyout",
      clientKey,
      "-out",
      env.CODE60_CLIENT_CA,
    ]);
    const client = { cert: await readFile(env.CODE60_CLIENT_CA), key: await readFile(clientKey) };
    const fingerprint = createHash("sha256")
      .update(new X509Certificate(ca).publicKey.export({ type: "spki", format: "der" }))
      .digest("base64");
    const probe = (path: string, headers: Record<string, string> = {}, authorized = remote) =>
      new Promise<number | undefined>((done, fail) => {
        const req = request(
          {
            hostname: "127.0.0.1",
            servername: hostname,
            port,
            agent: new Agent({
              keepAlive: false,
              maxCachedSessions: 0,
              ca,
              ...(authorized ? client : {}),
            }),
            path,
            headers: { Host: new URL(origin).host, ...headers },
          },
          (res) => {
            res.resume();
            done(res.statusCode);
          },
        );
        req.on("error", fail);
        req.end();
      });
    await docker(
      "build",
      "--platform",
      "linux/amd64",
      "-t",
      tag,
      "-f",
      "docker/server/Dockerfile",
      ".",
    );
    env.CODE60_SERVER_IMAGE = await docker("image", "inspect", tag, "--format", "{{.Id}}");
    expect(env.CODE60_SERVER_IMAGE).toMatch(/^sha256:[a-f0-9]{64}$/);
    await compose("pull", "https");
    for (const volume of volumes) await docker("volume", "create", volume);
    expect((await storage("init", "create")).mode).toBe("active");
    expect((await storage("init", "create")).replayed).toBe(true);
    const provider = JSON.stringify({
      agents: {
        claude: {
          command: [
            "/usr/local/bin/node",
            "/opt/code60/fake-agent.mjs",
            "--session-info",
            "--campaign",
            "--restore",
            "--workflow-gates",
            "/tmp",
          ],
        },
      },
    });
    await compose(
      "run",
      "--rm",
      "--entrypoint",
      "/bin/sh",
      "code60",
      "-ec",
      `
      mkdir -p "$HOME/.config/code60"
      echo '${provider}' > "$HOME/.config/code60/config.json"
      git config --global user.name Test
      git config --global user.email test@example.test
      git init -b main shop
      git -C shop commit --allow-empty -m Initial
      git init --bare -b main "$HOME/shop.git"
      git -C shop remote add origin "$HOME/shop.git"
      git -C shop push -u origin main
    `,
    );
    const start = async (ready = true) => {
      await compose("up", "-d", "--wait", "--force-recreate", "--pull", "never").catch(
        async (error) => {
          console.error(await compose("logs", "--tail=8", "code60"));
          throw error;
        },
      );
      await expect.poll(() => probe("/api/connection").catch(() => 0)).toBe(200);
      expect(await compose("logs", "code60")).not.toContain("Pairing code (");
      expect(await probe("/management/status")).toBe(403);
      if (remote)
        await expect(
          probe(
            "/api/connection",
            { "X-Forwarded-User": "owner", "X-Forwarded-For": "127.0.0.1" },
            false,
          ),
        ).rejects.toThrow();
      expect((await access("inspect")).ready).toBe(ready);
      // Caddy rejects SNI/Host disagreement before forwarding to the origin guard.
      expect(await probe("/api/connection", { Host: "wrong.test" })).toBe(remote ? 421 : 403);
      expect(await probe("/api/connection", { Origin: "https://wrong.test" })).toBe(403);
    };
    await start();
    await expect(storage("validate")).rejects.toThrow();
    const browser = await chromium.launch({
      args: [
        `--host-resolver-rules=MAP ${hostname} 127.0.0.1`,
        `--ignore-certificate-errors-spki-list=${fingerprint}`,
        "--no-proxy-server",
      ],
    });
    try {
      const pair = async (remember = false) => {
        const context = await browser.newContext({
          viewport: { width: 1600, height: 1000 },
          ...(remote
            ? { clientCertificates: [{ origin, ...client }], ignoreHTTPSErrors: true }
            : {}),
        });
        const page = await context.newPage();
        page.setDefaultTimeout(PROCESS_CONDITION_WAIT_MS);
        await page.goto(origin);
        const field = page.getByLabel("Pairing code", { exact: true });
        await expect(field).toBeVisible();
        const { code } = await access("pair");
        if (remember) await page.getByText("Remember this browser on this device").click();
        if (!code) throw new Error("Missing private pairing code");
        await field.fill(code);
        await page.getByRole("button", { name: "Connect to Code60" }).click();
        return page;
      };
      const first = await pair();
      await onboard(first);
      await openProject(first, "/workspaces", "shop");
      await openCampaigns(first);
      await first.getByRole("button", { name: "Create Campaign", exact: true }).click();
      const dialog = first.getByRole("dialog", { name: "Create Campaign" });
      await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
      await dialog.getByLabel("Agents may go without asking").selectOption("pull_request");
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
      await expect(
        first.getByText("Every order is one row.", { exact: false }).first(),
      ).toBeVisible();
      const next = await pair(true);
      await next.getByRole("button", { name: "Take control", exact: true }).click();
      const mainChat = (tree: Locator) =>
        tree
          .getByRole("article", { name: "Orders export", exact: true })
          .getByRole("button", { name: "Main Chat", exact: true });
      await mainChat(await openCampaigns(next)).click();
      await expect(first.getByRole("button", { name: "Take control" })).toBeVisible();
      const question = next
        .getByRole("region", { name: "Campaign Home", exact: true })
        .getByRole("region", { name: "Question from the Work Owner" });
      await expect(question).toContainText("Every order is one row.");
      await question.getByRole("button", { name: "Approve", exact: true }).click();
      await expect(question).toHaveCount(0);
      const remembered = next.context();
      const devices = await access("devices");
      expect(devices.devices).toHaveLength(2);
      expect(devices.devices.find((entry: { remembered: boolean }) => entry.remembered)?.id).toBe(
        devices.controller,
      );
      await first.close();
      await next.close();
      // Only release the worker once there are no connected browsers.
      await inside("touch", "/tmp/allow-export");
      await expect
        .poll(() =>
          inside(
            "sh",
            "-ec",
            'git -C shop worktree list --porcelain | sed -n "s/^worktree //p" | while read -r root; do if test -f "$root/export.txt"; then cat "$root/export.txt"; fi; done',
          ),
        )
        .toContain("id,total");
      await start();
      const restored = await remembered.newPage();
      restored.setDefaultTimeout(PROCESS_CONDITION_WAIT_MS);
      await restored.goto(origin);
      const tree = await openCampaigns(restored);
      await mainChat(tree).click();
      await expect(restored.getByText("Work has started on the export.")).toBeVisible();
      await expect(tree.getByRole("button", { name: /^Write the export, 1 of 2/ })).toBeVisible();
      expect(await inside("git", "-C", "shop", "log", "-1", "--format=%s")).toBe("Initial");
      await inside("git", "-C", "shop", "fetch", "origin");
      // Ask for a new brief to verify the restored campaign can still run a provider turn.
      await restored.getByRole("button", { name: "Actions", exact: true }).click();
      await restored.getByRole("menuitem", { name: "Catch Me Up", exact: true }).click();
      const brief = restored.getByRole("region", { name: "Brief", exact: true });
      await expect(brief).toContainText("tell Dana the export is ready");
      const composer = restored.getByRole("textbox", { name: "Message", exact: true });
      await composer.fill("Check the export remotely");
      await composer.press("Enter");
      await expect(restored.getByText("Checking the export.", { exact: true })).toBeVisible();
      if (!remote) {
        await expect(drain("hold", 0)).rejects.toMatchObject({ code: 3 });
        const busy = await access("inspect");
        expect(busy.settled).toBe(false);
        await expect(access("settled")).rejects.toThrow();
        await expect(access("ready")).rejects.toThrow();
        expect(busy.remaining.turns).toBeGreaterThan(0);
        await expect(storage("backup", "live")).rejects.toThrow("owned");
        await storage("cancel", "release");
        expect((await access("inspect")).ready).toBe(true);
      }
      await compose("stop", "--timeout", "0", "https");
      await expect(restored.getByText("Disconnected from Test workshop")).toBeVisible();
      await inside("touch", "/tmp/finish-check");
      await compose("start", "https");
      await expect(
        restored.getByText("All orders checked.", { exact: false }).first(),
      ).toBeVisible();
      await expect(restored.getByText("Disconnected from Test workshop")).toHaveCount(0);
      if (!remote) {
        await composer.fill("Prepare the handover");
        await composer.press("Enter");
        await expect(restored.getByText("Waiting for a handover decision.")).toBeVisible();
      }
      await restored.getByRole("button", { name: "Workspace", exact: true }).click();
      await restored.getByRole("button", { name: /Server access · Test workshop/ }).click();
      await expect(restored.getByRole("dialog", { name: "Server access" })).toContainText(
        "Last connected",
      );
      await access("revoke", devices.controller);
      await expect(restored.getByLabel("Pairing code", { exact: true })).toBeVisible();
      await restored.reload();
      await expect(restored.getByLabel("Pairing code", { exact: true })).toBeVisible();
      const recovered = await pair();
      await openCampaigns(recovered);
      const guest = await pair(true);
      await expect(guest.getByRole("button", { name: "Take control", exact: true })).toBeVisible();
      await recovered.getByRole("button", { name: "Workspace", exact: true }).click();
      await recovered.getByRole("button", { name: /Server access · Test workshop/ }).click();
      await recovered.getByRole("button", { name: "Revoke device", exact: true }).click();
      await recovered.getByRole("button", { name: "Confirm revocation", exact: true }).click();
      await expect(
        recovered.getByRole("button", { name: "Revoke device", exact: true }),
      ).toHaveCount(0);
      await guest.reload();
      await expect(guest.getByLabel("Pairing code", { exact: true })).toBeVisible();
      await recovered.getByRole("button", { name: "Sign out", exact: true }).click();
      await expect(recovered.getByLabel("Pairing code", { exact: true })).toBeVisible();
      expect((await access("devices")).devices).toEqual([]);
      const finalTab = await pair(true);
      await openCampaigns(finalTab);
      await access("revoke", "--all");
      await expect(finalTab.getByLabel("Pairing code", { exact: true })).toBeVisible();
      if (!remote) {
        const original = await pair(true);
        await openCampaigns(original);
        await inside(
          "sh",
          "-ec",
          `
          git -C shop switch -c unpublished
          git -C shop commit --allow-empty -m Unpublished
          for tree in shop.worktrees/*; do echo unfinished > "$tree/draft.txt"; done
          mkdir -p "$HOME/.local/state/code60/github" "$HOME/.codex"
          echo 'excluded' > "$HOME/.local/state/code60/github/private"
          echo 'excluded' > "$HOME/.codex/auth.json"
        `,
        );
        expect((await drain("stop", 30)).bundle.inventory.questions).toBe(1);
        const stopped = await compose("ps", "-aq", "code60");
        expect(await docker("inspect", "--format", "{{.State.ExitCode}}", stopped)).toBe("0");
        await start(false);
        expect((await access("inspect")).maintenance).toBeTruthy();
        await compose("stop");
        await storage("resume", "aborted-move");
        await start();
        await storage("drain", "final-stop");
        await expect.poll(async () => (await access("inspect")).settled).toBe(true);
        await compose("stop");
        // Seed a due Relay turn through the real scheduler while the writer is offline.
        await compose(
          "run",
          "--rm",
          "-T",
          "--no-deps",
          "--entrypoint",
          "/usr/local/bin/node",
          "code60",
          "--input-type=module",
          "-e",
          `
          import {startSchedulerRuntime} from "/opt/code60/dist/automation/service.js";
          const service=await startSchedulerRuntime(process.env);
          try {
            await service.request({action:"scheduleCreate",owner:{kind:"relay"},setBy:"agent",
              draft:{name:"Check handover",brief:"Check the portable handover now",when:{type:"once",at:new Date(Date.now()+11000).toISOString()}}});
          } finally {await service.stop();}
        `,
        );
        expect((await storage("report")).bundle.inventory).toMatchObject({
          campaigns: 1,
          questions: 1,
          schedules: 1,
        });
        await storage("backup", "move");
        expect((await storage("backup", "move")).replayed).toBe(true);
        await storage("verify", "move");
        const damaged = await readFile(join(directory, "transfer", "move.c60"));
        damaged[4] = damaged.readUInt8(4) ^ 1;
        await writeFile(join(directory, "transfer", "damaged.c60"), damaged);
        await expect(storage("restore", "damaged")).rejects.toThrow("empty");
        const sourceKey = env.CODE60_OPERATOR_PUBLIC_KEY;
        operator = generateKeyPairSync("ed25519");
        const targetKey = operator.publicKey
          .export({ type: "spki", format: "der" })
          .toString("base64");
        project = destination;
        env.CODE60_OPERATOR_PUBLIC_KEY = targetKey;
        for (const suffix of ["home", "projects", "control"]) {
          const name = `${project}-${suffix}`;
          await docker("volume", "create", name);
          volumes.push(name);
        }
        await expect(storage("restore", "damaged")).rejects.toThrow();
        expect((await storage("restore", "move")).mode).toBe("restored");
        await expect(storage("resume", "unsafe")).rejects.toThrow("Retire");
        await start(false);
        await original.reload();
        await expect(original.getByLabel("Pairing code", { exact: true })).toBeVisible();
        const owner = await pair(true);
        await expect(owner.getByRole("status")).toContainText("1 pending decisions");
        await inside(
          "sh",
          "-ec",
          `
          test ! -e "$HOME/.local/state/code60/github/private"
          test ! -e "$HOME/.codex/auth.json"
          test ! -e /tmp/scheduled-handover
          test "$(git -C shop log -1 --format=%s)" = Unpublished
          for tree in shop.worktrees/*; do
            test "$(cat "$tree/draft.txt")" = unfinished
            git -C "$tree" status --porcelain | grep draft.txt
          done
        `,
        );
        await compose("stop");
        project = source;
        env.CODE60_OPERATOR_PUBLIC_KEY = sourceKey;
        await storage("retire", "handover", "--confirm-retirement");
        await expect(storage("resume", "duplicate")).rejects.toThrow("retired");
        project = destination;
        env.CODE60_OPERATOR_PUBLIC_KEY = targetKey;
        await storage("resume", "activate", "--source-retired");
        await start();
        await owner.reload();
        await mainChat(await openCampaigns(owner)).click();
        await expect(owner.getByText("Waiting for a handover decision.")).toBeVisible();
        await expect
          .poll(() =>
            inside("sh", "-c", "test -f /tmp/scheduled-handover && echo delivered || true"),
          )
          .toBe("delivered");
      }
    } finally {
      await browser.close();
    }
  } finally {
    try {
      if (env.CODE60_SERVER_IMAGE) {
        for (project of [source, destination])
          await compose("down", "--volumes", "--remove-orphans");
        for (const volume of volumes) await docker("volume", "rm", "-f", volume);
        await docker("image", "rm", tag);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});
