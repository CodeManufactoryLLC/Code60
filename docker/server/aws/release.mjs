import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { template, region, release, checksum, templateVersion } from "./template.mjs";

export function monthly({ type = "m6i.xlarge", gib = 200, hours = 24, count = 7 } = {}) {
  const hourly = { "m6i.xlarge": 0.192, "m6i.2xlarge": 0.384, "m7i-flex.large": 0.09576 }[type];
  if (
    typeof hourly !== "number" ||
    !Number.isInteger(gib) ||
    gib < 50 ||
    gib > 2048 ||
    ![12, 24].includes(hours) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 90
  )
    throw Error("Check the instance, disk and backup settings.");
  return {
    EC2: 730 * hourly,
    "gp3 disks": (40 + gib) * 0.08,
    Snapshots: gib * (0.5 + (0.02 * (count - 1) * hours) / 24) * 0.05,
    "Load balancer": 730 * (0.0225 + 0.008),
    "NAT gateway": 730 * 0.045 + 25 * 0.045,
    "Public IPv4": 730 * 3 * 0.005,
    "Internet egress": 10 * 0.09,
    "Existing DNS zone": 0.5,
  };
}

export function quickCreate(url, regionCode, options) {
  monthly(options);
  const object = new URL(url);
  if (
    regionCode !== "us-east-1" ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\.s3\.us-east-1\.amazonaws\.com$/.test(object.hostname) ||
    object.origin !== "https://" + object.hostname ||
    object.username ||
    object.password ||
    object.search ||
    object.hash ||
    !/^\/code60\/[a-zA-Z0-9.-]+\/[0-9a-f]{64}\/server-v[0-9]+\.json$/.test(object.pathname)
  )
    throw Error("Use the immutable regional S3 template URL.");
  const form = new URLSearchParams({
    templateURL: url,
    stackName: "code60-server",
    param_InstanceType: options.type,
    param_DataGiB: String(options.gib),
    param_SnapshotInterval: String(options.hours),
    param_SnapshotCount: String(options.count),
  });
  return (
    "https://" +
    regionCode +
    ".console.aws.amazon.com/cloudformation/home?region=" +
    regionCode +
    "#/stacks/create/review?" +
    form
  );
}

const defaults = { type: "m6i.xlarge", gib: 200, hours: 24, count: 7 };
export function assets(image, bucket) {
  const body = JSON.stringify(template(image)) + "\n";
  if (Buffer.byteLength(body) > 51200)
    throw Error("Template exceeds the inline validation budget.");
  const hash = checksum(body);
  const key = "code60/" + release + "/" + hash + "/server-v" + templateVersion + ".json";
  const url = bucket ? "https://" + bucket + ".s3." + region + ".amazonaws.com/" + key : null;
  const button = url ? quickCreate(url, region, defaults) : null;
  const base = "code60-server-" + release + "-aws-v" + templateVersion;
  return { body, base, manifest: { release, region, image, hash, key, url, button } };
}

export function page(manifest, filename) {
  return readFileSync(new URL("launch.html", import.meta.url), "utf8")
    .replaceAll("%RELEASE%", manifest.release)
    .replaceAll("%TEMPLATE%", filename)
    .replaceAll("%HASH%", manifest.hash)
    .replace("%IMAGE%", manifest.image)
    .replace("%URL%", JSON.stringify(manifest.url))
    .replace("%FUNCTIONS%", () => [monthly, quickCreate].join("\n"));
}

async function main() {
  const {
    values: { image, bucket, out, verify, internal },
  } = parseArgs({
    options: {
      image: { type: "string" },
      bucket: { type: "string" },
      out: { type: "string", default: "release-assets/aws" },
      verify: { type: "boolean" },
      internal: { type: "boolean" },
    },
  });
  const { base, body, manifest } = assets(image, bucket);
  if (verify) {
    if (!manifest.url) throw Error("Supply the release bucket.");
    let bytes;
    if (internal) {
      bytes = execFileSync("aws", [
        "s3",
        "cp",
        "s3://" + bucket + "/" + manifest.key,
        "-",
        "--region",
        region,
        "--no-progress",
      ]);
      const [, account, repository, digest] =
        image.match(/^([0-9]{12})\.dkr\.ecr\.us-east-1\.amazonaws\.com\/(.+)@(sha256:.+)$/) ?? [];
      if (!account) throw Error("Internal launch uses private ECR in us-east-1.");
      const observed = execFileSync(
        "aws",
        [
          "ecr",
          "describe-images",
          "--region",
          region,
          "--registry-id",
          account,
          "--repository-name",
          repository,
          "--image-ids",
          "imageDigest=" + digest,
          "--query",
          "imageDetails[0].imageDigest",
          "--output",
          "text",
        ],
        { encoding: "utf8" },
      ).trim();
      if (observed !== digest) throw Error("Registry digest mismatch.");
    } else {
      const remote = await fetch(manifest.url, {
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      if (!remote.ok) throw Error("Template not published.");
      bytes = Buffer.from(await remote.arrayBuffer());
      const raw = execFileSync("docker", ["buildx", "imagetools", "inspect", "--raw", image]);
      if ("sha256:" + checksum(raw) !== image.split("@")[1])
        throw Error("Registry digest mismatch.");
      const metadata = JSON.parse(raw);
      if (
        metadata.manifests &&
        !metadata.manifests.some(
          (m) => m.platform?.os === "linux" && m.platform.architecture === "amd64",
        )
      )
        throw Error("Missing linux/amd64.");
    }
    if (checksum(bytes) !== manifest.hash) throw Error("Remote template mismatch.");
  }
  mkdirSync(out, { recursive: true });
  const write = (name, value) => writeFileSync(join(out, name), value);
  write(base + ".json", body);
  write("manifest.json", JSON.stringify(manifest, null, 2) + "\n");
  write(
    "guide.md",
    readFileSync(
      new URL("../../../knowledge/operations/distribution/server-aws.md", import.meta.url),
    ),
  );
  // A preview never presents an unpublished object as a working launch.
  write(
    "index.html",
    page(
      { ...manifest, url: verify ? manifest.url : null },
      verify && !internal ? manifest.url : base + ".json",
    ),
  );
  const prefix = manifest.url?.slice(0, manifest.url.lastIndexOf("/") + 1);
  write(
    "release.md",
    verify && !internal
      ? "[**Deploy Code60 Server on AWS**](" +
          manifest.button +
          ")\n\n" +
          "Read the [setup guide](" +
          prefix +
          "guide.md) and review the [cost estimate](" +
          prefix +
          "index.html) before creating the stack. [Download template](" +
          manifest.url +
          ").\n"
      : "Local preview. Verify the public template and image before enabling launch.\n",
  );
  console.log(
    JSON.stringify({
      out,
      template: base + ".json",
      key: manifest.key,
      hash: manifest.hash,
      verified: Boolean(verify),
    }),
  );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
