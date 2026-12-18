import { expect, it } from "@effect/vitest";
import { EnvironmentId, type ForkInboxItem, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { PeerLinks } from "../../peer/PeerLinks.ts";
import { PeerMcpClient } from "../../peer/PeerMcpClient.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ForkChildBatch from "../ForkChildBatch.ts";
import {
  ANSWER_HOLD,
  answerForRpc,
  answerLocal,
  closeCardsOfDoneThreads,
  discussionIdle,
  listEntries,
} from "./ForkInbox.ts";
import { ForkInboxStore, layer as storeLayer } from "./ForkInboxStore.ts";
import { cardFromPost } from "./inboxLogic.ts";

const worker = ThreadId.make("thread:worker");
const puffin = "remote";
const manager = ThreadId.make("manager");
const freshStore = (environmentId = "local") =>
  Layer.mergeAll(
    FileSystem.layerNoop({
      readFileString: () =>
        Effect.succeed(
          JSON.stringify({
            local: { environmentId: puffin, threadId: manager },
            remote: { environmentId: puffin, threadId: manager },
          }),
        ),
    }),
    storeLayer.pipe(Layer.provide(Layer.fresh(SqlitePersistence.layerMemory))),
    Layer.succeed(ServerEnvironment, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make(environmentId)),
      getDescriptor: Effect.die("unexpected descriptor request"),
    }),
  );

const decision = {
  kind: "decision" as const,
  blocking: "nothing" as const,
  title: "Merge PR 42?",
  options: [
    { id: "merge", label: "Merge", style: "primary" as const },
    { id: "reject", label: "Reject", requiresComment: true },
  ],
};

it.effect(
  "a repost with the same dedupe key updates the open card; supersedes closes the old one",
  () =>
    Effect.gen(function* () {
      const store = yield* ForkInboxStore;
      const first = yield* store.post({
        post: { ...decision, dedupeKey: "pr-42" },
        sourceThreadId: worker,
        answerToThreadId: worker,
      });
      const again = yield* store.post({
        post: { ...decision, title: "Merge PR 42 (rebased)?", dedupeKey: "pr-42" },
        sourceThreadId: worker,
        answerToThreadId: worker,
      });
      expect(again.id).toBe(first.id);
      expect(again.title).toBe("Merge PR 42 (rebased)?");
      expect(again.createdAt).toBe(first.createdAt);
      expect(again.history).toEqual({ updates: 1, snoozes: 0 });
      const updated = yield* store.update({ id: first.id, body: "CI is green." });
      expect(updated.history).toEqual({ updates: 2, snoozes: 0 });

      const replacement = yield* store.post({
        post: { ...decision, title: "Merge PR 43?", supersedes: first.id },
        sourceThreadId: worker,
        answerToThreadId: worker,
      });
      expect(replacement.id).not.toBe(first.id);
      expect((yield* store.get(first.id))?.status).toBe("superseded");
      expect((yield* store.get(first.id))?.resolution?.closedBy).toBe("superseded");
      const open = (yield* store.list).filter((item) => item.status === "open");
      expect(open.map((item) => item.id)).toEqual([replacement.id]);
    }).pipe(Effect.provide(freshStore())),
);

it.effect("an expired card closes when listed, and a closed card refuses a second close", () =>
  Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const login = yield* store.post({
      post: {
        kind: "login",
        title: "AWS staging read",
        login: { url: "https://device.sso.example/", code: "ABCD-EFGH" },
        // Tests run on a test clock that starts at the epoch.
        expiresAt: "1970-01-01T00:10:00.000Z",
      },
      sourceThreadId: null,
      answerToThreadId: null,
    });
    expect((yield* store.list).find((item) => item.id === login.id)?.status).toBe("open");
    yield* TestClock.adjust("11 minutes");
    const listed = (yield* store.list).find((item) => item.id === login.id);
    expect(listed?.status).toBe("expired");
    expect(listed?.resolution?.by).toBe("server");
    expect(listed?.resolution?.closedBy).toBe("expired");
    const second = yield* store
      .close({
        id: login.id,
        status: "resolved",
        resolution: {
          optionId: null,
          optionLabel: null,
          comment: null,
          by: "poster",
          resolvedAt: "2026-12-08T10:00:00.000Z",
          delivery: "none",
          replyIn: null,
          closedBy: "poster",
          dismissReason: null,
          dismissNote: null,
        },
      })
      .pipe(Effect.flip);
    expect(second._tag === "ForkInboxInputError" && second.reason).toBe("closed");
  }).pipe(Effect.provide(freshStore())),
);

