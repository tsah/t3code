// Fork-only: the self-update state machine, with every side effect passed in.
import type { DesktopUpdateState } from "@t3tools/contracts";

import {
  type ForkSelfUpdatePhase,
  planAfterBuild,
  planAfterCheck,
  planManualBuild,
  shortSha,
  toDesktopUpdateState,
} from "./forkSelfUpdate.logic.ts";
import type { ForkSourceProbe } from "./forkSelfUpdateGit.ts";

export interface ForkSelfUpdateDeps {
  readonly baseState: DesktopUpdateState;
  readonly logPath: string;
  readonly probe: () => Promise<ForkSourceProbe>;
  /** Resolves to the built zip, or null when the build failed. */
  readonly build: (sha: string) => Promise<string | null>;
  /** A build finished earlier (maybe by a previous run of the app), if any. */
  readonly readFinishedBuild: () => Promise<{
    readonly sha: string;
    readonly zipPath: string;
  } | null>;
  readonly autoBuild: () => Promise<boolean>;
  /** Starts the detached swap script and quits the app. */
  readonly installAndQuit: (zipPath: string) => Promise<void>;
  readonly now: () => string;
  readonly log: (message: string) => void;
}

export function createForkSelfUpdater(deps: ForkSelfUpdateDeps) {
  let phase: ForkSelfUpdatePhase = { _tag: "Idle" };
  let checking = false;
  let checkedAt: string | null = null;
  let building = false;
  let inFlightCheck: Promise<void> | null = null;
  const listeners = new Set<(state: DesktopUpdateState) => void>();

  const state = () =>
    toDesktopUpdateState(deps.baseState, phase, { checking, checkedAt, logPath: deps.logPath });
  const emit = () => {
    const current = state();
    for (const listener of listeners) listener(current);
  };
  const setPhase = (next: ForkSelfUpdatePhase) => {
    phase = next;
    emit();
  };

  const runBuild = async (target: Extract<ForkSelfUpdatePhase, { _tag: "Building" }>["target"]) => {
    if (building) return;
    building = true;
    deps.log(`building fork update ${shortSha(target.sha)}`);
    let zipPath: string | null = null;
    try {
      zipPath = await deps.build(target.sha);
    } catch (error) {
      deps.log(`fork build crashed: ${String(error)}`);
    } finally {
      building = false;
    }
    setPhase(planAfterBuild(target, zipPath));
    // The branch may have moved while building; a fresh check builds the new tip.
    if (inFlightCheck !== null) await inFlightCheck;
    await check();
  };

  const runCheck = async () => {
    checking = true;
    if (phase._tag === "Idle") emit();
    let probe: ForkSourceProbe = { _tag: "NotARepo" };
    try {
      probe = await deps.probe();
    } catch (error) {
      deps.log(`fork update check failed: ${String(error)}`);
    }
    checking = false;
    checkedAt = deps.now();
    const tip = probe._tag === "Behind" ? probe.tip : null;
    if (tip !== null && phase._tag !== "Building" && phase._tag !== "Ready") {
      const finished = await deps.readFinishedBuild().catch(() => null);
      if (finished !== null && finished.sha === tip.sha) {
        setPhase({ _tag: "Ready", target: tip, zipPath: finished.zipPath });
        return;
      }
    }
    const plan = planAfterCheck(phase, tip, await deps.autoBuild().catch(() => true));
    setPhase(plan.phase);
    if (plan.build && plan.phase._tag === "Building") void runBuild(plan.phase.target);
  };

  const check = (): Promise<void> => {
    inFlightCheck ??= runCheck().finally(() => {
      inFlightCheck = null;
    });
    return inFlightCheck;
  };

  return {
    state,
    subscribe: (listener: (state: DesktopUpdateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    check,
    /** The update button on an available or failed update. */
    build: () => {
      const plan = planManualBuild(phase);
      if (!plan.build || plan.phase._tag !== "Building") return false;
      setPhase(plan.phase);
      void runBuild(plan.phase.target);
      return true;
    },
    install: async (expectedVersion?: string) => {
      if (phase._tag !== "Ready") return false;
      if (expectedVersion !== undefined && expectedVersion !== shortSha(phase.target.sha)) {
        return false;
      }
      deps.log(`installing fork update ${shortSha(phase.target.sha)}`);
      await deps.installAndQuit(phase.zipPath);
      return true;
    },
  };
}

export type ForkSelfUpdater = ReturnType<typeof createForkSelfUpdater>;
