/**
 * Fork-only: the thread tree behind the lineage view. Pure, so the view rebuilds it only when
 * its inputs change.
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { sortActiveThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId, ForkThreadLink, ThreadGroup, ThreadId } from "@t3tools/contracts";

export type LineageLinkKind =
  | "fork"
  | "subagent"
  | "delegated"
  | "launched"
  | "successor"
  | "attached";

export type LineageThread = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "lineage" | "delegatedFrom" | "archivedAt" | "createdAt" | "updatedAt"
> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      "pinnedAt" | "pinOrderKey" | "group" | "activeOrderKey" | "activeOrderAt" | "unsettledAt"
    >
  >;

/**
 * What hangs threads together besides upstream lineage: upstream thread groups, or the fork's
 * own links (launched, successor, attached).
 */
export type LineageSource = "groups" | "links";

/** The key of a group's heading row. */
export const lineageGroupKey = (groupId: string): string => `group:${groupId}`;

/** Where a pinned thread sits among pins, as the sidebar orders them; null when not pinned. */
function pinRank(thread: LineageThread): string | null {
  if (thread.pinnedAt == null) return null;
  // Keyed pins first in key order, then the rest by when they were pinned.
  return thread.pinOrderKey != null ? `0${thread.pinOrderKey}` : `1${thread.pinnedAt}`;
}

/** A thread's key across environments: thread ids are only unique within one. */
export const lineageKey = (environmentId: EnvironmentId, threadId: ThreadId): string =>
  scopedThreadKey(scopeThreadRef(environmentId, threadId));

/**
 * What a row says about its thread, most pressing first. Smart order ranks by this, so the
 * order of this list is the order of the view.
 */
const LINEAGE_STATUSES = [
  // Needs you: the agent or a guest waits on the user.
  "approval",
  "input",
  "request",
  // Broken: a failed run the user has not seen, or a usage limit.
  "failed",
  "limited",
  "running",
  // Running but held by others: a thread it waits on, background work, its subagents.
  "waiting",
  // Finished and not yet read.
  "unread",
  "idle",
  "stopped",
  // Its environment is not connected, so its state is unknown.
  "offline",
  "snoozed",
  "settled",
  "archived",
] as const;
export type LineageStatus = (typeof LINEAGE_STATUSES)[number];

const STATUS_RANK: Record<LineageStatus, number> = {
  approval: 0,
  input: 0,
  request: 0,
  failed: 1,
  limited: 1,
  running: 2,
  waiting: 3,
  unread: 4,
  idle: 5,
  stopped: 5,
  offline: 6,
  snoozed: 7,
  settled: 8,
  archived: 9,
};

export const lineageStatusRank = (status: LineageStatus): number => STATUS_RANK[status];

export type LineageStatusInput = ThreadListRowStatusInput &
  ThreadSnoozeShell &
  Pick<EnvironmentThreadShell, "archivedAt" | "settledOverride">;

/**
 * The sidebar's row status, with its snooze, settle and unread rules, as one word. A raised hand
 * (approval, question, guest, fresh failure) already ends a snooze in `effectiveSnoozed`.
 */
export function lineageStatus(
  thread: LineageStatusInput,
  options: { readonly now: string; readonly lastVisitedAt: string | null | undefined },
): LineageStatus {
  if (thread.archivedAt !== null) return "archived";
  const visited = { ...thread, lastVisitedAt: options.lastVisitedAt };
  const status = resolveThreadListRowStatus(visited);
  if (status === "approval" || status === "input" || status === "request") return status;
  if (effectiveSnoozed(thread, { now: options.now })) return "snoozed";
  switch (status) {
    case "failed":
    case "limited":
    case "waiting":
      return status;
    case "preparing":
    case "working":
      return "running";
    case "connecting":
    case "reconnecting":
    case "offline":
      return "offline";
    case "ready":
      break;
  }
  if (thread.settledOverride === "settled") return "settled";
  if (hasUnseenCompletion(visited)) return "unread";
  const run = thread.latestRun?.status;
  return run === "interrupted" || run === "cancelled" ? "stopped" : "idle";
}