it.effect("push settings, subscriptions and the VAPID key persist", () =>
  Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    expect((yield* store.pushSettings).quietHours.enabled).toBe(false);
    yield* store.setPushSettings({ quietHours: { enabled: true, start: "23:00", end: "07:00" } });
    expect((yield* store.pushSettings).quietHours).toEqual({
      enabled: true,
      start: "23:00",
      end: "07:00",
    });
    const sub = {
      endpoint: "https://push.example/1",
      keys: { p256dh: "p", auth: "a" },
      label: "Pixel",
    };
    yield* store.addSubscription(sub);
    yield* store.addSubscription({ ...sub, label: "Pixel 9" });
    expect(yield* store.subscriptions).toEqual([{ ...sub, label: "Pixel 9" }]);
    yield* store.removeSubscription(sub.endpoint);
    expect(yield* store.subscriptions).toEqual([]);
    let created = 0;
    const make = () => {
      created += 1;
      return { kty: "EC", n: created };
    };
    expect(yield* store.vapidKey(make)).toEqual({ kty: "EC", n: 1 });
    expect(yield* store.vapidKey(make)).toEqual({ kty: "EC", n: 1 });
    yield* store.markNotified(["env:a", "env:b"]);
    expect([...(yield* store.notifiedKeys)].sort()).toEqual(["env:a", "env:b"]);
  }).pipe(Effect.provide(freshStore())),
);

/** A thread service that records sends and can be told to fail them. */
const threadsLayer = (
  sends: Array<Record<string, unknown>>,
  failSend: { value: boolean },
  live = [worker],
) =>
  Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed(
        live.includes(threadId)
          ? {
              id: threadId,
              projectId: ProjectId.make("project:1"),
              deletedAt: null,
              archivedAt: null,
              settledOverride: null,
              lineage: { relationshipToParent: null },
            }
          : null,
      ),
    sendToThread: (input: Record<string, unknown>) =>
      failSend.value
        ? Effect.fail({ _tag: "ThreadManagementFailure" })
        : Effect.sync(() => {
            sends.push(input);
            return {};
          }),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

it.effect(
  "the user's answer is sent to the answering thread as the user's own message, once",
  () => {
    const sends: Array<Record<string, unknown>> = [];
    const failSend = { value: false };
    return Effect.gen(function* () {
      const store = yield* ForkInboxStore;
      const card = yield* store.post({
        post: decision,
        sourceThreadId: worker,
        answerToThreadId: worker,
      });

      const needsComment = yield* answerLocal({
        id: card.id,
        action: "answer",
        optionId: "reject",
      }).pipe(Effect.flip);
      expect(needsComment.reason).toBe("invalid");

      const answered = yield* answerLocal({
        id: card.id,
        action: "answer",
        optionId: "reject",
        comment: "Tests are red.",
      });
      expect(answered.status).toBe("answered");
      expect(answered.resolution).toMatchObject({
        optionId: "reject",
        comment: "Tests are red.",
        by: "user",
        closedBy: "user",
        dismissReason: null,
        delivery: "sent",
      });
      expect(sends).toHaveLength(1);
      expect(sends[0]).toMatchObject({
        threadId: worker,
        createdBy: "user",
        creationSource: "web",
        mode: "auto",
        messageId: `fork-inbox:${card.id}`,
      });
      expect(String(sends[0]?.text)).toMatch(
        /^\[T3 Inbox\] Merge PR 42\?: Reject\n\nTests are red\./,
      );

      const again = yield* answerLocal({ id: card.id, action: "answer", optionId: "merge" }).pipe(
        Effect.flip,
      );
      expect(again.reason).toBe("closed");
      expect(sends).toHaveLength(1);
    }).pipe(Effect.provide(Layer.merge(freshStore(), threadsLayer(sends, failSend))));
  },
);

it.effect("a held answer goes out after the wait unless it is undone or the card changed", () => {
  const sends: Array<Record<string, unknown>> = [];
  const environmentId = EnvironmentId.make("local");
  const here = Layer.succeed(ServerEnvironment, {
    getEnvironmentId: Effect.succeed(environmentId),
    getDescriptor: Effect.succeed({ environmentId, label: "puffin" }),
  } as unknown as ServerEnvironment["Service"]);
  return Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const card = yield* store.post({
      post: decision,
      sourceThreadId: worker,
      answerToThreadId: worker,
    });
    const input = { environmentId, id: card.id };
    const answer = { ...input, action: "answer", hold: true } as const;
    const held = Effect.map(listEntries, ({ entries }) => entries[0]?.held ?? null);
    const status = Effect.map(store.get(card.id), (item) => item?.status);

    yield* answerForRpc({ ...answer, optionId: "merge" });
    expect(yield* held).toMatchObject({ action: "answer", optionId: "merge", error: null });
    expect(yield* status).toBe("open");
    const second = yield* answerForRpc({ ...answer, optionId: "reject" }).pipe(Effect.flip);
    expect(second.reason).toBe("closed");
    yield* TestClock.adjust("5 seconds");
    yield* answerForRpc({ ...input, action: "undo" });
    expect(yield* held).toBe(null);

    // The first answer's time passes while this one still waits.
    yield* answerForRpc({ ...answer, optionId: "reject", comment: "Not yet." });
    yield* TestClock.adjust("8 seconds");
    expect(sends).toHaveLength(0);
    yield* store.update({ id: card.id, body: "Rebased." });
    yield* TestClock.adjust("4 seconds");
    expect(sends).toHaveLength(0);
    expect(yield* held).toMatchObject({
      comment: "Not yet.",
      error: expect.stringContaining("changed"),
    });

    yield* answerForRpc({ ...answer, optionId: "merge" });
    yield* TestClock.adjust(ANSWER_HOLD);
    expect(yield* status).toBe("answered");
    expect(sends).toHaveLength(1);
    const late = yield* answerForRpc({ ...input, action: "undo" }).pipe(Effect.flip);
    expect(late.reason).toBe("closed");
    expect(sends).toHaveLength(1);
  }).pipe(
    Effect.provide(Layer.mergeAll(freshStore(), threadsLayer(sends, { value: false }), here)),
  );
});

