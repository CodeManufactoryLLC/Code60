import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { assets, monthly, page, quickCreate } from "../docker/server/aws/release.mjs";
import { bootstrap, proxy, region, release } from "../docker/server/aws/template.mjs";

const image = `mjholliday/code60-server@sha256:${"a".repeat(64)}`;
const { manifest, body } = assets(image, "code60-release-test");
const stack = JSON.parse(body);
const r = stack.Resources;
const settings = { type: "m6i.xlarge", gib: 200, hours: 24, count: 7 };
const cli = (name, args, input) =>
  execFileSync(name, args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 90000,
  }).trim();

test("only the blank network setting allows public HTTPS and never exposes the writer", () => {
  assert.equal(stack.Metadata.Code60.Format, 2);
  assert.match(manifest.url, /\/server-v2\.json$/);
  assert.doesNotMatch(manifest.button, /ClientCidr/);
  const cidr = stack.Parameters.ClientCidr;
  assert.equal(cidr.Default, "");
  const pattern = new RegExp(`^${cidr.AllowedPattern}$`);
  for (const value of ["", "1.1.1.1/32", "1.1.1.0/24"]) assert.match(value, pattern);
  for (const value of [" ", "Anywhere", "0.0.0.0/0", "1.1.1.1/23"])
    assert.doesNotMatch(value, pattern);
  const client = { Ref: "ClientCidr" };
  assert.deepEqual(stack.Conditions.Anywhere, { "Fn::Equals": [client, ""] });
  assert.deepEqual(r.Preflight.Properties.ClientCidr, {
    "Fn::If": ["Anywhere", "Anywhere", client],
  });
  assert.equal(r.EdgeGroup.DependsOn, "Preflight");
  const https = (CidrIp) => ({ FromPort: 443, ToPort: 443, IpProtocol: "tcp", CidrIp });
  assert.deepEqual(r.EdgeGroup.Properties.SecurityGroupIngress, {
    "Fn::If": [
      "Anywhere",
      [https("0.0.0.0/0")],
      [https(client), https({ "Fn::Join": ["/", [{ Ref: "OutboundAddress" }, "32"]] })],
    ],
  });
  assert.deepEqual(r.Edge.Properties.SecurityGroups, [{ Ref: "EdgeGroup" }]);
  assert.equal(r.Https.Properties.Protocol, "HTTPS");
  assert.equal(r.Https.Properties.Port, 443);
  assert.deepEqual(r.ProtectedRoute.Properties.Conditions, [
    { Field: "host-header", Values: [{ Ref: "Hostname" }] },
  ]);
  assert.equal(
    r.ProtectedRoute.Properties.Actions[0].AuthenticateCognitoConfig.OnUnauthenticatedRequest,
    "authenticate",
  );
  assert.deepEqual(r.Owners.Properties.EnabledMfas, ["SOFTWARE_TOKEN_MFA"]);
});

