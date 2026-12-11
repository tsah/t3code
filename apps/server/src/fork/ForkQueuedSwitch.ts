/**
 * Fork-only: `t3_thread_configure` with `whenIdle: true` saves a provider or model switch that
 * the thread's background agents or commands would block, and applies it once they are done.
 * See docs/user/queued-switch.md.
 */
import {
  CommandId,
  type ModelSelection,
  type MilestoneEvent,
  ModelSelection as ModelSelectionSchema,
  type ThreadId,
} from "@t3tools/contracts";
import { modelSelectionCommandType } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";

const RETRY_EVERY = Duration.minutes(1);
/** A run that just ended may still be closing its session. */
const AFTER_RUN_DELAY = Duration.seconds(5);

export class ForkQueuedSwitch extends Context.Service<
  ForkQueuedSwitch,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Saves the switch, replacing an earlier one for the thread. */
    readonly queue: (input: {
      readonly threadId: ThreadId;
      readonly modelSelection: ModelSelection;
    }) => Effect.Effect<void>;
    readonly cancel: (threadId: ThreadId) => Effect.Effect<void>;
    /** Tries every saved switch once; `start` runs it after each run and every minute. */
    readonly applyDue: Effect.Effect<void>;
  }
>()("t3/fork/ForkQueuedSwitch") {}

const BACKGROUND_REFUSAL = "background agents or commands";

/** Whether a dispatch failed only because background work would end; matched on upstream's text. */
export const isBackgroundWorkRefusal = (error: unknown): boolean => {
  const seen = new Set<unknown>();
  const walk = (value: unknown): boolean => {
    if (value === null || value === undefined || seen.has(value)) return false;
    if (typeof value === "string") return value.includes(BACKGROUND_REFUSAL);
    if (typeof value !== "object") return false;
    seen.add(value);
    const record = value as Record<string, unknown>;
    return [record.cause, record.message, record.detail, record.error].some(walk);
  };
  return walk(error);
};

const decodeSelection = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelectionSchema));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_queued_switch (
      thread_id TEXT PRIMARY KEY,
      model_selection TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `.pipe(Effect.orDie);

  const warnOnFailure = <A, E>(label: string, effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.asVoid,
      Effect.catchCause((cause) => Effect.logWarning(label, cause)),
    );

  const queue: ForkQueuedSwitch["Service"]["queue"] = (input) =>
    warnOnFailure(
      "fork.queued-switch.queue-failed",
      DateTime.now.pipe(
        Effect.flatMap(
          (now) => sql`
            INSERT INTO fork_queued_switch (thread_id, model_selection, created_at)
            VALUES (${input.threadId}, ${JSON.stringify(input.modelSelection)}, ${DateTime.formatIso(now)})
            ON CONFLICT (thread_id) DO UPDATE SET
              model_selection = excluded.model_selection,
              created_at = excluded.created_at
          `,
        ),
      ),
    );

  const cancel: ForkQueuedSwitch["Service"]["cancel"] = (threadId) =>
    warnOnFailure(
      "fork.queued-switch.cancel-failed",
      sql`DELETE FROM fork_queued_switch WHERE thread_id = ${threadId}`,
    );

  const applyOne = Effect.fn("ForkQueuedSwitch.applyOne")(function* (
    threads: ThreadManagementService.ThreadManagementService["Service"],
    row: { readonly thread_id: string; readonly model_selection: string },
  ) {
    const threadId = row.thread_id as ThreadId;
    const modelSelection = decodeSelection(row.model_selection);
    const shell = yield* threads.getThreadShell(threadId);
    if (modelSelection._tag === "None" || shell === null || shell.deletedAt !== null) {
      return yield* cancel(threadId);
    }
    // A turn is running: wait for it to end rather than switch under it.
    if (shell.activeRunId !== null) return;
    const dispatched = yield* threads
      .dispatch({
        type: modelSelectionCommandType(shell.providerInstanceId, modelSelection.value),
        threadId,
        commandId: CommandId.make(
          `fork-queued-switch:${threadId}:${DateTime.toEpochMillis(yield* DateTime.now)}`,
        ),
        modelSelection: modelSelection.value,
      })
      .pipe(Effect.result);
    if (dispatched._tag === "Failure") {
      if (isBackgroundWorkRefusal(dispatched.failure)) return;
      yield* Effect.logWarning("fork.queued-switch.failed", {
        threadId,
        error: dispatched.failure,
      });
    }
    yield* cancel(threadId);
  });

  // One sweep at a time, so a switch is never dispatched twice.
  const sweeps = Semaphore.makeUnsafe(1);

  const applyDue: ForkQueuedSwitch["Service"]["applyDue"] = Effect.gen(function* () {
    const threads = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
    if (threads._tag === "None") return;
    const rows = yield* sql<{ readonly thread_id: string; readonly model_selection: string }>`
      SELECT thread_id, model_selection FROM fork_queued_switch ORDER BY created_at
    `;
    for (const row of rows) {
      yield* applyOne(threads.value, row).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("fork.queued-switch.apply-failed", { threadId: row.thread_id, cause }),
        ),
      );
    }
  }).pipe(
    sweeps.withPermits(1),
    Effect.catchCause((cause) => Effect.logWarning("fork.queued-switch.sweep-failed", cause)),
    Effect.withSpan("ForkQueuedSwitch.applyDue"),
  );

  const start: ForkQueuedSwitch["Service"]["start"] = Effect.fn("ForkQueuedSwitch.start")(
    function* () {
      const scope = yield* Effect.scope;
      yield* applyDue.pipe(
        Effect.delay(RETRY_EVERY),
        Effect.repeat(Schedule.spaced(RETRY_EVERY)),
        Effect.forkIn(scope),
      );
      const hub = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);
      if (hub._tag === "None") return;
      const milestones = yield* hub.value.subscribe({ types: ["thread.run_settled"] });
      yield* forkParked(
        Stream.runForEach(milestones, (_event: MilestoneEvent) =>
          applyDue.pipe(Effect.delay(AFTER_RUN_DELAY), Effect.forkIn(scope), Effect.asVoid),
        ),
      );
    },
  );

  return ForkQueuedSwitch.of({ start, queue, cancel, applyDue });
});

export const layer = Layer.effect(ForkQueuedSwitch, make);

export const layerReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* (yield* ForkQueuedSwitch).start();
  }),
);

/** Best effort: without the service a queued switch is refused as before. */
export const queueIfAvailable = (input: {
  readonly threadId: ThreadId;
  readonly modelSelection: ModelSelection;
}) =>
  Effect.serviceOption(ForkQueuedSwitch).pipe(
    Effect.flatMap((service) =>
      service._tag === "Some" ? Effect.as(service.value.queue(input), true) : Effect.succeed(false),
    ),
  );

export const cancelIfAvailable = (threadId: ThreadId) =>
  Effect.serviceOption(ForkQueuedSwitch).pipe(
    Effect.flatMap((service) =>
      service._tag === "Some" ? service.value.cancel(threadId) : Effect.void,
    ),
  );