/** A linked machine with one card, answering after `delayMs`; null loses requests on the way. */
const linkedMachine = (name: string) => {
  const here = EnvironmentId.make("local");
  const peerId = EnvironmentId.make(name);
  const state = { open: true, delayMs: 0 as number | null, delivered: 0 };
  const card = () => ({
    ...cardFromPost({
      id: "peer-card",
      post: decision,
      sourceThreadId: worker,
      answerToThreadId: worker,
      now: "1970-01-01T00:00:00.000Z",
    }),
    status: state.open ? ("open" as const) : ("answered" as const),
  });
  const respond = (method: string) => {
    if (method === "GET") return Response.json({ items: [card()] });
    if (!state.open) {
      return Response.json({ reason: "closed", message: "Already answered." }, { status: 409 });
    }
    state.open = false;
    state.delivered += 1;
    return Response.json({ item: card() });
  };
  const layer = Layer.mergeAll(
    freshStore(),
    threadsLayer([], { value: false }),
    Layer.succeed(ServerEnvironment, {
      getEnvironmentId: Effect.succeed(here),
      getDescriptor: Effect.succeed({ environmentId: here, label: "puffin" }),
    } as unknown as ServerEnvironment["Service"]),
    Layer.succeed(PeerLinks, {
      names: Effect.succeed([{ environmentId: peerId, label: name }]),
      resolve: () => Effect.succeed({ url: "http://peer.test", token: "token" }),
    } as unknown as PeerLinks["Service"]),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.suspend(() => {
          if (state.delayMs === null) return Effect.never;
          const response = HttpClientResponse.fromWeb(request, respond(request.method));
          return Effect.succeed(response).pipe(Effect.delay(state.delayMs));
        }),
      ),
    ),
  );
  // Hangs, and so fails the test, when listing takes as long as the machine does.
  const listed = Effect.gen(function* () {
    const reading = yield* Effect.forkChild(listEntries);
    yield* TestClock.adjust(300);
    return yield* Fiber.join(reading);
  });
  const input = { environmentId: peerId, id: "peer-card" };
  const answer = { ...input, action: "answer", optionId: "merge", hold: true } as const;
  return { state, layer, listed, answer, undo: { ...input, action: "undo" } as const };
};

it.effect("an unreachable machine delays neither a held answer nor its undo", () => {
  const { state, layer, listed, answer, undo } = linkedMachine("asleep");
  return Effect.gen(function* () {
    yield* listed;
    state.delayMs = null;
    yield* answerForRpc(answer);
    expect((yield* listed).entries[0]?.held).toMatchObject({ optionId: "merge", error: null });
    yield* answerForRpc(undo);
    expect((yield* listed).entries[0]?.held).toBe(null);
    yield* TestClock.adjust("6 seconds");
    expect(yield* listed).toEqual({ entries: [], unreachable: ["asleep"] });
    state.delayMs = 0;
    yield* TestClock.adjust(ANSWER_HOLD);
    yield* listed;
    expect((yield* listed).entries[0]?.item.status).toBe("open");
    expect(state.delivered).toBe(0);
  }).pipe(Effect.provide(layer));
});

it.effect("a slow machine's late reply does not reopen a card just answered", () => {
  const { state, layer, listed, answer } = linkedMachine("slow");
  return Effect.gen(function* () {
    yield* listed;
    yield* answerForRpc(answer);
    yield* TestClock.adjust("11 seconds");
    // Reads the open card, and arrives after the answer went out.
    state.delayMs = 4_000;
    yield* listed;
    state.delayMs = 0;
    yield* TestClock.adjust("1 second");
    expect(state.delivered).toBe(1);
    state.delayMs = 4_500;
    expect((yield* listed).entries[0]?.item.status).toBe("answered");
    yield* TestClock.adjust("3 seconds");
    expect((yield* listed).entries[0]?.item.status).toBe("answered");
  }).pipe(Effect.provide(layer));
});

