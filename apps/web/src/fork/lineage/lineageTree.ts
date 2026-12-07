/**
 * Fork-only: the thread tree behind the lineage view. Pure, so the view rebuilds it only when
 * its inputs change.
 */
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ForkThreadLink, ThreadId } from "@t3tools/contracts";

export type LineageLinkKind = "fork" | "subagent" | "delegated" | "launched" | "successor";

export type LineageThread = Pick<
  EnvironmentThreadShell,
  "id" | "lineage" | "delegatedFrom" | "archivedAt" | "createdAt" | "updatedAt"
>;

export interface LineageNode<T extends LineageThread> {
  readonly thread: T;
  /** How this thread hangs from its parent; null for a root. */
  readonly kind: LineageLinkKind | null;
  readonly parentId: ThreadId | null;
  readonly children: ReadonlyArray<LineageNode<T>>;
}

export interface LineageForest<T extends LineageThread> {
  readonly roots: ReadonlyArray<LineageNode<T>>;
  readonly byId: ReadonlyMap<ThreadId, LineageNode<T>>;
}

interface ParentLink {
  readonly parentId: ThreadId;
  readonly kind: LineageLinkKind;
}

/**
 * Upstream lineage wins over a local delegation, which wins over a fork link: a thread has one
 * parent here even when several records name one.
 */
function directParent(
  thread: LineageThread,
  environmentId: EnvironmentId,
  forkLinks: ReadonlyMap<ThreadId, ForkThreadLink>,
  known: ReadonlyMap<ThreadId, LineageThread>,
): ParentLink | null {
  const lineageParent = thread.lineage.parentThreadId;
  if (lineageParent !== null && known.has(lineageParent)) {
    return { parentId: lineageParent, kind: thread.lineage.relationshipToParent ?? "fork" };
  }
  const delegated = thread.delegatedFrom;
  if (delegated && delegated.environmentId === environmentId && known.has(delegated.threadId)) {
    return { parentId: delegated.threadId, kind: "delegated" };
  }
  const link = forkLinks.get(thread.id);
  if (link !== undefined && known.has(link.parentThreadId)) {
    return { parentId: link.parentThreadId, kind: link.kind };
  }
  return null;
}

const byUpdatedDesc = (left: LineageThread, right: LineageThread) =>
  right.updatedAt.localeCompare(left.updatedAt);
const byCreatedAsc = (left: LineageThread, right: LineageThread) =>
  left.createdAt.localeCompare(right.createdAt);

/**
 * Builds the forest of `threads` (one environment's). A hidden archived thread's children hang
 * from its nearest shown ancestor, keeping their own link kind. Roots sort by last update,
 * children by creation.
 */
export function buildLineageForest<T extends LineageThread>(input: {
  readonly threads: ReadonlyArray<T>;
  readonly links: ReadonlyArray<ForkThreadLink>;
  readonly environmentId: EnvironmentId;
  readonly showArchived: boolean;
}): LineageForest<T> {
  const known = new Map<ThreadId, T>();
  for (const thread of input.threads) known.set(thread.id, thread);
  const forkLinks = new Map<ThreadId, ForkThreadLink>();
  for (const link of input.links) forkLinks.set(link.childThreadId, link);

  const parents = new Map<ThreadId, ParentLink>();
  for (const thread of input.threads) {
    const parent = directParent(thread, input.environmentId, forkLinks, known);
    if (parent !== null) parents.set(thread.id, parent);
  }
  // A cycle has no root to hang from; cut it at the thread that closes it.
  for (const thread of input.threads) {
    const seen = new Set<ThreadId>([thread.id]);
    let current = parents.get(thread.id);
    while (current !== undefined) {
      if (seen.has(current.parentId)) {
        parents.delete(thread.id);
        break;
      }
      seen.add(current.parentId);
      current = parents.get(current.parentId);
    }
  }

  const isShown = (thread: T) => input.showArchived || thread.archivedAt === null;
  const shownParent = (thread: T): ParentLink | null => {
    const own = parents.get(thread.id);
    if (own === undefined) return null;
    let parentId: ThreadId | undefined = own.parentId;
    while (parentId !== undefined) {
      const parent = known.get(parentId)!;
      if (isShown(parent)) return { parentId, kind: own.kind };
      parentId = parents.get(parentId)?.parentId;
    }
    return null;
  };

  const childrenOf = new Map<ThreadId | null, T[]>();
  const kindOf = new Map<ThreadId, ParentLink | null>();
  for (const thread of input.threads) {
    if (!isShown(thread)) continue;
    const parent = shownParent(thread);
    kindOf.set(thread.id, parent);
    const key = parent?.parentId ?? null;
    const siblings = childrenOf.get(key);
    if (siblings === undefined) childrenOf.set(key, [thread]);
    else siblings.push(thread);
  }

  const byId = new Map<ThreadId, LineageNode<T>>();
  const build = (thread: T): LineageNode<T> => {
    const parent = kindOf.get(thread.id) ?? null;
    const node: LineageNode<T> = {
      thread,
      kind: parent?.kind ?? null,
      parentId: parent?.parentId ?? null,
      children: (childrenOf.get(thread.id) ?? []).toSorted(byCreatedAsc).map(build),
    };
    byId.set(thread.id, node);
    return node;
  };
  const roots = (childrenOf.get(null) ?? []).toSorted(byUpdatedDesc).map(build);
  return { roots, byId };
}

