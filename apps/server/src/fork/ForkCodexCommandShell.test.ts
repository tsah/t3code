import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { withCodexCommandShell } from "./ForkCodexCommandShell.ts";

const startupFile = (launchArgs: string) => {
  const value = tokenizeCliArgs(launchArgs)[1] ?? "";
  return JSON.parse(value.slice(value.indexOf("=") + 1)) as string;
};

// The first setpriv stands in for Codex. A fork clears the signal, so the dump must be an exec.
const REPORT = `printf '%s|' "$0" "$@" "[\${BASH_ENV-}]"; exec setpriv --dump`;

describe.runIf(HostProcess.Platform.defaultValue() === "linux")("withCodexCommandShell", () => {
  it.layer(NodeServices.layer)((it) => {
    it.effect.each(["-c", "-lc"])(
      "a bash %s command keeps its arguments but not the death signal",
      (flag) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const stateDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3 codex shell " });
          const launchArgs = yield* withCodexCommandShell({
            launchArgs: "-c model=x",
            environment: {},
            stateDir,
          });
          expect(launchArgs.endsWith(" -c model=x")).toBe(true);
          const run = (env: Record<string, string>) =>
            Effect.gen(function* () {
              const handle = yield* spawner.spawn(
                ChildProcess.make(
                  "setpriv",
                  ["--pdeathsig", "TERM", "bash", flag, REPORT, "name", "a b", "$x"],
                  { env, extendEnv: true },
                ),
              );
              return yield* handle.stdout.pipe(Stream.decodeText(), Stream.mkString);
            });
          expect(yield* run({})).toMatch(/parent death signal: .*TERM/i);
          const fixed = yield* run({ BASH_ENV: startupFile(launchArgs) });
          expect(fixed).toContain("name|a b|$x|[]|");
          expect(fixed).toMatch(/parent death signal: \[?none/i);
        }),
    );
  });
});
