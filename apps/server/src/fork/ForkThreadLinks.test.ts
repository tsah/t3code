import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ForkThreadLinks from "./ForkThreadLinks.ts";

const layer = ForkThreadLinks.layer.pipe(Layer.provide(Layer.fresh(SqlitePersistence.layerMemory)));

const lead = ThreadId.make("thread:lead");
const worker = ThreadId.make("thread:worker");
const successor = ThreadId.make("thread:successor");

it.effect("a thread keeps the first parent recorded for it and never parents itself", () =>
  Effect.gen(function* () {
    const links = yield* ForkThreadLinks.ForkThreadLinks;
    yield* links.record({ childThreadId: worker, parentThreadId: lead, kind: "launched" });
    // A launch retry, or a later takeover, does not re-parent it.
    yield* links.record({ childThreadId: worker, parentThreadId: successor, kind: "successor" });
    yield* links.record({ childThreadId: lead, parentThreadId: lead, kind: "launched" });
    yield* links.record({ childThreadId: successor, parentThreadId: worker, kind: "successor" });

    const parents = yield* links.parentsOf([worker, lead, successor]);
    expect(parents.get(worker)).toEqual({ threadId: lead, kind: "launched" });
    expect(parents.has(lead)).toBe(false);
    expect(parents.get(successor)).toEqual({ threadId: worker, kind: "successor" });
    expect((yield* links.list).map((link) => [link.childThreadId, link.parentThreadId])).toEqual([
      [worker, lead],
      [successor, worker],
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("without the service, recording is a no-op and lookups find nothing", () =>
  Effect.gen(function* () {
    yield* ForkThreadLinks.recordIfAvailable({
      childThreadId: worker,
      parentThreadId: lead,
      kind: "launched",
    });
    expect((yield* ForkThreadLinks.parentsOfIfAvailable([worker])).size).toBe(0);
  }),
);

it.effect(
  "attach re-parents by hand, refusing itself, unknown and upstream threads, and cycles",
  () =>
    Effect.gen(function* () {
      const links = yield* ForkThreadLinks.ForkThreadLinks;
      const id = ThreadId.make;
      // a ← b (fork link), b ← sub (upstream subagent), plus loose threads c and d.
      const upstream = new Map<ThreadId, ReadonlyArray<ThreadId>>([
        [id("a"), []],
        [id("b"), []],
        [id("sub"), [id("b")]],
        [id("c"), []],
        [id("d"), []],
      ]);
      const threads: ForkThreadLinks.ForkThreadLookup = (threadId) =>
        Effect.succeed(
          upstream.has(threadId) ? { upstreamParents: upstream.get(threadId)! } : null,
        );
      const refusal = (childThreadId: ThreadId, parentThreadId: ThreadId) =>
        links.attach({ childThreadId, parentThreadId }, threads).pipe(
          Effect.flip,
          Effect.map((error) =>
            error._tag === "ForkThreadLinkRefusedError" ? [error.reason, error.threadId] : error,
          ),
        );
      yield* links.record({ childThreadId: id("b"), parentThreadId: id("a"), kind: "launched" });

      expect(yield* refusal(id("a"), id("a"))).toEqual(["self", "a"]);
      expect(yield* refusal(id("missing"), id("a"))).toEqual(["not_found", "missing"]);
      expect(yield* refusal(id("c"), id("missing"))).toEqual(["not_found", "missing"]);
      expect(yield* refusal(id("sub"), id("c"))).toEqual(["upstream", "sub"]);
      // a sits above b through a fork link, and above sub through b's upstream lineage.
      expect(yield* refusal(id("a"), id("b"))).toEqual(["cycle", "b"]);
      expect(yield* refusal(id("a"), id("sub"))).toEqual(["cycle", "sub"]);

      // Attach replaces the recorded parent; detach removes it once.
      const moved = yield* links.attach(
        { childThreadId: id("b"), parentThreadId: id("c") },
        threads,
      );
      expect(moved).toMatchObject({ childThreadId: "b", parentThreadId: "c", kind: "attached" });
      yield* links.attach({ childThreadId: id("d"), parentThreadId: id("sub") }, threads);
      expect(yield* links.parentsOf([id("b"), id("d")])).toEqual(
        new Map([
          [id("b"), { threadId: id("c"), kind: "attached" }],
          [id("d"), { threadId: id("sub"), kind: "attached" }],
        ]),
      );
      // Now c's subtree holds b, sub and d: none can become c's parent.
      expect(yield* refusal(id("c"), id("d"))).toEqual(["cycle", "d"]);
      expect(yield* links.detach(id("b"))).toBe(true);
      expect(yield* links.detach(id("b"))).toBe(false);
      expect((yield* links.list).map((link) => link.childThreadId)).toEqual([id("d")]);
    }).pipe(Effect.provide(layer)),
);
