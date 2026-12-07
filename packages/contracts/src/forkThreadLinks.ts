import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { IsoDateTime, ThreadId } from "./baseSchemas.ts";

/**
 * Fork-only: how a top-level thread came from another thread, outside upstream's lineage.
 * `launched`: an agent started it with `t3_thread_launch`. `successor`: it took over after
 * its parent stopped on a usage limit. `attached`: a user or agent hung it there by hand.
 * Stopping the parent never stops these threads.
 */
export const ForkThreadLinkKind = Schema.Literals(["launched", "successor", "attached"]);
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

/**
 * Why an attach was refused. `upstream`: the thread's parent comes from upstream lineage
 * (fork, subagent) or a delegation, which drive core behaviour and never change here.
 */
export const ForkThreadLinkRefusal = Schema.Literals(["self", "not_found", "cycle", "upstream"]);
export type ForkThreadLinkRefusal = typeof ForkThreadLinkRefusal.Type;

export class ForkThreadLinkRefusedError extends Schema.TaggedError<ForkThreadLinkRefusedError>()(
  "ForkThreadLinkRefusedError",
  {
    reason: ForkThreadLinkRefusal,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "self":
        return "A thread cannot be its own parent.";
      case "not_found":
        return `Thread ${this.threadId} does not exist in this environment.`;
      case "cycle":
        return `Thread ${this.threadId} is already under the thread being moved, so it cannot become its parent.`;
      case "upstream":
        return `Thread ${this.threadId} is a fork, subagent or delegated thread; that parent cannot change.`;
    }
  }
}

export const FORK_THREAD_LINKS_LIST_METHOD = "fork.threadLinks.list";
export const FORK_THREAD_LINKS_ATTACH_METHOD = "fork.threadLinks.attach";
export const FORK_THREAD_LINKS_DETACH_METHOD = "fork.threadLinks.detach";

/** Every fork thread link in the environment, for clients drawing the thread tree. */
export const WsForkThreadLinksListRpc = Rpc.make(FORK_THREAD_LINKS_LIST_METHOD, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ links: Schema.Array(ForkThreadLink) }),
  error: EnvironmentAuthorizationError,
});

export const ForkThreadLinksAttachInput = Schema.Struct({
  childThreadId: ThreadId,
  parentThreadId: ThreadId,
});
export type ForkThreadLinksAttachInput = typeof ForkThreadLinksAttachInput.Type;

/** Hangs a thread under another by hand, replacing any fork link it had. */
export const WsForkThreadLinksAttachRpc = Rpc.make(FORK_THREAD_LINKS_ATTACH_METHOD, {
  payload: ForkThreadLinksAttachInput,
  success: Schema.Struct({ link: ForkThreadLink }),
  error: Schema.Union([EnvironmentAuthorizationError, ForkThreadLinkRefusedError]),
});

export const ForkThreadLinksDetachInput = Schema.Struct({ childThreadId: ThreadId });
export type ForkThreadLinksDetachInput = typeof ForkThreadLinksDetachInput.Type;

/** Removes a thread's fork link, making it top level. `detached` is false when it had none. */
export const WsForkThreadLinksDetachRpc = Rpc.make(FORK_THREAD_LINKS_DETACH_METHOD, {
  payload: ForkThreadLinksDetachInput,
  success: Schema.Struct({ detached: Schema.Boolean }),
  error: EnvironmentAuthorizationError,
});