test("immutable regional launch, private storage and one authenticated path", () => {
  assert.throws(() => assets("mjholliday/code60:latest"));
  assert.throws(() => assets(image, "unexpected/account"));
  assert.throws(() => quickCreate(manifest.url, "eu-west-1", settings));
  assert.ok(Buffer.byteLength(body) < 51200);
  assert.deepEqual(stack.Metadata.Code60.Image, image);
  assert.equal(r.Host.Properties.NetworkInterfaces[0].AssociatePublicIpAddress, false);
  assert.equal(
    r.Host.Properties.NetworkInterfaces[0].PrivateIpAddress,
    r.EdgeGroup.Properties.SecurityGroupEgress[1].CidrIp.split("/")[0],
  );
  assert.deepEqual(r.HostGroup.Properties.SecurityGroupIngress, [
    {
      FromPort: 8443,
      ToPort: 8443,
      IpProtocol: "tcp",
      SourceSecurityGroupId: { Ref: "EdgeGroup" },
    },
  ]);
  assert.equal(r.Data.UpdateReplacePolicy, "Retain");
  assert.equal(r.Data.DeletionPolicy, "Retain");
  assert.equal(r.Data.Properties.Encrypted, true);
  assert.equal(r.Snapshots.Properties.PolicyDetails.TargetTags[0].Value.Ref, "AWS::StackId");
  assert.equal(r.Launch.Properties.LaunchTemplateData.MetadataOptions.HttpPutResponseHopLimit, 1);
  assert.match(r.Launch.Properties.LaunchTemplateData.ImageId, /^resolve:ssm:\/aws\/service\//);
  assert.equal(r.Https.Properties.DefaultActions[0].FixedResponseConfig.StatusCode, "403");
  assert.deepEqual(
    r.ProtectedRoute.Properties.Actions.map((a) => a.Type),
    ["authenticate-cognito", "forward"],
  );
  assert.equal(r.Owners.Properties.MfaConfiguration, "ON");
  assert.equal(r.Owners.Properties.AdminCreateUserConfig.AllowAdminCreateUserOnly, true);
  assert.deepEqual(r.Invitation.DependsOn, ["Install", "ServerReady"]);
  assert.equal(r.ServerReady.Type, "AWS::CloudFormation::WaitCondition");
  assert.deepEqual(r.ServerReady.CreationPolicy.ResourceSignal, { Count: 1, Timeout: "PT30M" });
  assert.deepEqual(r.ServerReady.DependsOn, r.Install.DependsOn);
  const grant = r.HostRole.Properties.Policies[0].PolicyDocument.Statement.find((entry) =>
    entry.Action.includes("cloudformation:SignalResource"),
  );
  assert.deepEqual(grant.Resource, { Ref: "AWS::StackId" });
  assert.equal(
    stack.Outputs.ConnectCommand.Value["Fn::Sub"],
    "aws ssm start-session --region ${AWS::Region} --target ${Host}",
  );
  assert.match(stack.Outputs.FirstLogin.Value, /remote shell run sudo .*code60-server pair/);
  assert.equal(r.Install.Properties.WaitForSuccessTimeoutSeconds, 1800);
  assert.equal(
    Object.values(r).some((res) => res.Type === "AWS::Route53::HostedZone"),
    false,
  );
  assert.doesNotMatch(
    JSON.stringify([stack.Parameters, stack.Outputs]),
    /Password|PrivateKey|PairingCode|OPENROUTER_API_KEY/,
  );
  const command = r.Install.Properties.Parameters.commands[0]["Fn::Join"][1];
  assert.ok(command.includes(image));
  assert.equal(Buffer.from(command[1], "base64").toString(), bootstrap());
  cli("bash", ["-n"], bootstrap());
  cli("bash", ["-n", "docker/server/aws/code60-server"]);
  assert.throws(() => monthly({ ...settings, count: 0 }));
  assert.equal(monthly({ ...settings, type: "m7i-flex.large" }).EC2, 730 * 0.09576);
  assert.equal(
    Object.values(monthly())
      .reduce((a, b) => a + b)
      .toFixed(2),
    "234.15",
  );
  for (const type of stack.Parameters.InstanceType.AllowedValues) {
    for (const hours of stack.Parameters.SnapshotInterval.AllowedValues) {
      const url = new URL(quickCreate(manifest.url, region, { ...settings, type, hours }));
      assert.equal(url.origin, "https://us-east-1.console.aws.amazon.com");
      const params = new URLSearchParams(url.hash.split("?")[1]);
      assert.equal(params.get("templateURL"), manifest.url);
      assert.equal(params.get("param_InstanceType"), type);
      assert.equal(params.get("param_SnapshotInterval"), String(hours));
    }
  }
});

test("only a successful installation can release the first invitation", () => {
  const script = bootstrap();
  const setup = script.slice(script.indexOf("login_dir="), script.indexOf("root=/srv/code60"));
  const success = script.slice(
    script.indexOf("    trap - EXIT"),
    script.indexOf('    echo "Code60 verified'),
  );
  assert.ok(script.indexOf("    trap - EXIT") > script.indexOf("step=authenticated-origin"));
  const run = (state, end) =>
    cli(
      "bash",
      ["-s", "--", state],
      `
    set -euo pipefail
    PATH=""
    region=us-east-1 stack=test volume=vol-test current=$1
    aws() {
      if [[ $2 == describe-stack-resource ]]; then echo "$current"; else echo "$*"; fi
    }
    ${setup}
    ${end}
  `,
    );
  const signal =
    "cloudformation signal-resource --region us-east-1 --stack-name test --logical-resource-id ServerReady --unique-id vol-test --status ";
  assert.equal(run("CREATE_IN_PROGRESS", success), signal + "SUCCESS");
  assert.throws(
    () => run("CREATE_IN_PROGRESS", "exit 1"),
    (e) => e.stdout.trim() === signal + "FAILURE",
  );
  assert.equal(run("CREATE_COMPLETE", success), "");
});

test("the installer only formats a positively identified empty fresh disk", () => {
  const probe = bootstrap().split('if ! mountpoint -q "$root"; then')[1].split('  entry="')[0];
  const run = (mode, result) =>
    cli(
      "bash",
      ["-s", "--", mode, result],
      `set -euo pipefail
       PATH=""
       restore=$1
       result=$2
       device=mock-disk
       wipefs() {
         [[ "$*" == "--no-act --output TYPE --noheadings mock-disk" ]] || return 2
         [[ "$result" != error ]] || return 3
         printf '%s' "$result"
       }
       mkfs.ext4() { echo formatted; }
       blkid() { echo ext4; }
       ${probe.replace("/etc/code60/settings", "mock-disk-missing-settings")}`,
    );
  assert.equal(run("fresh", ""), "formatted");
  for (const mode of ["fresh", "snapshot"]) {
    assert.equal(run(mode, "ext4"), "");
    for (const result of ["error", "xfs", "ext4\ngpt"]) {
      assert.throws(
        () => run(mode, result),
        (error) => error.stdout === "",
      );
    }
  }
  assert.throws(
    () => run("snapshot", ""),
    (error) => error.stdout === "",
  );
});

test("release page updates costs and the launch form together, with no launch in preview", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const tab = await browser.newPage();
  const errors = [];
  tab.on("pageerror", (error) => errors.push(error.message));
  await tab.setContent(page(manifest, "server.json"));
  assert.equal(await tab.locator("#total").innerText(), "$234.15");
  await tab.locator("[name=type]").selectOption("m6i.2xlarge");
  await tab.locator("[name=gib]").fill("400");
  const link = await tab.locator("#launch").getAttribute("href");
  assert.match(link, /param_DataGiB=400/);
  assert.match(link, /param_InstanceType=m6i.2xlarge/);
  assert.equal(await tab.locator("#total").innerText(), "$396.51");
  await tab.locator("[name=count]").fill("0");
  assert.equal(await tab.locator("#launch").getAttribute("href"), null);
  const preview = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await preview.setContent(page(assets(image).manifest, "server.json"));
  assert.equal(await preview.locator("#launch").getAttribute("href"), null);
  assert.equal(await preview.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
});

test("the AWS NGINX configuration probes a real isolated Server over loopback", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "code60-edge-"));
  const id = `code60-aws-${randomUUID()}`;
  const gateway = `${id}-app`;
  const names = ["home", "projects", "control"].map((suffix) => `${id}-${suffix}`);
  const docker = (...args) => cli("docker", args);
  const proxyImage = readFileSync("docker/server/compose.yaml", "utf8").match(
    /image: (nginx:\S+)/,
  )[1];
  const reference = process.env.CODE60_TEST_SERVER_IMAGE || "code60-server:portable";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9./:@_-]*$/.test(reference)) throw Error("Invalid image reference");
  const serverImage = docker("image", "inspect", "--format", "{{.Id}}", "--", reference);
  assert.match(serverImage, /^sha256:[0-9a-f]{64}$/);
  t.after(() => {
    for (const name of [id, gateway]) {
      try {
        docker("rm", "-f", name);
      } catch {}
    }
    for (const volume of names) docker("volume", "rm", "-f", volume);
    rmSync(directory, { recursive: true, force: true });
  });
  for (const volume of names) docker("volume", "create", volume);
  const key = generateKeyPairSync("ed25519")
    .publicKey.export({ format: "der", type: "spki" })
    .toString("base64");
  const options = [
    "run",
    "--platform",
    "linux/amd64",
    "--pull",
    "never",
    "--network",
    "none",
    "-e",
    "CODE60_SERVER=1",
    "-e",
    "CODE60_HOST_PORT=443",
    "-e",
    "CODE60_ORIGIN=https://aws.test",
    "-e",
    `CODE60_OPERATOR_PUBLIC_KEY=${key}`,
    "-e",
    `CODE60_SERVER_IMAGE=${serverImage}`,
    "-v",
    `${names[0]}:/home/node`,
    "-v",
    `${names[1]}:/workspaces`,
    "-v",
  ];
  docker(...options, `${names[2]}:/control`, "--rm", serverImage, "init", "first");
  docker(
    ...options,
    `${names[2]}:/control:ro`,
    "-d",
    "--name",
    gateway,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    serverImage,
  );
  cli("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=aws.test",
    "-keyout",
    join(directory, "proxy.key"),
    "-out",
    join(directory, "proxy.pem"),
  ]);
  writeFileSync(join(directory, "ok"), "");
  writeFileSync(join(directory, "nginx.conf"), proxy().replaceAll("CODE60_HOST", "aws.test"));
  docker(
    "run",
    "--pull",
    "never",
    "-d",
    "--name",
    id,
    "--network",
    `container:${gateway}`,
    "-v",
    `${directory}:/etc/code60:ro`,
    "-v",
    `${join(directory, "ok")}:/var/lib/code60-health/ok:ro`,
    "-v",
    `${join(directory, "nginx.conf")}:/etc/nginx/nginx.conf:ro`,
    proxyImage,
  );
  const probe = (path, host = "aws.test", headers = {}) =>
    JSON.parse(
      docker(
        "exec",
        gateway,
        "/usr/local/bin/node",
        "-e",
        'require("node:https").get({hostname:"127.0.0.1",port:8443,path:process.argv[1],headers:JSON.parse(process.argv[2]),ca:Buffer.from(process.argv[3],"base64"),servername:"aws.test"},r=>{let b="";r.on("data",c=>b+=c).on("end",()=>console.log(JSON.stringify([r.statusCode,b])))})',
        path,
        JSON.stringify({ Host: host, ...headers }),
        readFileSync(join(directory, "proxy.pem")).toString("base64"),
      ),
    );
  const deadline = Date.now() + 30000;
  while (true) {
    try {
      if (probe("/api/connection")[0] === 200) break;
    } catch {}
    if (Date.now() > deadline)
      throw Error(`Gateway or proxy failed: ${docker("logs", gateway)}${docker("logs", id)}`);
    await delay(300);
  }
  assert.deepEqual(probe("/_code60/ready", "10.60.2.10:8443"), [200, ""]);
  assert.equal(probe("/management/status")[0], 403);
  assert.equal(probe("/api/connection", "wrong.example")[0], 403);
  const policy = probe("/api/connection")[1];
  assert.equal(JSON.parse(policy).version, release);

  const navigation = {
    "Sec-Fetch-Site": "cross-site",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Dest": "document",
  };
  const [status, arrival] = probe("/", "aws.test", navigation);
  assert.equal(status, 200);
  assert.match(arrival, /http-equiv="refresh"/);
  assert.equal(probe("/api/connection", "aws.test", navigation)[0], 403);
  assert.equal(probe("/", "aws.test", { ...navigation, Origin: "https://other.test" })[0], 403);
  assert.equal(probe("/", "aws.test", { ...navigation, "Sec-Fetch-Mode": "cors" })[0], 403);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const tab = await browser.newPage({ ignoreHTTPSErrors: true });
  const sites = [];
  // Exercise the shipped browser bundle behind a cookie-requiring test edge.
  // Both the discovery call and device handshake precede a Code60 session.
  const renderer = join(directory, "renderer");
  docker("cp", `${gateway}:/opt/code60/dist/renderer`, renderer);
  const files = new Map();
  for (const folder of ["", "assets/"]) {
    for (const entry of readdirSync(join(renderer, folder), { withFileTypes: true })) {
      if (entry.isFile() && /^[\w-]+\.(js|css)$/.test(entry.name))
        files.set("/" + folder + entry.name, join(renderer, folder, entry.name));
    }
  }
  const calls = new Set();
  const html = probe("/")[1];
  const login = createServer(
    {
      key: readFileSync(join(directory, "proxy.key")),
      cert: readFileSync(join(directory, "proxy.pem")),
    },
    (request, response) => {
      if (request.headers.host.startsWith("localhost:") && request.url === "/") {
        response.setHeader("Content-Type", "text/html");
        return response.end(`<a href="https://127.0.0.1:${login.address().port}/">Continue</a>`);
      }
      if (request.url === "/") {
        sites.push(request.headers["sec-fetch-site"]);
        response.setHeader("Content-Type", "text/html");
        if (sites.length === 1) {
          response.setHeader("Set-Cookie", "Edge=test; Secure; HttpOnly; Path=/");
          response.setHeader(
            "Content-Security-Policy",
            "default-src 'none'; frame-ancestors 'none'",
          );
          response.setHeader("Referrer-Policy", "no-referrer");
          return response.end(arrival);
        }
        return response.end(html);
      }
      if (request.headers.cookie !== "Edge=test")
        return response.writeHead(302, { location: "/" }).end();
      if (request.url === "/api/connection" || request.url === "/api/device") {
        calls.add(request.url);
        response.setHeader("Content-Type", "application/json");
        return response.end(request.url === "/api/connection" ? policy : "null");
      }
      const asset = files.get(request.url);
      if (asset) {
        response.setHeader(
          "Content-Type",
          request.url.endsWith(".js") ? "text/javascript" : "text/css",
        );
        return response.end(readFileSync(asset));
      }
      response.writeHead(404).end();
    },
  );
  login.listen(0, "127.0.0.1");
  await once(login, "listening");
  t.after(() => login.close());
  const unknown = await tab.request.get(`https://127.0.0.1:${login.address().port}/missing.js`, {
    headers: { Cookie: "Edge=test" },
  });
  assert.equal(unknown.status(), 404);
  await tab.goto(`https://localhost:${login.address().port}/`);
  await tab.getByText("Continue").click();
  await tab.getByLabel("Pairing code", { exact: true }).waitFor({ timeout: 10000 });
  assert.deepEqual(sites, ["cross-site", "same-origin"]);
  assert.deepEqual([...calls], ["/api/connection", "/api/device"]);
});