it.effect("an answer that times out shows as unsent, and a retry delivers it once", () => {
  const { state, layer, listed, answer } = linkedMachine("flaky");
  return Effect.gen(function* () {
    yield* listed;
    yield* answerForRpc(answer);
    state.delayMs = null;
    yield* TestClock.adjust("17 seconds");
    state.delayMs = 0;
    const [entry] = (yield* listed).entries;
    expect(entry?.item.status).toBe("open");
    expect(entry?.held?.error).toContain("did not answer");
    expect(state.delivered).toBe(0);

    // Delivered, but the reply is lost: the retry is refused there.
    yield* answerForRpc(answer);
    state.delayMs = 60_000;
    yield* TestClock.adjust("17 seconds");
    state.delayMs = 0;
    yield* answerForRpc(answer);
    yield* TestClock.adjust(ANSWER_HOLD);
    expect(state.delivered).toBe(1);
    expect((yield* listed).entries[0]).toMatchObject({ item: { status: "answered" }, held: null });
  }).pipe(Effect.provide(layer));
});

it.effect("dismissed decisions tell their thread once, together; an info card tells nobody", () => {
  const sends: Array<Record<string, unknown>> = [];
  return Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const batch = yield* ForkChildBatch.ForkChildBatch;
    const post = (title: string, kind: "decision" | "info" = "decision") =>
      store.post({
        post: { kind, title, ...(kind === "decision" ? { blocking: "nothing" as const } : {}) },
        sourceThreadId: worker,
        answerToThreadId: worker,
      });
    const first = yield* post("Ship the parser?");
    const second = yield* post("Rename the flag?");
    const info = yield* post("Nightly build is green", "info");
    const dismissed = yield* answerLocal({
      id: first.id,
      action: "dismiss",
      dismissReason: "handled",
      dismissNote: "did it by hand",
    });
    expect(dismissed.resolution?.delivery).toBe("sent");
    yield* answerLocal({ id: second.id, action: "dismiss" });
    expect((yield* answerLocal({ id: info.id, action: "dismiss" })).resolution?.delivery).toBe(
      "none",
    );
    yield* batch.flushDue;
    expect(sends).toEqual([]);

    yield* TestClock.adjust("5 minutes");
    yield* batch.flushDue;
    expect(sends).toHaveLength(1);
    const text = String(sends[0]?.text);
    expect(text).toMatch(/^\[T3 Inbox\] Ship the parser\?: set aside/);
    expect(text).toContain("It is already handled. The user's note: did it by hand");
    expect(text).toContain("[T3 Inbox] Rename the flag?: set aside");
    expect(text).not.toContain("Nightly build");
    expect(sends[0]).not.toHaveProperty("senderThreadId");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        freshStore(),
        threadsLayer(sends, { value: false }),
        ForkChildBatch.layer.pipe(Layer.provide(Layer.fresh(SqlitePersistence.layerMemory))),
      ),
    ),
  );
});

it.effect("an answer kept on record is listed for its project until it is taken off", () => {
  const sends: Array<Record<string, unknown>> = [];
  return Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const post = { post: decision, sourceThreadId: worker, answerToThreadId: worker };
    const kept = yield* store.post(post);
    const plain = yield* store.post(post);
    yield* answerLocal({ id: kept.id, action: "answer", optionId: "merge", record: true });
    yield* answerLocal({ id: plain.id, action: "answer", optionId: "merge" });
    expect(String(sends[0]?.text)).toContain("kept this answer on record");
    const ids = (project: ProjectId | null) =>
      Effect.map(store.records(project), (items) => items.map((item) => item.id));
    const project = (yield* store.get(kept.id))?.resolution?.record?.projectId ?? null;
    expect(project).not.toBeNull();
    expect(yield* ids(project)).toEqual([kept.id]);
    expect(yield* ids(ProjectId.make("project:other"))).toEqual([]);

    yield* answerLocal({ id: kept.id, action: "record", record: false });
    expect(yield* ids(null)).toEqual([]);
  }).pipe(Effect.provide(Layer.merge(freshStore(), threadsLayer(sends, { value: false }))));
});

