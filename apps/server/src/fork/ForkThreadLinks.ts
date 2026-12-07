/**
 * Fork-only: parent links for launched and successor threads, kept out of lineage so the stop
 * cascade never follows them. The table is created on first use, not in a numbered migration,
 * so upstream migration numbers cannot collide with the fork's.
 */
import {
  ForkThreadLink,
  type ForkThreadLinkKind,
  ForkThreadLinkRefusedError,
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

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type { ThreadManagementServiceShape } from "../orchestration-v2/ThreadManagementService.ts";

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
    /**
     * Hangs `childThreadId` under `parentThreadId` by hand, replacing any fork link it had.
     * Refuses a thread whose parent comes from upstream lineage or a delegation, and a parent
     * that is the child or sits under it through any kind of link.
     */
    readonly attach: (
      input: { readonly childThreadId: ThreadId; readonly parentThreadId: ThreadId },
      threads: ForkThreadLookup,
    ) => Effect.Effect<ForkThreadLink, ForkThreadLinkError | ForkThreadLinkRefusedError>;
    /** Removes the child's fork link; false when it had none. */
    readonly detach: (childThreadId: ThreadId) => Effect.Effect<boolean, ForkThreadLinkError>;
  }
>()("t3/fork/ForkThreadLinks") {}

/** What re-parenting needs to know of a thread: whether it exists, and its upstream parents. */
export interface ForkThreadFacts {
  /** The upstream lineage parent and the delegating thread, when the thread has them. */
  readonly upstreamParents: ReadonlyArray<ThreadId>;
}

/** Looks a thread up in this environment; null when it does not exist or was deleted. */
export type ForkThreadLookup = (
  threadId: ThreadId,
) => Effect.Effect<ForkThreadFacts | null, ForkThreadLinkError>;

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

  const writeError = (cause: unknown) => new ForkThreadLinkError({ operation: "write", cause });

  const attach: ForkThreadLinks["Service"]["attach"] = Effect.fn("ForkThreadLinks.attach")(
    function* ({ childThreadId, parentThreadId }, threads) {
      if (childThreadId === parentThreadId) {
        return yield* new ForkThreadLinkRefusedError({ reason: "self", threadId: childThreadId });
      }
      const child = yield* threads(childThreadId);
      if (child === null) {
        return yield* new ForkThreadLinkRefusedError({
          reason: "not_found",
          threadId: childThreadId,
        });
      }
      if (child.upstreamParents.length > 0) {
        return yield* new ForkThreadLinkRefusedError({
          reason: "upstream",
          threadId: childThreadId,
        });
      }
      if ((yield* threads(parentThreadId)) === null) {
        return yield* new ForkThreadLinkRefusedError({
          reason: "not_found",
          threadId: parentThreadId,
        });
      }
      // Walk up from the new parent through fork links and upstream parents alike: meeting
      // the child means the parent sits under it.
      const forkParents = new Map<ThreadId, ThreadId>();
      for (const link of yield* list) forkParents.set(link.childThreadId, link.parentThreadId);
      const seen = new Set<ThreadId>();
      const pending: ThreadId[] = [parentThreadId];
      while (pending.length > 0) {
        const threadId = pending.pop()!;
        if (threadId === childThreadId) {
          return yield* new ForkThreadLinkRefusedError({
            reason: "cycle",
            threadId: parentThreadId,
          });
        }
        if (seen.has(threadId)) continue;
        seen.add(threadId);
        const forkParent = forkParents.get(threadId);
        if (forkParent !== undefined) pending.push(forkParent);
        pending.push(...((yield* threads(threadId))?.upstreamParents ?? []));
      }
      const link: ForkThreadLink = {
        childThreadId,
        parentThreadId,
        kind: "attached",
        createdAt: DateTime.formatIso(yield* DateTime.now),
      };
      yield* sql`
        INSERT INTO fork_thread_links (child_thread_id, parent_thread_id, kind, created_at)
        VALUES (${childThreadId}, ${parentThreadId}, ${link.kind}, ${link.createdAt})
        ON CONFLICT (child_thread_id) DO UPDATE SET
          parent_thread_id = excluded.parent_thread_id,
          kind = excluded.kind,
          created_at = excluded.created_at
      `.pipe(Effect.mapError(writeError));
      return link;
    },
  );

  const detach: ForkThreadLinks["Service"]["detach"] = Effect.fn("ForkThreadLinks.detach")(
    function* (childThreadId) {
      const removed = yield* sql<{ readonly childThreadId: string }>`
        DELETE FROM fork_thread_links WHERE child_thread_id = ${childThreadId}
        RETURNING child_thread_id AS "childThreadId"
      `.pipe(Effect.mapError(writeError));
      return removed.length > 0;
    },
  );

  return ForkThreadLinks.of({ record, parentsOf, list, attach, detach });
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

/** Facts from the orchestrator's shells: lineage parent and delegating thread are upstream. */
export const threadLookupFrom =
  (getThreadShell: ThreadManagementServiceShape["getThreadShell"]): ForkThreadLookup =>
  (threadId) =>
    getThreadShell(threadId).pipe(
      Effect.mapError((cause) => new ForkThreadLinkError({ operation: "read", cause })),
      Effect.map((shell) =>
        shell === null || shell.deletedAt !== null
          ? null
          : {
              upstreamParents: [
                ...(shell.lineage.parentThreadId === null ? [] : [shell.lineage.parentThreadId]),
                ...(shell.delegatedFrom == null ? [] : [shell.delegatedFrom.threadId]),
              ],
            },
      ),
    );

const linksUnavailable = Effect.die("Fork thread links are not available on this server.");

/** Body of the `fork.threadLinks.attach` RPC. */
export const attachForRpc = Effect.fn("ForkThreadLinks.attachForRpc")(function* (input: {
  readonly childThreadId: ThreadId;
  readonly parentThreadId: ThreadId;
}) {
  const links = yield* Effect.serviceOption(ForkThreadLinks);
  if (links._tag === "None") return yield* linksUnavailable;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const link = yield* links.value
    .attach(input, threadLookupFrom(threads.getThreadShell))
    .pipe(Effect.catchTags({ ForkThreadLinkError: Effect.die }));
  return { link };
});

/** Body of the `fork.threadLinks.detach` RPC. */
export const detachForRpc = Effect.fn("ForkThreadLinks.detachForRpc")(function* (input: {
  readonly childThreadId: ThreadId;
}) {
  const links = yield* Effect.serviceOption(ForkThreadLinks);
  if (links._tag === "None") return yield* linksUnavailable;
  return { detached: yield* links.value.detach(input.childThreadId).pipe(Effect.orDie) };
});

/** Body of the `fork.threadLinks.list` RPC. */
export const listForRpc = Effect.serviceOption(ForkThreadLinks).pipe(
  Effect.flatMap((links) =>
    links._tag === "Some" ? links.value.list.pipe(Effect.orDie) : Effect.succeed([]),
  ),
  Effect.map((links) => ({ links })),
);