/** What a waiting thread waits on, for its label. */
export function lineageWaitReason(
  thread: Pick<
    EnvironmentThreadShell,
    "blockedOnThreadWait" | "runningSubagentCount" | "pendingBackgroundTasks"
  >,
): "thread" | "subagents" | "background" {
  if (thread.blockedOnThreadWait === true) return "thread";
  if ((thread.runningSubagentCount ?? 0) > 0) return "subagents";
  return "background";
}

export type LineageSort = "smart" | "recent";

export interface LineageNode<T extends LineageThread> {
  /** For a group's heading, its lead thread. */
  readonly thread: T;
  readonly key: string;
  /** How this thread hangs from its parent; null for a root or a group member. */
  readonly kind: LineageLinkKind | null;
  /** Set on a group's heading only: its members are its children, in upstream's group order. */
  readonly group: ThreadGroup | null;
  /** The first member of its group, which upstream lists first. */
  readonly lead: boolean;
  readonly parentKey: string | null;
  readonly status: LineageStatus;
  /** The most pressing status in this subtree, its own included. */
  readonly subtreeStatus: LineageStatus;
  /** The newest update in this subtree. */
  readonly latestAt: string;
  /** The first pin in this subtree, its own included, as `pinRank` orders them; null for none. */
  readonly subtreePin: string | null;
  readonly children: ReadonlyArray<LineageNode<T>>;
}

export interface LineageForest<T extends LineageThread> {
  readonly roots: ReadonlyArray<LineageNode<T>>;
  readonly byKey: ReadonlyMap<string, LineageNode<T>>;
}

interface ParentLink {
  readonly parentKey: string;
  readonly kind: LineageLinkKind;
}

/**
 * Upstream lineage wins over a delegation, which wins over a fork link: a thread has one parent
 * here even when several records name one. Lineage and fork links stay inside one environment;
 * a delegation names its parent's environment, so it can cross to another.
 */
function directParent(
  thread: LineageThread,
  forkLinks: ReadonlyMap<string, ForkThreadLink>,
  known: ReadonlyMap<string, LineageThread>,
): ParentLink | null {
  const lineageParent = thread.lineage.parentThreadId;
  if (lineageParent !== null) {
    const parentKey = lineageKey(thread.environmentId, lineageParent);
    if (known.has(parentKey)) {
      return { parentKey, kind: thread.lineage.relationshipToParent ?? "fork" };
    }
  }
  const delegated = thread.delegatedFrom;
  if (delegated) {
    const parentKey = lineageKey(delegated.environmentId, delegated.threadId);
    if (known.has(parentKey)) return { parentKey, kind: "delegated" };
  }
  const link = forkLinks.get(lineageKey(thread.environmentId, thread.id));
  if (link !== undefined) {
    const parentKey = lineageKey(thread.environmentId, link.parentThreadId);
    if (known.has(parentKey)) return { parentKey, kind: link.kind };
  }
  return null;
}

const newerFirst = (left: string, right: string) => right.localeCompare(left);

/** Subtrees holding a pin come first, in pin order; the rest keep `sort`'s order. */
function compareNodes<T extends LineageThread>(
  sort: LineageSort,
  roots: boolean,
): (left: LineageNode<T>, right: LineageNode<T>) => number {
  const bySort = compareUnpinned<T>(sort, roots);
  return (left, right) => {
    if (left.subtreePin !== null || right.subtreePin !== null) {
      if (left.subtreePin === null) return 1;
      if (right.subtreePin === null) return -1;
      const byPin = left.subtreePin.localeCompare(right.subtreePin);
      if (byPin !== 0) return byPin;
    }
    return bySort(left, right);
  };
}

