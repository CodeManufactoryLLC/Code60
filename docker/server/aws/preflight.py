"""CloudFormation custom resource. Only the stack owns the alias it creates."""
import ipaddress
import json
import os
import urllib.request



def validate(route53, event):
    props = event["ResourceProperties"]
    previous = event.get("OldResourceProperties", {})
    if os.environ["AWS_REGION"] != "us-east-1":
        raise ValueError("Choose the supported region us-east-1.")
    anywhere = props["ClientCidr"] == "Anywhere"
    if previous and anywhere != (previous.get("ClientCidr") == "Anywhere"):
        raise ValueError("Changing between restricted and anywhere access requires a new stack.")
    if not anywhere:
        network = ipaddress.ip_network(props["ClientCidr"], strict=True)
        if network.version != 4 or network.prefixlen < 24 or not network.is_global:
            raise ValueError("Supply a public IPv4 client network between /24 and /32.")
    host = props["Hostname"] + "."
    zone_id = props["Zone"]
    zone = route53.get_hosted_zone(Id=zone_id)["HostedZone"]
    if zone["Config"]["PrivateZone"] or not host.endswith("." + zone["Name"].lower()):
        raise ValueError("Choose an unused subdomain of this public hosted zone.")
    if previous:
        if any(props[key] != previous.get(key) for key in ("Hostname", "Zone", "Email", "Snapshot")):
            raise ValueError("Identity and recovery inputs require a separate replacement stack.")
        return
    records = route53.list_resource_record_sets(
        HostedZoneId=zone_id, StartRecordName=host, MaxItems="1"
    )["ResourceRecordSets"]
    if records and records[0]["Name"].lower() == host:
        raise ValueError("Hostname occupied. Choose an unused name. No records changed.")


def handler(event, context):
    status, reason = "SUCCESS", "Validated"
    try:
        if event["RequestType"] != "Delete":
            import boto3
            validate(boto3.client("route53"), event)
    except ValueError as error:
        status, reason = "FAILED", str(error)
    except Exception:
        status, reason = "FAILED", "Check public hosted zone ID and Route 53 read permissions."
    body = json.dumps(dict(
        Status=status, Reason=reason,
        PhysicalResourceId=event.get("PhysicalResourceId", context.log_stream_name),
        **{key: event[key] for key in ("StackId", "RequestId", "LogicalResourceId")}
    )).encode()
    request = urllib.request.Request(event["ResponseURL"], data=body, method="PUT",
                                     headers={"Content-Type": ""})
    with urllib.request.urlopen(request, timeout=10):
        pass
