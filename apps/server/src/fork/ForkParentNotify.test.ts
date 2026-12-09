import { expect, it } from "@effect/vitest";
import {
  type MilestoneEvent,
  MilestoneId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ForkParentNotify from "./ForkParentNotify.ts";
import * as ForkThreadLinks from "./ForkThreadLinks.ts";

const parent = ThreadId.make("thread:orchestrator");
const child = ThreadId.make("thread:worker");
const quiet = ThreadId.make("thread:quiet-worker");
const run = RunId.make("run:1");

const shell = (id: ThreadId, overrides: Record<string, unknown> = {}) => ({
  id,
  title: id === parent ? "Orchestrator" : "Worker",
  projectId: ProjectId.make("project:1"),
  deletedAt: null,
  archivedAt: null,
  latestRunId: run,
  activeRunId: null,
  pendingRuntimeRequest: null,
  runningSubagentCount: 0,
  pendingBackgroundTasks: [],
  ...overrides,
});

const envelope = (threadId: ThreadId, id: string) => ({
  id: MilestoneId.make(id),
  occurredAt: "2026-12-09T12:00:00.000Z",
  projectId: ProjectId.make("project:1"),
  threadId,
  parentThreadId: null,
  actor: { type: "agent" as const },
  isSubagentChild: false,
});

const settled = (threadId: ThreadId, id = "m1"): MilestoneEvent => ({
  ...envelope(threadId, id),
  type: "thread.run_settled",
  runId: run,
  outcome: "completed",
});

const setup = (childShell: Record<string, unknown>) => {
  const sends: Array<Record<string, unknown>> = [];
  const threads = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed(
        threadId === parent
          ? shell(parent)
          : threadId === child || threadId === quiet
            ? { ...shell(threadId), ...childShell }
            : null,
      ),
    getTimelinePage: (threadId: ThreadId) =>
      Effect.succeed({
        items: [
          {
            position: 1,
            sourceThreadId: threadId,
            item: { type: "assistant_message", messageId: "message:old" },
          },
          {
            position: 3,
            sourceThreadId: threadId,
            item: { type: "assistant_message", messageId: "message:last" },
          },
          { position: 2, sourceThreadId: threadId, item: { type: "user_message" } },
        ],
        totalItems: 3,
        hasMore: false,
        hasEarlier: false,
      }),
    getThreadRecords: (_threadId: ThreadId, _fields: unknown, filter: { messageIds: string[] }) =>
      Effect.succeed({
        messages: filter.messageIds.map((id) => ({
          id,
          text: id === "message:last" ? "PR opened: #42" : "older",
        })),
      }),
    sendToThread: (input: Record<string, unknown>) =>
      Effect.sync(() => {
        sends.push(input);
        return {};
      }),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
  const sql = Layer.fresh(SqlitePersistence.layerMemory);
  const layer = Layer.mergeAll(
    ForkParentNotify.layer.pipe(Layer.provide(sql)),
    ForkThreadLinks.layer.pipe(Layer.provide(sql)),
    threads,
  );
  const handle = (event: MilestoneEvent) =>
    Effect.gen(function* () {
      const service = yield* ForkParentNotify.ForkParentNotify;
      const fiber = yield* Effect.forkChild(service.handle(event));
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(fiber);
    });
  const link = (childThreadId: ThreadId) =>
    Effect.gen(function* () {
      const links = yield* ForkThreadLinks.ForkThreadLinks;
      yield* links.record({ childThreadId, parentThreadId: parent, kind: "launched" });
    });
  return { sends, layer, handle, link };
};

it.effect("a launched child that finishes with nothing pending tells its parent once", () => {
  const { sends, layer, handle, link } = setup({});
  return Effect.gen(function* () {
    yield* link(child);
    yield* handle(settled(child));
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({
      threadId: parent,
      senderThreadId: child,
      createdBy: "agent",
      mode: "auto",
    });
    expect(String(sends[0]?.text)).toMatch(
      /^\[T3 child idle\] Worker \(thread:worker\) · completed/,
    );
    expect(String(sends[0]?.text)).toContain("PR opened: #42");
  }).pipe(Effect.provide(layer));
});

it.effect("a child waiting on CI, running again, or not launched says nothing", () => {
  const waiting = setup({ pendingBackgroundTasks: [{ kind: "shell", awaited: true }] });
  const busy = setup({ latestRunId: RunId.make("run:2") });
  const unlinked = setup({});
  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      yield* waiting.link(child);
      yield* waiting.handle(settled(child));
    }).pipe(Effect.provide(waiting.layer));
    yield* Effect.gen(function* () {
      yield* busy.link(child);
      yield* busy.handle(settled(child));
    }).pipe(Effect.provide(busy.layer));
    yield* unlinked.handle(settled(child)).pipe(Effect.provide(unlinked.layer));
    expect(waiting.sends).toEqual([]);
    expect(busy.sends).toEqual([]);
    expect(unlinked.sends).toEqual([]);
  });
});

it.effect("a question for the user is reported; an opted-out child is not", () => {
  const { sends, layer, handle, link } = setup({
    pendingRuntimeRequest: { id: "req:1", kind: "user_input" },
  });
  return Effect.gen(function* () {
    yield* link(child);
    yield* link(quiet);
    yield* (yield* ForkParentNotify.ForkParentNotify).optOut(quiet);
    const question = (threadId: ThreadId, id: string): MilestoneEvent => ({
      ...envelope(threadId, id),
      type: "thread.needs_input",
      requestId: RuntimeRequestId.make("req:1"),
      kind: "user_input",
    });
    yield* handle(question(child, "q1"));
    yield* handle(question(quiet, "q2"));
    expect(sends).toHaveLength(1);
    expect(String(sends[0]?.text)).toContain("· waiting on the user");
  }).pipe(Effect.provide(layer));
});
