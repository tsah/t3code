import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ForkChildBatch from "./ForkChildBatch.ts";

const parent = ThreadId.make("thread:orchestrator");
const workerA = ThreadId.make("thread:worker-a");
const workerB = ThreadId.make("thread:worker-b");

const setup = (userWroteAt: { current: DateTime.Utc | null }) => {
  const sends: Array<{ readonly text: string; readonly threadId: ThreadId }> = [];
  const threads = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed(
        threadId === parent
          ? {
              id: parent,
              projectId: ProjectId.make("project:1"),
              deletedAt: null,
              archivedAt: null,
              latestUserAuthoredMessageAt: userWroteAt.current,
            }
          : null,
      ),
    sendToThread: (input: { readonly text: string; readonly threadId: ThreadId }) =>
      Effect.sync(() => {
        sends.push({ text: input.text, threadId: input.threadId });
      }),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
  const layer = ForkChildBatch.layer.pipe(
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(threads),
  );
  return { sends, layer };
};

const event = (id: string, child: ThreadId, urgent = false): ForkChildBatch.ChildEvent => ({
  id,
  parentThreadId: parent,
  childThreadId: child,
  childTitle: child === workerA ? "Worker A" : "Worker B",
  heading: `[T3 child idle] ${id}`,
  body: `body of ${id}`,
  urgent,
});

const records = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly eventCount: number;
    readonly firstEventAt: string;
    readonly lastEventAt: string;
    readonly deliveredAt: string;
    readonly held: number;
  }>`
    SELECT event_count AS "eventCount", first_event_at AS "firstEventAt",
      last_event_at AS "lastEventAt", delivered_at AS "deliveredAt", held
    FROM fork_child_batches ORDER BY delivered_at
  `;
});

const minutes = (n: number) => TestClock.adjust(Duration.minutes(n));

it.effect("events in one window reach the parent as one ordered message when it closes", () => {
  const { sends, layer } = setup({ current: null });
  return Effect.gen(function* () {
    const batch = yield* ForkChildBatch.ForkChildBatch;
    yield* batch.enqueue(event("first", workerA));
    yield* minutes(2);
    yield* batch.enqueue(event("second", workerB));
    yield* batch.enqueue(event("second", workerB));
    yield* minutes(2);
    yield* batch.flushDue;
    expect(sends).toEqual([]);

    yield* minutes(1);
    yield* batch.flushDue;
    expect(sends).toHaveLength(1);
    const text = sends[0]!.text;
    expect(text.split("\n")[0]).toBe(
      "[T3 child updates] 2 updates from threads you launched, 00:00:00 UTC – 00:02:00 UTC",
    );
    expect(text.indexOf("[T3 child idle] first")).toBeLessThan(
      text.indexOf("[T3 child idle] second"),
    );
    expect(text).toContain("── 1. 00:00:00 UTC · Worker A (thread:worker-a)");
    expect(text).toContain("body of second");
    expect(yield* records).toEqual([
      {
        eventCount: 2,
        firstEventAt: "1970-01-01T00:00:00.000Z",
        lastEventAt: "1970-01-01T00:02:00.000Z",
        deliveredAt: "1970-01-01T00:05:00.000Z",
        held: 0,
      },
    ]);

    yield* batch.flushDue;
    expect(sends).toHaveLength(1);
  }).pipe(Effect.provide(layer));
});

it.effect("a batch waits until five minutes after the user last wrote in the parent", () => {
  const userWroteAt = { current: null as DateTime.Utc | null };
  const { sends, layer } = setup(userWroteAt);
  return Effect.gen(function* () {
    const batch = yield* ForkChildBatch.ForkChildBatch;
    yield* batch.enqueue(event("first", workerA));
    yield* minutes(4);
    userWroteAt.current = yield* DateTime.now;
    yield* minutes(1);
    yield* batch.flushDue;
    expect(sends).toEqual([]);

    // A failed or waiting child skips the window, but still waits for the user.
    yield* batch.enqueue(event("blocked", workerB, true));
    expect(sends).toEqual([]);

    yield* minutes(4);
    yield* batch.flushDue;
    expect(sends).toHaveLength(1);
    expect(sends[0]!.text).toContain("[T3 child idle] blocked");
    expect((yield* records)[0]).toMatchObject({
      eventCount: 2,
      deliveredAt: "1970-01-01T00:09:00.000Z",
      held: 1,
    });
  }).pipe(Effect.provide(layer));
});

it.effect("an urgent event delivers at once, with what was already waiting before it", () => {
  const { sends, layer } = setup({ current: null });
  return Effect.gen(function* () {
    const batch = yield* ForkChildBatch.ForkChildBatch;
    yield* batch.enqueue(event("routine", workerA));
    yield* minutes(1);
    yield* batch.enqueue(event("needs-user", workerB, true));
    expect(sends).toHaveLength(1);
    const text = sends[0]!.text;
    expect(text.indexOf("routine")).toBeLessThan(text.indexOf("needs-user"));
  }).pipe(Effect.provide(layer));
});