test("preflight rejects conflicting DNS, an unrelated zone, wide clients and changes of source", () => {
  cli("python3", [
    "-B",
    "-c",
    `
import os, runpy
os.environ["AWS_REGION"]="us-east-1"
validate=runpy.run_path("docker/server/aws/preflight.py")["validate"]
class Zone:
    def __init__(self,private=False,records=None):
        self.private=private
        self.records=records or []
    def get_hosted_zone(self,Id):
        return {"HostedZone":{"Config":{"PrivateZone":self.private},"Name":"example.com."}}
    def list_resource_record_sets(self,HostedZoneId,StartRecordName,MaxItems):
        assert StartRecordName=="server.example.com." and HostedZoneId=="Z00"
        return {"ResourceRecordSets":self.records}
props={"Hostname":"server.example.com","Zone":"Z00","ClientCidr":"1.1.1.1/32","Email":"ops@example.com","Snapshot":""}
def denied(zone,previous=None,**overrides):
    try:validate(zone,{"ResourceProperties":dict(props,**overrides),"OldResourceProperties":previous})
    except ValueError:return
    raise AssertionError("Accepted incompatible launch")
validate(Zone(),{"ResourceProperties":props})
anywhere=dict(props, ClientCidr="Anywhere")
validate(Zone(),{"ResourceProperties":anywhere})
validate(Zone(),{"ResourceProperties":dict(props,ClientCidr="1.1.1.0/24"),"OldResourceProperties":props})
denied(Zone(),props,ClientCidr="Anywhere")
denied(Zone(),anywhere)
existing=Zone(records=[{"Name":"server.example.com.","Type":"AAAA"}])
denied(existing)
denied(existing,ClientCidr="Anywhere")
validate(existing,{"ResourceProperties":anywhere,"OldResourceProperties":anywhere})
validate(existing,{"ResourceProperties":props,"OldResourceProperties":props})
denied(Zone(private=True))
denied(Zone(),Hostname="outsiderexample.com")
denied(Zone(),ClientCidr="0.0.0.0/0")
denied(Zone(),ClientCidr="10.1.1.1/32")
denied(Zone(),ClientCidr="1.1.1.1/24")
denied(Zone(),ClientCidr="")
denied(Zone(),props,Snapshot="snap-123")
os.environ["AWS_REGION"]="eu-west-1"
denied(Zone())
`,
  ]);
});
