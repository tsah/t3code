import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  ForkThreadLink,
  ScopedThreadRef,
  ThreadGroup,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  AlarmClockIcon,
  ArchiveIcon,
  PinIcon,
  CheckCheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  CircleStopIcon,
  CloudOffIcon,
  GaugeIcon,
  HourglassIcon,
  type LucideIcon,
  MessageCircleQuestionIcon,
  ShieldAlertIcon,
  UserRoundIcon,
} from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Kbd } from "../../components/ui/kbd";
import { useSetThreadGroups } from "../../components/ThreadGroupDialog";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn, randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironmentThreadGroupsEnabled, useQuietThreadShells } from "../../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import {
  forkThreadLinkAttach,
  forkThreadLinkDetach,
  forkThreadLinksByEnvironment,
  forkThreadLinksList,
} from "./forkThreadLinksState";
import {
  applyLineageLinkEdits,
  buildLineageForest,
  flattenLineageForest,
  lineageCollapsedKeys,
  type LineageGroupChange,
  lineageGroupChanges,
  lineageGroupKey,
  type LineageGroupRefusal,
  type LineageLinkKind,
  lineageKey,
  lineageKeyAction,
  type LineageLinkEdit,
  type LineageMoveRefusal,
  lineageMoveRefusal,
  type LineageSettledRow,
  type LineageThreadRow,
  lineageShowsHosts,
  type LineageSort,
  type LineageSource,
  type LineageStatus,
  lineageStatus,
  lineageStatusRank,
  lineageWaitReason,
} from "./lineageTree";
import { useLineageViewStore } from "./lineageViewStore";

const NO_TOGGLED: ReadonlyMap<string, boolean> = new Map();
const NO_VISITS: Readonly<Record<string, string>> = {};

const rowDomId = (key: string) => `fork-lineage-row-${key}`;

/** The row the keys act on: tinted and outlined, so it stands apart from a hovered row. */
const FOCUSED_ROW =
  "bg-primary/15 text-foreground outline-1 outline-primary/70 -outline-offset-1 outline-solid";

const scrollIntoView = (element: HTMLElement | null) => {
  element?.scrollIntoView({ block: "nearest" });
};

/** Colour carries urgency; quiet states share the muted tone so the loud ones stand out. */
const STATUS_LOOK = {
  approval: { Icon: ShieldAlertIcon, className: "text-warning-foreground", tone: "loud" },
  input: { Icon: MessageCircleQuestionIcon, className: "text-warning-foreground", tone: "loud" },
  request: { Icon: UserRoundIcon, className: "text-guest-foreground", tone: "loud" },
  failed: { Icon: CircleAlertIcon, className: "text-error-foreground", tone: "loud" },
  limited: { Icon: GaugeIcon, className: "text-error-foreground", tone: "loud" },
  running: { Icon: CircleDotIcon, className: "text-info-foreground", tone: "normal" },
  waiting: { Icon: HourglassIcon, className: "text-info-foreground/70", tone: "normal" },
  unread: { Icon: CircleCheckIcon, className: "text-success-foreground", tone: "loud" },
  idle: { Icon: CircleIcon, className: "text-muted-foreground", tone: "normal" },
  stopped: { Icon: CircleStopIcon, className: "text-muted-foreground", tone: "normal" },
  offline: { Icon: CloudOffIcon, className: "text-muted-foreground", tone: "quiet" },
  snoozed: { Icon: AlarmClockIcon, className: "text-muted-foreground", tone: "quiet" },
  settled: { Icon: CheckCheckIcon, className: "text-muted-foreground", tone: "quiet" },
  archived: { Icon: ArchiveIcon, className: "text-muted-foreground", tone: "quiet" },
} satisfies Record<
  LineageStatus,
  { Icon: LucideIcon; className: string; tone: "loud" | "normal" | "quiet" }
>;

type LineageThreadShell = EnvironmentThreadShell;

/** Fork-only: every thread the client holds, from every environment, as a tree of who started whom. */
export function LineageView() {
  const close = () => useLineageViewStore.getState().setOpen(false);
  const navigate = useNavigate();
  const routeTarget = resolveThreadRouteTarget(useParams({ strict: false }));
  const currentRef = routeTarget?.kind === "server" ? routeTarget.threadRef : null;

  const openThread = (ref: ScopedThreadRef) => {
    close();
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <LineageTree
        initialFocusKey={
          currentRef === null ? null : lineageKey(currentRef.environmentId, currentRef.threadId)
        }
        onOpenThread={openThread}
      />
    </Dialog>
  );
}

