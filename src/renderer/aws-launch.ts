// The release page embeds these two functions. Keep them self-contained and browser-safe.
type LaunchOptions = { type: string; gib: number; hours: number; count: number };

export function monthly({
  type = "m6i.xlarge",
  gib = 200,
  hours = 24,
  count = 7,
}: Partial<LaunchOptions> = {}) {
  const prices: Record<string, number> = {
    "m6i.xlarge": 0.192,
    "m6i.2xlarge": 0.384,
    "m7i-flex.large": 0.09576,
  };
  const hourly = prices[type];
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

export function quickCreate(url: string, regionCode: string, options: LaunchOptions) {
  monthly(options);
  const object = new URL(url);
  if (
    regionCode !== "us-east-1" ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\.s3\.us-east-1\.amazonaws\.com$/.test(object.hostname) ||
    object.origin !== `https://${object.hostname}` ||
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

export const defaults = { type: "m6i.xlarge", gib: 200, hours: 24, count: 7 };
// Pin the public release independently of the locally running Desktop version.
export const templateUrl =
  "https://code60-server-public-59bf0d4b1bc8.s3.us-east-1.amazonaws.com/code60/1.0.0-alpha.29-portable.1/b86e5a2cc09c8dd9243d3c8449204d34f971521100c8504caea93e2ade577096/server-v1.json";
export const sizes = [
  { type: "m7i-flex.large", label: "Small · 2 vCPU · 8 GiB" },
  { type: "m6i.xlarge", label: "Standard · 4 vCPU · 16 GiB" },
  { type: "m6i.2xlarge", label: "Large · 8 vCPU · 32 GiB" },
];
