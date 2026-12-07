/**
 * Fork-only: when a run on an opted-in thread stops on a usage limit, the same thread switches to
 * the next instance in the chain through upstream's mid-thread switch, whose run carries the
 * portable context handoff, and a short message continues the work.
 */
import {
  CommandId,
  forkUsageTakeoverEnabledFor,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type RunId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  chainInstances,
  continuationMessageId,
  continuationText,
  continuedRunId,
  pickTakeoverTarget,
  type TakeoverPick,
} from "./UsageTakeoverPlan.ts";

export type TakeoverOutcome =
  | {
      readonly type: "switched";
      /** The continuation's run, on the new instance. */
      readonly runId: RunId;
      readonly instanceId: ProviderInstanceId;
      readonly model: string;
    }
  | { readonly type: "exhausted"; readonly skipped: TakeoverPick["skipped"] }
  | {
      readonly type: "skipped";
      readonly reason:
        | "opted_out"
        | "not_found"
        | "not_top_level"
        | "not_usage_limited"
        | "already_switched";
    }
  | { readonly type: "failed"; readonly message: string };

export class ForkUsageTakeover extends Context.Service<
  ForkUsageTakeover,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /**
     * Switches a thread whose latest run stopped on a usage limit to the next instance, in
     * place, and sends one message that continues the work. Safe to repeat: one limited run is
     * switched at most once. `ignoreOptIn` is for an explicit request, which needs no opt-in.
     */
    readonly takeOver: (
      threadId: ThreadId,
      options?: { readonly ignoreOptIn?: boolean },
    ) => Effect.Effect<TakeoverOutcome>;
  }
>()("t3/fork/ForkUsageTakeover") {}

const providerLabel = (provider: ServerProvider | undefined, instanceId: ProviderInstanceId) =>
  provider?.displayName ?? instanceId;

const modelLabel = (provider: ServerProvider | undefined, slug: string) =>
  provider?.models.find((model) => model.slug === slug)?.name ?? slug;

const errorText = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "message" in error &&
  typeof error.message === "string"
    ? error.message
    : String(error);

/**
 * Test hook: with this set, a completed run whose message someone sent contains its value counts
 * as limited, so a free provider such as Replay (dev) can try a takeover. Unset in normal use.
 */
const SIMULATE_ENV = "T3CODE_FORK_TAKEOVER_SIMULATE";
const simulateMarker = Config.String(SIMULATE_ENV).pipe(Config.withDefault(""));

