/**
 * Fork-only: what launched threads tell the thread that launched them reaches it as one message
 * at most every 5 minutes, and waits while the user is writing there. See
 * docs/user/launched-thread-reports.md. Each delivered batch leaves a row in `fork_child_batches`.
 */
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";

const BATCH_WINDOW = Duration.minutes(5);
const USER_HOLD = Duration.minutes(5);
const TICK = Duration.seconds(15);

export interface ChildEvent {
  /** Stable per event, so a repeat is recorded once. */
  readonly id: string;
  readonly parentThreadId: ThreadId;
  /** The parent itself for an Inbox card the user dismissed. */
  readonly childThreadId: ThreadId;
  readonly childTitle: string;
  /** The event's own first line, e.g. `[T3 child idle] …`. */
  readonly heading: string;
  readonly body: string;
  /** Waits on the user or is blocked: skips the window, never the user hold. */
  readonly urgent: boolean;
}

export class ForkChildBatch extends Context.Service<
  ForkChildBatch,
  {
    readonly enqueue: (event: ChildEvent) => Effect.Effect<void>;
    /** Delivers every batch that is due now. */
    readonly flushDue: Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/fork/ForkChildBatch") {}

interface EventRow {
  readonly id: string;
  readonly parentThreadId: string;
  readonly childThreadId: string;
  readonly childTitle: string;
  readonly heading: string;
  readonly body: string;
  readonly at: string;
  readonly urgent: number;
}

const clock = (iso: string) => `${iso.slice(11, 19)} UTC`;

const fromInbox = (row: EventRow) => row.childThreadId === row.parentThreadId;

const batchText = (rows: ReadonlyArray<EventRow>, link: (row: EventRow) => string): string => {
  const first = rows[0]!;
  const last = rows.at(-1)!;
  const span = first.at === last.at ? clock(first.at) : `${clock(first.at)} – ${clock(last.at)}`;
  const count = rows.length === 1 ? "1 update" : `${rows.length} updates`;
  if (rows.every(fromInbox)) {
    return [
      ...rows.flatMap((row) => [row.heading, row.body.trim(), ""]),
      "(Sent by T3 Code for cards the user dismissed. No reply is needed.)",
    ].join("\n");
  }
  const from = rows.some(fromInbox)
    ? "threads you launched and your Inbox cards"
    : "threads you launched";
  const parts = [`[T3 child updates] ${count} from ${from}, ${span}`];
  rows.forEach((row, index) => {
    parts.push(
      "",
      `── ${index + 1}. ${clock(row.at)} · ${link(row)}`,
      row.heading,
      ...(row.body.trim() === "" ? [] : ["", row.body.trim()]),
    );
  });
  parts.push(
    "",
    "(Sent by T3 Code, which gathers what threads you launched report into one message at most every 5 minutes.)",
  );
  return parts.join("\n");
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_child_batch_events (
      id TEXT PRIMARY KEY,
      parent_thread_id TEXT NOT NULL,
      child_thread_id TEXT NOT NULL,
      child_title TEXT NOT NULL,
      heading TEXT NOT NULL,
      body TEXT NOT NULL,
      at TEXT NOT NULL,
      urgent INTEGER NOT NULL,
      batch_id TEXT
    )
  `.pipe(Effect.orDie);
  yield* sql`
    CREATE INDEX IF NOT EXISTS fork_child_batch_events_pending
    ON fork_child_batch_events (parent_thread_id, at) WHERE batch_id IS NULL
  `.pipe(Effect.orDie);
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_child_batches (
      id TEXT PRIMARY KEY,
      parent_thread_id TEXT NOT NULL,
      event_count INTEGER NOT NULL,
      first_event_at TEXT NOT NULL,
      last_event_at TEXT NOT NULL,
      delivered_at TEXT NOT NULL,
      held INTEGER NOT NULL,
      urgent INTEGER NOT NULL,
      outcome TEXT NOT NULL
    )
  `.pipe(Effect.orDie);

  const enqueue: ForkChildBatch["Service"]["enqueue"] = Effect.fn("ForkChildBatch.enqueue")(
    function* (event) {
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO fork_child_batch_events
          (id, parent_thread_id, child_thread_id, child_title, heading, body, at, urgent)
        VALUES (${event.id}, ${event.parentThreadId}, ${event.childThreadId}, ${event.childTitle},
          ${event.heading}, ${event.body}, ${at}, ${event.urgent ? 1 : 0})
        ON CONFLICT (id) DO NOTHING
      `;
      if (event.urgent) yield* flushParent(event.parentThreadId);
    },
    Effect.catchCause((cause) => Effect.logError("fork.child-batch.enqueue-failed", cause)),
  );

  const flushParent = Effect.fn("ForkChildBatch.flushParent")(function* (parentThreadId: string) {
    const threads = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
    if (threads._tag === "None") return yield* Effect.logWarning("fork.child-batch.no-threads");
    const rows = yield* sql<EventRow>`
      SELECT id, parent_thread_id AS "parentThreadId", child_thread_id AS "childThreadId", child_title AS "childTitle", heading, body,
        at, urgent
      FROM fork_child_batch_events
      WHERE parent_thread_id = ${parentThreadId} AND batch_id IS NULL
      ORDER BY at, rowid
    `;
    if (rows.length === 0) return;
    const now = yield* DateTime.now;
    const firstUrgent = rows.find((row) => row.urgent === 1);
    const baseDue = DateTime.makeUnsafe(
      firstUrgent === undefined
        ? Date.parse(rows[0]!.at) + Duration.toMillis(BATCH_WINDOW)
        : Date.parse(firstUrgent.at),
    );
    const parent = yield* threads.value.getThreadShell(parentThreadId as ThreadId);
    const gone = parent === null || parent.deletedAt !== null || parent.archivedAt !== null;
    const userAt = gone ? null : (parent.latestUserAuthoredMessageAt ?? null);
    const holdUntil = userAt === null ? null : DateTime.addDuration(userAt, USER_HOLD);
    const held = holdUntil !== null && DateTime.isGreaterThan(holdUntil, baseDue);
    const due = held ? holdUntil : baseDue;
    if (!gone && DateTime.isLessThan(now, due)) return;

    // The ids name the events, so a retry after a crash replays the same message.
    const batchId = `${rows[0]!.id}+${rows.length}`;
    if (!gone) {
      const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
      const environmentId =
        environment._tag === "Some" ? yield* environment.value.getEnvironmentId : null;
      const link = (row: EventRow) =>
        fromInbox(row)
          ? row.childTitle
          : environmentId === null
            ? `${row.childTitle} (${row.childThreadId})`
            : formatThreadLink(
                { environmentId, threadId: row.childThreadId as ThreadId },
                row.childTitle,
              );
      const senders = new Set(rows.map((row) => row.childThreadId));
      const id = `fork-child-batch:${batchId}`;
      yield* threads.value.sendToThread({
        projectId: parent.projectId,
        commandId: CommandId.make(id),
        threadId: parent.id,
        messageId: MessageId.make(id),
        ...(senders.size === 1 && !fromInbox(rows[0]!)
          ? { senderThreadId: rows[0]!.childThreadId as ThreadId }
          : {}),
        text: batchText(rows, link),
        attachments: [],
        mode: "auto",
        createdBy: "agent",
        creationSource: "server",
      });
    }
    const deliveredAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const row of rows) {
          yield* sql`UPDATE fork_child_batch_events SET batch_id = ${batchId} WHERE id = ${row.id}`;
        }
        yield* sql`
          INSERT INTO fork_child_batches (id, parent_thread_id, event_count, first_event_at,
            last_event_at, delivered_at, held, urgent, outcome)
          VALUES (${batchId}, ${parentThreadId}, ${rows.length}, ${rows[0]!.at}, ${rows.at(-1)!.at},
            ${deliveredAt}, ${held ? 1 : 0}, ${firstUrgent === undefined ? 0 : 1},
            ${gone ? "parent_gone" : "delivered"})
          ON CONFLICT (id) DO NOTHING
        `;
      }),
    );
  });

  const flushDue: ForkChildBatch["Service"]["flushDue"] = Effect.gen(function* () {
    const parents = yield* sql<{ readonly parentThreadId: string }>`
      SELECT DISTINCT parent_thread_id AS "parentThreadId"
      FROM fork_child_batch_events WHERE batch_id IS NULL
    `;
    for (const { parentThreadId } of parents) {
      yield* flushParent(parentThreadId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("fork.child-batch.flush-failed", { parentThreadId, cause }),
        ),
      );
    }
  }).pipe(Effect.catchCause((cause) => Effect.logWarning("fork.child-batch.scan-failed", cause)));

  const start: ForkChildBatch["Service"]["start"] = () =>
    forkParked(flushDue.pipe(Effect.repeat(Schedule.spaced(TICK)), Effect.asVoid));

  return ForkChildBatch.of({ enqueue, flushDue, start });
});

export const layer = Layer.effect(ForkChildBatch, make);

export const layerReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* (yield* ForkChildBatch).start();
  }),
);

/** Sends through the batch when the service runs; `fallback` otherwise. */
export const enqueueOr = <E, R>(event: ChildEvent, fallback: Effect.Effect<void, E, R>) =>
  Effect.serviceOption(ForkChildBatch).pipe(
    Effect.flatMap((service) =>
      service._tag === "Some" ? service.value.enqueue(event) : fallback,
    ),
  );