it.effect("a failed send opens the card again; a dismissal sends nothing", () => {
  const sends: Array<Record<string, unknown>> = [];
  const failSend = { value: true };
  return Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const card = yield* store.post({
      post: decision,
      sourceThreadId: worker,
      answerToThreadId: worker,
    });
    const failed = yield* answerLocal({ id: card.id, action: "answer", optionId: "merge" }).pipe(
      Effect.flip,
    );
    expect(failed.reason).toBe("delivery_failed");
    expect((yield* store.get(card.id))?.status).toBe("open");

    const info = yield* store.post({
      post: { kind: "info", title: "Nightly build is green" },
      sourceThreadId: worker,
      answerToThreadId: worker,
    });
    const dismissed = yield* answerLocal({ id: info.id, action: "dismiss" });
    expect(dismissed.status).toBe("dismissed");
    expect(dismissed.resolution).toMatchObject({
      delivery: "none",
      closedBy: "user",
      dismissReason: null,
      dismissNote: null,
    });

    const stale = yield* answerLocal({
      id: card.id,
      action: "dismiss",
      dismissReason: "stale",
      dismissNote: "  PR was closed upstream. ",
    });
    expect((yield* store.get(stale.id))?.resolution).toMatchObject({
      closedBy: "user",
      dismissReason: "stale",
      dismissNote: "PR was closed upstream.",
      delivery: "none",
    });
    expect(sends).toHaveLength(0);
  }).pipe(Effect.provide(Layer.merge(freshStore(), threadsLayer(sends, failSend))));
});

it.effect(
  "settling, archiving or deleting a card's thread dismisses the card, sending nothing",
  () => {
    const settled = ThreadId.make("thread:settled");
    const archived = ThreadId.make("thread:archived");
    const active = ThreadId.make("thread:active");
    const shells: Record<string, unknown> = {
      [settled]: { settledOverride: "settled", archivedAt: null, deletedAt: null },
      [archived]: { settledOverride: null, archivedAt: "2026-12-09T10:00:00Z", deletedAt: null },
      [active]: { settledOverride: "active", archivedAt: null, deletedAt: null },
    };
    const threads = Layer.succeed(ThreadManagementService.ThreadManagementService, {
      getThreadShell: (threadId: ThreadId) => Effect.succeed(shells[threadId] ?? null),
    } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
    return Effect.gen(function* () {
      const store = yield* ForkInboxStore;
      const post = (key: string, source: ThreadId | null, answerTo: ThreadId | null) =>
        store.post({
          post: { ...decision, dedupeKey: key },
          sourceThreadId: source,
          answerToThreadId: answerTo,
        });
      const onSettled = yield* post("a", active, settled);
      const onArchived = yield* post("b", archived, null);
      const onActive = yield* post("c", active, active);
      const fromScript = yield* post("d", null, null);
      const aboutWorker = yield* store.post({
        post: { ...decision, dedupeKey: "e", aboutThreads: [settled] },
        sourceThreadId: active,
        answerToThreadId: active,
      });
      // A thread this machine does not know, such as a peer's on another machine.
      const aboutElsewhere = yield* store.post({
        post: { ...decision, dedupeKey: "f", aboutThreads: [ThreadId.make("thread:on-peer")] },
        sourceThreadId: active,
        answerToThreadId: active,
      });
      yield* closeCardsOfDoneThreads(store);
      const status = (id: string) => store.get(id).pipe(Effect.map((item) => item?.status));
      expect(yield* status(onSettled.id)).toBe("dismissed");
      expect(yield* status(onArchived.id)).toBe("dismissed");
      expect(yield* status(onActive.id)).toBe("open");
      expect(yield* status(fromScript.id)).toBe("open");
      expect(yield* status(aboutWorker.id)).toBe("dismissed");
      expect(yield* status(aboutElsewhere.id)).toBe("open");
      expect((yield* store.get(onSettled.id))?.resolution).toMatchObject({
        by: "user",
        delivery: "none",
        replyIn: null,
        closedBy: "about-thread",
      });
    }).pipe(Effect.provide(Layer.merge(freshStore(), threads)));
  },
);

it.effect("a snooze keeps the card open, survives a repost, and wakes with null", () => {
  const sends: Array<Record<string, unknown>> = [];
  return Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const card = yield* store.post({
      post: { ...decision, dedupeKey: "pr-42" },
      sourceThreadId: worker,
      answerToThreadId: worker,
    });
    const missing = yield* answerLocal({ id: card.id, action: "snooze" }).pipe(Effect.flip);
    expect(missing.reason).toBe("invalid");

    const until = "2026-12-10T08:00:00.000Z";
    const snoozed = yield* answerLocal({ id: card.id, action: "snooze", snoozeUntil: until });
    expect(snoozed.status).toBe("open");
    expect(snoozed.snoozedUntil).toBe(until);

    const reposted = yield* store.post({
      post: { ...decision, title: "Merge PR 42 (rebased)?", dedupeKey: "pr-42" },
      sourceThreadId: worker,
      answerToThreadId: worker,
    });
    expect(reposted.snoozedUntil).toBe(until);
    expect(reposted.history).toEqual({ updates: 1, snoozes: 1 });

    const woken = yield* answerLocal({ id: card.id, action: "snooze", snoozeUntil: null });
    expect(woken.snoozedUntil).toBeNull();
    // Waking is not a snooze.
    expect(woken.history.snoozes).toBe(1);
    // A snooze sends nothing to the thread.
    expect(sends).toEqual([]);
  }).pipe(Effect.provide(Layer.merge(freshStore(), threadsLayer(sends, { value: false }))));
});

