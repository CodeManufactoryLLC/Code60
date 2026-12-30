// Read-only post-deployment checks. No credentials, user-pool clients or browser tokens in output.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const {
  values: { stack, manifest },
} = parseArgs({
  options: {
    stack: { type: "string" },
    manifest: { type: "string", default: "release-assets/aws/manifest.json" },
  },
});
assert.match(stack, /^[A-Za-z][A-Za-z0-9-]{0,127}$/);
const expected = JSON.parse(readFileSync(manifest, "utf8"));
assert.equal(expected.region, "us-east-1");
function read(service, operation, ...args) {
  return JSON.parse(
    execFileSync(
      "aws",
      [
        service,
        operation,
        ...args,
        "--region",
        expected.region,
        "--output",
        "json",
        "--no-cli-pager",
      ],
      { encoding: "utf8", timeout: 60000 },
    ),
  );
}
const id = Object.fromEntries(
  read("cloudformation", "list-stack-resources", "--stack-name", stack).StackResourceSummaries.map(
    (item) => [item.LogicalResourceId, item.PhysicalResourceId],
  ),
);
const live = read("cloudformation", "describe-stacks", "--stack-name", stack).Stacks[0];
assert.ok(["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(live.StackStatus), "Stack is not ready.");
const outputs = Object.fromEntries(live.Outputs.map((o) => [o.OutputKey, o.OutputValue]));
const parameters = Object.fromEntries(
  live.Parameters.map((p) => [p.ParameterKey, p.ParameterValue]),
);
assert.equal(outputs.ServerRelease, expected.release);
assert.equal(outputs.ServerImage, expected.image);
assert.equal(outputs.VolumeId, id.Data);
assert.equal(outputs.InstanceId, id.Host);
assert.equal(outputs.BackupPolicy, id.Snapshots);
assert.equal(
  read("ssm", "describe-association", "--association-id", id.Install).AssociationDescription
    .Overview.Status,
  "Success",
);
const host = read("ec2", "describe-instances", "--instance-ids", id.Host).Reservations[0]
  .Instances[0];
assert.equal(host.State.Name, "running");
assert.equal(host.InstanceType, parameters.InstanceType);
assert.equal(host.PublicIpAddress, undefined);
assert.equal(host.MetadataOptions.HttpTokens, "required");
assert.equal(host.MetadataOptions.HttpPutResponseHopLimit, 1);
const disk = read("ec2", "describe-volumes", "--volume-ids", id.Data).Volumes[0];
assert.equal(disk.Encrypted, true);
assert.equal(disk.Size, Number(parameters.DataGiB));
assert.equal(disk.Attachments.length, 1);
assert.equal(disk.Attachments[0].InstanceId, id.Host);
const sg = read(
  "ec2",
  "describe-security-groups",
  "--group-ids",
  ...host.SecurityGroups.map((g) => g.GroupId),
).SecurityGroups;
assert.equal(sg.length, 1);
const inbound = sg[0].IpPermissions;
assert.equal(inbound.length, 1);
assert.equal(inbound[0].IpProtocol, "tcp");
assert.equal(inbound[0].PrefixListIds.length, 0);
assert.equal(inbound[0].FromPort, 8443);
assert.equal(inbound[0].ToPort, 8443);
assert.equal(inbound[0].IpRanges.length + inbound[0].Ipv6Ranges.length, 0);
assert.deepEqual(
  inbound[0].UserIdGroupPairs.map((s) => s.GroupId),
  [id.EdgeGroup],
);
const edge = read("ec2", "describe-security-groups", "--group-ids", id.EdgeGroup).SecurityGroups[0];
assert.equal(edge.IpPermissions.length, 1);
const [https] = edge.IpPermissions;
assert.equal(https.IpProtocol, "tcp");
assert.equal(https.FromPort, 443);
assert.equal(https.ToPort, 443);
assert.equal(
  https.Ipv6Ranges.length + https.UserIdGroupPairs.length + https.PrefixListIds.length,
  0,
);
assert.equal(typeof parameters.ClientCidr, "string");
const anywhere = parameters.ClientCidr === "";
if (anywhere) assert.match(expected.key, /\/server-v2\.json$/);
else assert.match(parameters.ClientCidr, /\/(?:2[4-9]|3[0-2])$/);
assert.deepEqual(
  https.IpRanges.map((r) => r.CidrIp).sort(),
  anywhere ? ["0.0.0.0/0"] : [parameters.ClientCidr, `${id.OutboundAddress}/32`].sort(),
  "Unexpected HTTPS source networks.",
);
const [alb] = read(
  "elbv2",
  "describe-load-balancers",
  "--load-balancer-arns",
  id.Edge,
).LoadBalancers;
assert.deepEqual(alb.SecurityGroups, [id.EdgeGroup]);
const listeners = read("elbv2", "describe-listeners", "--load-balancer-arn", id.Edge).Listeners;
assert.equal(listeners.length, 1);
const [listener] = listeners;
assert.equal(listener.Port, 443);
assert.equal(listener.Protocol, "HTTPS");
assert.equal(listener.DefaultActions.length, 1);
assert.equal(listener.DefaultActions[0].Type, "fixed-response");
assert.equal(listener.DefaultActions[0].FixedResponseConfig.StatusCode, "403");
const rules = read("elbv2", "describe-rules", "--listener-arn", listener.ListenerArn).Rules.filter(
  (rule) => !rule.IsDefault,
);
assert.equal(rules.length, 1);
const [{ Actions: actions, Conditions: conditions }] = rules;
assert.equal(conditions.length, 1);
assert.equal(conditions[0].Field, "host-header");
assert.deepEqual(conditions[0].HostHeaderConfig.Values, [parameters.Hostname]);
assert.deepEqual(
  actions.map((action) => action.Type),
  ["authenticate-cognito", "forward"],
);
assert.equal(actions[0].AuthenticateCognitoConfig.OnUnauthenticatedRequest, "authenticate");
assert.equal(actions[1].TargetGroupArn, id.Targets);
const pool = read("cognito-idp", "describe-user-pool", "--user-pool-id", id.Owners).UserPool;
assert.equal(actions[0].AuthenticateCognitoConfig.UserPoolArn, pool.Arn);
assert.equal(pool.AdminCreateUserConfig.AllowAdminCreateUserOnly, true);
assert.equal(pool.MfaConfiguration, "ON");
assert.equal(
  read("cognito-idp", "get-user-pool-mfa-config", "--user-pool-id", id.Owners)
    .SoftwareTokenMfaConfiguration.Enabled,
  true,
);
const policy = read("dlm", "get-lifecycle-policy", "--policy-id", id.Snapshots).Policy;
assert.equal(policy.State, "ENABLED");
const backupTag = { Key: "Code60Backup", Value: live.StackId };
assert.ok(disk.Tags.some((t) => t.Key === backupTag.Key && t.Value === backupTag.Value));
assert.deepEqual(policy.PolicyDetails.TargetTags, [backupTag]);
const [schedule] = policy.PolicyDetails.Schedules;
assert.equal(schedule.CreateRule.Interval, Number(parameters.SnapshotInterval));
assert.equal(schedule.RetainRule.Count, Number(parameters.SnapshotCount));
assert.deepEqual(schedule.TagsToAdd, [backupTag]);
const targets = read(
  "elbv2",
  "describe-target-health",
  "--target-group-arn",
  id.Targets,
).TargetHealthDescriptions;
assert.equal(targets.length, 1);
assert.equal(targets[0].Target.Id, id.Host);
assert.equal(targets[0].TargetHealth.State, "healthy");
const origin = new URL(outputs.ServerUrl);
assert.equal(origin.protocol, "https:");
assert.equal(origin.hostname, parameters.Hostname);
for (const path of [
  "/",
  "/api/connection",
  "/api/events",
  "/management/status",
  "/_code60/ready",
]) {
  const response = await fetch(new URL(path, origin), {
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, 302, `Expected an authenticated challenge for ${path}`);
  const redirect = new URL(response.headers.get("location"));
  assert.equal(
    redirect.origin,
    `https://${id.OwnerDomain}.auth.${expected.region}.amazoncognito.com`,
  );
  assert.equal(redirect.searchParams.get("redirect_uri"), `${origin.origin}/oauth2/idpresponse`);
  await response.body?.cancel();
}
console.log(
  "Verified release, isolated writer, encrypted volume, snapshot policy, target health and owner authentication.",
);
