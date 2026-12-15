/**
 * Fork-only: this environment's Inbox cards and Inbox push state, in tables created on first use
 * (not numbered migrations, so upstream's numbers never collide with the fork's).
 */
import {
  ForkInboxItem,
  type ForkInboxPostInput,
  type ForkInboxRecord,
  ForkInboxPushSettings,
  type ForkInboxPushSubscription,
  type ForkInboxResolution,
  type ForkInboxStatus,
  type ForkInboxUpdateInput,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import {
  applyUpdate,
  blocksPost,
  cardFromPost,
  CLOSED_VISIBLE_MS,
  InboxInputError,
  isExpired,
  isoAt,
  repostOnto,
  repostRule,
  sameSubject,
  SUBJECT_BLOCK_MS,
} from "./inboxLogic.ts";

export class ForkInboxStoreError extends Schema.TaggedError<ForkInboxStoreError>()(
  "ForkInboxStoreError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The Inbox store failed.";
  }
}

/** A post, update or close the rules refused; `message` says why, for the agent or script. */
export class ForkInboxInputError extends Schema.TaggedError<ForkInboxInputError>()(
  "ForkInboxInputError",
  {
    reason: Schema.Literals(["invalid", "not_found", "closed"]),
    message: Schema.String,
  },
) {}

export interface StoredPushSubscription extends ForkInboxPushSubscription {
  readonly label: string;
}

export const DEFAULT_PUSH_SETTINGS: ForkInboxPushSettings = {
  quietHours: { enabled: false, start: "22:00", end: "08:00" },
};

type StoreError = ForkInboxStoreError;
type InputError = ForkInboxInputError;

export class ForkInboxStore extends Context.Service<
  ForkInboxStore,
  {
    /**
     * Posts a card, or updates the open card with the same dedupe key or, failing that, the same
     * category and a shared subject. Returns a closed card when one the user closed on that
     * subject blocks the post: then nothing is stored.
     */
    readonly post: (input: {
      readonly post: ForkInboxPostInput;
      readonly sourceThreadId: ThreadId | null;
      readonly answerToThreadId: ThreadId | null;
      /** Whether the talk the user took to a thread is over. Without it, the card stays blocked. */
      readonly discussionIdle?: (closed: ForkInboxItem, nowMs: number) => Effect.Effect<boolean>;
    }) => Effect.Effect<ForkInboxItem, StoreError | InputError>;
    readonly update: (
      input: ForkInboxUpdateInput,
    ) => Effect.Effect<ForkInboxItem, StoreError | InputError>;
    /** Closes an open card. Refuses a closed one, so two answers never both count. */
    readonly close: (input: {
      readonly id: string;
      readonly status: Exclude<ForkInboxStatus, "open">;
      readonly resolution: ForkInboxResolution;
    }) => Effect.Effect<ForkInboxItem, StoreError | InputError>;
    /** Puts an open card away until `until`, or brings it back now with null. */
    readonly snooze: (input: {
      readonly id: string;
      readonly until: string | null;
    }) => Effect.Effect<ForkInboxItem, StoreError | InputError>;
    /** Keeps an answered card on record, or takes it off with null. */
    readonly setRecord: (input: {
      readonly id: string;
      readonly record: ForkInboxRecord | null;
    }) => Effect.Effect<ForkInboxItem, StoreError | InputError>;
    /** The newest answers on record, of one project or (null) all. */
    readonly records: (
      projectId: ProjectId | null,
    ) => Effect.Effect<ReadonlyArray<ForkInboxItem>, StoreError>;
    /** Opens a card again after its answer could not be delivered. */
    readonly reopen: (id: string) => Effect.Effect<void, StoreError>;
    readonly get: (id: string) => Effect.Effect<ForkInboxItem | null, StoreError>;
    /** Open cards and those closed in the last day, after closing any that expired. */
    readonly list: Effect.Effect<ReadonlyArray<ForkInboxItem>, StoreError>;
    /** Every card created in `[since, until)` (ISO), any status, oldest first. */
    readonly history: (window: {
      readonly since?: string | undefined;
      readonly until?: string | undefined;
    }) => Effect.Effect<ReadonlyArray<ForkInboxItem>, StoreError>;
    readonly pushSettings: Effect.Effect<ForkInboxPushSettings, StoreError>;
    readonly setPushSettings: (
      settings: ForkInboxPushSettings,
    ) => Effect.Effect<ForkInboxPushSettings, StoreError>;
    /** The VAPID key pair as a private JWK, created on first use. */
    readonly vapidKey: (
      create: () => Record<string, unknown>,
    ) => Effect.Effect<Record<string, unknown>, StoreError>;
    readonly subscriptions: Effect.Effect<ReadonlyArray<StoredPushSubscription>, StoreError>;
    readonly addSubscription: (sub: StoredPushSubscription) => Effect.Effect<void, StoreError>;
    readonly removeSubscription: (endpoint: string) => Effect.Effect<void, StoreError>;
    /** Card keys (`environmentId:id`) already announced by push. */
    readonly notifiedKeys: Effect.Effect<ReadonlySet<string>, StoreError>;
    readonly markNotified: (keys: ReadonlyArray<string>) => Effect.Effect<void, StoreError>;
  }