function compareUnpinned<T extends LineageThread>(
  sort: LineageSort,
  roots: boolean,
): (left: LineageNode<T>, right: LineageNode<T>) => number {
  if (sort === "smart") {
    return (left, right) =>
      STATUS_RANK[left.subtreeStatus] - STATUS_RANK[right.subtreeStatus] ||
      newerFirst(left.latestAt, right.latestAt) ||
      left.key.localeCompare(right.key);
  }
  // Recent: lineages by their newest activity, children in the order they began.
  return roots
    ? (left, right) =>
        newerFirst(left.latestAt, right.latestAt) || left.key.localeCompare(right.key)
    : (left, right) =>
        left.thread.createdAt.localeCompare(right.thread.createdAt) ||
        left.key.localeCompare(right.key);
}

/**
 * The forest of `threads` from every environment. A hidden archived thread's children hang from
 * its nearest shown ancestor. Smart sort ranks each level by its most pressing descendant.
 * Groups mode drops fork links and hangs each group's top-level threads from one heading.
 */
export function buildLineageForest<T extends LineageThread>(input: {
  readonly threads: ReadonlyArray<T>;
  /** Each environment's fork links; an environment without the RPC has none. */
  readonly links: ReadonlyMap<EnvironmentId, ReadonlyArray<ForkThreadLink>>;
  readonly showArchived: boolean;
  readonly sort: LineageSort;
  readonly statusOf: (thread: T) => LineageStatus;
  /** Default "links". */
  readonly source?: LineageSource;
}): LineageForest<T> {
  const byGroups = input.source === "groups";
  const known = new Map<string, T>();
  for (const thread of input.threads)
    known.set(lineageKey(thread.environmentId, thread.id), thread);
  const forkLinks = new Map<string, ForkThreadLink>();
  for (const [environmentId, links] of byGroups ? [] : input.links) {
    for (const link of links) forkLinks.set(lineageKey(environmentId, link.childThreadId), link);
  }

  const parents = new Map<string, ParentLink>();
  for (const [key, thread] of known) {
    const parent = directParent(thread, forkLinks, known);
    if (parent !== null) parents.set(key, parent);
  }
  // A cycle has no root to hang from; cut it at the thread that closes it.
  for (const key of known.keys()) {
    const seen = new Set<string>([key]);
    let current = parents.get(key);
    while (current !== undefined) {
      if (seen.has(current.parentKey)) {
        parents.delete(key);
        break;
      }
      seen.add(current.parentKey);
      current = parents.get(current.parentKey);
    }
  }

  const isShown = (thread: T) => input.showArchived || thread.archivedAt === null;
  const shownParent = (key: string): ParentLink | null => {
    const own = parents.get(key);
    if (own === undefined) return null;
    let parentKey: string | undefined = own.parentKey;
    while (parentKey !== undefined) {
      if (isShown(known.get(parentKey)!)) return { parentKey, kind: own.kind };
      parentKey = parents.get(parentKey)?.parentKey;
    }
    return null;
  };

  const childrenOf = new Map<string | null, string[]>();
  const linkOf = new Map<string, ParentLink | null>();
  for (const [key, thread] of known) {
    if (!isShown(thread)) continue;
    const parent = shownParent(key);
    linkOf.set(key, parent);
    const parentKey = parent?.parentKey ?? null;
    const siblings = childrenOf.get(parentKey);
    if (siblings === undefined) childrenOf.set(parentKey, [key]);
    else siblings.push(key);
  }

  // Groups: a grouped thread with no shown parent moves under its group's heading.
  const headings = new Map<string, ThreadGroup>();
  const headingOf = new Map<string, string>();
  if (byGroups) {
    const topLevel: string[] = [];
    const members = new Map<string, T[]>();
    for (const key of childrenOf.get(null) ?? []) {
      const thread = known.get(key)!;
      if (!thread.group) topLevel.push(key);
      else members.set(thread.group.id, [...(members.get(thread.group.id) ?? []), thread]);
    }
    for (const [groupId, threads] of members) {
      const headingKey = lineageGroupKey(groupId);
      // Upstream's Active order: the group's first thread first, later ones below.
      const ordered = sortActiveThreadsByOrderKey(threads);
      const keys = ordered.map((thread) => lineageKey(thread.environmentId, thread.id));
      for (const key of keys) headingOf.set(key, headingKey);
      headings.set(headingKey, ordered[0]!.group!);
      childrenOf.set(headingKey, keys);
      topLevel.push(headingKey);
    }
    childrenOf.set(null, topLevel);
  }

  const byChild = compareNodes<T>(input.sort, false);
  const byKey = new Map<string, LineageNode<T>>();
  const build = (key: string, lead = false): LineageNode<T> => {
    const group = headings.get(key) ?? null;
    const childKeys = childrenOf.get(key) ?? [];
    // A group keeps upstream's member order in either sort.
    const children =
      group === null
        ? childKeys.map((child) => build(child)).toSorted(byChild)
        : childKeys.map((child, index) => build(child, index === 0));
    const thread = group === null ? known.get(key)! : children[0]!.thread;
    const parent = group === null ? (linkOf.get(key) ?? null) : null;
    // A heading has no state of its own: it takes its most pressing member's.
    const own = group === null ? input.statusOf(thread) : null;
    let subtreeStatus: LineageStatus = own ?? "archived";
    let latestAt = group === null ? thread.updatedAt : "";
    let subtreePin = group === null ? pinRank(thread) : null;
    for (const child of children) {
      if (child.subtreePin !== null && (subtreePin === null || child.subtreePin < subtreePin)) {
        subtreePin = child.subtreePin;
      }
      if (STATUS_RANK[child.subtreeStatus] < STATUS_RANK[subtreeStatus]) {
        subtreeStatus = child.subtreeStatus;
      }
      if (child.latestAt > latestAt) latestAt = child.latestAt;
    }
    const node: LineageNode<T> = {
      thread,
      key,
      kind: parent?.kind ?? null,
      group,
      lead,
      parentKey: headingOf.get(key) ?? parent?.parentKey ?? null,
      status: own ?? subtreeStatus,
      subtreeStatus,
      latestAt,
      subtreePin,
      children,
    };
    byKey.set(key, node);
    return node;
  };
  const roots = (childrenOf.get(null) ?? [])
    .map((key) => build(key))
    .toSorted(compareNodes(input.sort, true));
  return { roots, byKey };
}