function LineageTree(props: {
  readonly initialFocusKey: string | null;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const shells = useQuietThreadShells();
  const identities = useEnvironmentIdentities();
  const connected = useConnectedEnvironmentIds();
  const links = useAtomValue(forkThreadLinksByEnvironment(connected.join("\n")));
  const hostLabels = new Map(
    identities.map((identity) => [identity.environmentId, identity.label] as const),
  );
  const resolve = useMessages();
  const gt = useGT();
  const setThreadGroups = useSetThreadGroups();
  // The sidebar's "Add to group" command; it reports its own failures.
  const setGroups = async (
    changes: ReadonlyArray<LineageGroupChange<LineageThreadShell>>,
  ): Promise<LineageReparentResult> => {
    const off = changes.find(
      (change) => !readEnvironmentThreadGroupsEnabled(change.thread.environmentId),
    );
    if (off !== undefined) {
      const host = hostLabels.get(off.thread.environmentId) ?? off.thread.environmentId;
      return {
        ok: false,
        message: gt`Thread groups are off on ${{ host }}. Turn them on in Settings → Labs.`,
      };
    }
    await setThreadGroups(changes);
    return { ok: true };
  };
  const attach = useAtomCommand(forkThreadLinkAttach, { reportFailure: false });
  const detach = useAtomCommand(forkThreadLinkDetach, { reportFailure: false });
  const reparent = async (input: LineageReparentInput): Promise<LineageReparentResult> => {
    const result =
      input.parentThreadId === null
        ? await detach({
            environmentId: input.environmentId,
            input: { childThreadId: input.childThreadId },
          })
        : await attach({
            environmentId: input.environmentId,
            input: { childThreadId: input.childThreadId, parentThreadId: input.parentThreadId },
          });
    appAtomRegistry.refresh(forkThreadLinksList({ environmentId: input.environmentId, input: {} }));
    return result._tag === "Success"
      ? { ok: true }
      : { ok: false, message: formatEnvironmentQueryError(result.cause, resolve) };
  };
  return (
    <LineageTreePanel
      {...props}
      threads={shells}
      links={links}
      hostLabels={hostLabels}
      onReparent={reparent}
      onSetGroups={setGroups}
    />
  );
}

export interface LineageReparentInput {
  readonly environmentId: EnvironmentId;
  readonly childThreadId: ThreadId;
  /** Null detaches the thread to top level. */
  readonly parentThreadId: ThreadId | null;
}

export type LineageReparentResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/** The tree itself, fed the threads of every environment, their fork links and host names. */
export function LineageTreePanel(props: {
  readonly threads: ReadonlyArray<LineageThreadShell>;
  readonly links: ReadonlyMap<EnvironmentId, ReadonlyArray<ForkThreadLink>>;
  readonly hostLabels: ReadonlyMap<EnvironmentId, string>;
  readonly initialFocusKey: string | null;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
  readonly onReparent: (input: LineageReparentInput) => Promise<LineageReparentResult>;
  /** Groups mode's `m` and `x`: puts threads in groups or takes them out. */
  readonly onSetGroups: (
    changes: ReadonlyArray<LineageGroupChange<LineageThreadShell>>,
  ) => Promise<LineageReparentResult>;
}) {
  const gt = useGT();
  const source = useLineageViewStore((state) => state.source);
  const treeRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const nowMinute = useNowMinute();
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById) ?? NO_VISITS;
  const [showArchived, setShowArchived] = useState(false);
  const [sort, setSort] = useState<LineageSort>("smart");
  // Threads opened or closed by hand; the rest follow lineageCollapsedKeys.
  const [toggled, setToggled] = useState(NO_TOGGLED);
  const [filter, setFilter] = useState("");
  // The view opens typing into the filter, as if `/` had been pressed; Tab moves to the tree keys.
  const [filterOpen, setFilterOpen] = useState(true);
  // Focus follows the thread, not the position, so a live reorder never moves the cursor.
  const [focusedKey, setFocusedKey] = useState(props.initialFocusKey);
  // The thread `m` picked up, waiting for its new parent.
  const [movingKey, setMovingKey] = useState<string | null>(null);
  // The thread one `x` asked to detach; a second `x` on it confirms.
  const [detachKey, setDetachKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Changes shown at once, before the server's list catches up.
  const [edits, setEdits] = useState<ReadonlyArray<LineageLinkEdit>>([]);

  const now = `${nowMinute}Z`;
  const hostOf = (environmentId: EnvironmentId) => props.hostLabels.get(environmentId);
  const showHosts = lineageShowsHosts(props.threads);
  const forest = buildLineageForest({
    threads: props.threads,
    links: applyLineageLinkEdits(props.links, edits),
    // A search looks through everything, archived threads included.
    showArchived: showArchived || filter.trim() !== "",
    sort,
    source,
    statusOf: (thread) => {
      const key = lineageKey(thread.environmentId, thread.id);
      // Server visits win; a server that predates them leaves the local watermark.
      const lastVisitedAt =
        thread.lastVisitedAt === undefined ? localVisits[key] : thread.lastVisitedAt;
      return lineageStatus(thread, { now, lastVisitedAt });
    },
  });
  const collapsed = lineageCollapsedKeys(forest, toggled, props.initialFocusKey);
  const rows = flattenLineageForest(forest, collapsed, filter, hostOf);
  const focused = rows.some((row) => row.key === focusedKey) ? focusedKey : (rows[0]?.key ?? null);
  let needYou = 0;
  let running = 0;
  for (const node of forest.byKey.values()) {
    // A group's heading only repeats its members' states.
    if (node.group !== null) continue;
    if (lineageStatusRank(node.status) === 0) needYou += 1;
    else if (node.status === "running") running += 1;
  }

  const titleOf = (key: string) => forest.byKey.get(key)?.thread.title ?? "";
  const movingTitle = movingKey === null ? null : titleOf(movingKey);

  const refusalText = (refusal: LineageMoveRefusal, childKey: string): string => {
    const title = titleOf(childKey);
    switch (refusal) {
      case "upstream":
        return gt`“${{ title }}” is a subagent, fork or delegated thread. That parent decides what stopping a thread stops, so it cannot change here.`;
      case "self":
        return gt`A thread cannot be its own parent.`;
      case "cycle":
        return gt`That thread is under “${{ title }}”, so it cannot become its parent.`;
      case "other-host":
        return gt`A thread can only move under a thread on its own host.`;
      case "top-level":
        return gt`“${{ title }}” is already top level.`;
    }
  };

  const reparent = (childKey: string, targetKey: string | null) => {
    const child = forest.byKey.get(childKey)?.thread;
    const parent = targetKey === null ? null : forest.byKey.get(targetKey)?.thread;
    if (child === undefined || parent === undefined) return;
    const edit: LineageLinkEdit = {
      environmentId: child.environmentId,
      childThreadId: child.id,
      link:
        parent === null
          ? null
          : {
              childThreadId: child.id,
              parentThreadId: parent.id,
              kind: "attached",
              createdAt: now,
            },
    };
    setEdits((current) => [...current, edit]);
    setMovingKey(null);
    setDetachKey(null);
    setNotice(null);
    setFocusedKey(childKey);
    if (targetKey !== null) setExpanded(targetKey, true);
    void props
      .onReparent({
        environmentId: child.environmentId,
        childThreadId: child.id,
        parentThreadId: parent?.id ?? null,
      })
      .then((result) => {
        if (result.ok) return;
        setEdits((current) => current.filter((candidate) => candidate !== edit));
        setNotice(gt`Could not move “${{ title: child.title }}”: ${{ message: result.message }}`);
      });
  };

  const groupRefusalText = (refusal: LineageGroupRefusal, childKey: string): string => {
    const title = titleOf(childKey);
    switch (refusal) {
      case "heading":
        return gt`Pick a thread, not a group heading.`;
      case "self":
        return gt`Pick another thread to group it with.`;
      case "same-group":
        return gt`“${{ title }}” is already in that group.`;
      case "ungrouped":
        return gt`“${{ title }}” is not in a group.`;
    }
  };

  /** Groups mode: put `childKey` in the group of `targetKey`, or take it out when null. */
  const regroup = (childKey: string, targetKey: string | null) => {
    const result = lineageGroupChanges(forest, childKey, targetKey, randomUUID, gt`Thread group`);
    if ("refusal" in result) {
      setNotice(groupRefusalText(result.refusal, childKey));
      return;
    }
    setMovingKey(null);
    setDetachKey(null);
    setNotice(null);
    setFocusedKey(childKey);
    const joined = result.changes[0]?.group ?? null;
    if (joined !== null) setExpanded(lineageGroupKey(joined.id), true);
    void props.onSetGroups(result.changes).then((outcome) => {
      if (!outcome.ok) setNotice(outcome.message);
    });
  };

  /** Groups mode's `m`, `p`, `-` and `x`: the same keys, acting on groups. */
  const runGroupKey = (key: string, at: string): boolean => {
    if (key === "x") {
      setMovingKey(null);
      const result = lineageGroupChanges(forest, at, null, randomUUID, "");
      if ("refusal" in result) {
        setDetachKey(null);
        setNotice(groupRefusalText(result.refusal, at));
      } else if (detachKey === at) {
        regroup(at, null);
      } else {
        setDetachKey(at);
        setNotice(gt`Press x again to take “${{ title: titleOf(at) }}” out of its group.`);
      }
      return true;
    }
    setDetachKey(null);
    if (key === "m") {
      if (movingKey === at) setMovingKey(null);
      else if (forest.byKey.get(at)?.group != null) setNotice(groupRefusalText("heading", at));
      else {
        setMovingKey(at);
        setNotice(null);
      }
      return true;
    }
    if (movingKey === null) return false;
    if (key === "p" || key === "Enter" || key === "-") {
      regroup(movingKey, key === "-" ? null : at);
      return true;
    }
    return false;
  };

  /** `m`, `p`, `-` and `x`: move and detach. True when the key was one of them. */
  const runEditKey = (key: string): boolean => {
    // The settled row is not a thread: nothing to move or detach.
    if (focused === null || !forest.byKey.has(focused)) return false;
    if (source === "groups") return runGroupKey(key, focused);
    if (key === "x") {
      setMovingKey(null);
      const refusal = lineageMoveRefusal(forest, focused, null);
      if (refusal !== null) {
        setDetachKey(null);
        setNotice(refusalText(refusal, focused));
      } else if (detachKey === focused) {
        reparent(focused, null);
      } else {
        setDetachKey(focused);
        setNotice(gt`Press x again to make “${{ title: titleOf(focused) }}” top level.`);
      }
      return true;
    }
    setDetachKey(null);
    if (key === "m") {
      const refusal = lineageMoveRefusal(forest, focused, null);
      if (movingKey === focused) setMovingKey(null);
      else if (refusal === "upstream") setNotice(refusalText(refusal, focused));
      else {
        setMovingKey(focused);
        setNotice(null);
      }
      return true;
    }
    if (movingKey === null) return false;
    if (key === "p" || key === "Enter" || key === "-") {
      const target = key === "-" ? null : focused;
      const refusal = lineageMoveRefusal(forest, movingKey, target);
      if (refusal === null) reparent(movingKey, target);
      else setNotice(refusalText(refusal, movingKey));
      return true;
    }
    return false;
  };

  const openKey = (key: string) => {
    const thread = forest.byKey.get(key)?.thread;
    if (thread !== undefined) props.onOpenThread(scopeThreadRef(thread.environmentId, thread.id));
  };

  const setExpanded = (key: string, expanded: boolean) => {
    setToggled((current) => new Map(current).set(key, expanded));
  };

  const runTreeKey = (event: KeyboardEvent<HTMLElement>, key: string) => {
    const action = lineageKeyAction(rows, focused, key);
    if (action.type === "none") return false;
    event.preventDefault();
    event.stopPropagation();
    if (action.type === "focus") setFocusedKey(action.key);
    else if (action.type === "collapse") setExpanded(action.key, false);
    else if (action.type === "expand") setExpanded(action.key, true);
    else openKey(action.key);
    return true;
  };

  const onTreeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape" && (movingKey !== null || detachKey !== null || notice !== null)) {
      // Esc drops the move or the notice first; the next one closes the view.
      event.preventDefault();
      event.stopPropagation();
      setMovingKey(null);
      setDetachKey(null);
      setNotice(null);
      return;
    }
    if (runEditKey(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (detachKey !== null || notice !== null) {
      setDetachKey(null);
      setNotice(null);
    }
    if (event.key === "/") {
      event.preventDefault();
      setFilterOpen(true);
      filterRef.current?.focus();
      return;
    }
    if (event.key === "a") {
      event.preventDefault();
      setShowArchived((current) => !current);
      return;
    }
    if (event.key === "s") {
      event.preventDefault();
      setSort((current) => (current === "smart" ? "recent" : "smart"));
      return;
    }
    if (event.key === "G") {
      event.preventDefault();
      // `m` and `x` mean different things in the other mode: drop a move in progress.
      setMovingKey(null);
      useLineageViewStore.getState().toggleSource();
      return;
    }
    runTreeKey(event, event.key);
  };

  const onFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // With nothing typed, Esc falls through to the dialog and closes the view.
    if (event.key === "Escape" && filter !== "") {
      event.preventDefault();
      event.stopPropagation();
      setFilter("");
      setFilterOpen(false);
      treeRef.current?.focus();
      return;
    }
    if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      setFilterOpen(false);
      treeRef.current?.focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter") {
      runTreeKey(event, event.key);
    }
    // Left and right move the text caret while there is text, and fold the tree when there is none.
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && filter === "") {
      runTreeKey(event, event.key);
    }
  };

  return (
    <DialogPopup
      className="h-[90dvh] max-w-6xl"
      bottomStickOnMobile={false}
      initialFocus={filterRef}
    >
      <DialogHeader>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <DialogTitle>
            <T>Thread lineage</T>
          </DialogTitle>
          <span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
            <Badge variant="outline" size="sm" data-lineage-source={source}>
              {source === "groups"
                ? gt({ context: "lineage view mode: the tree follows thread groups" })`Groups`
                : gt({ context: "lineage view mode: the tree follows fork thread links" })`Links`}
            </Badge>
            <Kbd>G</Kbd>
            {source === "groups"
              ? gt({
                  context: "keyboard hint: switch the lineage view to fork links",
                })`Switch to links`
              : gt({
                  context: "keyboard hint: switch the lineage view to thread groups",
                })`Switch to groups`}
          </span>
          <span className="text-muted-foreground text-xs">
            {needYou > 0 ? (
              <span className="font-medium text-warning-foreground">
                {gt`${plural(
                  { count: needYou },
                  {
                    // The same value as the plural's count: gt refuses one name bound twice.
                    one: part`${{ count: needYou }} needs you`,
                    other: part`${{ count: needYou }} need you`,
                  },
                )}`}
              </span>
            ) : null}
            {needYou > 0 && running > 0 ? " · " : null}
            {running > 0 ? gt`${{ count: running }} running` : null}
          </span>
        </div>
        <LineageKeyHints
          showArchived={showArchived}
          sort={sort}
          moving={movingKey !== null}
          source={source}
        />
        {notice !== null || movingTitle !== null ? (
          <p role="status" className="text-sm">
            {notice ??
              (source === "groups" ? (
                <T>
                  Adding{" "}
                  <strong>
                    “<Var>{movingTitle}</Var>”
                  </strong>{" "}
                  to a group: go to a thread or group and press p or Enter, or press - to take it
                  out of its group. Esc cancels.
                </T>
              ) : (
                <T>
                  Moving{" "}
                  <strong>
                    “<Var>{movingTitle}</Var>”
                  </strong>
                  : go to its new parent and press p or Enter, or press - to make it top level. Esc
                  cancels.
                </T>
              ))}
          </p>
        ) : null}
        <Input
          ref={filterRef}
          className={filterOpen || filter !== "" ? undefined : "sr-only"}
          aria-label={gt`Filter threads by title or host`}
          placeholder={gt`Filter by title or host`}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          onKeyDown={onFilterKeyDown}
          tabIndex={filterOpen ? 0 : -1}
        />
      </DialogHeader>
      <div
        ref={treeRef}
        role="tree"
        aria-label={gt`Thread lineage`}
        aria-activedescendant={focused === null ? undefined : rowDomId(focused)}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 outline-none"
        onKeyDown={onTreeKeyDown}
      >
        {rows.length === 0 ? (
          <p className="px-3 py-6 text-center text-muted-foreground text-sm">
            {filter === "" ? <T>No threads.</T> : <T>No thread matches.</T>}
          </p>
        ) : (
          rows.map((row) =>
            row.type === "settled" ? (
              <LineageSettledTreeRow
                key={row.key}
                row={row}
                focused={row.key === focused}
                onToggle={setExpanded}
              />
            ) : row.node.group !== null ? (
              <LineageGroupTreeRow
                key={row.node.key}
                row={row}
                group={row.node.group}
                focused={row.node.key === focused}
                onToggle={setExpanded}
              />
            ) : (
              <LineageTreeRow
                key={row.node.key}
                row={row}
                host={showHosts ? (hostOf(row.node.thread.environmentId) ?? "") : null}
                focused={row.node.key === focused}
                moving={row.node.key === movingKey}
                detaching={row.node.key === detachKey}
                onOpen={openKey}
                onToggle={setExpanded}
              />
            ),
          )
        )}
      </div>
    </DialogPopup>
  );
}