it.effect("a legacy keep-open choice closes the card and delivers the answer once", () => {
  const sends: Array<Record<string, unknown>> = [];
  return Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const legacy = { id: "wait", label: "Keep waiting", keepOpen: true };
    const card = yield* store.post({
      post: { ...decision, options: [legacy] },
      sourceThreadId: worker,
      answerToThreadId: worker,
    });
    const answer = answerLocal({ id: card.id, action: "answer", optionId: "wait" });
    yield* answer;
    expect(yield* store.get(card.id)).toMatchObject({
      status: "answered",
      resolution: { optionId: "wait", delivery: "sent" },
    });
    expect((yield* Effect.result(answer))._tag).toBe("Failure");
    expect(sends).toHaveLength(1);
  }).pipe(Effect.provide(Layer.merge(freshStore(), threadsLayer(sends, { value: false }))));
});

it.effect("history returns every card created in the window, any status, oldest first", () =>
  Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const post = (title: string) =>
      store.post({ post: { kind: "info", title }, sourceThreadId: null, answerToThreadId: null });
    // Tests run on a test clock that starts at the epoch.
    const first = yield* post("Day 0");
    yield* TestClock.adjust("1 day");
    const second = yield* post("Day 1");
    yield* store.close({
      id: second.id,
      status: "resolved",
      resolution: {
        optionId: null,
        optionLabel: null,
        comment: null,
        by: "poster",
        resolvedAt: "1970-01-02T00:00:01.000Z",
        delivery: "none",
        replyIn: null,
        closedBy: "poster",
        dismissReason: null,
        dismissNote: null,
      },
    });
    yield* TestClock.adjust("1 day");
    const third = yield* post("Day 2");
    const titles = (items: ReadonlyArray<{ readonly title: string }>) =>
      items.map((item) => item.title);
    expect(titles(yield* store.history({}))).toEqual(["Day 0", "Day 1", "Day 2"]);
    expect(
      titles(
        yield* store.history({
          since: "1970-01-02T00:00:00.000Z",
          until: "1970-01-03T00:00:00.000Z",
        }),
      ),
    ).toEqual(["Day 1"]);
    expect((yield* store.history({ since: second.createdAt }))[0]?.status).toBe("resolved");
    expect(titles(yield* store.history({ until: third.createdAt }))).toEqual(["Day 0", "Day 1"]);
    expect(first.history).toEqual({ updates: 0, snoozes: 0 });
  }).pipe(Effect.provide(freshStore())),
);

const closeAs = (
  store: ForkInboxStore["Service"],
  id: string,
  closedBy: "user" | "poster",
  resolvedAt: string,
) =>
  store.close({
    id,
    status: closedBy === "user" ? "dismissed" : "resolved",
    resolution: {
      optionId: null,
      optionLabel: null,
      comment: null,
      by: closedBy,
      resolvedAt,
      delivery: "none",
      replyIn: null,
      closedBy,
      dismissReason: null,
      dismissNote: null,
    },
  });

const prLink = { label: "PR", url: "https://github.com/Acme/App/pull/12/files" };

it.effect("an open card of the same category and subject takes a repost without a key", () =>
  Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const post = (extra: object) =>
      store.post({
        post: { ...decision, ...extra },
        sourceThreadId: worker,
        answerToThreadId: worker,
      });
    const first = yield* post({ dedupeKey: "a", links: [prLink] });
    expect(first.subjects).toEqual(["pr:acme/app#12"]);
    const again = yield* post({ subjects: ["pr:ACME/app#12"] });
    expect(again.id).toBe(first.id);
    expect(again.history.updates).toBe(1);
    expect(again.dedupeKey).toBe("a");
    const info = yield* store.post({
      post: { kind: "info", title: "PR 12 merged", links: [prLink] },
      sourceThreadId: worker,
      answerToThreadId: worker,
    });
    expect(info.id).not.toBe(first.id);
    const plain = yield* post({ dedupeKey: "c" });
    expect(plain.id).not.toBe(first.id);
    expect(plain.subjects).toEqual([]);
  }).pipe(Effect.provide(freshStore())),
);

