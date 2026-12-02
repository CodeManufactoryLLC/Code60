import { expect, it } from "vitest";
import { credentialHelperEnvironment } from "./credential-store.js";

const environment = {
  PATH: "/usr/bin",
  Path: "C:\\Windows\\System32",
  HOME: "/home/someone",
  SystemRoot: "C:\\Windows",
  USERPROFILE: "C:\\Users\\someone",
  LocalAppData: "C:\\Users\\someone\\AppData\\Local",
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
  OPENROUTER_API_KEY: "synthetic-key",
  CODE60_GITHUB_TOKEN: "synthetic-token",
  NODE_OPTIONS: "--require evil.js",
  path: "lowercase",
};

it("gives the POSIX credential helper only what reaches the keyring, by exact name (SEC-4.3.8)", () => {
  expect(credentialHelperEnvironment(environment, "linux")).toEqual({
    PATH: "/usr/bin",
    HOME: "/home/someone",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
  });
});

it("gives the Windows credential helper the system root and profile, by any spelling (SEC-4.3.8)", () => {
  expect(credentialHelperEnvironment(environment, "win32")).toEqual({
    PATH: "/usr/bin",
    Path: "C:\\Windows\\System32",
    path: "lowercase",
    SystemRoot: "C:\\Windows",
    USERPROFILE: "C:\\Users\\someone",
    LocalAppData: "C:\\Users\\someone\\AppData\\Local",
  });
});

it("never passes credentials, tokens or Node options on either system", () => {
  for (const os of ["linux", "darwin", "win32"])
    for (const name of ["OPENROUTER_API_KEY", "CODE60_GITHUB_TOKEN", "NODE_OPTIONS"])
      expect(credentialHelperEnvironment(environment, os), `${os} ${name}`).not.toHaveProperty(
        name,
      );
});