function LineageKeyHints(props: {
  readonly showArchived: boolean;
  readonly sort: LineageSort;
  readonly moving: boolean;
  readonly source: LineageSource;
}) {
  const gt = useGT();
  const groups = props.source === "groups";
  const hints: ReadonlyArray<readonly [string, string]> = [
    ["j / k", gt({ context: "keyboard hint: move the selection" })`Move`],
    ["h / l", gt({ context: "keyboard hint: collapse or expand a tree row" })`Collapse / expand`],
    ["Enter", gt({ context: "keyboard hint: open the selected thread" })`Open`],
    ["/", gt({ context: "keyboard hint" })`Filter`],
    ["Tab", gt({ context: "keyboard hint: leave the filter for the tree keys" })`Tree keys`],
    props.moving
      ? [
          "p / -",
          groups
            ? gt({
                context: "keyboard hint: add the picked thread to this row's group, or to none",
              })`Add to this group / none`
            : gt({
                context: "keyboard hint: attach the moved thread here, or to top level",
              })`Attach here / top level`,
        ]
      : [
          "m",
          groups
            ? gt({
                context: "keyboard hint: pick up the selected thread to add it to a group",
              })`Add to group`
            : gt({
                context: "keyboard hint: pick up the selected thread to give it a new parent",
              })`Move`,
        ],
    [
      "x",
      groups
        ? gt({
            context: "keyboard hint: take the selected thread out of its group",
          })`Remove from group`
        : gt({ context: "keyboard hint: make the selected thread top level" })`Detach`,
    ],
    [
      "s",
      props.sort === "smart"
        ? gt({ context: "keyboard hint: order threads by last activity" })`Sort by recent`
        : gt({
            context: "keyboard hint: order threads by what needs attention",
          })`Sort by attention`,
    ],
    [
      "a",
      props.showArchived
        ? gt({ context: "keyboard hint" })`Hide archived`
        : gt({ context: "keyboard hint" })`Show archived`,
    ],
    ["Esc", gt({ context: "keyboard hint: close the view" })`Close`],
  ];
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
      {hints.map(([keys, label]) => (
        <span key={keys} className="inline-flex items-center gap-1.5">
          <Kbd>{keys}</Kbd>
          {label}
        </span>
      ))}
    </div>
  );
}