/** Whether an event can mean a run stopped on a usage limit. */
const mayEndOnLimit = (event: OrchestrationV2DomainEvent, simulating: boolean): boolean =>
  (event.type === "run.updated" &&
    (event.payload.status === "failed" || (simulating && event.payload.status === "completed"))) ||
  (event.type === "turn-item.updated" &&
    event.payload.type === "error" &&
    event.payload.failure.class === "usage_limit");

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const marker = (yield* simulateMarker).trim();

  const writeNotice = Effect.fn("ForkUsageTakeover.writeNotice")(
    function* (run: OrchestrationV2Run, title: string, message: string, level: "info" | "warning") {
      const now = yield* DateTime.now;
      const commandId = CommandId.make(`fork-takeover-notice:${run.threadId}:${run.id}`);
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId: run.threadId, commandId }),
            type: "turn-item.updated",
            threadId: run.threadId,
            runId: run.id,
            ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: {
              // One notice per run: a later outcome replaces an earlier one.
              id: ids.derive.runSignalTurnItem({ runId: run.id, signal: "fork-usage-takeover" }),
              threadId: run.threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position.
              ordinal: 0,
              status: "completed",
              title,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              message,
              level,
            },
          },
        ],
      });
    },
    (effect) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("fork.usage-takeover.notice-failed", { cause }),
        ),
      ),
  );

  const handOver = Effect.fn("ForkUsageTakeover.handOver")(function* (
    thread: OrchestrationV2AppThread,
    run: OrchestrationV2Run,
    runs: ReadonlyArray<OrchestrationV2Run>,
  ) {
    const settings = yield* settingsService.getSettings;
    const providers = yield* registry.getProviders;
    const fromProvider = providers.find((entry) => entry.instanceId === run.providerInstanceId);
    const fromLabel = `${providerLabel(fromProvider, run.providerInstanceId)} (${modelLabel(fromProvider, run.modelSelection.model)})`;

    const pick = pickTakeoverTarget({
      chain: settings.forkUsageTakeover?.chain ?? [],
      providers,
      current: run.modelSelection,
      tried: chainInstances(thread.id, runs, run),
      enabledForProject: (instanceId) =>
        resolveProjectProviderInstanceEnabled(settings, thread.projectId, instanceId),
      now: DateTime.toEpochMillis(yield* DateTime.now),
    });
    if (pick.target === null) {
      const reasons = pick.skipped
        .map(({ instanceId, reason }) => `${instanceId}: ${reason.replaceAll("_", " ")}`)
        .join(", ");
      yield* writeNotice(
        run,
        "No takeover possible",
        `${fromLabel} hit a usage limit, and no other provider instance could continue this thread${reasons ? ` (${reasons})` : ""}.`,
        "warning",
      );
      return { type: "exhausted", skipped: pick.skipped } satisfies TakeoverOutcome;
    }
    const { provider, modelSelection } = pick.target;
    const toLabel = `${providerLabel(provider, provider.instanceId)} (${modelLabel(provider, modelSelection.model)})`;

    // Upstream's mid-thread switch, as the composer sends it: a message naming another
    // instance's model moves the thread there, and its run starts with the portable context
    // handoff. Ids come from the limited run, so a repeat replays rather than sends again.
    const messageId = continuationMessageId(thread.id, run.id);
    const sent = yield* threads
      .sendToThread({
        projectId: thread.projectId,
        commandId: CommandId.make(messageId),
        threadId: thread.id,
        messageId,
        text: continuationText({ threadId: thread.id, fromLabel, toLabel }),
        attachments: [],
        modelSelection,
        mode: "auto",
        // Shown as T3 Code's, like upstream's own resume after a usage limit.
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(Effect.result);
    if (sent._tag === "Failure") {
      yield* Effect.logWarning("fork.usage-takeover.switch-failed", {
        threadId: thread.id,
        error: sent.failure,
      });
      yield* writeNotice(
        run,
        "Takeover failed",
        `${fromLabel} hit a usage limit, and switching to ${toLabel} failed: ${errorText(sent.failure)}`,
        "warning",
      );
      return {
        type: "failed",
        message: "The switch failed; see the server log.",
      } satisfies TakeoverOutcome;
    }
    yield* writeNotice(
      run,
      "Switched provider",
      `${fromLabel} hit a usage limit, so this thread switched to ${toLabel} and continues there.`,
      "info",
    );
    return {
      type: "switched",
      runId: sent.success.run.id,
      instanceId: provider.instanceId,
      model: modelSelection.model,
    } satisfies TakeoverOutcome;
  });

  const takeOver: ForkUsageTakeover["Service"]["takeOver"] = Effect.fn(
    "ForkUsageTakeover.takeOver",
  )(
    function* (threadId, options) {
      if (options?.ignoreOptIn !== true) {
        const settings = yield* settingsService.getSettings;
        if (!forkUsageTakeoverEnabledFor(settings.forkUsageTakeover, threadId))
          return { type: "skipped", reason: "opted_out" } satisfies TakeoverOutcome;
      }
      const thread = yield* projections.findThread(threadId);
      if (thread === null || thread.archivedAt !== null || thread.deletedAt !== null)
        return { type: "skipped", reason: "not_found" } satisfies TakeoverOutcome;
      // Subagents and workflow steps belong to their parent, which decides what happens next.
      if (thread.lineage.parentThreadId !== null || thread.workflowRun !== undefined)
        return { type: "skipped", reason: "not_top_level" } satisfies TakeoverOutcome;
      const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
      // After a switch the continuation's run is the latest, so a late event finds nothing here.
      const run = latestExecutedRun(runs);
      if (run === null)
        return { type: "skipped", reason: "not_usage_limited" } satisfies TakeoverOutcome;
      const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
        messageIds: [continuationMessageId(threadId, run.id), run.userMessageId],
      });
      if (messages.some((message) => message.id === continuationMessageId(threadId, run.id)))
        return { type: "skipped", reason: "already_switched" } satisfies TakeoverOutcome;
      // Only a message someone sent can simulate a limit; a continuation never does.
      if (
        marker !== "" &&
        run.status === "completed" &&
        continuedRunId(threadId, run.userMessageId) === null &&
        messages.some(
          (message) => message.id === run.userMessageId && message.text.includes(marker),
        )
      )
        return yield* handOver(thread, run, runs);
      if (run.status !== "failed")
        return { type: "skipped", reason: "not_usage_limited" } satisfies TakeoverOutcome;
      const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemRunIds: [run.id],
      });
      if (latestRootProviderFailure(run, turnItems)?.class !== "usage_limit")
        return { type: "skipped", reason: "not_usage_limited" } satisfies TakeoverOutcome;
      return yield* handOver(thread, run, runs);
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("fork.usage-takeover.failed", { threadId, cause }).pipe(
            Effect.as({
              type: "failed",
              message: "The takeover failed; see the server log.",
            } satisfies TakeoverOutcome),
          ),
        ),
      ),
  );

  const handle: ForkUsageTakeover["Service"]["handle"] = (event) =>
    mayEndOnLimit(event, marker !== "")
      ? takeOver(event.threadId).pipe(Effect.asVoid)
      : Effect.void;

  const start: ForkUsageTakeover["Service"]["start"] = Effect.fn("ForkUsageTakeover.start")(
    function* () {
      // Per thread, so the run's failure and its error item cannot both start a takeover.
      const reactions = yield* KeyedLock.makeRunner<ThreadId>();
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, (event) =>
          mayEndOnLimit(event, marker !== "")
            ? reactions.run(event.threadId, handle(event))
            : Effect.void,
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("fork.usage-takeover.event-stream-failed", { cause }),
          ),
        ),
      );
    },
  );

  return ForkUsageTakeover.of({ start, handle, takeOver });
});

export const layer = Layer.effect(ForkUsageTakeover, make);

/** Starts the reactor with the server. */
export const layerReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* (yield* ForkUsageTakeover).start();
  }),
).pipe(Layer.provide(layer));
