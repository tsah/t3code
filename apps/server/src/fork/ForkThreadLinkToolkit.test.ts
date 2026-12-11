// oxlint-disable t3code/no-mock-soup-in-tests -- Fork test written before upstream banned mocks; move to Story when it next changes.
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ForkThreadLinks from "./ForkThreadLinks.ts";
import * as ForkThreadLinkToolkit from "./ForkThreadLinkToolkit.ts";

const lead = ThreadId.make("thread:lead");
const worker = ThreadId.make("thread:worker");
const sub = ThreadId.make("thread:sub");

const layer = McpToolAccess.HandlersLayer.layer(ForkThreadLinkToolkit.layer).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      ForkThreadLinks.layer.pipe(Layer.provide(Layer.fresh(SqlitePersistence.layerMemory))),
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:fork-links"),
        requestNamespace: "provider:fork-links",
        thread: {
          threadId: lead,
          providerSessionId: "provider:fork-links",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(
            threadId === sub
              ? {
                  ...liveThreadShell(sub),
                  lineage: {
                    rootThreadId: lead,
                    parentThreadId: lead,
                    relationshipToParent: "subagent",
                  },
                }
              : threadId === lead || threadId === worker
                ? liveThreadShell(threadId)
                : null,
          ),
      }),
    ),
  ),
);

it.effect("t3_thread_attach and t3_thread_detach re-parent fork links only", () =>
  Effect.gen(function* () {
    const toolkit = yield* ForkThreadLinkToolkit.ForkThreadLinkToolkit;
    const call = <Name extends "t3_thread_attach" | "t3_thread_detach">(
      name: Name,
      params: Parameters<typeof toolkit.handle<Name>>[1],
    ) =>
      toolkit.handle(name, params).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((results) => results.at(-1)!),
      );
    const links = yield* ForkThreadLinks.ForkThreadLinks;

    const attached = yield* call("t3_thread_attach", {
      childThreadId: worker,
      parentThreadId: lead,
    });
    expect(attached.isFailure).toBe(false);
    expect(attached.result).toMatchObject({
      link: { childThreadId: worker, parentThreadId: lead, kind: "attached" },
    });
    // What t3_thread_list and t3_thread_read show as launchParent.
    expect((yield* links.parentsOf([worker])).get(worker)).toEqual({
      threadId: lead,
      kind: "attached",
    });

    const upstream = yield* call("t3_thread_attach", {
      childThreadId: sub,
      parentThreadId: worker,
    });
    expect(upstream.isFailure).toBe(true);
    expect(upstream.result).toMatchObject({ code: "invalid_request" });
    const cycle = yield* call("t3_thread_attach", { childThreadId: lead, parentThreadId: sub });
    expect(cycle.result).toMatchObject({ code: "invalid_request" });
    const missing = yield* call("t3_thread_attach", {
      childThreadId: ThreadId.make("thread:missing"),
      parentThreadId: lead,
    });
    expect(missing.result).toMatchObject({ code: "thread_not_found" });

    expect((yield* call("t3_thread_detach", { childThreadId: worker })).result).toEqual({
      detached: true,
    });
    expect((yield* call("t3_thread_detach", { childThreadId: worker })).result).toEqual({
      detached: false,
    });
    expect(yield* links.list).toEqual([]);
  }).pipe(Effect.provide(layer)),
);