/** Hosts are worth a column only when the threads come from more than one environment. */
export function lineageShowsHosts(threads: ReadonlyArray<Pick<LineageThread, "environmentId">>) {
  const first = threads[0]?.environmentId;
  return threads.some((thread) => thread.environmentId !== first);
}

/** The key of the row that folds the settled children of `parentKey` (null: top level). */
export const settledGroupKey = (parentKey: string | null): string => `settled:${parentKey ?? ""}`;

/** The children that fold into the level's "settled" row: every settled one, whatever is under it. */
function settledGroup<T extends LineageThread>(
  children: ReadonlyArray<LineageNode<T>>,
): ReadonlyArray<LineageNode<T>> {
  return children.filter((child) => child.status === "settled");
}

/**
 * What starts collapsed: top-level threads and settled threads, at any depth, that have children,
 * and the settled rows; except the ancestors of `currentKey` and the settled row holding it, so
 * the view opens on the current thread, itself folded. `toggled` holds the rows opened or closed
 * by hand since, and wins over that default.
 */
export function lineageCollapsedKeys<T extends LineageThread>(
  forest: LineageForest<T>,
  toggled: ReadonlyMap<string, boolean>,
  currentKey: string | null,
): ReadonlySet<string> {
  const ancestors = new Set<string>();
  const onPath = new Set<string>(currentKey === null ? [] : [currentKey]);
  for (let at = forest.byKey.get(currentKey ?? "")?.parentKey ?? null; at !== null;) {
    ancestors.add(at);
    onPath.add(at);
    at = forest.byKey.get(at)?.parentKey ?? null;
  }
  const collapsed = new Set<string>();
  const foldSettled = (parentKey: string | null, children: ReadonlyArray<LineageNode<T>>) => {
    const group = settledGroup(children);
    if (group.length > 0 && !group.some((child) => onPath.has(child.key))) {
      collapsed.add(settledGroupKey(parentKey));
    }
  };
  foldSettled(null, forest.roots);
  for (const node of forest.byKey.values()) {
    if (node.children.length === 0) continue;
    foldSettled(node.key, node.children);
    if (ancestors.has(node.key)) continue;
    if (node.parentKey === null || node.status === "settled") collapsed.add(node.key);
  }
  for (const [key, expanded] of toggled) {
    if (expanded) collapsed.delete(key);
    else collapsed.add(key);
  }
  return collapsed;
}

