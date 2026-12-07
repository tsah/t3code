/**
 * Fork-only: when a run on an opted-in thread stops on a usage limit, a new thread on the next
 * instance in the chain continues in the same workspace. Reacts to upstream's domain events, so
 * no adapter or orchestrator code changes.
 */
import {
  CommandId,
  forkUsageTakeoverEnabledFor,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { resolveRuntimeMode } from "../mcp/delegatedTaskModes.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ForkThreadLinks from "./ForkThreadLinks.ts";
import { buildHandoverReport, pickTakeoverTarget, type TakeoverPick } from "./UsageTakeoverPlan.ts";

export type TakeoverOutcome =
  | {
      readonly type: "launched";
      readonly threadId: ThreadId;
      readonly instanceId: ProviderInstanceId;
      readonly model: string;
      /** The successor already existed: this run was handed over before. */
      readonly replayed: boolean;
    }
  | { readonly type: "exhausted"; readonly skipped: TakeoverPick["skipped"] }
  | {
      readonly type: "skipped";
      readonly reason: "opted_out" | "not_found" | "not_top_level" | "not_usage_limited";
    }
  | { readonly type: "failed"; readonly message: string };

export class ForkUsageTakeover extends Context.Service<
  ForkUsageTakeover,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /**
     * Hands a thread whose latest run stopped on a usage limit to the next instance. Safe to
     * repeat: one limited run gets at most one successor. `ignoreOptIn` is for an explicit
     * request (a tool or a person), which needs no opt-in.
     */
    readonly takeOver: (
      threadId: ThreadId,
      options?: { readonly ignoreOptIn?: boolean },
    ) => Effect.Effect<TakeoverOutcome>;
  }
>()("t3/fork/ForkUsageTakeover") {}

const TAKEOVER_SUFFIX = " (takeover)";
const MAX_LINEAGE = 16;

/** One successor per limited run, so its ids are derived from the run. */
export const successorIds = (threadId: ThreadId, runId: string) => {
  const key = `fork-takeover:${threadId}:${runId}`;
  return {
    commandId: CommandId.make(key),
    threadId: ThreadId.make(key),
    messageId: MessageId.make(`${key}:handover`),
  };
};

const providerLabel = (provider: ServerProvider | undefined, instanceId: ProviderInstanceId) =>
  provider?.displayName ?? instanceId;

const modelLabel = (provider: ServerProvider | undefined, slug: string) =>
  provider?.models.find((model) => model.slug === slug)?.name ?? slug;