export interface LineageRow<T extends LineageThread> {
  readonly node: LineageNode<T>;
  readonly depth: number;
  readonly expanded: boolean;
}

/**
 * The rows on screen, depth first. With a filter, rows whose title matches show with their
 * ancestors, opened whatever `collapsed` says.
 */
export function flattenLineageForest<T extends LineageThread & { readonly title: string }>(
  forest: LineageForest<T>,
  collapsed: ReadonlySet<ThreadId>,
  filter: string,
): ReadonlyArray<LineageRow<T>> {
  const query = filter.trim().toLocaleLowerCase();
  const rows: LineageRow<T>[] = [];
  if (query === "") {
    const visit = (node: LineageNode<T>, depth: number) => {
      const expanded = node.children.length > 0 && !collapsed.has(node.thread.id);
      rows.push({ node, depth, expanded });
      if (expanded) for (const child of node.children) visit(child, depth + 1);
    };
    for (const root of forest.roots) visit(root, 0);
    return rows;
  }
  const matches = new Map<LineageNode<T>, boolean>();
  const anyMatch = (node: LineageNode<T>): boolean => {
    let result = node.thread.title.toLocaleLowerCase().includes(query);
    for (const child of node.children) result = anyMatch(child) || result;
    matches.set(node, result);
    return result;
  };
  for (const root of forest.roots) anyMatch(root);
  const visit = (node: LineageNode<T>, depth: number) => {
    if (!matches.get(node)) return;
    const shownChildren = node.children.filter((child) => matches.get(child));
    rows.push({ node, depth, expanded: shownChildren.length > 0 });
    for (const child of shownChildren) visit(child, depth + 1);
  };
  for (const root of forest.roots) visit(root, 0);
  return rows;
}

export type LineageKeyAction =
  | { readonly type: "focus"; readonly threadId: ThreadId }
  | { readonly type: "collapse"; readonly threadId: ThreadId }
  | { readonly type: "expand"; readonly threadId: ThreadId }
  | { readonly type: "open"; readonly threadId: ThreadId }
  | { readonly type: "none" };

const NONE: LineageKeyAction = { type: "none" };

/** What a tree key does at the focused row, vim keys and arrows alike. */
export function lineageKeyAction<T extends LineageThread>(
  rows: ReadonlyArray<LineageRow<T>>,
  focusedId: ThreadId | null,
  key: string,
): LineageKeyAction {
  if (rows.length === 0) return NONE;
  const index = rows.findIndex((row) => row.node.thread.id === focusedId);
  const row = index === -1 ? undefined : rows[index];
  const focusAt = (at: number): LineageKeyAction => ({
    type: "focus",
    threadId: rows[Math.max(0, Math.min(rows.length - 1, at))]!.node.thread.id,
  });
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
      if (row.expanded) return { type: "collapse", threadId: row.node.thread.id };
      return row.node.parentId === null ? NONE : { type: "focus", threadId: row.node.parentId };
    case "l":
    case "ArrowRight":
      if (row === undefined) return focusAt(0);
      if (row.node.children.length === 0) return NONE;
      if (!row.expanded) return { type: "expand", threadId: row.node.thread.id };
      return focusAt(index + 1);
    case "Enter":
      return row === undefined ? NONE : { type: "open", threadId: row.node.thread.id };
    default:
      return NONE;
  }
}

export type LineageStatus = "running" | "input" | "idle" | "error" | "stopped";

/** The sidebar's status, folded into the five the lineage view shows. */
export function lineageStatus(
  thread: Parameters<typeof resolveThreadListStatus>[0] & Pick<EnvironmentThreadShell, "latestRun">,
): LineageStatus {
  switch (resolveThreadListStatus(thread)) {
    case "approval":
    case "input":
    case "request":
      return "input";
    case "preparing":
    case "working":
    case "waiting":
      return "running";
    case "failed":
    case "limited":
      return "error";
    default:
      return thread.latestRun?.status === "interrupted" || thread.latestRun?.status === "cancelled"
        ? "stopped"
        : "idle";
  }
}
