import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ForkThreadLink, ThreadId } from "@t3tools/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  CircleDotIcon,
  CircleIcon,
  CircleStopIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Kbd } from "../../components/ui/kbd";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useQuietThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQueryData } from "../../state/query";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { forkThreadLinksList } from "./forkThreadLinksState";
import {
  buildLineageForest,
  flattenLineageForest,
  type LineageLinkKind,
  lineageKeyAction,
  type LineageRow,
  type LineageStatus,
  lineageStatus,
} from "./lineageTree";
import { useLineageViewStore } from "./lineageViewStore";

const NO_LINKS: ReadonlyArray<ForkThreadLink> = [];
const NO_COLLAPSED: ReadonlySet<ThreadId> = new Set();

const rowDomId = (threadId: ThreadId) => `fork-lineage-row-${threadId}`;

const scrollIntoView = (element: HTMLElement | null) => {
  element?.scrollIntoView({ block: "nearest" });
};

const STATUS_ICON = {
  running: { Icon: CircleDotIcon, className: "text-info-foreground" },
  input: { Icon: MessageCircleQuestionIcon, className: "text-indigo-600 dark:text-indigo-300" },
  idle: { Icon: CircleIcon, className: "text-muted-foreground" },
  error: { Icon: CircleAlertIcon, className: "text-error-foreground" },
  stopped: { Icon: CircleStopIcon, className: "text-muted-foreground" },
} satisfies Record<LineageStatus, unknown>;

/** Fork-only: every thread of one environment as a tree of who started whom. */
export function LineageView() {
  const close = () => useLineageViewStore.getState().setOpen(false);
  const navigate = useNavigate();
  const routeTarget = resolveThreadRouteTarget(useParams({ strict: false }));
  const currentRef = routeTarget?.kind === "server" ? routeTarget.threadRef : null;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = currentRef?.environmentId ?? primaryEnvironmentId;

  const openThread = (threadId: ThreadId) => {
    if (environmentId === null) return;
    close();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };

  if (environmentId === null) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <LineageTree
        environmentId={environmentId}
        initialFocusId={currentRef?.threadId ?? null}
        onOpenThread={openThread}
      />
    </Dialog>
  );
}

function LineageTree(props: {
  readonly environmentId: EnvironmentId;
  readonly initialFocusId: ThreadId | null;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const shells = useQuietThreadShells();
  const links = useEnvironmentQueryData(
    forkThreadLinksList({ environmentId: props.environmentId, input: {} }),
  )?.links;
  return (
    <LineageTreePanel
      {...props}
      threads={shells.filter((shell) => shell.environmentId === props.environmentId)}
      links={links ?? NO_LINKS}
    />
  );
}

/** The tree itself, fed one environment's threads and fork links. */
export function LineageTreePanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly links: ReadonlyArray<ForkThreadLink>;
  readonly initialFocusId: ThreadId | null;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const treeRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [collapsed, setCollapsed] = useState(NO_COLLAPSED);
  const [filter, setFilter] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [focusedId, setFocusedId] = useState(props.initialFocusId);

  const forest = buildLineageForest({
    threads: props.threads,
    links: props.links,
    environmentId: props.environmentId,
    showArchived,
  });
  const rows = flattenLineageForest(forest, collapsed, filter);
  const focused = rows.some((row) => row.node.thread.id === focusedId)
    ? focusedId
    : (rows[0]?.node.thread.id ?? null);

  const setExpanded = (threadId: ThreadId, expanded: boolean) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (expanded) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  };

  const runTreeKey = (event: KeyboardEvent<HTMLElement>, key: string) => {
    const action = lineageKeyAction(rows, focused, key);
    if (action.type === "none") return false;
    event.preventDefault();
    event.stopPropagation();
    if (action.type === "focus") setFocusedId(action.threadId);
    else if (action.type === "collapse") setExpanded(action.threadId, false);
    else if (action.type === "expand") setExpanded(action.threadId, true);
    else props.onOpenThread(action.threadId);
    return true;
  };

  const onTreeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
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
    runTreeKey(event, event.key);
  };

  const onFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setFilter("");
      setFilterOpen(false);
      treeRef.current?.focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter") {
      runTreeKey(event, event.key);
    }
  };

  return (
    <DialogPopup className="h-[90dvh] max-w-6xl" bottomStickOnMobile={false} initialFocus={treeRef}>
      <DialogHeader>
        <DialogTitle>
          <T>Thread lineage</T>
        </DialogTitle>
        <LineageKeyHints showArchived={showArchived} />
        <Input
          ref={filterRef}
          className={filterOpen || filter !== "" ? undefined : "sr-only"}
          aria-label={gt`Filter threads by title`}
          placeholder={gt`Filter by title`}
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
            {filter === "" ? <T>No threads in this environment.</T> : <T>No thread matches.</T>}
          </p>
        ) : (
          rows.map((row) => (
            <LineageTreeRow
              key={row.node.thread.id}
              row={row}
              focused={row.node.thread.id === focused}
              onOpen={props.onOpenThread}
              onToggle={setExpanded}
            />
          ))
        )}
      </div>
    </DialogPopup>
  );
}

