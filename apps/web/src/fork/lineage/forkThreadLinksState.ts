import { WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../../connection/runtime";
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