/**
 * Test hook: with this set, a run whose message contains its value counts as limited when it
 * ends, so a free provider such as Replay (dev) can try a takeover. Unset in normal use.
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
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const links = yield* ForkThreadLinks.ForkThreadLinks;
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

  /** Instances earlier successors in this line already used, so a takeover never loops. */
  const lineageInstances = Effect.fn("ForkUsageTakeover.lineageInstances")(function* (
    thread: OrchestrationV2AppThread,
  ) {
    const tried = new Set<ProviderInstanceId>([thread.providerInstanceId]);
    let cursor = thread.id;
    for (let depth = 0; depth < MAX_LINEAGE; depth++) {
      const parent = (yield* links
        .parentsOf([cursor])
        .pipe(Effect.orElseSucceed(() => new Map()))).get(cursor);
      if (parent === undefined || parent.kind !== "successor") break;
      const ancestor = yield* projections
        .findThread(parent.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (ancestor !== null) tried.add(ancestor.providerInstanceId);
      cursor = parent.threadId;
    }
    return tried;
  });

  const handOver = Effect.fn("ForkUsageTakeover.handOver")(function* (
    thread: OrchestrationV2AppThread,
    run: OrchestrationV2Run,
    failure: { readonly message: string; readonly resetAt?: string | null | undefined },
  ) {
    const settings = yield* settingsService.getSettings;
    const providers = yield* registry.getProviders;
    const fromProvider = providers.find((entry) => entry.instanceId === run.providerInstanceId);
    const fromLabel = `${providerLabel(fromProvider, run.providerInstanceId)} (${modelLabel(fromProvider, run.modelSelection.model)})`;
    const successor = successorIds(thread.id, run.id);

    const existing = yield* projections.findThread(successor.threadId);
    if (existing !== null) {
      // A retry after a crash between launch and link: finish the bookkeeping.
      yield* links.record({
        childThreadId: existing.id,
        parentThreadId: thread.id,
        kind: "successor",
      });
      return {
        type: "launched",
        threadId: existing.id,
        instanceId: existing.providerInstanceId,
        model: existing.modelSelection.model,
        replayed: true,
      } satisfies TakeoverOutcome;
    }

    const pick = pickTakeoverTarget({
      chain: settings.forkUsageTakeover?.chain ?? [],
      providers,
      current: run.modelSelection,
      tried: yield* lineageInstances(thread),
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

    const history = yield* projections.getThreadRecords(thread.id, ["messages", "checkpoints"], {
      messageRoles: ["user", "assistant"],
    });
    const changedFiles = [
      ...new Set(
        history.checkpoints
          .filter((checkpoint) => checkpoint.conversationOnly !== true)
          .toSorted(
            (left, right) =>
              DateTime.toEpochMillis(left.capturedAt) - DateTime.toEpochMillis(right.capturedAt),
          )
          .flatMap((checkpoint) => checkpoint.files.map((file) => file.path)),
      ),
    ];
    const report = buildHandoverReport({
      oldThreadTitle: thread.title,
      oldThreadLink: formatThreadLink({ environmentId: null, threadId: thread.id }, thread.title),
      fromLabel,
      toLabel,
      failureMessage: failure.message,
      resetAt: failure.resetAt ?? null,
      branch: thread.branch,
      worktreePath: thread.worktreePath,
      messages: history.messages
        .toSorted(
          (left, right) =>
            DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
        )
        .flatMap((message) =>
          message.role === "system" ? [] : [{ role: message.role, text: message.text }],
        ),
      changedFiles,
    });

    const runtimeMode = yield* resolveRuntimeMode(thread.runtimeMode, undefined, {
      modelSelection,
      supportedRuntimeModes: provider.supportedRuntimeModes,
    }).pipe(Effect.orElseSucceed(() => thread.runtimeMode));
    const baseTitle = thread.title.endsWith(TAKEOVER_SUFFIX)
      ? thread.title.slice(0, -TAKEOVER_SUFFIX.length)
      : thread.title;
    const launched = yield* launches.launch({
      commandId: successor.commandId,
      threadId: successor.threadId,
      projectId: thread.projectId,
      title: `${baseTitle}${TAKEOVER_SUFFIX}`,
      titleRenamed: true,
      modelSelection,
      runtimeMode,
      interactionMode: thread.interactionMode,
      ...(thread.toolOverrides === undefined ? {} : { toolOverrides: thread.toolOverrides }),
      workspaceStrategy:
        thread.worktreePath === null
          ? { type: "root" }
          : {
              type: "existing_worktree",
              worktreePath: thread.worktreePath,
              ...(thread.branch === null ? {} : { branch: thread.branch }),
            },
      initialMessage: { messageId: successor.messageId, text: report, attachments: [] },
      createdBy: "system",
      creationSource: "server",
    });
    yield* links.record({
      childThreadId: launched.threadId,
      parentThreadId: thread.id,
      kind: "successor",
    });
    // A thread opted in on its own passes that on, so its successor can hand over further.
    if (settings.forkUsageTakeover?.threads?.[thread.id] === "on")
      yield* settingsService
        .updateSettings({ forkUsageTakeover: { threads: { [launched.threadId]: "on" } } })
        .pipe(Effect.ignore);
    const newTitle = launched.projection.thread.title;
    yield* writeNotice(
      run,
      "Taken over",
      // Notices render as plain text, so the successor is named rather than linked.
      `${fromLabel} hit a usage limit. "${newTitle}" continues this work on ${toLabel}.`,
      "info",
    );
    return {
      type: "launched",
      threadId: launched.threadId,
      instanceId: provider.instanceId,
      model: modelSelection.model,
      replayed: launched.resumed,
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
      const run = latestExecutedRun(runs);
      if (run !== null && marker !== "" && run.status === "completed") {
        const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
          messageIds: [run.userMessageId],
        });
        // A handover quotes the old messages, marker included; it must not hand over again.
        const handover = run.userMessageId.startsWith("fork-takeover:");
        if (!handover && messages.some((message) => message.text.includes(marker)))
          return yield* handOver(thread, run, {
            message: `Simulated usage limit (${SIMULATE_ENV}).`,
          });
      }
      if (run === null || run.status !== "failed")
        return { type: "skipped", reason: "not_usage_limited" } satisfies TakeoverOutcome;
      const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemRunIds: [run.id],
      });
      const failure = latestRootProviderFailure(run, turnItems);
      if (failure?.class !== "usage_limit")
        return { type: "skipped", reason: "not_usage_limited" } satisfies TakeoverOutcome;
      return yield* handOver(thread, run, failure);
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
