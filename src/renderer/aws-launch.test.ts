import { describe, expect, it } from "vitest";
import { defaults, monthly, quickCreate, sizes, templateUrl } from "./aws-launch.js";

describe("AWS Server launch", () => {
  it("quotes the same configuration that CloudFormation opens for review", () => {
    expect(
      sizes.map(({ type }) => {
        const options = { ...defaults, type };
        const form = new URL(quickCreate(templateUrl, "us-east-1", options));
        expect(form.origin).toBe("https://us-east-1.console.aws.amazon.com");
        expect(form.pathname + form.search).toBe("/cloudformation/home?region=us-east-1");
        const [route, params] = form.hash.split("?");
        expect(route).toBe("#/stacks/create/review");
        expect(Object.fromEntries(new URLSearchParams(params))).toEqual({
          templateURL: templateUrl,
          stackName: "code60-server",
          param_InstanceType: type,
          param_DataGiB: "200",
          param_SnapshotInterval: "24",
          param_SnapshotCount: "7",
        });
        return Object.values(monthly(options))
          .reduce((sum, cost) => sum + cost, 0)
          .toFixed(2);
      }),
    ).toEqual(["163.89", "234.15", "374.31"]);
    expect(monthly()).toEqual(monthly(defaults));
  });
  it("rejects an invalid size, region, storage or backup plan", () => {
    for (const change of [
      { type: "unknown" },
      { type: "toString" },
      { gib: 49 },
      { gib: 2049 },
      { gib: 55.5 },
      { hours: 0 },
      { count: 0 },
      { count: 91 },
      { count: 1.5 },
    ]) {
      expect(() => quickCreate(templateUrl, "us-east-1", { ...defaults, ...change })).toThrow();
    }
    expect(() => quickCreate(templateUrl, "eu-west-1", defaults)).toThrow();
  });
  it("requires a regional HTTPS template with a content hash and no credentials", () => {
    for (const bad of [
      templateUrl.replace("https:", "http:"),
      templateUrl.replace("amazonaws.com", "example.org"),
      templateUrl.replace(/\/[0-9a-f]{64}\//, "/latest/"),
      templateUrl.replace("https://", "https://user@"),
      templateUrl + "?token=bad",
      templateUrl + "#fragment",
    ])
      expect(() => quickCreate(bad, "us-east-1", defaults)).toThrow();
  });
});
