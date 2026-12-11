// oxlint-disable effecttsgo/node-builtin-import -- Builds a throwaway git repo for the probe test.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { createInitialDesktopUpdateState } from "../../updates/updateMachine.ts";
import {
  bundlePathFromExecPath,
  type ForkCommit,
  isForkUpdateAvailable,
  planAfterCheck,
  planManualBuild,
  toDesktopUpdateState,
} from "./forkSelfUpdate.logic.ts";
import { createForkSelfUpdater } from "./forkSelfUpdateController.ts";
import { type ForkSourceProbe, probeForkSource } from "./forkSelfUpdateGit.ts";

const base = createInitialDesktopUpdateState(
  "0.1.14",
  { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false },
  "latest",
);
const commit = (sha: string): ForkCommit => ({ sha, subjects: [`feat: ${sha}`], count: 1 });
const A = commit("a".repeat(40));
const B = commit("b".repeat(40));

describe("isForkUpdateAvailable", () => {
  it("offers a newer tip that descends from the running build", () => {
    expect(
      isForkUpdateAvailable({
        runningCommit: "123456789abc",
        tipSha: A.sha,
        runningIsAncestor: true,
      }),
    ).toBe(true);
  });

  it("offers nothing for the same commit, given abbreviated", () => {
    expect(
      isForkUpdateAvailable({
        runningCommit: "aaaaaaaaaaaa",
        tipSha: A.sha,
        runningIsAncestor: true,
      }),
    ).toBe(false);
  });

  it("offers nothing when the branch moved backwards or sideways", () => {
    expect(
      isForkUpdateAvailable({
        runningCommit: "123456789abc",
        tipSha: A.sha,
        runningIsAncestor: false,
      }),
    ).toBe(false);
  });
});

describe("planAfterCheck", () => {
  it("builds a new tip when automatic building is on, else only offers it", () => {
    expect(planAfterCheck({ _tag: "Idle" }, A, true)).toEqual({
      phase: { _tag: "Building", target: A },
      build: true,
    });
    expect(planAfterCheck({ _tag: "Idle" }, A, false)).toEqual({
      phase: { _tag: "Available", target: A },
      build: false,
    });
  });

  it("lets a running build finish even when the tip moves", () => {
    const building = { _tag: "Building", target: A } as const;
    expect(planAfterCheck(building, B, true)).toEqual({ phase: building, build: false });
    expect(planAfterCheck(building, null, true)).toEqual({ phase: building, build: false });
  });

  it("keeps a ready or failed build of the same tip, and rebuilds for a newer one", () => {
    const ready = { _tag: "Ready", target: A, zipPath: "/x.zip" } as const;
    expect(planAfterCheck(ready, A, true)).toEqual({ phase: ready, build: false });
    const failed = { _tag: "Failed", target: A } as const;
    expect(planAfterCheck(failed, A, true)).toEqual({ phase: failed, build: false });
    expect(planAfterCheck(failed, B, true).build).toBe(true);
  });

  it("drops an offer once the running build is current again", () => {
    expect(planAfterCheck({ _tag: "Available", target: A }, null, true).phase).toEqual({
      _tag: "Idle",
    });
  });

  it("retries a failed build only on request", () => {
    expect(planManualBuild({ _tag: "Failed", target: A })).toEqual({
      phase: { _tag: "Building", target: A },
      build: true,
    });
    expect(planManualBuild({ _tag: "Idle" }).build).toBe(false);
  });
});

describe("toDesktopUpdateState", () => {
  const options = { checking: false, checkedAt: "2026-12-07T00:00:00Z", logPath: "/log" };

  it("shows a ready build as a downloaded update", () => {
    const state = toDesktopUpdateState(base, { _tag: "Ready", target: A, zipPath: "/z" }, options);
    expect(state).toMatchObject({
      enabled: true,
      status: "downloaded",
      downloadedVersion: "aaaaaaa",
      releaseNotes: [{ version: "aaaaaaa", items: [`feat: ${A.sha}`], totalItems: 1 }],
    });
  });

  it("shows a failed build as a retryable download error naming the log", () => {
    const state = toDesktopUpdateState(base, { _tag: "Failed", target: A }, options);
    expect(state).toMatchObject({ status: "error", errorContext: "download", canRetry: true });
    expect(state.message).toContain("/log");
  });
});

describe("bundlePathFromExecPath", () => {
  it("finds the bundle around the executable", () => {
    expect(bundlePathFromExecPath("/Applications/T3 Code (Fork).app/Contents/MacOS/T3 Code")).toBe(
      "/Applications/T3 Code (Fork).app",
    );
    expect(bundlePathFromExecPath("/usr/local/bin/electron")).toBeNull();
  });
});

