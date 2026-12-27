import { stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isolatedHome, launchArguments } from "../scripts/desktop-test-support.mjs";

describe("packaged desktop test launches", () => {
  it("name a user data folder of their own on every platform", () => {
    for (const platform of ["darwin", "linux", "win32"]) {
      const launch = launchArguments({ userData: "/run/user-data", platform });
      const quit = launchArguments({ userData: "/run/user-data", platform, extra: ["--quit"] });
      expect(launch).toContain("--user-data-dir=/run/user-data");
      // The quit request names the same folder, so it reaches the app the run started.
      expect(quit).toEqual([...launch, "--quit"]);
    }
    expect(launchArguments({ userData: "/u", platform: "linux" })[0]).toBe("--no-sandbox");
    expect(launchArguments({ userData: "/u", platform: "darwin" })).not.toContain("--no-sandbox");
  });

  it("keep the user data folder inside the run's private home, removed with it", async () => {
    const run = await isolatedHome({ xdg: true });
    expect(run.userData).toBe(join(run.home, "electron-user-data"));
    await run.remove();
    await expect(stat(run.home)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
