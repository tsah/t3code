import { EnvironmentId, type ForkThreadLink, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildLineageForest,
  flattenLineageForest,
  lineageKeyAction,
  type LineageThread,
} from "./lineageTree";

const ENV = EnvironmentId.make("env-1");
const OTHER_ENV = EnvironmentId.make("env-2");

type TestThread = LineageThread & { readonly title: string };

function thread(
  id: string,
  options: {
    readonly parent?: string;
    readonly relationship?: "fork" | "subagent";
    readonly delegatedFrom?: { readonly environmentId: EnvironmentId; readonly threadId: string };
    readonly archived?: boolean;
    readonly createdAt?: string;
    readonly updatedAt?: string;
    readonly title?: string;
  } = {},
): TestThread {
  return {
    id: ThreadId.make(id),
    title: options.title ?? id,
    lineage: {
      parentThreadId: options.parent === undefined ? null : ThreadId.make(options.parent),
      relationshipToParent: options.parent === undefined ? null : (options.relationship ?? "fork"),
      rootThreadId: ThreadId.make(options.parent ?? id),
    },
    delegatedFrom:
      options.delegatedFrom === undefined
        ? null
        : {
            environmentId: options.delegatedFrom.environmentId,
            threadId: ThreadId.make(options.delegatedFrom.threadId),
            title: "",
          },
    archivedAt: options.archived ? "2026-01-02T00:00:00.000Z" : null,
    createdAt: options.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: options.updatedAt ?? "2026-01-01T00:00:00.000Z",
  };
}

function link(child: string, parent: string, kind: ForkThreadLink["kind"]): ForkThreadLink {
  return {
    childThreadId: ThreadId.make(child),
    parentThreadId: ThreadId.make(parent),
    kind,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function shape(
  threads: ReadonlyArray<TestThread>,
  links: ReadonlyArray<ForkThreadLink> = [],
  showArchived = false,
) {
  const forest = buildLineageForest({ threads, links, environmentId: ENV, showArchived });
  return flattenLineageForest(forest, new Set(), "").map(
    (row) =>
      `${"  ".repeat(row.depth)}${row.node.thread.id}${row.node.kind ? `:${row.node.kind}` : ""}`,
  );
}

describe("buildLineageForest", () => {
  it("joins upstream lineage, local delegation and fork links into one tree", () => {
    expect(
      shape(
        [
          thread("root", { updatedAt: "2026-01-05T00:00:00.000Z" }),
          thread("sub", { parent: "root", relationship: "subagent" }),
          thread("forked", { parent: "root", createdAt: "2026-01-02T00:00:00.000Z" }),
          thread("launched", { createdAt: "2026-01-03T00:00:00.000Z" }),
          thread("next", {}),
          thread("delegated", { delegatedFrom: { environmentId: ENV, threadId: "launched" } }),
          thread("remote", { delegatedFrom: { environmentId: OTHER_ENV, threadId: "root" } }),
          thread("orphan", { parent: "missing" }),
        ],
        [link("launched", "root", "launched"), link("next", "launched", "successor")],
      ),
    ).toEqual([
      "root",
      "  sub:subagent",
      "  forked:fork",
      "  launched:launched",
      "    next:successor",
      "    delegated:delegated",
      "remote",
      "orphan",
    ]);
  });

  it("prefers upstream lineage over a fork link and breaks cycles", () => {
    expect(
      shape(
        [thread("a"), thread("b", { parent: "a", relationship: "subagent" }), thread("c")],
        [link("b", "c", "launched"), link("a", "b", "launched"), link("c", "c", "successor")],
      ),
    ).toEqual(["a", "  b:subagent", "c"]);
  });

  it("hides archived threads and lifts their children to the nearest shown ancestor", () => {
    const threads = [
      thread("root"),
      thread("archived", { parent: "root", archived: true }),
      thread("child", { parent: "archived", relationship: "subagent" }),
    ];
    expect(shape(threads)).toEqual(["root", "  child:subagent"]);
    expect(shape(threads, [], true)).toEqual(["root", "  archived:fork", "    child:subagent"]);
  });
});

describe("flattenLineageForest", () => {
  const forest = buildLineageForest({
    threads: [
      thread("root", { title: "Root" }),
      thread("a", { parent: "root", title: "Alpha" }),
      thread("a1", { parent: "a", title: "Needle here" }),
      thread("b", { parent: "root", title: "Beta" }),
    ],
    links: [],
    environmentId: ENV,
    showArchived: false,
  });

  it("skips collapsed subtrees", () => {
    const rows = flattenLineageForest(forest, new Set([ThreadId.make("a")]), "");
    expect(rows.map((row) => [row.node.thread.id, row.expanded])).toEqual([
      ["root", true],
      ["a", false],
      ["b", false],
    ]);
  });

  it("filters by title and keeps the ancestors of matches", () => {
    const rows = flattenLineageForest(forest, new Set([ThreadId.make("root")]), "needle");
    expect(rows.map((row) => row.node.thread.id)).toEqual(["root", "a", "a1"]);
  });
});

describe("lineageKeyAction", () => {
  const forest = buildLineageForest({
    threads: [thread("root"), thread("child", { parent: "root" }), thread("other")],
    links: [],
    environmentId: ENV,
    showArchived: false,
  });
  const open = flattenLineageForest(forest, new Set(), "");
  const closed = flattenLineageForest(forest, new Set([ThreadId.make("root")]), "");
  const id = (value: string) => ThreadId.make(value);

  it("moves, collapses to the parent, expands into children and opens", () => {
    expect(lineageKeyAction(open, id("root"), "j")).toEqual({ type: "focus", threadId: "child" });
    expect(lineageKeyAction(open, id("root"), "ArrowUp")).toEqual({
      type: "focus",
      threadId: "root",
    });
    expect(lineageKeyAction(open, id("child"), "h")).toEqual({ type: "focus", threadId: "root" });
    expect(lineageKeyAction(open, id("root"), "ArrowLeft")).toEqual({
      type: "collapse",
      threadId: "root",
    });
    expect(lineageKeyAction(closed, id("root"), "l")).toEqual({ type: "expand", threadId: "root" });
    expect(lineageKeyAction(open, id("root"), "ArrowRight")).toEqual({
      type: "focus",
      threadId: "child",
    });
    expect(lineageKeyAction(open, id("other"), "Enter")).toEqual({
      type: "open",
      threadId: "other",
    });
  });
});
