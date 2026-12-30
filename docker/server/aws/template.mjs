import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import metadata from "../../../package.json" with { type: "json" };

export const templateVersion = 2;
export const region = "us-east-1";
const file = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/.test(metadata.version))
  throw Error("Invalid release version.");
export const release = metadata.version + "-portable.1";
export const imagePattern = /^(?:[a-z0-9.-]+\/)*[a-z0-9][a-z0-9._-]*@sha256:[a-f0-9]{64}$/;
const ref = (Ref) => ({ Ref });
const sub = (value) => ({ "Fn::Sub": value });
const get = (name, field) => ({ "Fn::GetAtt": [name, field] });
const select = (index) => ({ "Fn::Select": [index, { "Fn::GetAZs": "" }] });
const tag = (Key, Value) => ({ Key, Value });
const omit = ref("AWS::NoValue");
const stack = ref("AWS::StackId");
const hostname = ref("Hostname");
const zone = ref("HostedZone");
const origin = sub("https://${Hostname}");
const account = ref("AWS::AccountId");
const instanceAddress = "10.60.2.10";
const instanceTypes = ["m6i.xlarge", "m6i.2xlarge", "m7i-flex.large"];

export function proxy() {
  // Keep the exact header allowlist and stream behaviour of the Compose proxy.
  const config = file("../nginx.conf")
    .replace("/run/secrets/certificate", "/etc/code60/proxy.pem")
    .replace("/run/secrets/key", "/etc/code60/proxy.key")
    .replace(
      "http {",
      [
        "http {",
        '    map $http_cookie $grant { default ""; "~(?:^|;[ ]*)(__Host-code60-v1-443=[^;]+)" $1; }',
        // The Cognito round trip is a cross-site navigation. End it at an
        // inert document so the browser initiates a new same-origin GET.
        '    map "$request_method:$request_uri:$http_origin:$http_sec_fetch_site:$http_sec_fetch_mode:$http_sec_fetch_dest" $arrival {',
        "        default 0;",
        '        "GET:/::cross-site:navigate:document" 1;',
        "    }",
      ].join("\n"),
    )
    .replace("/api/device $http_cookie;", "/api/device $grant;")
    .replace(
      /            # Resolve[^]*?set \$gateway code60:6060;/,
      "            set $gateway 127.0.0.1:6060;",
    )
    .replace(
      "        location / {",
      [
        "        location = /_code60/ready {",
        "            auth_request /_probe;",
        "            root /var/lib/code60-health;",
        "            try_files /ok =503;",
        "        }",
        "        location = /_probe {",
        "            internal;",
        "            proxy_pass_request_headers off;",
        "            proxy_set_header Host CODE60_HOST;",
        "            proxy_pass http://127.0.0.1:6060/api/connection;",
        "        }",
        "        location / {",
        "            default_type text/html;",
        "            if ($arrival) {",
        '                add_header Cache-Control "no-store";',
        '                add_header Referrer-Policy "no-referrer";',
        "                add_header Content-Security-Policy \"default-src 'none'; frame-ancestors 'none'\";",
        '                return 200 \'<!doctype html><meta http-equiv="refresh" content="0;url=/"><title>Opening Code60</title><a href="/">Open Code60</a>\';',
        "            }",
      ].join("\n"),
    );
  if (config.includes("code60:6060") || !config.includes("auth_request /_probe"))
    throw Error("Review the AWS proxy adaptation.");
  return config;
}

export function bootstrap() {
  const files = [
    ["/etc/nginx/nginx.conf", proxy()],
    ["/usr/local/sbin/code60-server", file("code60-server")],
    ["/etc/systemd/system/code60.service", file("code60.service")],
  ];
  return file("bootstrap.sh").replace(
    "# CODE60_FILES",
    () =>
      files
        .map(([path, body]) => "cat > " + path + " <<'CODE60_FILE'\n" + body + "\nCODE60_FILE")
        .join("\n") + '\nsed -i "s/CODE60_HOST/$host/g" /etc/nginx/nginx.conf',
  );
}