function LineageTreeRow(props: {
  readonly row: LineageThreadRow<LineageThreadShell>;
  /** The host's name, or null when every thread shares one host. */
  readonly host: string | null;
  readonly focused: boolean;
  /** Picked up with `m`, waiting for a new parent. */
  readonly moving: boolean;
  /** Asked to detach; a second `x` confirms. */
  readonly detaching: boolean;
  readonly onOpen: (key: string) => void;
  readonly onToggle: (key: string, expanded: boolean) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const nowMinute = useNowMinute();
  const { node, depth, expanded } = props.row;
  const thread = node.thread;
  const look = STATUS_LOOK[node.status];
  const statusLabel = lineageStatusLabel(node.status, thread, gt);
  const instanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const updated = formatRelativeTimeLabel(thread.updatedAt, Date.parse(`${nowMinute}Z`), resolve);
  const hasChildren = node.children.length > 0;
  // A folded lineage says when something under it is more pressing than its root.
  const below =
    hasChildren &&
    !expanded &&
    lineageStatusRank(node.subtreeStatus) < lineageStatusRank(node.status)
      ? node.subtreeStatus
      : null;
  const belowLook = below === null ? null : STATUS_LOOK[below];
  const belowLabel =
    below === null ? null : gt`Below: ${{ status: lineageStatusLabel(below, null, gt) }}`;

  return (
    <div
      id={rowDomId(node.key)}
      ref={props.focused ? scrollIntoView : undefined}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={hasChildren ? expanded : undefined}
      aria-selected={props.focused}
      data-focused={props.focused || undefined}
      data-status={node.status}
      data-moving={props.moving || undefined}
      className={cn(
        "flex h-8 cursor-pointer items-center gap-2 rounded-md pe-2 text-sm",
        props.focused ? FOCUSED_ROW : "hover:bg-accent/50",
        props.moving && "outline-1 outline-primary outline-dashed -outline-offset-1",
        props.detaching && "outline-1 outline-destructive outline-dashed -outline-offset-1",
      )}
      style={{ paddingInlineStart: `${depth * 1.25 + 0.25}rem` }}
      onClick={() => props.onOpen(node.key)}
    >
      {hasChildren ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={expanded ? gt`Collapse` : gt`Expand`}
          className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
          onClick={(event) => {
            event.stopPropagation();
            props.onToggle(node.key, !expanded);
          }}
        >
          <ChevronRightIcon className={cn("size-3.5", expanded && "rotate-90")} />
        </button>
      ) : (
        <span className="size-5 shrink-0" />
      )}
      <look.Icon aria-hidden className={cn("size-4 shrink-0", look.className)} />
      <span
        className={cn(
          "w-32 shrink-0 truncate text-xs",
          look.tone === "loud" ? cn("font-medium", look.className) : "text-muted-foreground",
        )}
      >
        {statusLabel}
      </span>
      {node.kind === null ? null : (
        <Badge variant="secondary" size="sm">
          {lineageKindLabel(node.kind, gt)}
        </Badge>
      )}
      {node.lead ? (
        <Badge variant="outline" size="sm">
          {gt({ context: "the first thread of a thread group, listed first" })`lead`}
        </Badge>
      ) : null}
      {props.moving ? (
        <Badge variant="default" size="sm">
          {gt({ context: "a thread picked up to get a new parent" })`Moving`}
        </Badge>
      ) : null}
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          look.tone === "loud" && "font-medium",
          look.tone === "quiet" && "text-muted-foreground",
        )}
      >
        {thread.title}
      </span>
      {thread.pinnedAt == null ? null : (
        <PinIcon
          role="img"
          aria-label={gt({ context: "a pinned thread" })`Pinned`}
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      )}
      {belowLook === null ? null : (
        <belowLook.Icon
          role="img"
          aria-label={belowLabel ?? undefined}
          className={cn("size-3.5 shrink-0", belowLook.className)}
        />
      )}
      {props.host === null ? null : (
        <span className="w-24 shrink-0 truncate text-muted-foreground text-xs">{props.host}</span>
      )}
      <span className="max-w-56 shrink-0 truncate text-muted-foreground text-xs">
        {instanceId} · {thread.modelSelection.model}
      </span>
      <span className="w-16 shrink-0 text-end text-muted-foreground text-xs tabular-nums">
        {updated}
      </span>
    </div>
  );
}