it.effect("cards with different dedupe keys never match by subject", () =>
  Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const pr = (n: number) => ({ label: `PR ${n}`, url: `https://github.com/o/r/pull/${n}` });
    // Stacked PRs: each merge card links its own PR and the other one.
    const post = (key: string, body: string) =>
      store.post({
        post: { ...decision, dedupeKey: key, body, links: [pr(1), pr(2)] },
        sourceThreadId: worker,
        answerToThreadId: worker,
      });
    const first = yield* post("merged-o/r-1", "Merge PR 1, below PR 2");
    const second = yield* post("merged-o/r-2", "Merge PR 2, on top of PR 1");
    expect(second.id).not.toBe(first.id);
    const again = yield* post("merged-o/r-1", "PR 1 rebased");
    expect(again.id).toBe(first.id);
    const open = (yield* store.list).filter((item) => item.status === "open");
    expect(open.map((item) => [item.id, item.body])).toEqual(
      expect.arrayContaining([
        [first.id, "PR 1 rebased"],
        [second.id, "Merge PR 2, on top of PR 1"],
      ]),
    );
    expect(open).toHaveLength(2);

    yield* closeAs(store, second.id, "user", "1970-01-01T00:00:00.000Z");
    const third = yield* post("merged-o/r-3", "Merge PR 3");
    expect(third.status).toBe("open");
    expect([first.id, second.id]).not.toContain(third.id);
  }).pipe(Effect.provide(freshStore())),
);

it.effect("a card the user closed blocks its subject for 7 days, unless the version is new", () =>
  Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const post = (extra: object) =>
      store.post({
        post: { ...decision, links: [prLink], ...extra },
        sourceThreadId: worker,
        answerToThreadId: worker,
      });
    // Tests run on a test clock that starts at the epoch.
    const first = yield* post({ dedupeKey: "a", subjectVersion: "abc" });
    yield* closeAs(store, first.id, "user", "1970-01-01T00:00:00.000Z");
    const blocked = yield* post({});
    expect(blocked.id).toBe(first.id);
    expect(blocked.status).toBe("dismissed");
    expect((yield* post({ subjectVersion: "abc" })).id).toBe(first.id);
    expect((yield* store.list).filter((item) => item.status === "open")).toEqual([]);

    const newer = yield* post({ subjectVersion: "def" });
    expect(newer.id).not.toBe(first.id);
    expect(newer.status).toBe("open");
    yield* closeAs(store, newer.id, "poster", "1970-01-01T00:00:00.000Z");
    yield* TestClock.adjust("7 days");
    const later = yield* post({});
    expect(later.status).toBe("open");
    expect([first.id, newer.id]).not.toContain(later.id);
  }).pipe(Effect.provide(freshStore())),
);

it.effect("a comment without an option lets the question return, by where the reply goes", () => {
  const minute = 60_000;
  const start = DateTime.makeUnsafe(0);
  // The answer to the comment ends after 5 minutes; a later wake starts the reposting run.
  const runs = [{ requestedAt: start, completedAt: DateTime.makeUnsafe(5 * minute) }] as Array<{
    requestedAt: DateTime.Utc;
    completedAt: DateTime.Utc | null;
  }>;
  const threads = {
    getThreadShell: () => Effect.succeed({ id: worker, latestUserAuthoredMessageAt: start }),
    getThreadRecords: () => Effect.succeed({ runs }),
  } as unknown as Parameters<typeof discussionIdle>[0];
  return Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const post = (key: string) =>
      store.post({
        post: { ...decision, subjects: [key] },
        sourceThreadId: worker,
        answerToThreadId: worker,
        discussionIdle: (closed, nowMs) => discussionIdle(threads, closed, nowMs),
      });
    const answered = Effect.fn(function* (
      key: string,
      answer: Partial<NonNullable<ForkInboxItem["resolution"]>>,
      status: "answered" | "dismissed" = "answered",
    ) {
      const card = yield* post(key);
      yield* store.close({
        id: card.id,
        status,
        resolution: {
          optionId: null,
          optionLabel: null,
          comment: null,
          by: "user",
          resolvedAt: "1970-01-01T00:00:00.000Z",
          delivery: "sent",
          replyIn: null,
          closedBy: "user",
          dismissReason: null,
          dismissNote: null,
          ...answer,
        },
      });
    });
    const reposts = (key: string) => Effect.map(post(key), (item) => item.status === "open");
    yield* answered("picked", { optionId: "merge", comment: "Go", replyIn: "card" });
    yield* answered("dismissed", {}, "dismissed");
    yield* answered("stop", { comment: "Stop posting this card.", replyIn: "card" });
    yield* answered("rework", { comment: "Split it first.", replyIn: "card" });
    yield* answered("talk", { comment: "Help me review.", replyIn: "thread" });

    expect(yield* reposts("rework")).toBe(true);
    expect(yield* reposts("talk")).toBe(false);
    yield* TestClock.adjust("64 minutes");
    expect(yield* reposts("talk")).toBe(false);
    yield* TestClock.adjust("1 minute");
    runs.push({ requestedAt: DateTime.makeUnsafe(65 * minute), completedAt: null });
    yield* TestClock.adjust("1 minute");
    expect(yield* reposts("talk")).toBe(true);
    for (const key of ["picked", "dismissed", "stop"]) expect(yield* reposts(key)).toBe(false);
  }).pipe(Effect.provide(freshStore()));
});