>()("t3/fork/inbox/ForkInboxStore") {}

const isInboxInputError = Schema.is(InboxInputError);
const decodeItem = Schema.decodeUnknownEffect(Schema.fromJsonString(ForkInboxItem));
const encodeItem = Schema.encodeEffect(Schema.fromJsonString(ForkInboxItem));
const JsonRecord = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeJwk = Schema.decodeUnknownEffect(JsonRecord);
const encodeJwk = Schema.encodeEffect(JsonRecord);
const encodeSettings = Schema.encodeEffect(Schema.fromJsonString(ForkInboxPushSettings));
const decodeSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      quietHours: Schema.Struct({
        enabled: Schema.Boolean,
        start: Schema.String,
        end: Schema.String,
      }),
    }),
  ),
);

const invalid = (message: string) => new ForkInboxInputError({ reason: "invalid", message });
const notFound = (id: string) =>
  new ForkInboxInputError({ reason: "not_found", message: `No Inbox card ${id} here.` });
const closed = (item: ForkInboxItem) =>
  new ForkInboxInputError({
    reason: "closed",
    message: `Inbox card ${item.id} is already ${item.status}.`,
  });

/** Runs a pure rule, turning its refusal into an input error. */
const rule = <A>(run: () => A): Effect.Effect<A, InputError> =>
  Effect.try({
    try: run,
    catch: (error) => invalid(isInboxInputError(error) ? error.message : "The card is not valid."),
  });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storeError = (cause: unknown) => new ForkInboxStoreError({ cause });

  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_inbox_items (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      dedupe_key TEXT,
      updated_at TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `.pipe(Effect.orDie);
  yield* sql`
    CREATE INDEX IF NOT EXISTS fork_inbox_items_status ON fork_inbox_items (status, updated_at)
  `.pipe(Effect.orDie);
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_inbox_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)
  `.pipe(Effect.orDie);
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_inbox_push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      label TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `.pipe(Effect.orDie);
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_inbox_notified (key TEXT PRIMARY KEY, at TEXT NOT NULL)
  `.pipe(Effect.orDie);

  // One writer at a time, so a check-then-write (an answer, a dedupe) is never interleaved.
  const writes = Semaphore.makeUnsafe(1);
  const nowIso = Effect.map(Clock.currentTimeMillis, isoAt);

  const write = (item: ForkInboxItem) =>
    encodeItem(item).pipe(
      Effect.mapError(storeError),
      Effect.flatMap((data) => writeRow(item, data)),
    );
  const writeRow = (item: ForkInboxItem, data: string) =>
    sql`
      INSERT INTO fork_inbox_items (id, status, dedupe_key, updated_at, data)
      VALUES (${item.id}, ${item.status}, ${item.dedupeKey}, ${item.updatedAt}, ${data})
      ON CONFLICT (id) DO UPDATE SET
        status = excluded.status,
        dedupe_key = excluded.dedupe_key,
        updated_at = excluded.updated_at,
        data = excluded.data
    `.pipe(Effect.asVoid, Effect.mapError(storeError));

  const rowsToItems = (rows: ReadonlyArray<{ readonly data: string }>) =>
    Effect.forEach(rows, (row) => decodeItem(row.data).pipe(Effect.option)).pipe(
      Effect.map((items) => items.flatMap((item) => (item._tag === "Some" ? [item.value] : []))),
    );

  const getUnlocked = (id: string) =>
    sql<{ readonly data: string }>`SELECT data FROM fork_inbox_items WHERE id = ${id}`.pipe(
      Effect.mapError(storeError),
      Effect.flatMap(rowsToItems),
      Effect.map((items) => items[0] ?? null),
    );

  const expire = (item: ForkInboxItem, at: string): ForkInboxItem => ({
    ...item,
    status: "expired",
    updatedAt: at,
    resolution: {
      optionId: null,
      optionLabel: null,
      comment: null,
      by: "server",
      resolvedAt: at,
      delivery: "none",
      replyIn: null,
      closedBy: "expired",
      dismissReason: null,
      dismissNote: null,
    },
  });

  const supersede = Effect.fn("ForkInboxStore.supersede")(function* (
    id: string,
    by: string,
    at: string,
  ) {
    const old = yield* getUnlocked(id);
    if (old === null || old.status !== "open" || old.id === by) return;
    yield* write({
      ...old,
      status: "superseded",
      updatedAt: at,
      resolution: {
        optionId: null,
        optionLabel: null,
        comment: `Replaced by ${by}.`,
        by: "poster",
        resolvedAt: at,
        delivery: "none",
        replyIn: null,
        closedBy: "superseded",
        dismissReason: null,
        dismissNote: null,
      },
    });
  });

  // Most recently changed first, so a match lands on the newest card.
  const openRows = sql<{ readonly data: string }>`
    SELECT data FROM fork_inbox_items WHERE status = 'open' ORDER BY updated_at DESC
  `.pipe(Effect.mapError(storeError), Effect.flatMap(rowsToItems));
  const closedSince = (since: string) =>
    sql<{ readonly data: string }>`
      SELECT data FROM fork_inbox_items
      WHERE status != 'open' AND updated_at >= ${since}
      ORDER BY updated_at DESC
    `.pipe(Effect.mapError(storeError), Effect.flatMap(rowsToItems));

  const post: ForkInboxStore["Service"]["post"] = (input) =>
    writes
      .withPermits(1)(
        Effect.gen(function* () {
          const at = yield* nowIso;
          const fresh = yield* rule(() =>
            cardFromPost({
              id: `ibx_${SecureRandom.uuidV4Unsafe()}`,
              post: input.post,
              sourceThreadId: input.sourceThreadId,
              answerToThreadId: input.answerToThreadId,
              now: at,
            }),
          );
          let item = fresh;
          if (fresh.dedupeKey !== null) {
            const rows = yield* sql<{ readonly data: string }>`
            SELECT data FROM fork_inbox_items
            WHERE dedupe_key = ${fresh.dedupeKey} AND status = 'open'
            ORDER BY updated_at DESC LIMIT 1
          `.pipe(Effect.mapError(storeError));
            const existing = (yield* rowsToItems(rows))[0];
            if (existing !== undefined) item = repostOnto(existing, fresh, at);
          }
          if (item === fresh && fresh.subjects.length > 0) {
            const nowMs = yield* Clock.currentTimeMillis;
            const open = (yield* openRows).find(
              (candidate) => !isExpired(candidate, nowMs) && sameSubject(candidate, fresh),
            );
            if (open !== undefined) {
              item = repostOnto(open, fresh, at);
            } else {
              const matches = (yield* closedSince(isoAt(nowMs - SUBJECT_BLOCK_MS))).filter(
                (candidate) => blocksPost(candidate, fresh, nowMs),
              );
              // The user's latest word on the subject decides.
              const latest = matches[0];
              if (latest !== undefined) {
                const rule = repostRule(latest);
                const blocked =
                  rule === "after-discussion"
                    ? !(yield* input.discussionIdle?.(latest, nowMs) ?? Effect.succeed(false))
                    : rule === "blocked";
                if (blocked) return latest;
              }
            }
          }
          yield* write(item);
          if (item.supersedes !== null) yield* supersede(item.supersedes, item.id, at);
          return item;
        }),
      )
      .pipe(Effect.withSpan("ForkInboxStore.post"));

  const openItem = Effect.fn("ForkInboxStore.openItem")(function* (id: string) {
    const item = yield* getUnlocked(id);
    if (item === null) return yield* notFound(id);
    if (isExpired(item, yield* Clock.currentTimeMillis)) {
      yield* write(expire(item, yield* nowIso));
      return yield* closed({ ...item, status: "expired" });
    }
    if (item.status !== "open") return yield* closed(item);
    return item;
  });

  const update: ForkInboxStore["Service"]["update"] = (input) =>
    writes
      .withPermits(1)(
        Effect.gen(function* () {
          const item = yield* openItem(input.id);
          const at = yield* nowIso;
          const next = yield* rule(() => applyUpdate(item, input, at));
          yield* write(next);
          return next;
        }),
      )
      .pipe(Effect.withSpan("ForkInboxStore.update"));

  const close: ForkInboxStore["Service"]["close"] = (input) =>
    writes
      .withPermits(1)(
        Effect.gen(function* () {
          const item = yield* openItem(input.id);
          const next: ForkInboxItem = {
            ...item,
            status: input.status,
            updatedAt: input.resolution.resolvedAt,
            resolution: input.resolution,
          };
          yield* write(next);
          return next;
        }),
      )
      .pipe(Effect.withSpan("ForkInboxStore.close"));

  const snooze: ForkInboxStore["Service"]["snooze"] = (input) =>
    writes
      .withPermits(1)(
        Effect.gen(function* () {
          const item = yield* openItem(input.id);
          const next: ForkInboxItem = {
            ...item,
            snoozedUntil: input.until,
            history:
              input.until === null
                ? item.history
                : { ...item.history, snoozes: item.history.snoozes + 1 },
            updatedAt: yield* nowIso,
          };
          yield* write(next);
          return next;
        }),
      )
      .pipe(Effect.withSpan("ForkInboxStore.snooze"));

  const setRecord: ForkInboxStore["Service"]["setRecord"] = (input) =>
    writes
      .withPermits(1)(
        Effect.gen(function* () {
          const item = yield* getUnlocked(input.id);
          if (item === null) return yield* notFound(input.id);
          if (item.status !== "answered" || item.resolution === null) {
            return yield* invalid("Only an answered card can be kept on record.");
          }
          const { record: _record, ...resolution } = item.resolution;
          const next: ForkInboxItem = {
            ...item,
            resolution: {
              ...resolution,
              ...(input.record === null ? {} : { record: input.record }),
            },
          };
          yield* write(next);
          return next;
        }),
      )
      .pipe(Effect.withSpan("ForkInboxStore.setRecord"));

  const records: ForkInboxStore["Service"]["records"] = Effect.fn("ForkInboxStore.records")(
    function* (projectId) {
      const rows = yield* sql<{ readonly data: string }>`
        SELECT data FROM fork_inbox_items
        WHERE status = 'answered' AND json_type(data, '$.resolution.record') = 'object'
          AND (${projectId} IS NULL
            OR json_extract(data, '$.resolution.record.projectId') = ${projectId})
        ORDER BY json_extract(data, '$.resolution.resolvedAt') DESC
        LIMIT 50
      `.pipe(Effect.mapError(storeError));
      return yield* rowsToItems(rows);
    },
  );

  const reopen: ForkInboxStore["Service"]["reopen"] = (id) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const item = yield* getUnlocked(id);
        if (item === null) return;
        yield* write({ ...item, status: "open", resolution: null, updatedAt: yield* nowIso });
      }),
    );

  const list: ForkInboxStore["Service"]["list"] = writes
    .withPermits(1)(
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const since = isoAt(nowMs - CLOSED_VISIBLE_MS);
        const rows = yield* sql<{ readonly data: string }>`
          SELECT data FROM fork_inbox_items
          WHERE status = 'open' OR updated_at >= ${since}
          ORDER BY updated_at DESC
          LIMIT 500
        `.pipe(Effect.mapError(storeError));
        const items = yield* rowsToItems(rows);
        const at = isoAt(nowMs);
        return yield* Effect.forEach(items, (item) =>
          isExpired(item, nowMs)
            ? Effect.as(write(expire(item, at)), expire(item, at))
            : Effect.succeed(item),
        );
      }),
    )
    .pipe(Effect.withSpan("ForkInboxStore.list"));

  // Generous enough for years of cards; a retro reads a week or a month at a time.
  const history: ForkInboxStore["Service"]["history"] = Effect.fn("ForkInboxStore.history")(
    function* (window) {
      const since = window.since ?? "";
      const until = window.until ?? "\uffff";
      const rows = yield* sql<{ readonly data: string }>`
        SELECT data FROM fork_inbox_items
        WHERE json_extract(data, '$.createdAt') >= ${since}
          AND json_extract(data, '$.createdAt') < ${until}
        ORDER BY json_extract(data, '$.createdAt') ASC
        LIMIT 5000
      `.pipe(Effect.mapError(storeError));
      return yield* rowsToItems(rows);
    },
  );

  const kvGet = (key: string) =>
    sql<{ readonly value: string }>`SELECT value FROM fork_inbox_kv WHERE key = ${key}`.pipe(
      Effect.map((rows) => rows[0]?.value ?? null),
      Effect.mapError(storeError),
    );
  const kvSet = (key: string, value: string) =>
    sql`
      INSERT INTO fork_inbox_kv (key, value) VALUES (${key}, ${value})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value
    `.pipe(Effect.asVoid, Effect.mapError(storeError));

  const pushSettings = kvGet("push_settings").pipe(
    Effect.map((raw) => {
      if (raw === null) return DEFAULT_PUSH_SETTINGS;
      const decoded = decodeSettings(raw);
      return decoded._tag === "Some" ? decoded.value : DEFAULT_PUSH_SETTINGS;
    }),
  );

  const setPushSettings: ForkInboxStore["Service"]["setPushSettings"] = (settings) =>
    encodeSettings(settings).pipe(
      Effect.mapError(storeError),
      Effect.flatMap((raw) => kvSet("push_settings", raw)),
      Effect.as(settings),
    );

  const vapidKey: ForkInboxStore["Service"]["vapidKey"] = (create) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const raw = yield* kvGet("vapid_private_jwk");
        if (raw !== null) return yield* decodeJwk(raw).pipe(Effect.mapError(storeError));
        const jwk = create();
        yield* kvSet("vapid_private_jwk", yield* encodeJwk(jwk).pipe(Effect.mapError(storeError)));
        return jwk;
      }),
    );

  const subscriptions = sql<{
    readonly endpoint: string;
    readonly p256dh: string;
    readonly auth: string;
    readonly label: string;
  }>`SELECT endpoint, p256dh, auth, label FROM fork_inbox_push_subscriptions`.pipe(
    Effect.map((rows) =>
      rows.map((row) => ({
        endpoint: row.endpoint,
        keys: { p256dh: row.p256dh, auth: row.auth },
        label: row.label,
      })),
    ),
    Effect.mapError(storeError),
  );

  const addSubscription: ForkInboxStore["Service"]["addSubscription"] = (sub) =>
    Effect.flatMap(
      nowIso,
      (at) => sql`
      INSERT INTO fork_inbox_push_subscriptions (endpoint, p256dh, auth, label, created_at)
      VALUES (${sub.endpoint}, ${sub.keys.p256dh}, ${sub.keys.auth}, ${sub.label}, ${at})
      ON CONFLICT (endpoint) DO UPDATE SET
        p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label
    `,
    ).pipe(Effect.asVoid, Effect.mapError(storeError));

  const removeSubscription: ForkInboxStore["Service"]["removeSubscription"] = (endpoint) =>
    sql`DELETE FROM fork_inbox_push_subscriptions WHERE endpoint = ${endpoint}`.pipe(
      Effect.asVoid,
      Effect.mapError(storeError),
    );

  const notifiedKeys = sql<{ readonly key: string }>`SELECT key FROM fork_inbox_notified`.pipe(
    Effect.map((rows) => new Set(rows.map((row) => row.key)) as ReadonlySet<string>),
    Effect.mapError(storeError),
  );

  const markNotified: ForkInboxStore["Service"]["markNotified"] = Effect.fn(
    "ForkInboxStore.markNotified",
  )(function* (keys) {
    const at = yield* nowIso;
    for (const key of keys) {
      yield* sql`
          INSERT INTO fork_inbox_notified (key, at) VALUES (${key}, ${at})
          ON CONFLICT (key) DO NOTHING
        `.pipe(Effect.mapError(storeError));
    }
    // Keys of cards closed long ago are never needed again.
    const old = isoAt((yield* Clock.currentTimeMillis) - 7 * CLOSED_VISIBLE_MS);
    yield* sql`DELETE FROM fork_inbox_notified WHERE at < ${old}`.pipe(Effect.mapError(storeError));
  });

  return ForkInboxStore.of({
    post,
    update,
    close,
    snooze,
    setRecord,
    records,
    reopen,
    get: getUnlocked,
    list,
    history,
    pushSettings,
    setPushSettings,
    vapidKey,
    subscriptions,
    addSubscription,
    removeSubscription,
    notifiedKeys,
    markNotified,
  });
});

export const layer = Layer.effect(ForkInboxStore, make);
