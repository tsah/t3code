import { EnvironmentId, type ForkThreadLink, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import {
  applyLineageLinkEdits,
  buildLineageForest,
  flattenLineageForest,
  lineageCollapsedKeys,
  lineageGroupChanges,
  lineageGroupKey,
  lineageKey,
  lineageKeyAction,
  lineageMoveRefusal,
  lineageShowsHosts,
  type LineageSort,
  type LineageSource,
  type LineageStatus,
  lineageStatus,
  type LineageRow,
  type LineageThread,
  settledGroupKey,
} from "./lineageTree";

const ENV = EnvironmentId.make("env-1");
const OTHER_ENV = EnvironmentId.make("env-2");

type TestThread = LineageThread & { readonly title: string; readonly status: LineageStatus };

function thread(
  id: string,
  options: {
    readonly environmentId?: EnvironmentId;
    readonly parent?: string;
    readonly relationship?: "fork" | "subagent";
    readonly delegatedFrom?: { readonly environmentId: EnvironmentId; readonly threadId: string };
    readonly archived?: boolean;
    readonly createdAt?: string;
    readonly updatedAt?: string;
    readonly title?: string;
    readonly status?: LineageStatus;
    readonly pinnedAt?: string;
    readonly pinOrderKey?: string;
    readonly group?: { readonly id: string; readonly name: string };
    readonly activeOrderKey?: string;
  } = {},
): TestThread {
  return {
    id: ThreadId.make(id),
    environmentId: options.environmentId ?? ENV,
    title: options.title ?? id,
    status: options.status ?? "idle",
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
    pinnedAt: options.pinnedAt ?? null,
    pinOrderKey: options.pinOrderKey ?? null,
    group: options.group ?? null,
    activeOrderKey: options.activeOrderKey ?? null,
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

function forest(
  threads: ReadonlyArray<TestThread>,
  options: {
    readonly links?: ReadonlyMap<EnvironmentId, ReadonlyArray<ForkThreadLink>>;
    readonly showArchived?: boolean;
    readonly sort?: LineageSort;
    readonly source?: LineageSource;
  } = {},
) {
  return buildLineageForest({
    source: options.source ?? "links",
    threads,
    links: options.links ?? new Map(),
    showArchived: options.showArchived ?? false,
    sort: options.sort ?? "recent",
    statusOf: (thread) => thread.status,
  });
}

/**
 * A row's thread id (`*` marks a group's lead), `#name` for a group's heading, or `[N settled]`
 * for the row folding settled threads.
 */
function rowId(row: LineageRow<TestThread>): string {
  if (row.type !== "thread") return `[${row.count} settled]`;
  if (row.node.group !== null) return `#${row.node.group.name}`;
  return `${row.node.lead ? "*" : ""}${row.node.thread.id}`;
}

function shape(...args: Parameters<typeof forest>) {
  return flattenLineageForest(forest(...args), new Set(), "").map((row) =>
    row.type === "thread"
      ? `${"  ".repeat(row.depth)}${rowId(row)}${row.node.kind ? `:${row.node.kind}` : ""}`
      : `${"  ".repeat(row.depth)}${rowId(row)}`,
  );
}

describe("buildLineageForest", () => {
  it("joins upstream lineage, delegation and fork links into one tree", () => {
    expect(
      shape(
        [
          thread("root", { updatedAt: "2026-01-05T00:00:00.000Z" }),
          thread("sub", { parent: "root", relationship: "subagent" }),
          thread("forked", { parent: "root", createdAt: "2026-01-02T00:00:00.000Z" }),
          thread("launched", { createdAt: "2026-01-03T00:00:00.000Z" }),
          thread("next", {}),
          thread("delegated", { delegatedFrom: { environmentId: ENV, threadId: "launched" } }),
          thread("orphan", { parent: "missing" }),
        ],
        {
          links: new Map([
            [ENV, [link("launched", "root", "launched"), link("next", "launched", "successor")]],
          ]),
        },
      ),
    ).toEqual([
      "root",
      "  sub:subagent",
      "  forked:fork",
      "  launched:launched",
      "    delegated:delegated",
      "    next:successor",
      "orphan",
    ]);
  });

  it("joins environments: delegation crosses them, lineage and fork links do not", () => {
    const rows = flattenLineageForest(
      forest(
        [
          thread("root", { updatedAt: "2026-01-05T00:00:00.000Z" }),
          // Same thread id on another host: a different thread.
          thread("root", { environmentId: OTHER_ENV }),
          thread("remote", {
            environmentId: OTHER_ENV,
            delegatedFrom: { environmentId: ENV, threadId: "root" },
          }),
          thread("remote-fork", { environmentId: OTHER_ENV, parent: "root" }),
          thread("cross-link", { environmentId: OTHER_ENV }),
          thread("lost", {
            environmentId: OTHER_ENV,
            delegatedFrom: { environmentId: EnvironmentId.make("gone"), threadId: "root" },
          }),
        ],
        // A link names threads of its own environment, so this one hangs from OTHER_ENV's root.
        { links: new Map([[OTHER_ENV, [link("cross-link", "root", "launched")]]]) },
      ),
      new Set(),
      "",
    );
    expect(
      rows.map(
        (row) =>
          `${"  ".repeat(row.depth)}${row.type === "thread" ? row.node.thread.environmentId : ""}/${rowId(row)}`,
      ),
    ).toEqual([
      "env-1/root",
      "  env-2/remote",
      "env-2/lost",
      "env-2/root",
      "  env-2/cross-link",
      "  env-2/remote-fork",
    ]);
  });

  it("prefers upstream lineage over a fork link and breaks cycles", () => {
    expect(
      shape([thread("a"), thread("b", { parent: "a", relationship: "subagent" }), thread("c")], {
        links: new Map([
          [
            ENV,
            [link("b", "c", "launched"), link("a", "b", "launched"), link("c", "c", "successor")],
          ],
        ]),
      }),
    ).toEqual(["a", "  b:subagent", "c"]);
  });

  it("hides archived threads and lifts their children to the nearest shown ancestor", () => {
    const threads = [
      thread("root"),
      thread("archived", { parent: "root", archived: true }),
      thread("child", { parent: "archived", relationship: "subagent" }),
    ];
    expect(shape(threads)).toEqual(["root", "  child:subagent"]);
    expect(shape(threads, { showArchived: true })).toEqual([
      "root",
      "  archived:fork",
      "    child:subagent",
    ]);
  });

  it("smart sort ranks lineages by their most pressing thread, then by recency", () => {
    const threads = [
      thread("busy", { status: "running", updatedAt: "2026-01-09T00:00:00.000Z" }),
      thread("quiet", { status: "idle", updatedAt: "2026-01-02T00:00:00.000Z" }),
      thread("asks", {
        parent: "quiet",
        status: "input",
        createdAt: "2026-01-03T00:00:00.000Z",
        updatedAt: "2026-01-03T00:00:00.000Z",
      }),
      thread("old-sibling", { parent: "quiet", status: "unread" }),
      thread("broken", { status: "failed", updatedAt: "2026-01-04T00:00:00.000Z" }),
      thread("waits", { status: "waiting", updatedAt: "2026-01-08T00:00:00.000Z" }),
      thread("finished", { status: "unread", updatedAt: "2026-01-07T00:00:00.000Z" }),
      thread("settled", { status: "settled", updatedAt: "2026-01-10T00:00:00.000Z" }),
      thread("snoozed", { status: "snoozed", updatedAt: "2026-01-10T00:00:00.000Z" }),
      thread("idle-new", { status: "idle", updatedAt: "2026-01-06T00:00:00.000Z" }),
      thread("idle-old", { status: "stopped", updatedAt: "2026-01-05T00:00:00.000Z" }),
    ];
    const smart = forest(threads, { sort: "smart" });
    expect(shape(threads, { sort: "smart" })).toEqual([
      // A quiet parent rises with the child that needs you, and keeps its children under it.
      "quiet",
      "  asks:fork",
      "  old-sibling:fork",
      "broken",
      "busy",
      "waits",
      "finished",
      "idle-new",
      "idle-old",
      "snoozed",
      // Settled threads fold into one row at the end of their level.
      "[1 settled]",
      "  settled",
    ]);
    const quiet = smart.byKey.get(lineageKey(ENV, ThreadId.make("quiet")))!;
    expect([quiet.status, quiet.subtreeStatus, quiet.latestAt]).toEqual([
      "idle",
      "input",
      "2026-01-03T00:00:00.000Z",
    ]);
    // Recent: newest activity first, its subtree included; children in creation order.
    expect(shape(threads).slice(0, 4)).toEqual(["snoozed", "busy", "waits", "finished"]);
    expect(shape(threads)).toContain("  old-sibling:fork");
  });
});

describe("pinned threads", () => {
  it("puts trees holding a pin first, in pin order, at every level, in either sort", () => {
    const pinned = "2026-01-01T00:00:00.000Z";
    const threads = [
      thread("busy", { status: "running", updatedAt: "2026-01-09T00:00:00.000Z" }),
      thread("lead"),
      thread("worker", { parent: "lead" }),
      thread("helper", { parent: "lead", pinnedAt: pinned, pinOrderKey: "b" }),
      thread("solo", { pinnedAt: pinned, pinOrderKey: "a" }),
    ];
    for (const sort of ["smart", "recent"] as const) {
      expect(shape(threads, { sort })).toEqual([
        "solo",
        "lead",
        "  helper:fork",
        "  worker:fork",
        "busy",
      ]);
    }
  });
});

describe("lineageStatus", () => {
  const now = "2026-01-10T00:00:00.000Z";
  const visited = "2026-01-05T00:00:00.000Z";
  const completed = (at: string) => ({
    runId: "run-1",
    status: "completed",
    requestedAt: at,
    startedAt: at,
    completedAt: at,
  });
  const cases: ReadonlyArray<
    readonly [string, Parameters<typeof makeThreadFixture>[0], LineageStatus]
  > = [
    ["a pending approval needs you", { hasPendingApprovals: true }, "approval"],
    ["a question needs you", { hasPendingUserInput: true }, "input"],
    ["a waiting guest message", { pendingGuestMessageCount: 1 }, "request"],
    [
      "a run that waits on another thread",
      { runtime: { status: "running" } as never, blockedOnThreadWait: true },
      "waiting",
    ],
    ["a running run", { runtime: { status: "running" } as never }, "running"],
    [
      "a usage limit",
      { runtime: { status: "failed", lastErrorClass: "usage_limit" } as never },
      "limited",
    ],
    [
      "a finished run not seen since",
      { runtime: null, latestRun: completed("2026-01-06T00:00:00.000Z") as never },
      "unread",
    ],
    [
      "a finished run already seen",
      { runtime: null, latestRun: completed("2026-01-04T00:00:00.000Z") as never },
      "idle",
    ],
    [
      "a settled thread",
      {
        runtime: null,
        latestRun: completed("2026-01-06T00:00:00.000Z") as never,
        settledOverride: "settled",
      },
      "settled",
    ],
    ["a snoozed thread", { snoozedUntil: "2026-02-01T00:00:00.000Z" }, "snoozed"],
    [
      "a snoozed thread that asks again",
      { snoozedUntil: "2026-02-01T00:00:00.000Z", hasPendingApprovals: true },
      "approval",
    ],
    ["an archived thread", { archivedAt: "2026-01-02T00:00:00.000Z" }, "archived"],
  ];
  it.each(cases)("%s", (_name, overrides, expected) => {
    expect(
      lineageStatus({ ...makeThreadFixture(overrides), ...overrides } as never, {
        now,
        lastVisitedAt: visited,
      }),
    ).toBe(expected);
  });
});

describe("lineageShowsHosts", () => {
  it("shows hosts only when threads come from more than one environment", () => {
    expect(lineageShowsHosts([])).toBe(false);
    expect(lineageShowsHosts([thread("a"), thread("b")])).toBe(false);
    expect(lineageShowsHosts([thread("a"), thread("b", { environmentId: OTHER_ENV })])).toBe(true);
  });
});

describe("flattenLineageForest", () => {
  const tree = forest([
    thread("root", { title: "Root" }),
    thread("a", { parent: "root", title: "Alpha" }),
    thread("a1", { parent: "a", title: "Needle here" }),
    thread("b", { parent: "root", title: "Beta" }),
    thread("far", { title: "On another host", environmentId: OTHER_ENV }),
  ]);
  const key = (id: string, environmentId = ENV) => lineageKey(environmentId, ThreadId.make(id));

  it("skips collapsed subtrees", () => {
    const rows = flattenLineageForest(tree, new Set([key("a")]), "");
    expect(rows.map((row) => [rowId(row), row.expanded])).toEqual([
      ["root", true],
      ["a", false],
      ["b", false],
      ["far", false],
    ]);
  });

  it("filters by title or host and keeps the ancestors of matches", () => {
    const rows = flattenLineageForest(tree, new Set([key("root")]), "needle");
    expect(rows.map((row) => rowId(row))).toEqual(["root", "a", "a1"]);
    const hostOf = (environmentId: EnvironmentId) =>
      environmentId === OTHER_ENV ? "puffin" : "albatross";
    expect(flattenLineageForest(tree, new Set(), "puff", hostOf).map((row) => rowId(row))).toEqual([
      "far",
    ]);
  });
});

describe("searching collapsed and settled threads", () => {
  it("finds a match under collapsed settled and top-level threads", () => {
    const tree = forest([
      thread("top", { title: "Top" }),
      thread("done", { parent: "top", status: "settled", title: "Done" }),
      thread("deep", { parent: "done", title: "Deep needle" }),
    ]);
    const collapsed = lineageCollapsedKeys(tree, new Map(), null);
    expect(flattenLineageForest(tree, collapsed, "").map((row) => rowId(row))).toEqual(["top"]);
    expect(flattenLineageForest(tree, collapsed, "needle").map((row) => rowId(row))).toEqual([
      "top",
      "done",
      "deep",
    ]);
  });
});

describe("lineageCollapsedKeys", () => {
  const tree = forest([
    thread("one"),
    thread("one-child", { parent: "one" }),
    thread("one-grandchild", { parent: "one-child" }),
    thread("one-done", { parent: "one", status: "settled" }),
    thread("one-done-child", { parent: "one-done" }),
    thread("two"),
    thread("two-child", { parent: "two" }),
    thread("alone"),
  ]);
  const key = (id: string) => lineageKey(ENV, ThreadId.make(id));
  const sorted = (keys: ReadonlySet<string>) => [...keys].toSorted();

  it("collapses top-level and settled threads, except the current thread's ancestors", () => {
    // The settled row under `one` folds too; `one-done` is in it.
    const oneSettled = settledGroupKey(key("one"));
    expect(sorted(lineageCollapsedKeys(tree, new Map(), key("one-grandchild")))).toEqual(
      [key("one-done"), key("two"), oneSettled].toSorted(),
    );
    expect(sorted(lineageCollapsedKeys(tree, new Map(), key("one-done-child")))).toEqual([
      key("two"),
    ]);
    // The current thread itself stays folded.
    expect(sorted(lineageCollapsedKeys(tree, new Map(), key("one")))).toEqual(
      [key("one"), key("one-done"), key("two"), oneSettled].toSorted(),
    );
    expect(sorted(lineageCollapsedKeys(tree, new Map(), key("alone")))).toEqual(
      [key("one"), key("one-done"), key("two"), oneSettled].toSorted(),
    );
    expect(sorted(lineageCollapsedKeys(tree, new Map(), null))).toEqual(
      [key("one"), key("one-done"), key("two"), oneSettled].toSorted(),
    );
  });

  it("lets threads opened or closed by hand win", () => {
    const toggled = new Map([
      [key("two"), true],
      [key("one-child"), false],
    ]);
    expect(sorted(lineageCollapsedKeys(tree, toggled, key("one-child")))).toEqual(
      [key("one-child"), key("one-done"), settledGroupKey(key("one"))].toSorted(),
    );
  });
});

describe("settled threads", () => {
  const tree = forest(
    [
      thread("top", { updatedAt: "2026-01-05T00:00:00.000Z" }),
      thread("live", { parent: "top", status: "running" }),
      thread("done-1", { parent: "top", status: "settled" }),
      thread("done-2", { parent: "top", status: "settled" }),
      thread("done-busy", { parent: "top", status: "settled" }),
      thread("busy-child", { parent: "done-busy", status: "running" }),
      thread("done-pinned", {
        parent: "top",
        status: "settled",
        pinnedAt: "2026-01-01T00:00:00.000Z",
      }),
      thread("old-1", { status: "settled" }),
      thread("old-2", { status: "settled" }),
      thread("lone", { parent: "live", status: "settled" }),
    ],
    { sort: "smart" },
  );
  const key = (id: string) => lineageKey(ENV, ThreadId.make(id));
  const ids = (collapsed: ReadonlySet<string>) =>
    flattenLineageForest(tree, collapsed, "").map(
      (row) =>
        `${"  ".repeat(row.depth)}${rowId(row)}${row.expanded ? "" : row.type === "settled" || (row.type === "thread" && row.node.children.length > 0) ? " +" : ""}`,
    );

  it("all fold into one collapsed row per level, after the rest", () => {
    const collapsed = lineageCollapsedKeys(tree, new Map(), key("live"));
    expect(ids(collapsed)).toEqual([
      "top",
      "  live",
      "    [1 settled] +",
      "  [4 settled] +",
      "[2 settled] +",
    ]);
    // A folded row says what is going on under it.
    const group = flattenLineageForest(tree, collapsed, "").find(
      (row) => row.key === settledGroupKey(key("top")),
    );
    expect(group).toMatchObject({ type: "settled", subtreeStatus: "running" });
  });

  it("open when the current thread is one of them", () => {
    expect(ids(lineageCollapsedKeys(tree, new Map(), key("done-2")))).toContain("    done-2");
  });

  it("open and close by hand", () => {
    const toggled = new Map([[settledGroupKey(null), true]]);
    expect(ids(lineageCollapsedKeys(tree, toggled, null)).slice(-3)).toEqual([
      "[2 settled]",
      "  old-1",
      "  old-2",
    ]);
    const rows = flattenLineageForest(tree, lineageCollapsedKeys(tree, toggled, null), "");
    const group = settledGroupKey(null);
    expect(lineageKeyAction(rows, group, "Enter")).toEqual({ type: "collapse", key: group });
    expect(lineageKeyAction(rows, key("old-1"), "h")).toEqual({ type: "focus", key: group });
  });

  it("show one by one in a search", () => {
    expect(
      flattenLineageForest(tree, lineageCollapsedKeys(tree, new Map(), null), "old").map(rowId),
    ).toEqual(["old-1", "old-2"]);
  });
});

describe("lineageKeyAction", () => {
  const tree = forest([
    thread("root", { updatedAt: "2026-01-02T00:00:00.000Z" }),
    thread("child", { parent: "root" }),
    thread("other"),
  ]);
  const open = flattenLineageForest(tree, new Set(), "");
  const k = (id: string) => lineageKey(ENV, ThreadId.make(id));
  const closed = flattenLineageForest(tree, new Set([k("root")]), "");

  it("moves, collapses to the parent, expands into children and opens", () => {
    expect(lineageKeyAction(open, k("root"), "j")).toEqual({ type: "focus", key: k("child") });
    expect(lineageKeyAction(open, k("root"), "ArrowUp")).toEqual({ type: "focus", key: k("root") });
    expect(lineageKeyAction(open, k("child"), "h")).toEqual({ type: "focus", key: k("root") });
    expect(lineageKeyAction(open, k("root"), "ArrowLeft")).toEqual({
      type: "collapse",
      key: k("root"),
    });
    expect(lineageKeyAction(closed, k("root"), "l")).toEqual({ type: "expand", key: k("root") });
    expect(lineageKeyAction(open, k("root"), "ArrowRight")).toEqual({
      type: "focus",
      key: k("child"),
    });
    expect(lineageKeyAction(open, k("other"), "Enter")).toEqual({ type: "open", key: k("other") });
  });
});

describe("re-parenting", () => {
  const threads = [
    thread("root", { updatedAt: "2026-01-03T00:00:00.000Z" }),
    thread("sub", { parent: "root", relationship: "subagent" }),
    thread("worker", { updatedAt: "2026-01-02T00:00:00.000Z" }),
    thread("helper"),
    thread("far", { environmentId: OTHER_ENV }),
  ];
  const links = new Map([[ENV, [link("helper", "worker", "launched")]]]);
  const k = (id: string, environmentId = ENV) => lineageKey(environmentId, ThreadId.make(id));

  it("moves fork links only, never into its own subtree or to another host", () => {
    const tree = forest(threads, { links });
    expect(lineageMoveRefusal(tree, k("sub"), k("worker"))).toBe("upstream");
    expect(lineageMoveRefusal(tree, k("sub"), null)).toBe("upstream");
    expect(lineageMoveRefusal(tree, k("worker"), k("worker"))).toBe("self");
    expect(lineageMoveRefusal(tree, k("worker"), k("helper"))).toBe("cycle");
    expect(lineageMoveRefusal(tree, k("worker"), k("far", OTHER_ENV))).toBe("other-host");
    expect(lineageMoveRefusal(tree, k("worker"), null)).toBe("top-level");
    expect(lineageMoveRefusal(tree, k("worker"), k("sub"))).toBeNull();
    expect(lineageMoveRefusal(tree, k("helper"), null)).toBeNull();
  });

  it("shows an attach or detach before the server's list catches up", () => {
    const attached = applyLineageLinkEdits(links, [
      {
        environmentId: ENV,
        childThreadId: ThreadId.make("worker"),
        link: link("worker", "sub", "attached"),
      },
      { environmentId: ENV, childThreadId: ThreadId.make("helper"), link: null },
    ]);
    expect(shape(threads, { links: attached })).toEqual([
      "root",
      "  sub:subagent",
      "    worker:attached",
      "helper",
      "far",
    ]);
  });
});

describe("groups mode", () => {
  const team = { id: "team", name: "Team" };
  const other = { id: "other", name: "Other" };
  const groups = { source: "groups" as const };

  it("hangs each group's members under one heading, lead first, in upstream's order", () => {
    expect(
      shape(
        [
          // Newer activity and a pressing status do not reorder members: the oldest leads.
          thread("worker-b", {
            group: team,
            createdAt: "2026-01-03T00:00:00.000Z",
            updatedAt: "2026-01-09T00:00:00.000Z",
            status: "input",
          }),
          thread("lead", { group: team, createdAt: "2026-01-01T00:00:00.000Z" }),
          thread("worker-a", { group: team, createdAt: "2026-01-02T00:00:00.000Z" }),
          // Upstream structure still nests, inside or outside a group.
          thread("sub", { parent: "lead", relationship: "subagent" }),
          thread("forked", { parent: "worker-a", group: team }),
          thread("alone", { updatedAt: "2026-01-04T00:00:00.000Z" }),
          thread("alone-sub", { parent: "alone", relationship: "subagent" }),
          // Fork links are links mode's: ignored here.
          thread("launched", { createdAt: "2026-01-05T00:00:00.000Z" }),
        ],
        {
          ...groups,
          sort: "smart",
          links: new Map([[ENV, [link("launched", "lead", "launched")]]]),
        },
      ),
    ).toEqual([
      "#Team",
      "  *lead",
      "    sub:subagent",
      "  worker-a",
      "    forked:fork",
      "  worker-b",
      "alone",
      "  alone-sub:subagent",
      "launched",
    ]);
  });

  it("follows a member's arranged place from the sidebar", () => {
    expect(
      shape(
        [
          thread("lead", { group: team, createdAt: "2026-01-01T00:00:00.000Z" }),
          thread("dragged", {
            group: team,
            createdAt: "2026-01-02T00:00:00.000Z",
            activeOrderKey: "0",
          }),
        ],
        groups,
      ),
    ).toEqual(["#Team", "  *dragged", "  lead"]);
  });

  it("joins a group's members across environments by group id", () => {
    const rows = flattenLineageForest(
      forest(
        [
          thread("lead", { group: team, createdAt: "2026-01-01T00:00:00.000Z" }),
          thread("remote", {
            environmentId: OTHER_ENV,
            group: team,
            createdAt: "2026-01-02T00:00:00.000Z",
          }),
        ],
        groups,
      ),
      new Set(),
      "",
    );
    expect(rows.map((row) => [row.key, row.depth])).toEqual([
      [lineageGroupKey("team"), 0],
      [lineageKey(ENV, ThreadId.make("lead")), 1],
      [lineageKey(OTHER_ENV, ThreadId.make("remote")), 1],
    ]);
  });

  it("ranks a group by its most pressing member, and a pinned group first", () => {
    const threads = [
      thread("quiet", { updatedAt: "2026-01-09T00:00:00.000Z" }),
      thread("lead", { group: team }),
      thread("asks", { group: team, status: "approval", createdAt: "2026-01-02T00:00:00.000Z" }),
      thread("other-lead", { group: other, status: "running" }),
    ];
    expect(shape(threads, { ...groups, sort: "smart" })).toEqual([
      "#Team",
      "  *lead",
      "  asks",
      "#Other",
      "  *other-lead",
      "quiet",
    ]);
    const built = forest(threads, groups);
    expect(built.byKey.get(lineageGroupKey("team"))?.status).toBe("approval");
    expect(
      shape(
        [...threads.slice(0, 3), thread("other-lead", { group: other, pinnedAt: "2026-01-01" })],
        { ...groups, sort: "smart" },
      )[0],
    ).toBe("#Other");
  });

  it("folds a group by default unless the current thread is in it; filters by its name", () => {
    const built = forest(
      [
        thread("lead", { group: team }),
        thread("member", { group: team, createdAt: "2026-01-02T00:00:00.000Z" }),
      ],
      groups,
    );
    const heading = lineageGroupKey("team");
    expect(lineageCollapsedKeys(built, new Map(), null).has(heading)).toBe(true);
    const current = lineageKey(ENV, ThreadId.make("member"));
    expect(lineageCollapsedKeys(built, new Map(), current).has(heading)).toBe(false);
    expect(flattenLineageForest(built, new Set([heading]), "tea").map((row) => row.key)).toEqual([
      heading,
    ]);
    // Enter on a heading folds it rather than opening a thread.
    const rows = flattenLineageForest(built, new Set(), "");
    expect(lineageKeyAction(rows, heading, "Enter")).toEqual({ type: "collapse", key: heading });
  });

  describe("lineageGroupChanges", () => {
    const built = forest(
      [
        thread("lead", { group: team }),
        thread("member", { group: team, createdAt: "2026-01-02T00:00:00.000Z" }),
        thread("loose", { title: "Loose\nthread" }),
        thread("target", { title: "Target thread" }),
      ],
      groups,
    );
    const key = (id: string) => lineageKey(ENV, ThreadId.make(id));
    const changes = (child: string, target: string | null) =>
      lineageGroupChanges(built, child, target, () => "new-id", "Thread group");
    const groupOf = (result: ReturnType<typeof changes>) =>
      "changes" in result
        ? result.changes.map((change) => [change.thread.id, change.group?.name ?? null])
        : result.refusal;

    it("adds a thread to the target's group, from a member or the heading", () => {
      expect(groupOf(changes(key("loose"), key("member")))).toEqual([["loose", "Team"]]);
      expect(groupOf(changes(key("loose"), lineageGroupKey("team")))).toEqual([["loose", "Team"]]);
    });

    it("makes a new group named after a target without one, and puts both in it", () => {
      const result = changes(key("loose"), key("target"));
      expect(result).toEqual({
        changes: [
          {
            thread: built.byKey.get(key("target"))!.thread,
            group: { id: "new-id", name: "Target thread" },
          },
          {
            thread: built.byKey.get(key("loose"))!.thread,
            group: { id: "new-id", name: "Target thread" },
          },
        ],
      });
    });

    it("takes a thread out of its group, and refuses what it cannot do", () => {
      expect(groupOf(changes(key("member"), null))).toEqual([["member", null]]);
      expect(groupOf(changes(key("loose"), null))).toBe("ungrouped");
      expect(groupOf(changes(key("member"), key("lead")))).toBe("same-group");
      expect(groupOf(changes(key("loose"), key("loose")))).toBe("self");
      expect(groupOf(changes(lineageGroupKey("team"), key("loose")))).toBe("heading");
    });
  });
});
