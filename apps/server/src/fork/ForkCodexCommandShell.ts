// Fork-only: Linux ends a Codex command with exit 143 when the Codex thread that launched it
// retires, though Codex keeps running (https://github.com/openai/codex/issues/46702). Each bash
// command opts out as it starts. Remove once Codex stops tying commands to a thread.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { quoteCliArg } from "../provider/Drivers/CodexHomeLayout.ts";

const FILE_NAME = "codex-command-shell.sh";

// Bash reads BASH_ENV before running a command. The exec keeps the pid, so Codex still tracks it.
const CODEX_COMMAND_SHELL_SCRIPT = `unset BASH_ENV
if [ -n "\${BASH_EXECUTION_STRING-}" ] && command -v setpriv >/dev/null 2>&1; then
  shopt -s execfail
  if shopt -q login_shell; then
    exec setpriv --pdeathsig clear "$BASH" -lc "$BASH_EXECUTION_STRING" "$0" "$@"
  else
    exec setpriv --pdeathsig clear "$BASH" -c "$BASH_EXECUTION_STRING" "$0" "$@"
  fi
  shopt -u execfail
fi
`;

const startupFileArg = (file: string) =>
  `-c ${quoteCliArg(`shell_environment_policy.set.BASH_ENV=${JSON.stringify(file)}`)}`;

/** Adds the startup file to Codex's launch args; the user's own args come last and win. */
export const withCodexCommandShell = Effect.fn("ForkCodexCommandShell.withCodexCommandShell")(
  function* (input: {
    readonly launchArgs: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly stateDir: string;
  }) {
    const { launchArgs } = input;
    if ((yield* HostProcess.Platform) !== "linux" || input.environment.BASH_ENV) return launchArgs;
    const fileSystem = yield* FileSystem.FileSystem;
    const file = (yield* Path.Path).join(input.stateDir, FILE_NAME);
    const current = yield* fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    if (current !== CODEX_COMMAND_SHELL_SCRIPT) {
      const written = yield* fileSystem.writeFileString(file, CODEX_COMMAND_SHELL_SCRIPT).pipe(
        Effect.as(true),
        Effect.catch((cause) =>
          Effect.logWarning("Codex commands can be ended by Codex's own thread churn", {
            cause,
          }).pipe(Effect.as(false)),
        ),
      );
      if (!written) return launchArgs;
    }
    return `${startupFileArg(file)} ${launchArgs}`.trimEnd();
  },
);