export function template(image) {
  if (!imagePattern.test(image) || !image.includes("/"))
    throw Error("Pin the published Server repository by SHA-256 digest.");
  const params = {
    ServerName: {
      Type: "String",
      Default: "Code60",
      AllowedPattern: "[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,63}",
    },
    HostedZone: {
      Type: "AWS::Route53::HostedZone::Id",
      Description: "Delegated public zone in this account.",
    },
    Hostname: {
      Type: "String",
      MaxLength: 253,
      AllowedPattern: "(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}",
      Description: "New address in the selected zone, such as code60.example.com. Leave out https:// and any trailing dot or slash.",
      ConstraintDescription: "Use a lowercase hostname like code60.example.com. Use letters, numbers and hyphens between dots.",
    },
    AdminEmail: {
      Type: "String",
      MaxLength: 128,
      AllowedPattern: "[^@\\s]+@[^@\\s]+\\.[^@\\s]+",
      Description: "Invitation recipient. Set up an authenticator app at first login.",
    },
    ClientCidr: {
      Type: "String",
      Default: "",
      AllowedPattern: "(?:(?:[0-9]{1,3}\\.){3}[0-9]{1,3}/(?:2[4-9]|3[0-2]))?",
      Description: "Optional. Leave blank to sign in from anywhere. Anyone can reach the sign-in page. To limit access, enter a trusted public IPv4 range.",
      ConstraintDescription: "Leave blank or enter a public IPv4 range from /24 to /32.",
    },
    InstanceType: { Type: "String", Default: instanceTypes[0], AllowedValues: instanceTypes },
    DataGiB: {
      Type: "Number",
      Default: 200,
      MinValue: 50,
      MaxValue: 2048,
      Description: "Encrypted gp3. Never reduce. Expand the filesystem after increasing.",
    },
    SnapshotInterval: {
      Type: "Number",
      Default: 24,
      AllowedValues: [12, 24],
      Description: "Hours between EBS snapshots starting at 03:00 UTC.",
    },
    SnapshotCount: {
      Type: "Number",
      MinValue: 1,
      MaxValue: 90,
      Default: 7,
      Description: "Number of recovery points to retain.",
    },
    RestoreSnapshot: {
      Type: "String",
      Default: "",
      AllowedPattern: "(?:snap-[a-f0-9]{17})?",
      Description: "Recovery only. Use a snapshot of this release after disabling the source.",
    },
  };
  const resources = {};
  function add(
    id,
    type,
    properties,
    why,
    must = "Keep resources scoped to this installation.",
    other = {},
  ) {
    if (Object.hasOwn(resources, id)) throw Error("Duplicate resource " + id);
    resources[id] = {
      Type: "AWS::" + type,
      Metadata: { "com.aws.cloudformation.Context": { why, must: [must] } },
      Properties: properties,
      ...other,
    };
    return ref(id);
  }
  const allow = (Action, Resource, Condition) => ({
    Effect: "Allow",
    Action,
    Resource,
    ...(Condition ? { Condition } : {}),
  });
  const role = (id, service, policies, reason, condition) =>
    add(
      id,
      "IAM::Role",
      {
        AssumeRolePolicyDocument: {
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: { Service: service + ".amazonaws.com" },
              Action: "sts:AssumeRole",
              ...(condition ? { Condition: condition } : {}),
            },
          ],
        },
        Policies: [
          { PolicyName: "Code60", PolicyDocument: { Version: "2012-10-17", Statement: policies } },
        ],
      },
      reason,
      "Do not share roles with agent workloads.",
    );
  role(
    "ZoneReader",
    "lambda",
    [
      allow(
        ["route53:GetHostedZone", "route53:ListResourceRecordSets"],
        sub("arn:${AWS::Partition}:route53:::hostedzone/${HostedZone}"),
      ),
    ],
    "Check DNS ownership without permission to modify records.",
  );
  add(
    "CheckInputs",
    "Lambda::Function",
    {
      Role: get("ZoneReader", "Arn"),
      Handler: "index.handler",
      Runtime: "python3.13",
      Timeout: 60,
      Code: { ZipFile: file("preflight.py") },
    },
    "Validate the public zone and refuse existing names before provisioning.",
  );
  resources.Preflight = {
    Type: "Custom::Code60Preflight",
    Metadata: {
      "com.aws.cloudformation.Context": {
        why: "Fail before allocating billable infrastructure.",
        must: ["Never overwrite an existing DNS record."],
      },
    },
    Properties: {
      ServiceToken: get("CheckInputs", "Arn"),
      ServiceTimeout: 120,
      Hostname: hostname,
      Zone: zone,
      Email: ref("AdminEmail"),
      ClientCidr: { "Fn::If": ["Anywhere", "Anywhere", ref("ClientCidr")] },
      Snapshot: ref("RestoreSnapshot"),
    },
  };
  const afterCheck = { DependsOn: "Preflight" };
  const vpc = add(
    "Network",
    "EC2::VPC",
    { CidrBlock: "10.60.0.0/16", EnableDnsSupport: true, EnableDnsHostnames: true },
    "Isolate one owner.",
    undefined,
    afterCheck,
  );
  const internet = add(
    "Internet",
    "EC2::InternetGateway",
    {},
    "Serve the public edge and outbound NAT.",
    undefined,
    afterCheck,
  );
  add(
    "AttachInternet",
    "EC2::VPCGatewayAttachment",
    { VpcId: vpc, InternetGatewayId: internet },
    "Connect the public subnets.",
  );
  const publicTable = add(
    "PublicRoutes",
    "EC2::RouteTable",
    { VpcId: vpc },
    "Public routes for edge and NAT only.",
  );
  const privateTable = add(
    "PrivateRoutes",
    "EC2::RouteTable",
    { VpcId: vpc },
    "Outbound connectivity without public addressing.",
  );
  for (const [i, id] of ["EdgeA", "EdgeB", "Private"].entries()) {
    const subnet = add(
      id,
      "EC2::Subnet",
      {
        VpcId: vpc,
        AvailabilityZone: select(i === 1 ? 1 : 0),
        CidrBlock: "10.60." + i + ".0/24",
        MapPublicIpOnLaunch: false,
      },
      "Separate the two edge zones from the private writer.",
    );
    add(
      id + "RoutesBinding",
      "EC2::SubnetRouteTableAssociation",
      { SubnetId: subnet, RouteTableId: i === 2 ? privateTable : publicTable },
      "Bind the subnet to its intended routes.",
    );
  }
  add(
    "PublicRoute",
    "EC2::Route",
    { RouteTableId: publicTable, GatewayId: internet, DestinationCidrBlock: "0.0.0.0/0" },
    "Allow public edge return traffic.",
    undefined,
    { DependsOn: "AttachInternet" },
  );
  const address = add(
    "OutboundAddress",
    "EC2::EIP",
    { Domain: "vpc" },
    "Stable NAT egress for the launch self-test.",
    undefined,
    { DependsOn: "AttachInternet" },
  );
  const nat = add(
    "Outbound",
    "EC2::NatGateway",
    { SubnetId: ref("EdgeA"), AllocationId: get("OutboundAddress", "AllocationId") },
    "Reach providers, SSM and the image registry.",
  );
  add(
    "OutboundRoute",
    "EC2::Route",
    { RouteTableId: privateTable, NatGatewayId: nat, DestinationCidrBlock: "0.0.0.0/0" },
    "Keep the host on a private subnet.",
  );
  const tcp = (port) => ({ IpProtocol: "tcp", FromPort: port, ToPort: port });
  const edge = add(
    "EdgeGroup",
    "EC2::SecurityGroup",
    {
      GroupDescription: "Code60 owner HTTPS and launch verification",
      VpcId: vpc,
      SecurityGroupIngress: {
        "Fn::If": [
          "Anywhere",
          [{ ...tcp(443), CidrIp: "0.0.0.0/0" }],
          [
            { ...tcp(443), CidrIp: ref("ClientCidr") },
            { ...tcp(443), CidrIp: { "Fn::Join": ["/", [address, "32"]] } },
          ],
        ],
      },
      SecurityGroupEgress: [
        { ...tcp(443), CidrIp: "0.0.0.0/0" },
        { ...tcp(8443), CidrIp: instanceAddress + "/32" },
      ],
    },
    "Accept authenticated owner traffic and Cognito callbacks.",
    "Never publish gateway or management ports.",
    afterCheck,
  );
  const machine = add(
    "HostGroup",
    "EC2::SecurityGroup",
    {
      GroupDescription: "Code60 private backend",
      VpcId: vpc,
      SecurityGroupIngress: [{ ...tcp(8443), SourceSecurityGroupId: edge }],
      SecurityGroupEgress: [
        { ...tcp(443), CidrIp: "0.0.0.0/0" },
        { ...tcp(80), CidrIp: "0.0.0.0/0" },
        { ...tcp(22), CidrIp: "0.0.0.0/0" },
      ],
    },
    "Reach Git, operating system packages and providers.",
    "Only accept private TLS from the load balancer.",
  );

  const cert = add(
    "Certificate",
    "CertificateManager::Certificate",
    {
      DomainName: hostname,
      ValidationMethod: "DNS",
      DomainValidationOptions: [{ DomainName: hostname, HostedZoneId: zone }],
    },
    "Validate the new hostname through its existing public zone.",
    undefined,
    afterCheck,
  );
  const pool = add(
    "Owners",
    "Cognito::UserPool",
    {
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
      UsernameAttributes: ["email"],
      AutoVerifiedAttributes: ["email"],
      MfaConfiguration: "ON",
      EnabledMfas: ["SOFTWARE_TOKEN_MFA"],
      AccountRecoverySetting: { RecoveryMechanisms: [{ Name: "verified_email", Priority: 1 }] },
      Policies: {
        PasswordPolicy: {
          MinimumLength: 14,
          RequireLowercase: true,
          RequireUppercase: true,
          RequireNumbers: true,
          RequireSymbols: true,
          TemporaryPasswordValidityDays: 7,
        },
      },
    },
    "Invite the single owner and require authenticator MFA.",
    "Disable public registration.",
    afterCheck,
  );
  const domain = add(
    "OwnerDomain",
    "Cognito::UserPoolDomain",
    {
      Domain: { "Fn::Join": ["-", ["c60", { "Fn::Select": [2, { "Fn::Split": ["/", stack] }] }]] },
      UserPoolId: pool,
    },
    "Host the sign-in challenge outside the application.",
  );
  const client = add(
    "Browser",
    "Cognito::UserPoolClient",
    {
      UserPoolId: pool,
      GenerateSecret: true,
      AllowedOAuthFlowsUserPoolClient: true,
      AllowedOAuthFlows: ["code"],
      AllowedOAuthScopes: ["openid"],
      SupportedIdentityProviders: ["COGNITO"],
      CallbackURLs: [sub("https://${Hostname}/oauth2/idpresponse")],
      PreventUserExistenceErrors: "ENABLED",
    },
    "Only the ALB redeems the authorization code.",
    "Keep the client secret inside the managed integration.",
  );
  const alb = add(
    "Edge",
    "ElasticLoadBalancingV2::LoadBalancer",
    {
      Type: "application",
      Scheme: "internet-facing",
      Subnets: [ref("EdgeA"), ref("EdgeB")],
      SecurityGroups: [edge],
      LoadBalancerAttributes: [
        { Key: "idle_timeout.timeout_seconds", Value: "3600" },
        { Key: "routing.http.drop_invalid_header_fields.enabled", Value: "true" },
        { Key: "routing.http.preserve_host_header.enabled", Value: "true" },
      ],
    },
    "Terminate public HTTPS and keep SSE connections open.",
    undefined,
    { DependsOn: ["PublicRoute", "EdgeARoutesBinding", "EdgeBRoutesBinding"] },
  );
  const group = add(
    "Targets",
    "ElasticLoadBalancingV2::TargetGroup",
    {
      Protocol: "HTTPS",
      Port: 8443,
      VpcId: vpc,
      TargetType: "instance",
      Targets: [{ Id: ref("Host") }],
      HealthCheckProtocol: "HTTPS",
      HealthCheckPath: "/_code60/ready",
      Matcher: { HttpCode: "200" },
      HealthCheckIntervalSeconds: 15,
      HealthyThresholdCount: 2,
      UnhealthyThresholdCount: 2,
      TargetGroupAttributes: [{ Key: "deregistration_delay.timeout_seconds", Value: "30" }],
    },
    "Probe the live gateway without returning instance data.",
    "Keep the backend on private TLS.",
  );
  const listener = add(
    "Https",
    "ElasticLoadBalancingV2::Listener",
    {
      LoadBalancerArn: alb,
      Port: 443,
      Protocol: "HTTPS",
      SslPolicy: "ELBSecurityPolicy-TLS13-1-2-2021-06",
      Certificates: [{ CertificateArn: cert }],
      DefaultActions: [{ Type: "fixed-response", FixedResponseConfig: { StatusCode: "403" } }],
    },
    "Reject unknown hosts and plaintext.",
  );
  add(
    "ProtectedRoute",
    "ElasticLoadBalancingV2::ListenerRule",
    {
      ListenerArn: listener,
      Priority: 1,
      Conditions: [{ Field: "host-header", Values: [hostname] }],
      Actions: [
        {
          Type: "authenticate-cognito",
          Order: 1,
          AuthenticateCognitoConfig: {
            UserPoolArn: get("Owners", "Arn"),
            UserPoolClientId: client,
            UserPoolDomain: domain,
            Scope: "openid",
            OnUnauthenticatedRequest: "authenticate",
            SessionTimeout: 3600,
          },
        },
        { Type: "forward", Order: 2, TargetGroupArn: group },
      ],
    },
    "Challenge all browser routes before forwarding.",
    "Never add an anonymous forwarding rule.",
  );
  add(
    "Dns",
    "Route53::RecordSet",
    {
      HostedZoneId: zone,
      Name: hostname,
      Type: "A",
      AliasTarget: {
        DNSName: get("Edge", "DNSName"),
        HostedZoneId: get("Edge", "CanonicalHostedZoneID"),
        EvaluateTargetHealth: false,
      },
    },
    "Own only the new application alias.",
    "Never replace the operator's hosted zone.",
    { DependsOn: "ProtectedRoute" },
  );

  const volume = add(
    "Data",
    "EC2::Volume",
    {
      AvailabilityZone: select(0),
      Encrypted: true,
      VolumeType: "gp3",
      Size: ref("DataGiB"),
      SnapshotId: { "Fn::If": ["Recover", ref("RestoreSnapshot"), omit] },
      Tags: [tag("Code60Backup", stack), tag("Name", sub("${AWS::StackName}-data"))],
    },
    "Keep home, repositories and control together under the account EBS key.",
    "Retain the disk and encryption key on replacement or deletion.",
    {
      ...afterCheck,
      DeletionPolicy: "Retain",
      UpdateReplacePolicy: "Retain",
    },
  );
  const snapshotArn = sub("arn:${AWS::Partition}:ec2:${AWS::Region}::snapshot/*");
  role(
    "SnapshotRole",
    "dlm",
    [
      allow(
        [
          "ec2:DescribeVolumes",
          "ec2:DescribeSnapshots",
          "ec2:DescribeTags",
          "ec2:DescribeInstances",
          "ec2:DescribeAvailabilityZones",
        ],
        "*",
      ),
      allow(
        ["ec2:CreateSnapshot"],
        [
          sub("arn:${AWS::Partition}:ec2:${AWS::Region}:${AWS::AccountId}:volume/${Data}"),
          snapshotArn,
        ],
      ),
      allow(["ec2:CreateTags"], snapshotArn, {
        StringEquals: { "ec2:CreateAction": "CreateSnapshot" },
      }),
      allow(["ec2:DeleteSnapshot"], snapshotArn, {
        StringEquals: { "aws:ResourceTag/Code60Backup": stack },
      }),
    ],
    "Rotate only snapshots of this stack's data volume.",
    {
      StringEquals: { "aws:SourceAccount": account },
      ArnLike: {
        "aws:SourceArn": sub("arn:${AWS::Partition}:dlm:${AWS::Region}:${AWS::AccountId}:policy/*"),
      },
    },
  );
  add(
    "Snapshots",
    "DLM::LifecyclePolicy",
    {
      Description: "Code60 encrypted data snapshots",
      State: "ENABLED",
      ExecutionRoleArn: get("SnapshotRole", "Arn"),
      PolicyDetails: {
        ResourceTypes: ["VOLUME"],
        PolicyType: "EBS_SNAPSHOT_MANAGEMENT",
        TargetTags: [tag("Code60Backup", stack)],
        Schedules: [
          {
            Name: "Server",
            TagsToAdd: [tag("Code60Backup", stack)],
            CreateRule: {
              Interval: ref("SnapshotInterval"),
              IntervalUnit: "HOURS",
              Times: ["03:00"],
            },
            RetainRule: { Count: ref("SnapshotCount") },
          },
        ],
      },
    },
    "Retain a rolling set of crash recovery points.",
    "Deleting the policy must leave existing snapshots.",
  );

  const scopedDoc = sub("arn:${AWS::Partition}:ssm:${AWS::Region}::document/AWS-RunShellScript");
  const registry = image.match(
    /^([0-9]{12})\.dkr\.ecr\.us-east-1\.amazonaws\.com\/([a-z0-9/._-]+)@/,
  );
  role(
    "HostRole",
    "ec2",
    [
      allow(["cloudformation:DescribeStackResource", "cloudformation:SignalResource"], stack),
      ...(registry
        ? [
            allow(["ecr:GetAuthorizationToken"], "*"),
            allow(
              [
                "ecr:BatchCheckLayerAvailability",
                "ecr:BatchGetImage",
                "ecr:GetDownloadUrlForLayer",
              ],
              "arn:aws:ecr:us-east-1:" + registry[1] + ":repository/" + registry[2],
            ),
          ]
        : []),
      allow(
        [
          "ssm:UpdateInstanceInformation",
          "ssm:ListInstanceAssociations",
          "ssm:ListAssociations",
          "ssm:DescribeAssociation",
          "ssm:UpdateAssociationStatus",
          "ssm:UpdateInstanceAssociationStatus",
          "ssmmessages:CreateControlChannel",
          "ssmmessages:CreateDataChannel",
          "ssmmessages:OpenControlChannel",
          "ssmmessages:OpenDataChannel",
          "elasticloadbalancing:DescribeTargetHealth",
        ],
        "*",
      ),
      allow(
        ["ssm:GetDocument", "ssm:DescribeDocument"],
        [
          scopedDoc,
          sub(
            "arn:${AWS::Partition}:ssm:${AWS::Region}:${AWS::AccountId}:document/SSM-SessionManagerRunShell",
          ),
        ],
      ),
    ],
    "Manage this host via SSM, verify target health and signal readiness only to this stack.",
  );
  add(
    "Profile",
    "IAM::InstanceProfile",
    { Roles: [ref("HostRole")] },
    "Give only the host access to SSM.",
  );
  add(
    "Launch",
    "EC2::LaunchTemplate",
    {
      LaunchTemplateData: {
        // Resolve at instance launch. A CloudFormation dynamic reference here
        // can replace the writer when only snapshot retention was changed.
        ImageId:
          "resolve:ssm:/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64",
        InstanceType: ref("InstanceType"),
        IamInstanceProfile: { Arn: get("Profile", "Arn") },
        MetadataOptions: {
          HttpTokens: "required",
          HttpPutResponseHopLimit: 1,
          HttpProtocolIpv6: "disabled",
          InstanceMetadataTags: "disabled",
        },
        BlockDeviceMappings: [
          {
            DeviceName: "/dev/xvda",
            Ebs: { Encrypted: true, VolumeType: "gp3", VolumeSize: 40, DeleteOnTermination: true },
          },
        ],
      },
    },
    "Use a disposable encrypted Linux system disk.",
    "Require IMDSv2 and a one-hop response limit.",
  );
  const host = add(
    "Host",
    "EC2::Instance",
    {
      LaunchTemplate: {
        LaunchTemplateId: ref("Launch"),
        Version: get("Launch", "LatestVersionNumber"),
      },
      NetworkInterfaces: [
        {
          DeviceIndex: "0",
          SubnetId: ref("Private"),
          AssociatePublicIpAddress: false,
          PrivateIpAddress: instanceAddress,
          GroupSet: [machine],
        },
      ],
      Volumes: [{ Device: "/dev/sdf", VolumeId: volume }],
      Tags: [tag("Name", ref("ServerName"))],
    },
    "One private x86-64 host owns the data disk.",
    "No SSH keys, inbound SSH or public addresses.",
    { DependsOn: ["OutboundRoute", "PrivateRoutesBinding"] },
  );
  // State Manager can report Success before the first execution starts. The
  // installer and wait condition start together. Only the host signals readiness.
  add(
    "ServerReady",
    "CloudFormation::WaitCondition",
    {},
    "Wait for the actual installation and authentication checks before inviting the owner.",
    "Require an explicit success signal from the private host. No presigned URLs.",
    {
      DependsOn: ["Dns", "Snapshots"],
      CreationPolicy: { ResourceSignal: { Count: 1, Timeout: "PT30M" } },
    },
  );
  const inputs = [
    image,
    volume,
    hostname,
    ref("ServerName"),
    group,
    ref("AWS::Region"),
    { "Fn::If": ["Recover", "snapshot", "fresh"] },
    stack,
  ];
  const command = {
    "Fn::Join": [
      "",
      [
        "set -eu\numask 077\nscript=$(mktemp)\ntrap 'rm -f \"$script\"' EXIT\necho '",
        Buffer.from(bootstrap()).toString("base64"),
        '\' | base64 -d > "$script"\nbash "$script"',
        ...inputs.flatMap((value) => [" '", value, "'"]),
      ],
    ],
  };
  add(
    "Install",
    "SSM::Association",
    {
      Name: "AWS-RunShellScript",
      Targets: [{ Key: "InstanceIds", Values: [host] }],
      Parameters: { commands: [command], executionTimeout: ["1500"] },
      WaitForSuccessTimeoutSeconds: 1800,
    },
    "Gate success on the disk, pinned runtime, ALB health and Cognito challenge.",
    "No pairing or provider secrets in the document or its output.",
    { DependsOn: ["Dns", "Snapshots"] },
  );
  add(
    "Invitation",
    "Cognito::UserPoolUser",
    {
      UserPoolId: pool,
      Username: ref("AdminEmail"),
      DesiredDeliveryMediums: ["EMAIL"],
      UserAttributes: [
        { Name: "email", Value: ref("AdminEmail") },
        { Name: "email_verified", Value: "true" },
      ],
    },
    "Send the owner an invitation only after launch checks pass.",
    "Do not output a temporary password.",
    { DependsOn: ["Install", "ServerReady"] },
  );
  return {
    AWSTemplateFormatVersion: "2010-09-09",
    Description:
      "Code60 Server. Sign in from anywhere with an invitation, password and authenticator app. The server stays private. Review costs before creating. Deletion retains the data disk and snapshots.",
    Metadata: {
      AWSToolsMetrics: { AWSAgentToolkit: "aws-cloudformation@3" },
      Code60: { Release: release, Image: image, Format: templateVersion, Region: region },
    },
    Parameters: params,
    Conditions: {
      Anywhere: { "Fn::Equals": [ref("ClientCidr"), ""] },
      Recover: { "Fn::Not": [{ "Fn::Equals": [ref("RestoreSnapshot"), ""] }] },
    },
    Resources: resources,
    Outputs: {
      ServerUrl: { Value: origin },
      InstanceId: { Value: host },
      VolumeId: { Value: volume },
      BackupPolicy: { Value: ref("Snapshots") },
      ServerRelease: { Value: release },
      ServerImage: { Value: image },
      ConnectCommand: {
        Description: "Run locally with the AWS CLI and Session Manager plugin to open the EC2 shell.",
        Value: sub("aws ssm start-session --region ${AWS::Region} --target ${Host}"),
      },
      FirstLogin: {
        Value:
          "Accept the Cognito invitation and enroll an authenticator. Open the EC2 shell using ConnectCommand or EC2 Connect > Session Manager. In the remote shell run sudo /usr/local/sbin/code60-server pair. Enter the code in Code60 within 60 seconds. A recovered writer requires explicit handover.",
      },
    },
  };
}
export const checksum = (content) => createHash("sha256").update(content).digest("hex");
