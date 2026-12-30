// A trusted operator, never installed in the Server image. One durable catalog
// per fleet. The CLI runs one task per process, including a dedicated enrollment listener.
import {
  createHash,
  createPublicKey,
  createPrivateKey,
  generateKeyPairSync,
  randomUUID,
  X509Certificate,
} from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  unlinkSync,
} from "node:fs";
import { createServer } from "node:https";
import { isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { engine, host, OperationError, requireState } from "./host.mjs";

const format = 1;
const hash = (data) => createHash("sha256").update(data).digest("hex");
const identifier = (value) => typeof value === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(value);
const checkRequest = (request) =>
  requireState(
    identifier(request),
    "Use a new opaque request ID, up to 40 lowercase letters, digits and dashes.",
  );
function planFrom(path) {
  const plan = JSON.parse(readFileSync(path, "utf8"));
  const { version, id, request, origin, image, context, diskGiB } = plan;
  requireState(version === format, "Unsupported Cloud plan. Supply a version 1 plan.");
  checkRequest(request);
  requireState(
    identifier(id) &&
      typeof context === "string" &&
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(context) &&
      typeof image === "string" &&
      /^sha256:[a-f0-9]{64}$/.test(image) &&
      Number.isInteger(diskGiB) &&
      diskGiB >= 1 &&
      diskGiB <= 2048,
    "Check installation ID, Docker context, pinned image and disk budget.",
  );
  const url = new URL(origin);
  requireState(
    url.protocol === "https:" &&
      url.origin === origin &&
      /^[a-z0-9.-]+$/.test(url.hostname) &&
      !/(^|\.)localhost$|^\d+\./.test(url.hostname),
    "Use an exact HTTPS origin with a dedicated DNS name.",
  );
  const read = (key) => {
    requireState(
      typeof plan[key] === "string" && isAbsolute(plan[key]),
      "Use absolute paths for certificate and key files.",
    );
    const value = readFileSync(plan[key], "utf8");
    requireState(
      key === "key" || !value.includes("PRIVATE KEY"),
      "Certificate files must contain public certificates only.",
    );
    return value;
  };
  const secrets = {
    certificate: read("certificate"),
    key: read("key"),
    client_ca: read("clientCA"),
  };
  const tls = new X509Certificate(secrets.certificate);
  const owner = new X509Certificate(read("ownerCertificate"));
  const ca = new X509Certificate(secrets.client_ca);
  const now = Date.now();
  requireState(
    [tls, owner, ca].every((c) => +c.validFromDate <= now && now < +c.validToDate) &&
      tls.checkHost(url.hostname) &&
      tls.checkPrivateKey(createPrivateKey(secrets.key)) &&
      ca.ca &&
      !owner.ca &&
      owner.checkIssued(ca) &&
      owner.verify(ca.publicKey) &&
      owner.fingerprint256 !== tls.fingerprint256 &&
      secrets.client_ca.split("BEGIN CERTIFICATE").length === 2,
    "Check server identity, owner certificate and the dedicated client CA.",
  );
  const keyId = (c) => hash(c.publicKey.export({ type: "spki", format: "der" }));
  requireState(
    new Set([ca, owner, tls].map(keyId)).size === 3,
    "Use different keys for the CA, owner and server.",
  );
  return {
    secrets,
    spec: {
      id,
      request,
      origin,
      image,
      context,
      diskGiB,
      authority: keyId(ca),
      owner: keyId(owner),
      peer: owner.fingerprint256,
      certificate: tls.fingerprint256,
      serverKey: keyId(tls),
    },
  };
}

function catalog(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  requireState(
    stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077),
    "Choose a private operator-owned directory (0700).",
  );
  const path = join(dir, "operator.sqlite");
  const fresh = !existsSync(path);
  if (!fresh) {
    const info = lstatSync(path);
    requireState(
      info.isFile() && info.uid === process.getuid() && !(info.mode & 0o077),
      "Protect the private catalog file (0600).",
    );
  }
  const db = new DatabaseSync(path, { timeout: 5000 });
  if (fresh)
    db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS code60_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    INSERT OR IGNORE INTO code60_meta VALUES('cloud', '1');
    CREATE TABLE IF NOT EXISTS installations(
      id TEXT PRIMARY KEY,request TEXT UNIQUE NOT NULL,origin TEXT UNIQUE NOT NULL,
      owner TEXT UNIQUE NOT NULL,authority TEXT UNIQUE NOT NULL,serverKey TEXT UNIQUE NOT NULL,
      spec TEXT NOT NULL,engine TEXT NOT NULL,lab INTEGER NOT NULL,privateKey TEXT NOT NULL,
      phase TEXT NOT NULL, transfer TEXT, destination TEXT, checksum TEXT);
    CREATE TABLE IF NOT EXISTS requests(id TEXT, request TEXT, action TEXT, PRIMARY KEY(id,request));
    CREATE TABLE IF NOT EXISTS audit(time INTEGER, id TEXT, action TEXT);
    COMMIT;`);
  const stored = db.prepare("SELECT value FROM code60_meta WHERE key='cloud'").get()?.value;
  requireState(
    stored === String(format),
    `Cloud catalog v${stored} requires a matching operator. This operator supports v1.`,
  );
  return db;
}

function instance(db, id) {
  requireState(identifier(id), "Invalid installation ID.");
  const row = db.prepare("SELECT * FROM installations WHERE id=?").get(id);
  requireState(row, "Unknown installation. Check the private catalog.");
  const key = createPrivateKey(row.privateKey);
  const publicKey = createPublicKey(key).export({ type: "spki", format: "der" });
  return {
    ...row,
    ...JSON.parse(row.spec),
    instance: hash(publicKey),
    publicKey: publicKey.toString("base64"),
  };
}
function summary(row) {
  const { id, origin, image, phase, instance } = row;
  return { version: format, id, origin, image, phase, instance };
}
function audit(db, id, event) {
  db.prepare("INSERT INTO audit VALUES (?,?,?)").run(Date.now(), id, event);
  db.exec("DELETE FROM audit WHERE rowid <= (SELECT max(rowid)-2000 FROM audit)");
}
function phase(db, row, value) {
  db.prepare("UPDATE installations SET phase=? WHERE id=?").run(value, row.id);
  row.phase = value;
  audit(db, row.id, value);
}
// Commit each phase *before* the next external effect. A crash releases the
// SQLite lock. The next invocation resumes the recorded phase and request.
async function exclusive(db, task) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = await task();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
async function provision(db, path, lab) {
  const { spec, secrets } = planFrom(path);
  const { id, request, origin, owner, authority, serverKey } = spec;
  const target = engine(spec.context);
  const encoded = JSON.stringify(spec);
  await exclusive(db, () => {
    const old = db.prepare("SELECT * FROM installations WHERE id=?").get(id);
    if (old) {
      requireState(
        old.spec === encoded && old.engine === target && old.lab === lab,
        "Provisioning conflict. Reuse the exact request and original host.",
      );
      return;
    }
    requireState(
      !db
        .prepare(
          `SELECT 1 FROM installations WHERE (engine=:target AND (lab=0 OR :lab=0))
           OR request=:request OR origin=:origin
           OR owner IN (:owner,:authority,:serverKey)
           OR authority IN (:owner,:authority,:serverKey)
           OR serverKey IN (:owner,:authority,:serverKey)`,
        )
        .get({ target, lab, request, origin, owner, authority, serverKey }),
      "Already allocated host, request, owner, certificate key or origin. Use a dedicated VM and unique identities.",
    );
    const key = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" });
    db.prepare(
      "INSERT INTO installations(id,request,origin,owner,authority,serverKey,spec,engine,lab,privateKey,phase) VALUES(?,?,?,?,?,?,?,?,?,?, 'allocating')",
    ).run(id, request, origin, owner, authority, serverKey, encoded, target, lab, key);
    audit(db, id, "reserved");
  });
  for (;;) {
    const ready = await exclusive(db, async () => {
      const row = instance(db, id);
      requireState(
        ["allocating", "installing", "starting", "active"].includes(row.phase),
        "Installation held or retired. Provision cannot resume it.",
      );
      const machine = host(row);
      if (row.phase === "allocating") {
        machine.allocate(secrets);
        phase(db, row, "installing");
      } else if (row.phase === "installing") {
        machine.storage(["init", "init-" + request]);
        phase(db, row, "starting");
      } else {
        if (row.phase === "starting") await machine.start();
        const health = machine.inspect();
        if (row.phase !== "active") phase(db, row, "active");
        return { ...summary(row), release: health.release, ready: health.ready };
      }
    });
    if (ready) return ready;
  }
}

function checksum(path) {
  const fd = openSync(path, "r"),
    digest = createHash("sha256"),
    block = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = readSync(fd, block)) > 0) digest.update(block.subarray(0, n));
    return digest.digest("hex");
  } finally {
    closeSync(fd);
  }
}
async function exportBundle(db, id, request, path) {
  checkRequest(request);
  const key = readFileSync(0, "utf8").trim();
  requireState(
    /^[a-f0-9]{64}$/.test(key),
    "Supply a random 32-byte hexadecimal recovery key on stdin.",
  );
  const destination = resolve(path);
  await exclusive(db, () => {
    const row = instance(db, id);
    if (row.phase === "active") {
      requireState(!existsSync(destination), "Choose an unused bundle path.");
      db.prepare("INSERT INTO requests VALUES(?,?,'export')").run(id, request);
      db.prepare(
        "UPDATE installations SET transfer=?, destination=?, checksum=NULL WHERE id=?",
      ).run(request, destination, id);
      phase(db, row, "draining");
    }
  });
  return exclusive(db, async () => {
    const row = instance(db, id);
    requireState(
      ["draining", "exported"].includes(row.phase) &&
        row.transfer === request &&
        row.destination === destination,
      "Export conflict. Retry the original export or cancel the move.",
    );
    const machine = host(row);
    if (row.phase === "draining") {
      await machine.stop("drain-" + request);
      machine.storage(["backup", request], key);
    }
    const { bundle } = machine.storage(["verify", request], key);
    requireState(
      bundle.source === row.instance && bundle.image === row.image,
      "The verified bundle is from another source.",
    );
    const temp = destination + "." + randomUUID();
    const fd = openSync(temp, "wx", 0o600);
    let digest, source;
    try {
      try {
        source = machine.copy(request, fd);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      digest = checksum(temp);
      requireState(
        source === digest && (!row.checksum || row.checksum === digest),
        "Bundle checksum mismatch. Check the transfer and retry.",
      );
      if (!existsSync(destination)) linkSync(temp, destination);
      requireState(
        checksum(destination) === digest,
        "The destination already contains different data. Preserve both copies.",
      );
    } finally {
      unlinkSync(temp);
    }
    db.prepare("UPDATE installations SET checksum=? WHERE id=?").run(digest, id);
    phase(db, row, "exported");
    return {
      ...summary(row),
      sha256: digest,
      inventory: bundle.inventory,
      exclusions: bundle.exclusions,
    };
  });
}

async function finish(db, id, request, retire) {
  checkRequest(request);
  // Persist the handover decision before changing the writer. Even if the
  // process dies after Docker succeeds, only the same decision may resume.
  const pending = retire ? "retiring" : "cancelling";
  const completed = retire ? "retired" : "active";
  await exclusive(db, () => {
    const row = instance(db, id);
    requireState(row.transfer === request, "Supply the current export ID.");
    if (row.phase === completed || row.phase === pending) return;
    if (retire) {
      requireState(
        row.phase === "exported" && checksum(row.destination) === row.checksum,
        "Verify the exported bundle before retirement.",
      );
    } else {
      requireState(["draining", "exported"].includes(row.phase), "Retired writers cannot restart.");
    }
    phase(db, row, pending);
  });
  return exclusive(db, async () => {
    const row = instance(db, id);
    requireState(row.transfer === request, "Supply the current export ID.");
    if (row.phase === completed) return summary(row);
    requireState(row.phase === pending, "Transfer decision changed. Check operator status.");
    const machine = host(row);
    if (retire) machine.storage(["retire", "retire-" + request, "--confirm-retirement"]);
    else await machine.cancel("cancel-" + request);
    phase(db, row, completed);
    return summary(row);
  });
}

function enroll(db, path, port) {
  const { secrets, spec } = planFrom(path);
  const row = instance(db, spec.id);
  requireState(
    row.spec === JSON.stringify(spec) && row.phase === "active",
    "Enrollment requires the active installation's exact plan.",
  );
  requireState(/^\d{1,5}$/.test(port), "Supply the private listener port or 0.");
  const server = createServer(
    {
      cert: secrets.certificate,
      key: secrets.key,
      ca: secrets.client_ca,
      minVersion: "TLSv1.3",
      requestCert: true,
      rejectUnauthorized: true,
      requestTimeout: 10000,
      headersTimeout: 5000,
      maxHeaderSize: 4096,
    },
    async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Connection", "close");
      try {
        requireState(
          req.socket.authorized &&
            req.socket.getPeerCertificate().fingerprint256 === spec.peer &&
            req.method === "POST" &&
            req.url === "/enroll" &&
            req.headers.origin === undefined &&
            req.headers["content-type"] === "application/json" &&
            Number(req.headers["content-length"]) <= 1024,
          "Denied.",
        );
        let body = "";
        for await (const chunk of req) body += chunk;
        const value = JSON.parse(body);
        requireState(
          value.version === format &&
            value.instance === row.instance &&
            value.origin === row.origin,
          "Denied.",
        );
        checkRequest(value.request);
        // Burn the request before minting. A lost proof requires a fresh request.
        await exclusive(db, () => {
          requireState(instance(db, row.id).phase === "active", "Unavailable.");
          db.prepare("INSERT INTO requests VALUES(?,?,'enroll')").run(row.id, value.request);
        });
        const proof = await exclusive(db, () => {
          requireState(instance(db, row.id).phase === "active", "Unavailable.");
          const machine = host(row);
          machine.inspect();
          const {
            version,
            instance: installation,
            origin,
            code,
            expiresInSeconds,
          } = machine.access("pair");
          requireState(
            typeof code === "string" && /^[a-f0-9]{16}$/.test(code) && expiresInSeconds === 60,
            "Unexpected pairing response.",
          );
          audit(db, row.id, "enrolled");
          return { version, instance: installation, origin, code, expiresInSeconds };
        });
        res.end(JSON.stringify(proof));
      } catch {
        try {
          audit(db, row.id, "denied");
        } catch {}
        res.writeHead(403).end('{"version":1,"error":"Enrollment denied."}');
      }
    },
  );
  server.maxConnections = 16;
  server.maxRequestsPerSocket = 1;
  server.listen(Number(port), "127.0.0.1", () =>
    console.log(JSON.stringify({ ...summary(row), port: server.address().port })),
  );
  server.on("error", () => {
    console.error("Private enrollment listener unavailable.");
    process.exitCode = 1;
  });
}

async function main() {
  process.umask(0o077);
  const [action, root, target, request, option, ...extra] = process.argv.slice(2);
  requireState(
    root && target && !extra.length,
    "Use operator.mjs ACTION PRIVATE_DIRECTORY PLAN_OR_ID [REQUEST] [OPTION].",
  );
  requireState(
    action === "provision" || existsSync(join(root, "operator.sqlite")),
    "Unknown operator catalog. Check the directory.",
  );
  const db = catalog(root);
  if (action === "serve" && !option) return enroll(db, target, request);
  try {
    if (action === "provision" && !option && (!request || request === "--rehearsal"))
      return await provision(db, target, Number(!!request));
    if (action === "export" && option) return await exportBundle(db, target, request, option);
    if (action === "retire" && option === "--confirm-retirement")
      return await finish(db, target, request, true);
    if (action === "cancel" && !option) return await finish(db, target, request, false);
    return await exclusive(db, () => {
      const row = instance(db, target);
      if (action === "status" && !request) {
        const health = row.phase === "active" ? host(row).inspect() : null;
        return { ...summary(row), ready: health?.ready ?? false, release: health?.release };
      }
      if (action === "revoke" && !request && row.phase === "active") {
        host(row).access("revoke", "--all");
        audit(db, target, "revoked");
        return summary(row);
      }
      throw new OperationError(
        "Unknown or unavailable operation. Check arguments and installation status.",
      );
    });
  } finally {
    db.close();
  }
}
try {
  const result = await main();
  if (result) console.log(JSON.stringify(result));
} catch (error) {
  console.error(
    JSON.stringify({
      version: format,
      error:
        error instanceof OperationError
          ? error.message
          : "Operation failed. Check private files, catalog, request ID and Docker context.",
    }),
  );
  process.exitCode = 1;
}
