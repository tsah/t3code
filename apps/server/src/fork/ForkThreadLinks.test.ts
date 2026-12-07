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
