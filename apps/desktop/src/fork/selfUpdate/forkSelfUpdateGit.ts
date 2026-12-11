// oxlint-disable effecttsgo/node-builtin-import -- Fork-only: short git probes, tested against a temp repo.
// Fork-only: reads the source checkout to decide whether the running fork build is behind.
import * as NodeChildProcess from "node:child_process";

import { type ForkCommit, isForkUpdateAvailable } from "./forkSelfUpdate.logic.ts";

const FORK_BRANCH = "tsah/fork";
const MAX_SUBJECTS = 20;

export type ForkSourceProbe =
  | { readonly _tag: "NotARepo" }
  | { readonly _tag: "Current" }
  | { readonly _tag: "Behind"; readonly tip: ForkCommit };

/** A fetch that hangs (no network, a credential prompt) must not stall the check. */
const FETCH_TIMEOUT_MS = 60_000;

function git(cwd: string, args: ReadonlyArray<string>, timeout = 0) {
  return new Promise<{ readonly code: number; readonly stdout: string }>((resolve) => {
    NodeChildProcess.execFile(
      "git",
      ["-C", cwd, ...args],
      { maxBuffer: 1024 * 1024, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (error, stdout) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        resolve({ code, stdout: String(stdout) });
      },
    );
  });
}

async function revParse(sourceDir: string, ref: string): Promise<string | null> {
  const result = await git(sourceDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.code === 0 ? result.stdout.trim() : null;
}

/**
 * The commit to run: the branch here, or `origin`'s copy of it when that is further ahead, so a
 * checkout that only follows the fork (a teammate's) updates without anyone pulling. A local
 * branch ahead of or apart from `origin` wins: unpushed work here is what its owner means to run.
 */
async function resolveTip(sourceDir: string, branch: string): Promise<string | null> {
  // Best effort: offline, the last fetched copy still counts.
  await git(sourceDir, ["fetch", "--quiet", "origin", branch], FETCH_TIMEOUT_MS);
  const local = await revParse(sourceDir, `refs/heads/${branch}`);
  const remote = await revParse(sourceDir, `refs/remotes/origin/${branch}`);
  if (local !== null && remote !== null && local !== remote) {
    const remoteAhead = await git(sourceDir, ["merge-base", "--is-ancestor", local, remote]);
    return remoteAhead.code === 0 ? remote : local;
  }
  return local ?? remote ?? (await revParse(sourceDir, "HEAD"));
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
