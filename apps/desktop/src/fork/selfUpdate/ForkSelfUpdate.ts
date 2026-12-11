// oxlint-disable effecttsgo/node-builtin-import -- Fork-only: spawns the detached build and swap scripts, which outlive Effect scopes.
// oxlint-disable effecttsgo/global-date -- Log lines and checkedAt are plain timestamps.
// Fork-only: on a locally built fork app, replaces the electron-updater backed DesktopUpdates with
// one that builds tsah/fork from the source checkout and swaps the app bundle on restart.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { DesktopUpdateState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../../ipc/channels.ts";
import * as DesktopUpdates from "../../updates/DesktopUpdates.ts";
import { BUILD_SCRIPT, INSTALL_SCRIPT, bundlePathFromExecPath } from "./forkSelfUpdate.logic.ts";
import { createForkSelfUpdater } from "./forkSelfUpdateController.ts";
import { probeForkSource } from "./forkSelfUpdateGit.ts";

const POLL_INTERVAL = "10 minutes";
const MAX_LOG_BYTES = 10 * 1024 * 1024;

interface ForkSelfUpdateConfig {
  readonly runningCommit: string;
  readonly sourceDir: string;
  readonly homeDir: string;
  readonly bundlePath: string;
  readonly arch: string;
}

const readRunningCommit = (environment: DesktopEnvironment.DesktopEnvironment["Service"]) => {
  if (Option.isSome(environment.commitHashOverride)) return environment.commitHashOverride.value;
  try {
    const raw = NodeFS.readFileSync(NodePath.join(environment.appRoot, "package.json"), "utf8");
    const hash = (JSON.parse(raw) as { t3codeCommitHash?: unknown }).t3codeCommitHash;
    return typeof hash === "string" && /^[0-9a-f]{7,40}$/i.test(hash) ? hash : null;
  } catch {
    return null;
  }
};

/** Off unless this is a packaged mac build without an update feed and a fork checkout exists. */
function resolveConfig(
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
): ForkSelfUpdateConfig | null {
  if (environment.platform !== "darwin" || !environment.isPackaged) return null;
  if (NodeFS.existsSync(environment.appUpdateYmlPath)) return null;
  const runningCommit = readRunningCommit(environment);
  const bundlePath = bundlePathFromExecPath(process.execPath);
  if (runningCommit === null || bundlePath === null) return null;
  const sourceDir =
    process.env.T3CODE_FORK_SOURCE_DIR?.trim() ||
    NodePath.join(environment.homeDirectory, "dev", "t3code-fork");
  if (!NodeFS.existsSync(NodePath.join(sourceDir, ".git"))) return null;
  return {
    runningCommit,
    sourceDir,
    homeDir: NodePath.join(environment.homeDirectory, "dev", "t3code-fork-home"),
    bundlePath,
    arch: environment.processArch,
  };
}

