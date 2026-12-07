import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { IsoDateTime, ThreadId } from "./baseSchemas.ts";

/**
 * Fork-only: how a top-level thread came from another thread, outside upstream's lineage.
 * `launched`: an agent started it with `t3_thread_launch`. `successor`: it took over after
 * its parent stopped on a usage limit. Stopping the parent never stops these threads.
 */
export const ForkThreadLinkKind = Schema.Literals(["launched", "successor"]);
export type ForkThreadLinkKind = typeof ForkThreadLinkKind.Type;

export const ForkLaunchParent = Schema.Struct({
  threadId: ThreadId,
  kind: ForkThreadLinkKind,
});
export type ForkLaunchParent = typeof ForkLaunchParent.Type;

export const ForkThreadLink = Schema.Struct({
  childThreadId: ThreadId,
  parentThreadId: ThreadId,
  kind: ForkThreadLinkKind,
  createdAt: IsoDateTime,
});
export type ForkThreadLink = typeof ForkThreadLink.Type;

export const FORK_THREAD_LINKS_LIST_METHOD = "fork.threadLinks.list";

/** Every fork thread link in the environment, for clients drawing the thread tree. */
export const WsForkThreadLinksListRpc = Rpc.make(FORK_THREAD_LINKS_LIST_METHOD, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ links: Schema.Array(ForkThreadLink) }),
  error: EnvironmentAuthorizationError,
});
