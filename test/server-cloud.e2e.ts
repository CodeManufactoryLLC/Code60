import { execFile, spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { Agent, request } from "node:https";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { chromium, expect, type Page, test } from "@playwright/test";
import { onboard, openCampaigns, openProject } from "./fixtures/browser-actions.js";
import { PROCESS_CONDITION_WAIT_MS, SERVER_BUILD_BUDGET_MS } from "./support/budgets.js";

const execute = promisify(execFile);
const operator = resolve("docker/server/cloud/operator.mjs");
const host = "local.playwright";
async function freePort() {
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const address = s.address();
  s.close();
  await once(s, "close");
  if (!address || typeof address === "string") throw Error("Missing local listener");
  return address.port;
}
function runner(env: NodeJS.ProcessEnv) {
  return async (bin: string, args: string[], input = "") => {
    const job = execute(bin, args, {
      env,
      timeout: SERVER_BUILD_BUDGET_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    job.child.stdin?.on("error", () => {}).end(input);
    return (await job).stdout.trim();
  };
}
type Run = ReturnType<typeof runner>;
async function identity(run: Run, root: string, id: string, context: string, image: string) {
  const dir = join(root, id);
  await mkdir(dir, { mode: 0o700 });
  const file = (base: string) => join(dir, base);
  const openssl = (...args: string[]) => run("openssl", args);
  const pem = (who: string) => [
    "-nodes",
    "-newkey",
    "rsa:2048",
    "-subj",
    `/CN=${who}`,
    "-keyout",
    file(`${who}.key`),
  ];
  const cert = file(`${host}.crt`),
    key = file(`${host}.key`);
  await openssl(
    "req",
    "-x509",
    "-days",
    "1",
    ...pem(host),
    "-addext",
    `subjectAltName=DNS:${host}`,
    "-out",
    cert,
  );
  await openssl(
    "req",
    "-x509",
    "-days",
    "1",
    ...pem("ca"),
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-out",
    file("ca.crt"),
  );
  for (const [subject, certificate] of [
    ["owner", "client.crt"],
    ["other", "other.crt"],
  ] as const) {
    await openssl("req", "-new", ...pem(subject), "-out", file("request"));
    await openssl(
      "x509",
      "-req",
      "-in",
      file("request"),
      "-CA",
      file("ca.crt"),
      "-CAkey",
      file("ca.key"),
      "-CAcreateserial",
      "-days",
      "1",
      "-out",
      file(certificate),
    );
  }
  const port = await freePort();
  const origin = `https://${host}:${port}`;
  const spec = {
    version: 1,
    id,
    request: `create-${id}`,
    context,
    image,
    diskGiB: process.env.CODE60_TEST_CLOUD_CONTEXTS ? 32 : 1024,
    origin,
    certificate: cert,
    key,
    clientCA: file("ca.crt"),
    ownerCertificate: file("client.crt"),
  };
  const path = file("plan.json");
  await writeFile(path, JSON.stringify(spec));
  const docker = (...args: string[]) => run("docker", ["--context", context, ...args]);
  const name = `c60-${id}`;
  const server = `${name}-server`;
  const inside = (...args: string[]) => docker("exec", server, ...args);
  const client = {
    cert: await readFile(file("client.crt")),
    key: await readFile(file("owner.key")),
  };
  return {
    dir,
    origin,
    port,
    spec,
    id,
    path,
    server,
    name,
    context,
    docker,
    inside,
    client,
    ca: await readFile(cert),
  };
}
type Target = Awaited<ReturnType<typeof identity>>;
function api(target: Target, port: number, route: string, client: Target, body?: object) {
  return new Promise<{ status: number; json: string }>((done, reject) => {
    const data = body ? JSON.stringify(body) : "";
    const r = request(
      {
        hostname: "127.0.0.1",
        servername: host,
        port,
        path: route,
        signal: AbortSignal.timeout(PROCESS_CONDITION_WAIT_MS),
        agent: new Agent({
          keepAlive: false,
          maxCachedSessions: 0,
          ca: target.ca,
          ...client.client,
        }),
        method: body ? "POST" : "GET",
        headers: {
          Host: new URL(target.origin).host,
          ...(body
            ? {
                ...(port === target.port ? { Origin: target.origin } : {}),
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(data),
              }
            : {}),
        },
      },
      (res) => {
        let json = "";
        res
          .setEncoding("utf8")
          .on("data", (chunk) => (json += chunk))
          .on("end", () => done({ status: res.statusCode ?? 0, json }));
      },
    );
    r.on("error", reject);
    r.end(data);
  });
}
async function broker(root: string, target: Target, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [operator, "serve", root, target.path, "0"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([once(lines, "line"), exited]);
  if (!line || typeof line !== "string") throw Error("Enrollment broker not available");
  const { port, instance, origin } = JSON.parse(line);
  const fields = { version: 1, instance, origin };
  return {
    port,
    fields,
    stop: async () => {
      child.kill();
      await exited;
    },
    proof: async (requestId: string) => {
      const reply = await api(target, port, "/enroll", target, { ...fields, request: requestId });
      expect(reply.status).toBe(200);
      const { code, expiresInSeconds } = JSON.parse(reply.json);
      expect(expiresInSeconds).toBe(60);
      if (typeof code !== "string" || code.length !== 16) throw Error("Missing proof");
      return code;
    },
  };
}
async function seed(run: Run, own: Target, other: Target, port: number) {
  const address = await other.docker(
    "inspect",
    "--format",
    "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
    other.server,
  );
  const check = `
 import assert from "node:assert/strict";
 import {existsSync,readFileSync,writeFileSync} from "node:fs";
 import {connect} from "node:net";
 assert.equal(process.getuid(),1000);
 assert.equal(readFileSync("/home/node/owner","utf8"),"${own.id}");
 for(const path of ["/var/run/docker.sock","/run/secrets/key","/transfer","/root/.aws","/home/node/.aws","/etc/code60/settings","/home/node/${other.id}"])
   assert.equal(existsSync(path),false);
 for(const name of ["AWS_SECRET_ACCESS_KEY","AWS_ACCESS_KEY_ID","CODE60_OPERATOR_PRIVATE_KEY","DOCKER_HOST"])
   assert.equal(process.env[name],undefined);
 assert.ok(!readFileSync("/proc/net/route","utf8").split("\\n").some(line=>line.split(/\\s+/)[1]==="00000000"));
 for(const [host,port] of [["${address}",6060],["169.254.169.254",80],["host.docker.internal",2375],["host.docker.internal",${port}],["127.0.0.1",${port}]]){
   await new Promise((resolve,reject)=>{
    const signal=AbortSignal.timeout(${PROCESS_CONDITION_WAIT_MS});
    const socket=connect({host,port,signal},()=>{socket.destroy();reject(Error("Unexpected route"))});
    socket.on("error",error=>signal.aborted ? reject(error) : resolve());
   });
 }
 writeFileSync("/tmp/isolated","${own.id}");
 `;
  const provider = {
    agents: {
      claude: {
        command: [
          "/usr/local/bin/node",
          "--import",
          "/home/node/isolation.mjs",
          "/home/node/fake-agent.mjs",
          "--session-info",
          "--campaign",
          "--restore",
          "--workflow-gates",
          "/tmp",
        ],
      },
    },
  };
  const files = {
    "fake-agent.mjs": await readFile("test/fixtures/fake-agent.mjs", "utf8"),
    "fake-agent-app.mjs": await readFile("test/fixtures/fake-agent-app.mjs", "utf8"),
    "isolation.mjs": check,
    ".config/code60/config.json": JSON.stringify(provider),
    owner: own.id,
    [own.id]: own.id,
  };
  await run(
    "docker",
    [
      "--context",
      own.context,
      "exec",
      "-i",
      own.server,
      "node",
      "-e",
      `
   const fs=require("node:fs");process.chdir("/home/node");
   fs.mkdirSync(".config/code60",{recursive:true});
   fs.symlinkSync("/opt/code60/node_modules","node_modules");
   for(const [p,v] of Object.entries(JSON.parse(fs.readFileSync(0,"utf8"))))fs.writeFileSync(p,v)
 `,
    ],
    JSON.stringify(files),
  );
  await own.inside(
    "sh",
    "-ec",
    `
   git config --global user.name Test
   git config --global user.email test@example.invalid
   git init -b main shop
   git -C shop commit --allow-empty -m Initial
   git init --bare -b main "$HOME/shop.git"
   git -C shop remote add origin "$HOME/shop.git"
   git -C shop push -u origin main
   node /home/node/isolation.mjs
 `,
  );
  await own.docker("restart", own.server);
  await expect
    .poll(
      async () =>
        (await api(own, own.port, "/api/connection", own).catch(() => ({ status: 0 }))).status,
    )
    .toBe(200);
  await expect
    .poll(() => own.docker("inspect", "--format", "{{.State.Health.Status}}", own.server))
    .toBe("healthy");
  await own.inside("sh", "-ec", "rm -f /tmp/isolated");
}
async function campaign(page: Page, code: string, own: Target) {
  await page.goto(own.origin);
  await page.getByLabel("Pairing code", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Connect to Code60" }).click();
  await onboard(page);
  await openProject(page, "/workspaces", "shop");
  await openCampaigns(page);
  await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create Campaign" });
  await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
  await dialog.getByLabel("Agents may go without asking").selectOption("pull_request");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("Every order is one row.", { exact: false }).first()).toBeVisible();
  expect(await own.inside("cat", "/tmp/isolated")).toBe(own.id);
}

test("two private owners keep working through operator loss and one moves to independent Compose", async () => {
  const root = await mkdtemp(join(tmpdir(), "c60-stage5-"));
  const cloud = join(root, "operator"),
    local = join(root, "self");
  await mkdir(local, { mode: 0o700 });
  const env = {
    ...process.env,
    DOCKER_CONFIG: process.env.DOCKER_CONFIG ?? join(homedir(), ".docker"),
    HOME: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
  };
  const run = runner(env);
  const docker = (...args: string[]) => run("docker", args);
  const control = ([action, ...args]: string[], input = "") => {
    if (!action) throw Error("Missing operator command");
    return run(process.execPath, [operator, action, cloud, ...args], input);
  };
  const prefix = `test-${randomUUID().slice(0, 12)}`;
  const tag = `code60-server:${prefix}`;
  const build = !process.env.CODE60_TEST_SERVER_IMAGE;
  const targets: Target[] = [];
  const brokers: Awaited<ReturnType<typeof broker>>[] = [];
  const destination = `${prefix}-self`;
  const selfVolumes = ["home", "projects", "control"].map((v) => `${destination}-${v}`);
  const browser = await chromium.launch();
  let cleanupSelf: (() => Promise<string>) | undefined;
  try {
    if (build)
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
    const image = await docker(
      "image",
      "inspect",
      process.env.CODE60_TEST_SERVER_IMAGE || tag,
      "--format",
      "{{.Id}}",
    );
    const context = await docker("context", "show");
    const dedicated = process.env.CODE60_TEST_CLOUD_CONTEXTS?.split(",");
    if (dedicated) {
      expect(dedicated).toHaveLength(2);
      const ids = await Promise.all(
        [...dedicated, context].map((name) =>
          docker("--context", name, "info", "--format", "{{.ID}}"),
        ),
      );
      expect(new Set(ids).size).toBe(3);
      for (const name of dedicated) {
        expect(await docker("--context", name, "volume", "ls", "-q")).toBe("");
        expect(await docker("--context", name, "ps", "-aq")).toBe("");
      }
    }
    const a = await identity(run, root, `${prefix}-a`, dedicated?.[0] ?? context, image);
    const b = await identity(run, root, `${prefix}-b`, dedicated?.[1] ?? context, image);
    targets.push(a, b);
    const flags = dedicated ? [] : ["--rehearsal"];
    const provision = (target: Target) => control(["provision", target.path, ...flags]);
    // Deliberately discard the first outcome. Two racing retries must find the same writer.
    await provision(a);
    const cid = await a.docker("inspect", "--format", "{{.Id}}", a.server);
    const [one, two] = await Promise.all([provision(a), provision(a)]);
    expect(one).toBe(two);
    expect(await a.docker("inspect", "--format", "{{.Id}}", a.server)).toBe(cid);
    const changed = join(root, "changed.json");
    await writeFile(changed, JSON.stringify({ ...b.spec, context: a.context }));
    await expect(control(["provision", changed])).rejects.toThrow("dedicated VM");
    await writeFile(changed, JSON.stringify({ ...a.spec, origin: b.origin }));
    await expect(control(["provision", changed, ...flags])).rejects.toThrow("conflict");
    await writeFile(
      changed,
      JSON.stringify({
        ...b.spec,
        clientCA: a.spec.clientCA,
        ownerCertificate: a.spec.ownerCertificate,
      }),
    );
    await expect(control(["provision", changed, ...flags])).rejects.toThrow("unique identities");
    const second = JSON.parse(await provision(b));
    expect(second.instance).not.toBe(JSON.parse(one).instance);
    expect(second.image).toBe(image);
    for (const target of targets) {
      const listener = await broker(cloud, target, env);
      brokers.push(listener);
    }
    const [firstBroker, secondBroker] = brokers;
    if (!firstBroker || !secondBroker) throw Error("Missing enrollment listener");
    await Promise.all([seed(run, a, b, firstBroker.port), seed(run, b, a, secondBroker.port)]);
    await expect(api(a, a.port, "/api/connection", b)).rejects.toThrow();
    await expect(
      api(a, firstBroker.port, "/enroll", b, { ...firstBroker.fields, request: "unauthorized" }),
    ).rejects.toThrow();
    expect(
      (await api(a, firstBroker.port, "/enroll", a, { ...secondBroker.fields, request: "other" }))
        .status,
    ).toBe(403);
    expect(
      (
        await api(a, firstBroker.port, "/enroll", a, {
          ...firstBroker.fields,
          origin: b.origin,
          request: "wrong",
        })
      ).status,
    ).toBe(403);
    // A valid chain on this installation still needs the enrolled owner's leaf.
    const alternate = {
      ...a,
      client: {
        cert: await readFile(join(a.dir, "other.crt")),
        key: await readFile(join(a.dir, "other.key")),
      },
    };
    expect(
      (
        await api(a, firstBroker.port, "/enroll", alternate, {
          ...firstBroker.fields,
          request: "unregistered",
        })
      ).status,
    ).toBe(403);
    const codes = await Promise.all(brokers.map((service) => service.proof("enroll-once")));
    expect(
      (
        await api(a, firstBroker.port, "/enroll", a, {
          ...firstBroker.fields,
          request: "enroll-once",
        })
      ).status,
    ).toBe(403);
    const attempt = (t: Target) =>
      api(t, t.port, "/api/pair", t, { version: second.release, code: codes[0] });
    expect((await attempt(b)).status).toBe(400);
    const pages = await Promise.all(
      targets.map(async (target, i) => {
        const page = await browser.newPage({
          ignoreHTTPSErrors: true,
          clientCertificates: [{ origin: target.origin, ...target.client }],
          viewport: { width: 1600, height: 1000 },
        });
        const code = codes[i];
        if (!code) throw Error("Missing proof");
        await campaign(page, code, target);
        return page;
      }),
    );
    expect((await attempt(a)).status).toBe(400);
    await Promise.all(brokers.map((s) => s.stop()));
    await expect(
      api(a, firstBroker.port, "/enroll", a, { ...firstBroker.fields, request: "offline" }),
    ).rejects.toThrow();
    // No Cloud process, network endpoint, or catalog. Approve and finish on both local state machines.
    await rename(cloud, `${cloud}-offline`);
    await Promise.all(
      pages.map(async (page, i) => {
        const own = targets[i];
        if (!own) throw Error("Missing owner");
        const q = page
          .getByRole("region", { name: "Campaign Home", exact: true })
          .getByRole("region", { name: "Question from the Work Owner" });
        await expect(q).toContainText("Every order is one row.");
        await q.getByRole("button", { name: "Approve", exact: true }).click();
        await expect(q).toHaveCount(0);
        await own.inside("touch", "/tmp/allow-export");
        await expect
          .poll(() =>
            own.inside(
              "sh",
              "-ec",
              'for tree in shop.worktrees/*; do if [ -f "$tree/export.txt" ]; then cat "$tree/export.txt"; fi; done',
            ),
          )
          .toContain("id,total");
      }),
    );
    await rename(`${cloud}-offline`, cloud);
    const [moving, staying] = pages;
    if (!moving || !staying) throw Error("Missing paired browser");
    await moving.close();
    const recovery = randomBytes(32).toString("hex");
    const bundle = join(local, "move.c60");
    const exportArgs = ["export", a.id, "move", bundle];
    const report = JSON.parse(await control(exportArgs, recovery));
    expect(report.inventory.campaigns).toBe(1);
    expect(JSON.parse(await control(exportArgs, recovery)).sha256).toBe(report.sha256);
    await expect(provision(a)).rejects.toThrow("held");
    expect(JSON.parse(await control(["status", b.id])).ready).toBe(true);
    const self = await identity(run, local, destination, context, image);
    const key = generateKeyPairSync("ed25519");
    const localRun = runner({
      ...env,
      HOME: local,
      CODE60_SERVER_IMAGE: image,
      CODE60_SERVER_NAME: "Self hosted",
      CODE60_OPERATOR_PUBLIC_KEY: key.publicKey
        .export({ format: "der", type: "spki" })
        .toString("base64"),
      CODE60_ORIGIN: self.origin,
      CODE60_HOST_PORT: String(self.port),
      CODE60_TLS_CERT: self.spec.certificate,
      CODE60_TLS_KEY: self.spec.key,
      CODE60_CLIENT_CA: self.spec.clientCA,
      CODE60_SERVER_IP: "127.0.0.1",
      OPENROUTER_API_KEY: "",
    });
    const compose = (args: string[], input = "") =>
      localRun(
        "docker",
        [
          "compose",
          "--env-file",
          "/dev/null",
          "-p",
          destination,
          "-f",
          "docker/server/compose.yaml",
          "-f",
          "docker/server/remote.yaml",
          "-f",
          join(local, "offline.json"),
          "--profile",
          "server",
          ...args,
        ],
        input,
      );
    const offline = (...args: string[]) =>
      compose(
        ["run", "--rm", "--no-deps", "-T", "-v", `${local}/transfer:/transfer`, "storage", ...args],
        recovery,
      );
    const access = (action: string) =>
      compose(
        ["exec", "-T", "code60", "code60-gateway", action],
        key.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      );
    await mkdir(join(local, "transfer"));
    await rename(bundle, join(local, "transfer", "move.c60"));
    await writeFile(
      join(local, "offline.json"),
      JSON.stringify({ networks: { outbound: { internal: true } } }),
    );
    cleanupSelf = () => compose(["down"]);
    for (const v of selfVolumes) await docker("volume", "create", v);
    expect(JSON.parse(await offline("verify", "move")).bundle.source).toBe(report.instance);
    const restored = JSON.parse(await offline("restore", "move"));
    expect(restored.mode).toBe("restored");
    expect(restored.instance).not.toBe(report.instance);
    await expect(offline("resume", "premature")).rejects.toThrow();
    await compose(["up", "-d", "--wait", "--pull", "never"]);
    expect(JSON.parse(await access("inspect")).maintenance).toContain("1 campaigns");
    await compose(["stop"]);
    await rename(join(local, "transfer", "move.c60"), bundle);
    const retire = ["retire", a.id, "move", "--confirm-retirement"];
    expect(JSON.parse(await control(retire)).phase).toBe("retired");
    expect(JSON.parse(await control(retire)).phase).toBe("retired");
    await expect(control(["cancel", a.id, "move"])).rejects.toThrow("Retired");
    await expect(provision(a)).rejects.toThrow("retired");
    await rename(cloud, `${cloud}-offline`);
    expect(JSON.parse(await offline("resume", "takeover", "--source-retired")).mode).toBe("active");
    await compose(["up", "-d", "--wait", "--pull", "never"]);
    expect(JSON.parse(await access("ready")).instance).toBe(restored.instance);
    expect(JSON.parse(await access("devices")).devices).toEqual([]);
    const page = await browser.newPage({
      ignoreHTTPSErrors: true,
      clientCertificates: [{ origin: self.origin, ...self.client }],
      viewport: { width: 1600, height: 1000 },
    });
    await page.goto(self.origin);
    await page
      .getByLabel("Pairing code", { exact: true })
      .fill(JSON.parse(await access("pair")).code);
    await page.getByRole("button", { name: "Connect to Code60" }).click();
    const tree = await openCampaigns(page);
    await tree
      .getByRole("article", { name: "Orders export", exact: true })
      .getByRole("button", { name: "Main Chat", exact: true })
      .click();
    await expect(page.getByText("Work has started on the export.")).toBeVisible();
    expect(
      await compose([
        "exec",
        "-T",
        "code60",
        "sh",
        "-ec",
        'test ! -e "$HOME/owner"; cat shop.worktrees/*/export.txt',
      ]),
    ).toBe("id,total");
    expect(await a.docker("inspect", "--format", "{{.State.Status}}", a.server)).toBe("exited");
    await expect(staying.getByText("Work has started on the export.").first()).toBeVisible();
    // Bring the operator back for the other owner. Abandoning a move must
    // recover exactly the original writer, including after a lost response.
    await rename(`${cloud}-offline`, cloud);
    const abandon = ["export", b.id, "abandon", join(local, "abandon.c60")];
    expect(JSON.parse(await control(abandon, recovery)).phase).toBe("exported");
    const cancel = ["cancel", b.id, "abandon"];
    expect(JSON.parse(await control(cancel)).phase).toBe("active");
    expect(JSON.parse(await control(cancel)).phase).toBe("active");
    expect(JSON.parse(await control(["status", b.id])).instance).toBe(second.instance);
    await expect(control(abandon, recovery)).rejects.toThrow();
    await control(["revoke", b.id]);
  } finally {
    await browser.close();
    await Promise.allSettled(brokers.map((b) => b.stop()));
    await cleanupSelf?.();
    for (const v of selfVolumes) await docker("volume", "rm", "-f", v);
    for (const { docker: cli, name } of targets) {
      const reservation = await cli(
        "volume",
        "ls",
        "--filter",
        "name=code60-dedicated-owner",
        "-q",
      );
      const owned = await cli("volume", "ls", "--filter", `name=${name}-home`, "-q");
      if (reservation === "code60-dedicated-owner" && owned === `${name}-home`) {
        const label = (v: string) =>
          cli("volume", "inspect", v, "--format", '{{index .Labels "dev.code60.installation"}}');
        const owner = await label(owned);
        if (/^[a-f0-9]{64}$/.test(owner) && owner === (await label(reservation)))
          await cli("volume", "rm", reservation);
      }
      await cli("rm", "-f", `${name}-edge`, `${name}-server`);
      for (const net of ["front", "private"])
        await cli("network", "rm", "--force", `${name}-${net}`);
      for (const volume of ["tls", "transfer", "home", "projects", "control"])
        await cli("volume", "rm", "-f", `${name}-${volume}`);
    }
    if (build) await docker("image", "rm", tag);
    await rm(root, { recursive: true, force: true });
  }
});
