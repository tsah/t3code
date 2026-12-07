// @effect-diagnostics nodeBuiltinImport:off -- Fork-only: short git probes, tested against a temp repo.
// Fork-only: reads the source checkout to decide whether the running fork build is behind.
import * as NodeChildProcess from "node:child_process";

import { type ForkCommit, isForkUpdateAvailable } from "./forkSelfUpdate.logic.ts";

const FORK_BRANCH = "tsah/fork";
const MAX_SUBJECTS = 20;

export type ForkSourceProbe =
  | { readonly _tag: "NotARepo" }
  | { readonly _tag: "Current" }
  | { readonly _tag: "Behind"; readonly tip: ForkCommit };

function git(cwd: string, args: ReadonlyArray<string>) {
  return new Promise<{ readonly code: number; readonly stdout: string }>((resolve) => {
    NodeChildProcess.execFile(
      "git",
      ["-C", cwd, ...args],
      { maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        resolve({ code, stdout: String(stdout) });
      },
    );
  });
}

async function resolveTip(sourceDir: string, branch: string): Promise<string | null> {
  for (const ref of [`refs/heads/${branch}^{commit}`, "HEAD^{commit}"]) {
    const result = await git(sourceDir, ["rev-parse", "--verify", "--quiet", ref]);
    if (result.code === 0) return result.stdout.trim();
  }
  return null;
}

export async function probeForkSource(
  sourceDir: string,
  runningCommit: string,
  branch: string = FORK_BRANCH,
): Promise<ForkSourceProbe> {
  const repo = await git(sourceDir, ["rev-parse", "--git-dir"]);
  if (repo.code !== 0) return { _tag: "NotARepo" };
  const tipSha = await resolveTip(sourceDir, branch);
  if (tipSha === null) return { _tag: "NotARepo" };
  // Exit 1 means not an ancestor; anything else (an unknown commit) also offers nothing.
  const ancestor = await git(sourceDir, ["merge-base", "--is-ancestor", runningCommit, tipSha]);
  if (!isForkUpdateAvailable({ runningCommit, tipSha, runningIsAncestor: ancestor.code === 0 })) {
    return { _tag: "Current" };
  }
  const range = `${runningCommit}..${tipSha}`;
  const [log, count] = await Promise.all([
    git(sourceDir, ["log", "--no-merges", `--max-count=${MAX_SUBJECTS}`, "--format=%s", range]),
    git(sourceDir, ["rev-list", "--count", "--no-merges", range]),
  ]);
  const subjects = log.stdout.split("\n").filter((line) => line.trim() !== "");
  return {
    _tag: "Behind",
    tip: {
      sha: tipSha,
      subjects,
      count: Number.parseInt(count.stdout.trim(), 10) || subjects.length,
    },
  };
}