function appendLog(logPath: string, message: string) {
  try {
    NodeFS.appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`);
  } catch {}
}

function rotateLog(logPath: string) {
  try {
    if (NodeFS.statSync(logPath).size > MAX_LOG_BYTES) NodeFS.renameSync(logPath, `${logPath}.old`);
  } catch {}
}

// The app's own env can carry runtime switches (commit override, Electron, Vite) into the build.
function buildEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(T3CODE_|ELECTRON_|VITE_|NODE_OPTIONS$)/.test(key),
    ),
  );
}

async function findZip(outDir: string): Promise<string | null> {
  const entries = await NodeFSP.readdir(outDir).catch(() => [] as string[]);
  const zip = entries.find((entry) => entry.endsWith(".zip"));
  return zip === undefined ? null : NodePath.join(outDir, zip);
}

function makeUpdater(
  config: ForkSelfUpdateConfig,
  baseState: DesktopUpdateState,
  quit: () => void,
) {
  const logPath = NodePath.join(config.homeDir, "selfupdate.log");
  const outDir = NodePath.join(config.homeDir, "selfupdate-build");
  const worktree = NodePath.join(config.homeDir, "build-worktree");
  const backupPath = NodePath.join(
    config.homeDir,
    "backups",
    `${NodePath.basename(config.bundlePath, ".app")}-previous.app`,
  );
  NodeFS.mkdirSync(config.homeDir, { recursive: true });

  return createForkSelfUpdater({
    baseState,
    logPath,
    probe: () => probeForkSource(config.sourceDir, config.runningCommit),
    autoBuild: async () =>
      !NodeFS.existsSync(NodePath.join(config.homeDir, "selfupdate-manual-build")),
    readFinishedBuild: async () => {
      const sha = (
        await NodeFSP.readFile(NodePath.join(outDir, "BUILT_COMMIT"), "utf8").catch(() => "")
      ).trim();
      const zipPath = await findZip(outDir);
      return sha !== "" && zipPath !== null ? { sha, zipPath } : null;
    },
    build: (sha) =>
      new Promise((resolve) => {
        rotateLog(logPath);
        const logFd = NodeFS.openSync(logPath, "a");
        const child = NodeChildProcess.spawn(
          "nice",
          [
            "-n",
            "10",
            "/bin/sh",
            "-c",
            BUILD_SCRIPT,
            "fork-selfupdate-build",
            config.sourceDir,
            worktree,
            sha,
            outDir,
            config.arch,
          ],
          { stdio: ["ignore", logFd, logFd], env: buildEnvironment() },
        );
        NodeFS.closeSync(logFd);
        child.on("error", (error) => {
          appendLog(logPath, `could not start the build: ${error.message}`);
          resolve(null);
        });
        child.on("exit", (code) => {
          if (code !== 0) {
            appendLog(logPath, `build exited with ${code}`);
            resolve(null);
            return;
          }
          void findZip(outDir).then(resolve);
        });
      }),
    installAndQuit: async (zipPath) => {
      const scriptPath = NodePath.join(config.homeDir, "selfupdate-install.sh");
      await NodeFSP.writeFile(scriptPath, INSTALL_SCRIPT, { mode: 0o755 });
      const child = NodeChildProcess.spawn(
        "/bin/sh",
        [scriptPath, String(process.pid), zipPath, config.bundlePath, backupPath, logPath],
        { detached: true, stdio: "ignore" },
      );
      child.unref();
      quit();
    },
    now: () => new Date().toISOString(),
    log: (message) => appendLog(logPath, message),
  });
}

const make = Effect.gen(function* () {
  const upstream = yield* DesktopUpdates.make;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const config = resolveConfig(environment);
  if (config === null) return upstream;

  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const electronApp = yield* ElectronApp.ElectronApp;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const changes = yield* PubSub.sliding<DesktopUpdateState>(16);

  const updater = makeUpdater(config, yield* upstream.getState, () => {
    runFork(electronApp.quit);
  });
  const emitState = Effect.suspend(() =>
    electronWindow.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, updater.state()),
  );
  updater.subscribe((state) => {
    runFork(PubSub.publish(changes, state).pipe(Effect.andThen(emitState)));
  });

  const getState = Effect.sync(() => updater.state());
  const install = (expectedVersion?: string) =>
    Effect.promise(() => updater.install(expectedVersion)).pipe(
      Effect.map((accepted) => ({
        accepted,
        completed: false,
        failed: false,
        state: { ...updater.state(), message: null },
      })),
    );

  return DesktopUpdates.DesktopUpdates.of({
    getState,
    isActionActive: Effect.succeed(false),
    isInstallActive: Effect.succeed(false),
    subscribe: Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(changes);
      return { latest: updater.state(), changes: Stream.fromSubscription(subscription) };
    }),
    emitState,
    disabledReason: Effect.succeedNone,
    configure: Effect.promise(() => updater.check()).pipe(
      Effect.repeat(Schedule.spaced(POLL_INTERVAL)),
      Effect.forkScoped,
      Effect.asVoid,
    ),
    setChannel: Effect.fn("ForkSelfUpdate.setChannel")(function* () {
      return yield* getState;
    }),
    check: Effect.fn("ForkSelfUpdate.check")(function* () {
      yield* Effect.promise(() => updater.check());
      return { checked: true, state: yield* getState };
    }),
    download: Effect.sync(() => updater.build()).pipe(
      Effect.map((accepted) => ({
        accepted,
        completed: false,
        // The build takes minutes; the state stream reports it, so the reply carries no error.
        state: { ...updater.state(), message: null },
      })),
    ),
    install: install(),
    installPrepared: install,
  });
});

export const layer = Layer.effect(DesktopUpdates.DesktopUpdates, make);