it.effect("a card its poster closed blocks nothing", () =>
  Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const post = () =>
      store.post({
        post: { ...decision, links: [prLink] },
        sourceThreadId: worker,
        answerToThreadId: worker,
      });
    const first = yield* post();
    yield* closeAs(store, first.id, "poster", "1970-01-01T00:00:00.000Z");
    const second = yield* post();
    expect(second.id).not.toBe(first.id);
    expect(second.status).toBe("open");
  }).pipe(Effect.provide(freshStore())),
);

it.effect("linked comments prefer the answer, then source, then about, then Puffin", () => {
  const sends: Array<Record<string, unknown>> = [];
  const source = ThreadId.make("source");
  const about = ThreadId.make("about");
  const gone = ThreadId.make("gone");
  return Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    for (const [answerToThreadId, sourceThreadId, aboutThreads, expected] of [
      [worker, source, [], worker],
      [gone, source, [], source],
      [null, gone, [about], about],
      [null, null, [], manager],
    ] as const) {
      const card = yield* store.post({
        post: { kind: "info", title: String(expected), aboutThreads },
        answerToThreadId,
        sourceThreadId,
      });
      const result = yield* answerLocal(
        { id: card.id, action: "answer", comment: "What changed?" },
        true,
      );
      expect(result.resolution).toMatchObject({
        delivery: "sent",
        replyIn: "thread",
        deliveredTo: { environmentId: puffin, threadId: expected },
      });
      expect(sends.at(-1)).toMatchObject({
        threadId: expected,
        text: expect.stringContaining("What changed?"),
      });
    }
    expect(sends).toHaveLength(4);
  }).pipe(
    Effect.provide(
      Layer.merge(
        freshStore(puffin),
        threadsLayer(sends, { value: false }, [worker, source, about, manager]),
      ),
    ),
  );
});

it.effect("a threadless login retries through Puffin without forwarding sign-in details", () => {
  const calls: Array<Record<string, unknown>> = [];
  const peer = Layer.succeed(PeerMcpClient, {
    call: (input: Record<string, unknown>) => {
      calls.push(input);
      return calls.length === 1 ? Effect.fail("offline") : Effect.succeed({});
    },
  } as unknown as PeerMcpClient["Service"]);
  return Effect.gen(function* () {
    const store = yield* ForkInboxStore;
    const card = yield* store.post({
      post: {
        kind: "login",
        title: "Sign in ABCD-EFGH",
        body: "private instructions",
        login: { url: "https://device.example/", code: "ABCD-EFGH" },
        expiresAt: "1970-01-01T00:10:00.000Z",
      },
      sourceThreadId: null,
      answerToThreadId: null,
    });
    const input = {
      id: card.id,
      action: "answer",
      comment: "Help ABCD-EFGH https://device.example/",
      replyIn: "card",
    } as const;
    yield* answerLocal(input, true).pipe(Effect.flip);
    expect(calls).toHaveLength(0);
    yield* answerLocal(input).pipe(Effect.flip);
    expect((yield* store.get(card.id))?.status).toBe("open");
    const result = yield* answerLocal(input);
    expect(result.resolution).toMatchObject({
      comment: "Help [redacted] [redacted]",
      replyIn: "card",
      deliveredTo: { environmentId: puffin, threadId: manager },
    });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call).toMatchObject({
        environmentId: puffin,
        tool: "t3_thread_send",
        arguments: {
          threadId: manager,
          clientRequestId: "fork-inbox:" + card.id,
          message: expect.stringContaining("Help"),
        },
      });
      expect(JSON.stringify(call.arguments)).not.toMatch(
        /ABCD|device.example|private instructions/,
      );
    }
    const report = yield* store.post({
      post: { kind: "info", category: "report", title: "Report" },
      sourceThreadId: null,
      answerToThreadId: null,
    });
    yield* answerLocal({ id: report.id, action: "dismiss", comment: "draft" });
    expect(calls).toHaveLength(2);
  }).pipe(Effect.provide(Layer.mergeAll(freshStore(), threadsLayer([], { value: false }), peer)));
});

it.effect(
  "an unconfigured installation never sends threadless comments to another user's manager",
  () =>
    Effect.gen(function* () {
      const store = yield* ForkInboxStore;
      const card = yield* store.post({
        post: { kind: "info", title: "Personal note" },
        sourceThreadId: null,
        answerToThreadId: null,
      });
      const result = yield* answerLocal({
        id: card.id,
        action: "answer",
        comment: "What changed?",
      }).pipe(Effect.flip);
      expect(result.reason).toBe("delivery_failed");
      expect(result.message).toContain("No active thread");
      expect((yield* store.get(card.id))?.status).toBe("open");
    }).pipe(
      Effect.provide(Layer.merge(freshStore("another-user"), threadsLayer([], { value: false }))),
    ),
);
