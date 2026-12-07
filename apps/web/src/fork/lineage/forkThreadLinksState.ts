import { WS_METHODS, type EnvironmentId, type ForkThreadLink } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentQueryDataAtom } from "../../state/query";
import { environmentThreadShells } from "../../state/threads";

/**
 * Fork-only. Links are not pushed: the list rereads whenever the view mounts and whenever the
 * environment's set of threads changes, which is when a new link can appear.
 */
export const forkThreadLinksList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fork-thread-links:list",
  tag: WS_METHODS.forkThreadLinksList,
  staleTimeMs: 0,
  refreshTrigger: ({ environmentId }) =>
    environmentThreadShells.environmentThreadRefsAtom(environmentId),
});

/**
 * Every listed environment's fork links, keyed by the environment ids joined with newlines. An
 * environment whose server lacks the RPC (upstream T3 Code) fails its query and adds no links.
 */
export const forkThreadLinksByEnvironment = Atom.family((environmentIds: string) =>
  Atom.make((get) => {
    const result = new Map<EnvironmentId, ReadonlyArray<ForkThreadLink>>();
    if (environmentIds === "") return result;
    for (const environmentId of environmentIds.split("\n") as EnvironmentId[]) {
      const data = get(environmentQueryDataAtom(forkThreadLinksList({ environmentId, input: {} })));
      if (data !== null) result.set(environmentId, data.links);
    }
    return result;
  }).pipe(Atom.withLabel("fork-thread-links:by-environment")),
);

/** Fork-only: hang a thread under another by hand. */
export const forkThreadLinkAttach = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork-thread-links:attach",
  tag: WS_METHODS.forkThreadLinksAttach,
});

/** Fork-only: make a thread top level again. */
export const forkThreadLinkDetach = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork-thread-links:detach",
  tag: WS_METHODS.forkThreadLinksDetach,
});
