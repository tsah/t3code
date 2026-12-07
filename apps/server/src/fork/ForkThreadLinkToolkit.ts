/**
 * Fork-only: MCP tools that re-parent threads in the fork's own thread links. Upstream
 * lineage and delegations stay read-only; see ForkThreadLinks.attach.
 */
import {
  ForkThreadLink,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ThreadId,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { unavailable } from "../mcp/threadAccess.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ForkThreadLinks from "./ForkThreadLinks.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

const ThreadAttachTool = Tool.make("t3_thread_attach", {
  ...shared,
  description:
    "Show a thread under another in the thread tree (its launch parent, as `launchParent`), replacing its old one. Display only: stopping either never stops the other. Not for subagent, fork, or delegated threads.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    childThreadId: ThreadId,
    parentThreadId: ThreadId,
  }),
  success: Schema.Struct({ link: ForkThreadLink }),
})
  .annotate(Tool.Title, "Attach a T3 thread under another")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const ThreadDetachTool = Tool.make("t3_thread_detach", {
  ...shared,
  description:
    "Remove a thread's `launchParent`, making it top level in the thread tree. `detached` is false when it had none.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    childThreadId: ThreadId,
  }),
  success: Schema.Struct({ detached: Schema.Boolean }),
})
  .annotate(Tool.Title, "Detach a T3 thread from its launch parent")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ForkThreadLinkToolkit = Toolkit.make(ThreadAttachTool, ThreadDetachTool);

const linksService = Effect.serviceOption(ForkThreadLinks.ForkThreadLinks).pipe(
  Effect.flatMap((links) =>
    links._tag === "Some" ? Effect.succeed(links.value) : Effect.fail(unavailable()),
  ),
);

export const layer = McpToolAccess.toLayer(ForkThreadLinkToolkit, {
  t3_thread_attach: McpToolAccess.writesThreads(
    (input) => [input.childThreadId, input.parentThreadId],
    (input) =>
      Effect.gen(function* () {
        const links = yield* linksService;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const link = yield* links
          .attach(
            { childThreadId: input.childThreadId, parentThreadId: input.parentThreadId },
            ForkThreadLinks.threadLookupFrom(threads.getThreadShell),
          )
          .pipe(
            Effect.catchTags({
              ForkThreadLinkError: () => Effect.fail(unavailable()),
              ForkThreadLinkRefusedError: (error) =>
                Effect.fail(
                  new OrchestratorMcpFailure({
                    code: error.reason === "not_found" ? "thread_not_found" : "invalid_request",
                    message: error.message,
                  }),
                ),
            }),
          );
        return { link };
      }),
  ),
  t3_thread_detach: McpToolAccess.writesThreads(
    (input) => [input.childThreadId],
    (input) =>
      Effect.gen(function* () {
        const links = yield* linksService;
        const detached = yield* links
          .detach(input.childThreadId)
          .pipe(Effect.mapError(() => unavailable()));
        return { detached };
      }),
  ),
});