/** A thread group's heading, Enter opens its lead. `l` and `h` unfold and fold the group. */
function LineageGroupTreeRow(props: {
  readonly row: LineageThreadRow<LineageThreadShell>;
  readonly group: ThreadGroup;
  readonly focused: boolean;
  readonly onToggle: (key: string, expanded: boolean) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const nowMinute = useNowMinute();
  const { node, depth, expanded } = props.row;
  const look = STATUS_LOOK[node.status];
  const count = node.children.length;
  const updated = formatRelativeTimeLabel(node.latestAt, Date.parse(`${nowMinute}Z`), resolve);
  return (
    <div
      id={rowDomId(node.key)}
      ref={props.focused ? scrollIntoView : undefined}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={expanded}
      aria-selected={props.focused}
      data-focused={props.focused || undefined}
      data-status={node.status}
      data-group-heading
      className={cn(
        "flex h-8 cursor-pointer items-center gap-2 rounded-md pe-2 text-sm",
        props.focused ? FOCUSED_ROW : "hover:bg-accent/50",
      )}
      style={{ paddingInlineStart: `${depth * 1.25 + 0.25}rem` }}
      onClick={() => props.onToggle(node.key, !expanded)}
    >
      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
        <ChevronRightIcon className={cn("size-3.5", expanded && "rotate-90")} />
      </span>
      <look.Icon aria-hidden className={cn("size-4 shrink-0", look.className)} />
      <span
        className={cn(
          "w-32 shrink-0 truncate text-xs",
          look.tone === "loud" ? cn("font-medium", look.className) : "text-muted-foreground",
        )}
      >
        {lineageStatusLabel(node.status, null, gt)}
      </span>
      <span className="min-w-0 flex-1 truncate font-semibold">{props.group.name}</span>
      {node.subtreePin === null ? null : (
        <PinIcon
          role="img"
          aria-label={gt({ context: "a pinned thread" })`Pinned`}
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      )}
      <span className="shrink-0 text-muted-foreground text-xs">
        {gt`${plural(
          { count },
          {
            one: part`${{ count }} thread`,
            other: part`${{ count }} threads`,
          },
        )}`}
      </span>
      <span className="w-16 shrink-0 text-end text-muted-foreground text-xs tabular-nums">
        {updated}
      </span>
    </div>
  );
}

/** The row folding a level's settled threads; Enter, `l` and `h` open and close it. */
function LineageSettledTreeRow(props: {
  readonly row: LineageSettledRow;
  readonly focused: boolean;
  readonly onToggle: (key: string, expanded: boolean) => void;
}) {
  const gt = useGT();
  const { key, depth, expanded, count, subtreeStatus } = props.row;
  // Folded, it says when something under it is more pressing than settled.
  const below = !expanded && subtreeStatus !== "settled" ? STATUS_LOOK[subtreeStatus] : null;
  return (
    <div
      id={rowDomId(key)}
      ref={props.focused ? scrollIntoView : undefined}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={expanded}
      aria-selected={props.focused}
      data-focused={props.focused || undefined}
      data-settled-group
      className={cn(
        "flex h-8 cursor-pointer items-center gap-2 rounded-md pe-2 text-muted-foreground text-sm",
        props.focused ? FOCUSED_ROW : "hover:bg-accent/50",
      )}
      style={{ paddingInlineStart: `${depth * 1.25 + 0.25}rem` }}
      onClick={() => props.onToggle(key, !expanded)}
    >
      <span className="flex size-5 shrink-0 items-center justify-center">
        <ChevronRightIcon className={cn("size-3.5", expanded && "rotate-90")} />
      </span>
      <CheckCheckIcon aria-hidden className="size-4 shrink-0" />
      <span className="truncate">{gt({
        context: "a folded group of settled threads",
      })`${{ count }} settled`}</span>
      {below === null ? null : (
        <below.Icon
          role="img"
          aria-label={gt`Below: ${{ status: lineageStatusLabel(subtreeStatus, null, gt) }}`}
          className={cn("size-3.5 shrink-0", below.className)}
        />
      )}
    </div>
  );
}

function lineageStatusLabel(
  status: LineageStatus,
  thread: LineageThreadShell | null,
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "approval":
      return gt({ context: "thread status" })`Needs approval`;
    case "input":
      return gt({ context: "thread status" })`Needs input`;
    case "request":
      return gt({ context: "thread status: a guest asks the owner" })`Guest request`;
    case "failed":
      return gt({ context: "thread status" })`Failed`;
    case "limited":
      return gt({ context: "thread status: stopped by a provider usage limit" })`Usage limit`;
    case "running":
      return gt({ context: "thread status" })`Running`;
    case "waiting":
      switch (thread === null ? "background" : lineageWaitReason(thread)) {
        case "thread":
          return gt({ context: "thread status" })`Waiting on thread`;
        case "subagents":
          return gt({ context: "thread status" })`Waiting on subagents`;
        case "background":
          return gt({ context: "thread status" })`Background work`;
      }
      break;
    case "unread":
      return gt({ context: "thread status: finished, not yet read" })`Finished`;
    case "idle":
      return gt({ context: "thread status" })`Idle`;
    case "stopped":
      return gt({ context: "thread status" })`Stopped`;
    case "offline":
      return gt({ context: "thread status: its host is not connected" })`Host offline`;
    case "snoozed":
      return gt({ context: "thread status" })`Snoozed`;
    case "settled":
      return gt({ context: "thread status" })`Settled`;
    case "archived":
      return gt({ context: "thread state" })`Archived`;
  }
  return gt({ context: "thread status" })`Waiting`;
}

function lineageKindLabel(kind: LineageLinkKind, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "fork":
      return gt({ context: "how a thread came from its parent" })`fork`;
    case "subagent":
      return gt({ context: "how a thread came from its parent" })`subagent`;
    case "delegated":
      return gt({ context: "how a thread came from its parent" })`delegated`;
    case "launched":
      return gt({ context: "how a thread came from its parent" })`launched`;
    case "successor":
      return gt({ context: "how a thread came from its parent" })`successor`;
    case "attached":
      return gt({ context: "how a thread came from its parent: placed there by hand" })`attached`;
  }
}