export interface LineageThreadRow<T extends LineageThread> {
  readonly type: "thread";
  readonly key: string;
  readonly node: LineageNode<T>;
  readonly depth: number;
  readonly expanded: boolean;
}

/** One row standing for the settled children of `parentKey`, as `settledGroup` picks them. */
export interface LineageSettledRow {
  readonly type: "settled";
  readonly key: string;
  readonly parentKey: string | null;
  readonly count: number;
  /** The most pressing status among the folded threads and everything under them. */
  readonly subtreeStatus: LineageStatus;
  readonly depth: number;
  readonly expanded: boolean;
}

export type LineageRow<T extends LineageThread> = LineageThreadRow<T> | LineageSettledRow;

/**
 * The rows on screen, depth first, each level's settled threads folded into one row after the
 * rest. With a filter, rows whose title or host matches show with their ancestors, opened
 * whatever `collapsed` says, and nothing folds.
 */
export function flattenLineageForest<T extends LineageThread & { readonly title: string }>(
  forest: LineageForest<T>,
  collapsed: ReadonlySet<string>,
  filter: string,
  hostOf: (environmentId: EnvironmentId) => string | undefined = () => undefined,
): ReadonlyArray<LineageRow<T>> {
  const query = filter.trim().toLocaleLowerCase();
  const rows: LineageRow<T>[] = [];
  const threadRow = (node: LineageNode<T>, depth: number, expanded: boolean) =>
    rows.push({ type: "thread", key: node.key, node, depth, expanded });
  if (query === "") {
    const visitLevel = (
      parentKey: string | null,
      children: ReadonlyArray<LineageNode<T>>,
      depth: number,
    ) => {
      const group = settledGroup(children);
      for (const child of children) if (!group.includes(child)) visit(child, depth);
      if (group.length === 0) return;
      const key = settledGroupKey(parentKey);
      const expanded = !collapsed.has(key);
      const subtreeStatus = group.reduce<LineageStatus>(
        (best, child) =>
          STATUS_RANK[child.subtreeStatus] < STATUS_RANK[best] ? child.subtreeStatus : best,
        "settled",
      );
      rows.push({
        type: "settled",
        key,
        parentKey,
        count: group.length,
        subtreeStatus,
        depth,
        expanded,
      });
      if (expanded) for (const child of group) visit(child, depth + 1);
    };
    const visit = (node: LineageNode<T>, depth: number) => {
      const expanded = node.children.length > 0 && !collapsed.has(node.key);
      threadRow(node, depth, expanded);
      if (expanded) visitLevel(node.key, node.children, depth + 1);
    };
    visitLevel(null, forest.roots, 0);
    return rows;
  }
  const matches = new Map<LineageNode<T>, boolean>();
  const anyMatch = (node: LineageNode<T>): boolean => {
    // A heading matches by the group's name; its lead's title and host match on the lead's row.
    let result =
      node.group === null
        ? node.thread.title.toLocaleLowerCase().includes(query) ||
          (hostOf(node.thread.environmentId)?.toLocaleLowerCase().includes(query) ?? false)
        : node.group.name.toLocaleLowerCase().includes(query);
    for (const child of node.children) result = anyMatch(child) || result;
    matches.set(node, result);
    return result;
  };
  for (const root of forest.roots) anyMatch(root);
  const visit = (node: LineageNode<T>, depth: number) => {
    if (!matches.get(node)) return;
    const shownChildren = node.children.filter((child) => matches.get(child));
    threadRow(node, depth, shownChildren.length > 0);
    for (const child of shownChildren) visit(child, depth + 1);
  };
  for (const root of forest.roots) visit(root, 0);
  return rows;
}