function LineageKeyHints(props: { readonly showArchived: boolean }) {
  const gt = useGT();
  const hints: ReadonlyArray<readonly [string, string]> = [
    ["j / k", gt({ context: "keyboard hint: move the selection" })`Move`],
    ["h / l", gt({ context: "keyboard hint: collapse or expand a tree row" })`Collapse / expand`],
    ["Enter", gt({ context: "keyboard hint: open the selected thread" })`Open`],
    ["/", gt({ context: "keyboard hint" })`Filter`],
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
  readonly row: LineageRow<EnvironmentThreadShell>;
  readonly focused: boolean;
  readonly onOpen: (threadId: ThreadId) => void;
  readonly onToggle: (threadId: ThreadId, expanded: boolean) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const nowMinute = useNowMinute();
  const { node, depth, expanded } = props.row;
  const thread = node.thread;
  const status = lineageStatus(thread);
  const { Icon, className: statusClassName } = STATUS_ICON[status];
  const statusLabel = lineageStatusLabel(status, gt);
  const instanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const updated = formatRelativeTimeLabel(thread.updatedAt, Date.parse(`${nowMinute}Z`), resolve);
  const hasChildren = node.children.length > 0;

  return (
    <div
      id={rowDomId(thread.id)}
      ref={props.focused ? scrollIntoView : undefined}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={hasChildren ? expanded : undefined}
      aria-selected={props.focused}
      data-focused={props.focused || undefined}
      className={cn(
        "flex h-8 cursor-pointer items-center gap-2 rounded-md pe-2 text-sm",
        props.focused ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
      )}
      style={{ paddingInlineStart: `${depth * 1.25 + 0.25}rem` }}
      onClick={() => props.onOpen(thread.id)}
    >
      {hasChildren ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={expanded ? gt`Collapse` : gt`Expand`}
          className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
          onClick={(event) => {
            event.stopPropagation();
            props.onToggle(thread.id, !expanded);
          }}
        >
          <ChevronRightIcon className={cn("size-3.5", expanded && "rotate-90")} />
        </button>
      ) : (
        <span className="size-5 shrink-0" />
      )}
      <Icon
        role="img"
        aria-label={statusLabel}
        className={cn("size-3.5 shrink-0", statusClassName)}
      />
      {node.kind === null ? null : (
        <Badge variant="secondary" size="sm">
          {lineageKindLabel(node.kind, gt)}
        </Badge>
      )}
      <span className="min-w-0 flex-1 truncate">{thread.title}</span>
      {thread.archivedAt === null ? null : (
        <Badge variant="outline" size="sm">
          {gt({ context: "thread state" })`Archived`}
        </Badge>
      )}
      <span className="max-w-64 shrink-0 truncate text-muted-foreground text-xs">
        {instanceId} · {thread.modelSelection.model}
      </span>
      <span className="w-16 shrink-0 text-end text-muted-foreground text-xs tabular-nums">
        {updated}
      </span>
    </div>
  );
}

function lineageStatusLabel(status: LineageStatus, gt: ReturnType<typeof useGT>): string {
  switch (status) {
    case "running":
      return gt({ context: "thread status" })`Running`;
    case "input":
      return gt({ context: "thread status" })`Waiting for input`;
    case "idle":
      return gt({ context: "thread status" })`Idle`;
    case "error":
      return gt({ context: "thread status" })`Error`;
    case "stopped":
      return gt({ context: "thread status" })`Stopped`;
  }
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
  }
}