describe("createForkSelfUpdater", () => {
  const harness = (probes: ForkSourceProbe[], buildResult: (sha: string) => string | null) => {
    const builds: string[] = [];
    const installs: string[] = [];
    let releaseBuild = () => {};
    const updater = createForkSelfUpdater({
      baseState: base,
      logPath: "/log",
      probe: async () => probes.shift() ?? { _tag: "Current" },
      build: (sha) => {
        builds.push(sha);
        return new Promise((resolve) => {
          releaseBuild = () => resolve(buildResult(sha));
        });
      },
      readFinishedBuild: async () => null,
      autoBuild: async () => true,
      installAndQuit: async (zip) => {
        installs.push(zip);
      },
      now: () => "now",
      log: () => {},
    });
    const finishBuild = async () => {
      releaseBuild();
      // Settle the build's continuation and the re-check it starts.
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    return { updater, builds, installs, finishBuild };
  };

  it("builds a detected update and installs it on request", async () => {
    const { updater, builds, installs, finishBuild } = harness(
      [
        { _tag: "Behind", tip: A },
        { _tag: "Behind", tip: A },
      ],
      (sha) => `/out/${sha}.zip`,
    );
    await updater.check();
    expect(updater.state().status).toBe("downloading");
    await finishBuild();
    expect(updater.state().status).toBe("downloaded");
    expect(builds).toEqual([A.sha]);
    expect(await updater.install("bbbbbbb")).toBe(false);
    expect(await updater.install("aaaaaaa")).toBe(true);
    expect(installs).toEqual([`/out/${A.sha}.zip`]);
  });

  it("builds again when the tip moved during a build", async () => {
    const { updater, builds, finishBuild } = harness(
      [
        { _tag: "Behind", tip: A },
        { _tag: "Behind", tip: B },
        { _tag: "Behind", tip: B },
      ],
      (sha) => `/out/${sha}.zip`,
    );
    await updater.check();
    await finishBuild();
    expect(builds).toEqual([A.sha, B.sha]);
    await finishBuild();
    expect(updater.state()).toMatchObject({ status: "downloaded", downloadedVersion: "bbbbbbb" });
  });

  it("reports a failed build and keeps it until a retry", async () => {
    const { updater, builds, finishBuild } = harness(
      [
        { _tag: "Behind", tip: A },
        { _tag: "Behind", tip: A },
        { _tag: "Behind", tip: A },
      ],
      () => null,
    );
    await updater.check();
    await finishBuild();
    expect(updater.state().status).toBe("error");
    await updater.check();
    expect(builds).toEqual([A.sha]);
    expect(updater.build()).toBe(true);
    expect(builds).toEqual([A.sha, A.sha]);
  });
});

describe("probeForkSource", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-selfupdate-"));
  afterAll(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    }).trim();
  const commitFile = (subject: string) => {
    git("commit", "--allow-empty", "-q", "-m", subject);
    return git("rev-parse", "HEAD");
  };

  it("reads the fork branch, not the checked-out branch", async () => {
    expect(await probeForkSource(NodePath.join(dir, "missing"), "abc1234")).toEqual({
      _tag: "NotARepo",
    });
    git("init", "-q", "-b", "tsah/fork");
    const first = commitFile("first");
    const second = commitFile("feat: second");
    git("checkout", "-q", "-b", "side", first);
    const side = commitFile("side work");

    expect(await probeForkSource(dir, first.slice(0, 12))).toEqual({
      _tag: "Behind",
      tip: { sha: second, subjects: ["feat: second"], count: 1 },
    });
    expect(await probeForkSource(dir, second.slice(0, 12))).toEqual({ _tag: "Current" });
    // A build from a commit the branch does not contain offers nothing.
    expect(await probeForkSource(dir, side.slice(0, 12))).toEqual({ _tag: "Current" });
    // Without the fork branch, HEAD is the tip.
    expect(await probeForkSource(dir, first.slice(0, 12), "no-such-branch")).toMatchObject({
      _tag: "Behind",
      tip: { sha: side },
    });
  });

  it("follows origin's copy of the branch when it is ahead, and keeps local work ahead of it", async () => {
    const run = (cwd: string, ...args: string[]) =>
      NodeChildProcess.execFileSync("git", ["-C", cwd, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@t",
        },
      }).trim();
    const upstream = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-origin-"));
    const clone = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-clone-"));
    try {
      run(upstream, "init", "-q", "-b", "tsah/fork");
      run(upstream, "commit", "--allow-empty", "-q", "-m", "base");
      const base = run(upstream, "rev-parse", "HEAD");
      run(clone, "clone", "-q", "-b", "tsah/fork", upstream, ".");
      run(upstream, "commit", "--allow-empty", "-q", "-m", "feat: from the fork owner");
      const pushed = run(upstream, "rev-parse", "HEAD");
      // The clone never pulled: the probe fetches and offers origin's commit.
      expect(await probeForkSource(clone, base.slice(0, 12))).toEqual({
        _tag: "Behind",
        tip: { sha: pushed, subjects: ["feat: from the fork owner"], count: 1 },
      });
      // Local work on top of origin's tip is what runs.
      run(clone, "merge", "-q", "--ff-only", "origin/tsah/fork");
      run(clone, "commit", "--allow-empty", "-q", "-m", "feat: local");
      const local = run(clone, "rev-parse", "HEAD");
      expect(await probeForkSource(clone, base.slice(0, 12))).toMatchObject({
        _tag: "Behind",
        tip: { sha: local },
      });
    } finally {
      NodeFS.rmSync(upstream, { recursive: true, force: true });
      NodeFS.rmSync(clone, { recursive: true, force: true });
    }
  });
});
