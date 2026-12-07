/**
 * Fork-only: parent links for launched and successor threads, kept out of lineage so the stop
 * cascade never follows them. The table is created on first use, not in a numbered migration,
 * so upstream migration numbers cannot collide with the fork's.
 */
import {
  ForkThreadLink,
  type ForkThreadLinkKind,
  type ForkLaunchParent,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

export class ForkThreadLinkError extends Schema.TaggedError<ForkThreadLinkError>()(
  "ForkThreadLinkError",
  {
    operation: Schema.Literals(["read", "write"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not ${this.operation} fork thread links.`;
  }
}

export class ForkThreadLinks extends Context.Service<
  ForkThreadLinks,
  {
    /** Records that `childThreadId` came from `parentThreadId`. A thread has at most one parent. */
    readonly record: (input: {
      readonly childThreadId: ThreadId;
      readonly parentThreadId: ThreadId;
      readonly kind: ForkThreadLinkKind;
    }) => Effect.Effect<void, ForkThreadLinkError>;
    /** The parent of each of `childThreadIds` that has one. */
    readonly parentsOf: (
      childThreadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<ReadonlyMap<ThreadId, ForkLaunchParent>, ForkThreadLinkError>;
    readonly list: Effect.Effect<ReadonlyArray<ForkThreadLink>, ForkThreadLinkError>;
  }
>()("t3/fork/ForkThreadLinks") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_thread_links (
      child_thread_id TEXT PRIMARY KEY,
      parent_thread_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `.pipe(Effect.orDie);
  yield* sql`
    CREATE INDEX IF NOT EXISTS fork_thread_links_parent
    ON fork_thread_links (parent_thread_id)
  `.pipe(Effect.orDie);

  const columns = sql`
    child_thread_id AS "childThreadId",
    parent_thread_id AS "parentThreadId",
    kind,
    created_at AS "createdAt"
  `;

  const findByChildren = SqlSchema.findAll({
    Request: Schema.Array(Schema.String),
    Result: ForkThreadLink,
    execute: (ids) =>
      sql`SELECT ${columns} FROM fork_thread_links WHERE ${sql.in("child_thread_id", ids)}`,
  });

  const findAll = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ForkThreadLink,
    execute: () => sql`SELECT ${columns} FROM fork_thread_links ORDER BY created_at`,
  });

  const record: ForkThreadLinks["Service"]["record"] = Effect.fn("ForkThreadLinks.record")(
    function* (input) {
      if (input.childThreadId === input.parentThreadId) return;
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      // The first parent wins: a launch retry replays the same link, and nothing re-parents.
      yield* sql`
        INSERT INTO fork_thread_links (child_thread_id, parent_thread_id, kind, created_at)
        VALUES (${input.childThreadId}, ${input.parentThreadId}, ${input.kind}, ${createdAt})
        ON CONFLICT (child_thread_id) DO NOTHING
      `.pipe(Effect.mapError((cause) => new ForkThreadLinkError({ operation: "write", cause })));
    },
  );

  const parentsOf: ForkThreadLinks["Service"]["parentsOf"] = Effect.fn("ForkThreadLinks.parentsOf")(
    function* (childThreadIds) {
      const result = new Map<ThreadId, ForkLaunchParent>();
      if (childThreadIds.length === 0) return result;
      const rows = yield* findByChildren(childThreadIds).pipe(
        Effect.mapError((cause) => new ForkThreadLinkError({ operation: "read", cause })),
      );
      for (const row of rows)
        result.set(row.childThreadId, { threadId: row.parentThreadId, kind: row.kind });
      return result;
    },
  );

  const list = findAll(undefined).pipe(
    Effect.mapError((cause) => new ForkThreadLinkError({ operation: "read", cause })),
    Effect.withSpan("ForkThreadLinks.list"),
  );

  return ForkThreadLinks.of({ record, parentsOf, list });
});

export const layer = Layer.effect(ForkThreadLinks, make);

/**
 * Best effort: a link is extra information, so failing to read or write one never fails the
 * upstream operation it rides along with.
 */
export const recordIfAvailable = (input: Parameters<ForkThreadLinks["Service"]["record"]>[0]) =>
  Effect.serviceOption(ForkThreadLinks).pipe(
    Effect.flatMap((links) =>
      links._tag === "Some" ? links.value.record(input).pipe(Effect.ignore) : Effect.void,
    ),
  );

export const parentsOfIfAvailable = (childThreadIds: ReadonlyArray<ThreadId>) =>
  Effect.serviceOption(ForkThreadLinks).pipe(
    Effect.flatMap((links) =>
      links._tag === "Some"
        ? links.value
            .parentsOf(childThreadIds)
            .pipe(Effect.orElseSucceed((): ReadonlyMap<ThreadId, ForkLaunchParent> => new Map()))
        : Effect.succeed<ReadonlyMap<ThreadId, ForkLaunchParent>>(new Map()),
    ),
  );

/** Body of the `fork.threadLinks.list` RPC. */
export const listForRpc = Effect.serviceOption(ForkThreadLinks).pipe(
  Effect.flatMap((links) =>
    links._tag === "Some" ? links.value.list.pipe(Effect.orDie) : Effect.succeed([]),
  ),
  Effect.map((links) => ({ links })),
);
