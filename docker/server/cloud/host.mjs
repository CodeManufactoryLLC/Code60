// The only dependency on the provider is an operator-controlled Docker context.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const file = (name) => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const proxy = file("remote.yaml").match(/image: (caddy:\S+@sha256:[a-f0-9]{64})/)[1];
const ownerLabel = "dev.code60.installation";
const harden = [
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  "--log-opt=max-size=8m",
  "--log-opt=max-file=2",
];
const platform = ["--pull=never", "--platform=linux/amd64"];
const isolated = "com.docker.network.bridge.gateway_mode_ipv4";

export function requireState(value, message) {
  if (!value) throw new OperationError(message);
}
export class OperationError extends Error {}

function command(context, args, input, output) {
  const result = spawnSync("docker", ["--context", context, ...args], {
    encoding: "utf8",
    input,
    timeout: output === undefined ? 120000 : 3600000,
    stdio: ["pipe", output ?? "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  // Never relay Docker error objects, command lines, stderr or unvalidated JSON.
  requireState(
    result.status === 0,
    "Docker " +
      args[0] +
      " failed. Check the target, pinned images, storage and service health before retrying.",
  );
  return result.stdout?.trim();
}
export function engine(context) {
  const engineId = command(context, ["info", "--format", "{{.ID}}"]);
  requireState(engineId.length > 10, "Cannot identify Docker engine.");
  return engineId;
}

export function host(row) {
  const { id, instance, image, origin, context, publicKey, privateKey } = row;
  requireState(
    engine(context) === row.engine,
    "The Docker context changed machines. Restore the original target.",
  );
  const name = "c60-" + id;
  const server = name + "-server";
  const edge = name + "-edge";
  const backend = name + "-private";
  const front = name + "-front";
  const label = ["--label", ownerLabel + "=" + instance];
  const port = new URL(origin).port || "443";
  const env = Object.entries({
    CODE60_SERVER: "1",
    CODE60_OPERATOR_PUBLIC_KEY: publicKey,
    CODE60_ORIGIN: origin,
    CODE60_HOST_PORT: port,
    CODE60_SERVER_IP: "127.0.0.1",
    CODE60_SERVER_IMAGE: image,
    CODE60_SERVER_NAME: id,
  }).flatMap(([key, value]) => ["-e", key + "=" + value]);
  const call = (args, input, output) => command(context, args, input, output);
  const mount = (suffix, path, readonly = false) => [
    "--mount",
    `type=volume,src=${name}-${suffix},dst=${path}${readonly ? ",readonly" : ""}`,
  ];
  const data = [...mount("home", "/home/node"), ...mount("projects", "/workspaces")];
  const volumes = ["home", "projects", "control", "transfer", "tls"].map(
    (suffix) => name + "-" + suffix,
  );
  // Keep the reservation on the host too, across catalog changes. It carries
  // no files and is never mounted in a container.
  const reservation = "code60-dedicated-owner";
  if (!row.lab) volumes.unshift(reservation);
  function existing(kind, resource) {
    const names = call([
      kind,
      "ls",
      ...(kind === "container" ? ["-a"] : []),
      "--format",
      kind === "container" ? "{{.Names}}" : "{{.Name}}",
    ]).split("\n");
    if (!names.includes(resource)) return;
    const [item] = JSON.parse(call([kind, "inspect", resource]));
    requireState(
      (item.Config?.Labels ?? item.Labels)?.[ownerLabel] === instance,
      "Resource ownership conflict. Do not adopt another installation.",
    );
    return item;
  }
  function checkVolumes() {
    const found = call([
      "volume",
      "ls",
      "--filter",
      "label=" + ownerLabel + "=" + instance,
      "--format",
      "{{.Name}}",
    ]).split("\n");
    requireState(
      volumes.every((v) => found.includes(v)),
      "Missing or replaced storage. Restore the original volumes.",
    );
  }
  function allocate(secrets) {
    const [inspected] = JSON.parse(call(["image", "inspect", image]));
    requireState(
      inspected.Id === image &&
        inspected.Os === "linux" &&
        inspected.Architecture === "amd64" &&
        inspected.Config.User === "node",
      "Load the pinned Linux x64 Server image first.",
    );
    call(["image", "inspect", proxy, "--format", "{{.Id}}"]);
    const present = call(["volume", "ls", "-q"]).split("\n").filter(Boolean);
    if (row.lab)
      requireState(
        !present.includes(reservation),
        "A dedicated host cannot be used for shared rehearsal.",
      );
    else
      requireState(
        !call(["ps", "-aq"]) && present.every((v) => volumes.includes(v)),
        "Start with a dedicated VM free of unrelated containers and volumes.",
      );
    for (const resource of volumes) {
      if (!existing("volume", resource)) {
        call(["volume", "create", ...label, resource]);
        requireState(existing("volume", resource), "Could not reserve volume.");
      }
    }
    checkVolumes();
    // The running application never mounts proxy secrets or the transfer area.
    const size = call([
      "run",
      "--rm",
      ...platform,
      "--network=none",
      "--entrypoint=/usr/local/bin/node",
      ...data,
      image,
      "-e",
      `const fs=require("node:fs");console.log(Math.max(...["/home/node","/workspaces"].map(p=>{
        const disk=fs.statfsSync(p);return disk.blocks*disk.bsize;
      })))`,
    ]);
    requireState(
      Number(size) > 0 && Number(size) <= row.diskGiB * 1024 ** 3,
      "The data filesystem exceeds the plan. Use a size-limited VM disk.",
    );
    call(
      [
        "run",
        "--rm",
        "-i",
        ...platform,
        "--network=none",
        "--user=0",
        "--entrypoint=/usr/local/bin/node",
        ...mount("tls", "/secrets"),
        ...mount("transfer", "/transfer"),
        image,
        "-e",
        `const fs=require("node:fs");
       fs.chownSync("/transfer",1000,1000);
       fs.chmodSync("/transfer",0o700);
       const files=JSON.parse(fs.readFileSync(0,"utf8"));
       for(const [key,value] of Object.entries(files))
         fs.writeFileSync("/secrets/"+key,value,{mode:0o400});`,
      ],
      JSON.stringify({ ...secrets, Caddyfile: file("Caddyfile") }),
    );
    const subnet = `10.${Number.parseInt(instance.slice(0, 2), 16)}.${Number.parseInt(instance.slice(2, 4), 16)}.0/24`;
    for (const network of [backend, front]) {
      if (!existing("network", network))
        call([
          "network",
          "create",
          ...label,
          ...(network === backend
            ? ["--internal", "--subnet", subnet, "--opt", isolated + "=isolated"]
            : []),
          network,
        ]);
    }
    checkNetworks();
  }
  function checkNetworks() {
    const net = existing("network", backend);
    requireState(
      net?.Internal &&
        net.Options?.[isolated] === "isolated" &&
        !net.EnableIPv6 &&
        Object.values(net.Containers ?? {}).every((c) => [server, edge].includes(c.Name)) &&
        existing("network", front),
      "Isolation unavailable. Check Docker version and network membership.",
    );
  }
  function storage(args, key) {
    checkVolumes();
    const result = JSON.parse(
      call(
        [
          "run",
          "--rm",
          "-i",
          ...platform,
          ...harden,
          "--network=none",
          ...env,
          ...data,
          ...mount("control", "/control"),
          ...mount("transfer", "/transfer"),
          image,
          ...args,
        ],
        key,
      ),
    );
    requireState(
      result.version === 1 && result.instance === instance && result.command === args[0],
      "Unexpected storage identity or version. Check Server compatibility.",
    );
    return result;
  }
  function access(...args) {
    const result = JSON.parse(
      call(["exec", "-i", server, "/usr/local/bin/code60-gateway", ...args], privateKey),
    );
    requireState(
      result.version === 1 && result.instance === instance && result.origin === origin,
      "Gateway identity or origin changed.",
    );
    return result;
  }
  async function waitFor(check, message, seconds = 60) {
    const end = Date.now() + seconds * 1000;
    do {
      if (check()) return;
      await delay(400);
    } while (Date.now() < end);
    throw new OperationError(message);
  }
  function running(container, args) {
    const found = existing("container", container);
    if (!found)
      call([
        "run",
        "-d",
        "--name",
        container,
        ...label,
        "--restart=unless-stopped",
        ...harden,
        ...args,
      ]);
    else if (!found.State.Running) call(["start", container]);
  }
  async function start() {
    checkVolumes();
    checkNetworks();
    running(server, [
      ...platform,
      "--read-only",
      "--tmpfs",
      "/tmp:rw,nosuid,nodev,size=512m",
      "--cpus=2",
      "--memory=2g",
      "--memory-swap=2g",
      "--pids-limit=1024",
      "--network",
      backend,
      "--network-alias=code60",
      "--dns=127.0.0.1",
      ...env,
      ...data,
      ...mount("control", "/control", true),
      image,
      "serve",
    ]);
    await waitFor(
      () => call(["inspect", "--format", "{{.State.Health.Status}}", server]) === "healthy",
      "Server is not healthy. Check the volume identities, release and logs.",
    );
    access("ready");
    running(edge, [
      "--pull=never",
      "--network",
      front,
      "--network",
      backend,
      "--publish",
      "127.0.0.1:" + port + ":8443",
      "--health-cmd",
      "nc -z 127.0.0.1 8443 && wget -q -O /dev/null --header='Host: " +
        new URL(origin).host +
        "' http://code60:6060/api/connection",
      "--health-start-period=15s",
      "--health-start-interval=1s",
      "--health-interval=30s",
      "--health-timeout=5s",
      "--memory=192m",
      "--cpus=0.5",
      "--pids-limit=128",
      "--read-only",
      "--tmpfs",
      "/data",
      "--tmpfs",
      "/config",
      "--tmpfs",
      "/tmp",
      ...mount("tls", "/run/secrets", true),
      proxy,
      "caddy",
      "run",
      "--config",
      "/run/secrets/Caddyfile",
      "--adapter",
      "caddyfile",
    ]);
    await waitFor(
      () => call(["inspect", "--format", "{{.State.Health.Status}}", edge]) === "healthy",
      "The authenticated edge did not start. Check the certificate, network and listener.",
    );
  }
  function mountsMatch(container, expected) {
    const mounted = container.Mounts.filter((m) => m.Type !== "tmpfs");
    return (
      mounted.length === expected.length &&
      expected.every(([suffix, path, writable]) =>
        mounted.some(
          (m) =>
            m.Type === "volume" &&
            m.Name === name + "-" + suffix &&
            m.Destination === path &&
            m.RW === writable,
        ),
      )
    );
  }
  function inspect() {
    checkVolumes();
    checkNetworks();
    const writer = existing("container", server);
    const ingress = existing("container", edge);
    const bindings = ingress?.HostConfig.PortBindings?.["8443/tcp"];
    requireState(
      writer?.State.Running &&
        writer.Config.Image === image &&
        writer.HostConfig.ReadonlyRootfs &&
        writer.HostConfig.CapDrop?.includes("ALL") &&
        !writer.HostConfig.Privileged &&
        writer.HostConfig.Memory === 2 * 1024 ** 3 &&
        writer.HostConfig.PidsLimit === 1024 &&
        writer.HostConfig.NanoCpus === 2e9 &&
        mountsMatch(writer, [
          ["home", "/home/node", true],
          ["projects", "/workspaces", true],
          ["control", "/control", false],
        ]) &&
        writer.State.Health?.Status === "healthy" &&
        writer.Config.User === "node" &&
        ingress &&
        mountsMatch(ingress, [["tls", "/run/secrets", false]]) &&
        bindings?.length === 1 &&
        bindings[0].HostIp === "127.0.0.1" &&
        bindings[0].HostPort === port &&
        ingress.State.Health?.Status === "healthy" &&
        Object.keys(writer.NetworkSettings.Networks).join() === backend &&
        ingress?.State.Running &&
        ingress.Config.Image === proxy &&
        Object.keys(ingress.NetworkSettings.Networks).length === 2 &&
        ingress.NetworkSettings.Networks[backend] &&
        ingress.NetworkSettings.Networks[front],
      "Unexpected Server, image or networks. Check the deployment before retrying.",
    );
    return access("ready");
  }
  async function stop(request) {
    const writer = existing("container", server);
    requireState(
      writer && existing("container", edge),
      "Missing writer or HTTPS edge. Inspect the source.",
    );
    if (writer.State.Running) {
      storage(["drain", request]);
      await waitFor(
        () => access("inspect").settled,
        "Work is still running. Retry this export or cancel the drain.",
        120,
      );
      call(["stop", "--timeout=60", edge, server]);
    }
    const stopped = existing("container", server);
    requireState(
      stopped.State.Status === "exited" &&
        stopped.State.ExitCode === 0 &&
        !existing("container", edge).State.Running,
      "Unclean stop. Check the source before export.",
    );
    storage(["report"]);
  }
  async function cancel(request) {
    // The catalog may have committed the intent before Docker saw the drain.
    const writer = existing("container", server);
    if (!writer?.State.Running || access("inspect").maintenance) storage(["cancel", request]);
    await start();
    inspect();
  }
  function copy(request, fd) {
    checkVolumes();
    const path = "/transfer/" + request + ".c60";
    const read = (cmd, output) =>
      call(
        [
          "run",
          "--rm",
          ...platform,
          ...harden,
          "--network=none",
          "--entrypoint=" + cmd,
          ...mount("transfer", "/transfer", true),
          image,
          path,
        ],
        undefined,
        output,
      );
    const digest = read("/usr/bin/sha256sum").split(" ")[0];
    read("/bin/cat", fd);
    return digest;
  }
  return { allocate, storage, access, start, inspect, stop, cancel, copy };
}