export type LineageKeyAction =
  | { readonly type: "focus"; readonly key: string }
  | { readonly type: "collapse"; readonly key: string }
  | { readonly type: "expand"; readonly key: string }
  | { readonly type: "open"; readonly key: string }
  | { readonly type: "none" };

const NONE: LineageKeyAction = { type: "none" };

/** What a tree key does at the focused row, vim keys and arrows alike. */
export function lineageKeyAction<T extends LineageThread>(
  rows: ReadonlyArray<LineageRow<T>>,
  focusedKey: string | null,
  key: string,
): LineageKeyAction {
  if (rows.length === 0) return NONE;
  const index = rows.findIndex((row) => row.key === focusedKey);
  const row = index === -1 ? undefined : rows[index];
  const focusAt = (at: number): LineageKeyAction => ({
    type: "focus",
    key: rows[Math.max(0, Math.min(rows.length - 1, at))]!.key,
  });
  // The row above that holds this one: its parent thread, or the settled row it folds into.
  const holder =
    row === undefined
      ? undefined
      : rows.slice(0, index).findLast((above) => above.depth < row.depth);
  const hasChildren = row !== undefined && (row.type === "settled" || row.node.children.length > 0);
  switch (key) {
    case "j":
    case "ArrowDown":
      return focusAt(index + 1);
    case "k":
    case "ArrowUp":
      return focusAt(index === -1 ? 0 : index - 1);
    case "Home":
      return focusAt(0);
    case "End":
      return focusAt(rows.length - 1);
    case "h":
    case "ArrowLeft":
      if (row === undefined) return focusAt(0);
      if (row.expanded) return { type: "collapse", key: row.key };
      return holder === undefined ? NONE : { type: "focus", key: holder.key };
    case "l":
    case "ArrowRight":
      if (row === undefined) return focusAt(0);
      if (!hasChildren) return NONE;
      if (!row.expanded) return { type: "expand", key: row.key };
      return focusAt(index + 1);
    case "Enter":
      if (row === undefined) return NONE;
      // The settled row and a group's heading are not threads; Enter folds or unfolds them.
      if (row.type === "settled" || row.node.group !== null)
        return { type: row.expanded ? "collapse" : "expand", key: row.key };
      return { type: "open", key: row.key };
    default:
      return NONE;
  }
}

/** Why a thread cannot move where the user asked, or null when it can. */
export type LineageMoveRefusal = "upstream" | "self" | "cycle" | "other-host" | "top-level";

/**
 * Only fork links move. A thread whose parent is upstream lineage (fork, subagent) or a
 * delegation keeps it: those drive the stop cascade and subagent views. The server checks the
 * same rules; this answers at once, before a round trip. `targetKey` null detaches.
 */
export function lineageMoveRefusal<T extends LineageThread>(
  forest: LineageForest<T>,
  childKey: string,
  targetKey: string | null,
): LineageMoveRefusal | null {
  const child = forest.byKey.get(childKey);
  if (child === undefined) return "self";
  if (child.thread.lineage.parentThreadId !== null || child.thread.delegatedFrom) return "upstream";
  if (targetKey === null) return child.kind === null ? "top-level" : null;
  if (targetKey === childKey) return "self";
  const target = forest.byKey.get(targetKey);
  if (target === undefined) return "self";
  if (target.thread.environmentId !== child.thread.environmentId) return "other-host";
  for (let at: string | null = target.parentKey; at !== null;) {
    if (at === childKey) return "cycle";
    at = forest.byKey.get(at)?.parentKey ?? null;
  }
  return null;
}

/** A fork link change the view shows before the server's list catches up; null detaches. */
export interface LineageLinkEdit {
  readonly environmentId: EnvironmentId;
  readonly childThreadId: ThreadId;
  readonly link: ForkThreadLink | null;
}

/** `links` with `edits` applied, later edits winning. */
export function applyLineageLinkEdits(
  links: ReadonlyMap<EnvironmentId, ReadonlyArray<ForkThreadLink>>,
  edits: ReadonlyArray<LineageLinkEdit>,
): ReadonlyMap<EnvironmentId, ReadonlyArray<ForkThreadLink>> {
  if (edits.length === 0) return links;
  const result = new Map(links);
  for (const edit of edits) {
    const kept = (result.get(edit.environmentId) ?? []).filter(
      (link) => link.childThreadId !== edit.childThreadId,
    );
    result.set(edit.environmentId, edit.link === null ? kept : [...kept, edit.link]);
  }
  return result;
}

/** Why a thread cannot join or leave a group where the user asked, or null when it can. */
export type LineageGroupRefusal = "heading" | "self" | "same-group" | "ungrouped";

/** The group change for one thread; null takes it out of its group. */
export interface LineageGroupChange<T extends LineageThread> {
  readonly thread: T;
  readonly group: ThreadGroup | null;
}

/**
 * Groups mode's `m` and `x`: the changes that put `childKey`'s thread in the group of the row at
 * `targetKey` (a thread or a heading), or take it out of its group when `targetKey` is null. A
 * target with no group gets a new one, named after it, from `newGroupId`, and joins it too.
 */
export function lineageGroupChanges<T extends LineageThread & { readonly title: string }>(
  forest: LineageForest<T>,
  childKey: string,
  targetKey: string | null,
  newGroupId: () => string,
  /** The new group's name when the target's title makes none. */
  fallbackName: string,
):
  | { readonly refusal: LineageGroupRefusal }
  | { readonly changes: ReadonlyArray<LineageGroupChange<T>> } {
  const child = forest.byKey.get(childKey);
  if (child === undefined || child.group !== null) return { refusal: "heading" };
  if (targetKey === null) {
    return child.thread.group
      ? { changes: [{ thread: child.thread, group: null }] }
      : { refusal: "ungrouped" };
  }
  const target = forest.byKey.get(targetKey);
  if (target === undefined || targetKey === childKey) return { refusal: "self" };
  const group = target.group ?? target.thread.group ?? null;
  if (group !== null) {
    return child.thread.group?.id === group.id
      ? { refusal: "same-group" }
      : { changes: [{ thread: child.thread, group }] };
  }
  const created: ThreadGroup = {
    id: newGroupId(),
    name: lineageGroupName(target.thread.title) || fallbackName,
  };
  return {
    changes: [
      { thread: target.thread, group: created },
      { thread: child.thread, group: created },
    ],
  };
}

const NAME_MAX_LENGTH = 80;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** A thread title as a group name, as the server names a new group: one line, at most 80. */
function lineageGroupName(title: string): string {
  let name = "";
  for (const { segment } of graphemes.segment(title.replace(/[\p{Cc}\s]+/gu, " ").trim())) {
    if (name.length + segment.length > NAME_MAX_LENGTH) break;
    name += segment;
  }
  return name.trim();
}
