/**
 * Fork-only: the Inbox page. Cards from this computer's server and its linked environments,
 * reviewed one at a time from the keyboard (or by tapping, on a phone): pick an option with 1–9,
 * add a comment with c, send with Enter. An answer goes to the card's thread as the user's own
 * message. Questions agents asked inside threads come up among the cards.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type ForkInboxEntry,
  type ForkInboxCategory,
  forkInboxCategoryOf,
  forkInboxGroupOf,
  type ForkInboxDismissReason,
  type ForkInboxItem,
  MessageId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  AlarmClockIcon,
  BellIcon,
  BellOffIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
  InboxIcon,
  KeyRoundIcon,
  MessageCircleQuestionIcon,
  PanelRightIcon,
  HighlighterIcon,
  SquareCheckBigIcon,
  InfoIcon,
  ListTodoIcon,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { InboxImageContext } from "./InboxImage";
import ChatMarkdown from "../../components/ChatMarkdown";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../../components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { Kbd } from "../../components/ui/kbd";
import { SidebarInset } from "../../components/ui/sidebar";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { isElectron } from "../../env";
import { linkedThreadRouteParams } from "../../linkedThreadSurface";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useQuietThreadShells } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentQueryDataAtom, formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { AnnotateSurface } from "../annotate/AnnotateMode";
import type { Annotation } from "../annotate/annotate.logic";
import { discardAnnotations } from "../annotate/annotateStore";
import { useInboxClock } from "./inboxClock";
import { InboxQuestionCard, type QuestionDraft } from "./InboxQuestionCard";
import { currentSubscription, deviceLabel, pushSupport, subscribe, unsubscribe } from "./inboxPush";
import {
  forkInboxAnswer,
  forkInboxList,
  forkInboxPresence,
  forkInboxPushConfig,
  forkInboxPushSettings,
  forkInboxPushSubscribe,
  forkInboxPushUnsubscribe,
} from "./inboxState";
import {
  annotationsAnswerText,
  answerBlocker,
  asksDismissReason,
  canAnnotate,
  DISMISS_REASONS,
  dismissMenuKey,
  entryKey,
  inboxTitle,
  inboxThread,
  isSnoozed,
  SNOOZE_CHOICES,
  type SnoozeChoice,
  snoozeUntil,
  focusedRow,
  type InboxRow,
  isAnswerable,
  isHeld,
  keyAction,
  lastHeld,
  nextOpenAfter,
  settledOrder,
  splitByOrder,
  stepFrom,
  withQuestions,
} from "./inboxView";

const PRESENCE_INTERVAL_MS = 20_000;
/** Just after the server sends a held answer. */
const HELD_REFRESH_MS = 13_000;

function KindIcon({ item, className }: { item: ForkInboxItem; className?: string }) {
  const { kind } = item;
  const Icon = item.todo
    ? ListTodoIcon
    : kind === "login"
      ? KeyRoundIcon
      : kind === "decision"
        ? SquareCheckBigIcon
        : kind === "question"
          ? MessageCircleQuestionIcon
          : InfoIcon;
  return <Icon className={cn("size-4 shrink-0", className)} />;
}

function useKindLabel() {
  const gt = useGT();
  return (kind: ForkInboxItem["kind"]) =>
    kind === "login"
      ? gt`Login`
      : kind === "decision"
        ? gt`Decision`
        : kind === "question"
          ? gt`Question`
          : gt`Info`;
}

function useCategoryLabel() {
  const gt = useGT();
  return (category: ForkInboxCategory) => {
    switch (category) {
      case "report":
        return gt`Report`;
      case "login":
        return gt`Login`;
      case "merge":
        return gt`Merge`;
      case "alert":
        return gt`Alert`;
      case "design":
        return gt`Design call`;
      case "decision":
        return gt`Decision`;
      case "info":
        return gt`Info`;
    }
  };
}

const RISK_VARIANT = { LOW: "success", MEDIUM: "warning", HIGH: "error" } as const;

/** A merge or design card's risk, as a row of chips under its title. */
function RiskChips({ risk }: { risk: NonNullable<ForkInboxItem["risk"]> }) {
  const gt = useGT();
  const level = (value: keyof typeof RISK_VARIANT) =>
    value === "LOW" ? gt`low` : value === "MEDIUM" ? gt`medium` : gt`high`;
  return (
    <div className="flex flex-wrap gap-1.5 text-xs">
      <Badge
        variant={RISK_VARIANT[risk.change]}
      >{gt`Change risk: ${{ level: level(risk.change) }}`}</Badge>
      <Badge
        variant={RISK_VARIANT[risk.design]}
      >{gt`Design risk: ${{ level: level(risk.design) }}`}</Badge>
      <Badge variant={risk.designAccepted ? "success" : "warning"}>
        {risk.designAccepted ? gt`Design accepted` : gt`Design not accepted yet`}
      </Badge>
    </div>
  );
}

function useStatusLabel() {
  const gt = useGT();
  return (status: ForkInboxItem["status"]) => {
    switch (status) {
      case "open":
        return gt`Open`;
      case "answered":
        return gt`Answered`;
      case "skipped":
        return gt`Skipped`;
      case "dismissed":
        return gt`Dismissed`;
      case "resolved":
        return gt`Done`;
      case "expired":
        return gt`Expired`;
      case "superseded":
        return gt`Replaced`;
    }
  };
}

/** Opens a thread on `environmentId`: directly when this client is connected there, else
 * read through this computer's server, which links to it. */
function useOpenThread(localEnvironmentId: EnvironmentId) {
  const navigate = useNavigate();
  const connected = useConnectedEnvironmentIds();
  return (environmentId: EnvironmentId, threadId: ThreadId) => {
    if (environmentId === localEnvironmentId || connected.includes(environmentId)) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams({ environmentId, threadId }),
      });
      return;
    }
    void navigate({
      to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
      params: linkedThreadRouteParams({
        viaEnvironmentId: localEnvironmentId,
        environmentId,
        threadId,
      }),
    });
  };
}

function CardRow({
  entry,
  focused,
  onFocus,
}: {
  entry: ForkInboxEntry;
  focused: boolean;
  onFocus: () => void;
}) {
  const gt = useGT();
  const statusLabel = useStatusLabel();
  const { item } = entry;
  const open = item.status === "open";
  return (
    <button
      type="button"
      onClick={onFocus}
      className={cn(
        "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm",
        focused ? "bg-accent outline outline-1 outline-ring/50" : "hover:bg-accent/50",
        !open && "text-muted-foreground",
      )}
    >
      <KindIcon item={item} className="mt-0.5" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{inboxTitle(item)}</span>
        <span className="block truncate text-muted-foreground text-xs">
          {[
            open && forkInboxGroupOf(item) === "stopped" ? gt`Agent stopped` : null,
            ...(open ? item.holdsUp : []),
            entry.topic?.label ?? entry.environmentLabel,
            open ? null : statusLabel(item.status),
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        </span>
      </span>
    </button>
  );
}

export function CardDetail({
  entry,
  selectedOptionId,
  comment,
  error,
  busy,
  commentRef,
  onPick,
  onComment,
  onSend,
  onSkip,
  onDismiss,
  onOpenThread,
  onAnnotate,
  recorded,
  onRecord,
  snoozedUntil,
  snoozeMenuOpen,
  onSnooze,
  onSnoozeChoice,
  dismissMenu,
  dismissNote,
  onDismissReason,
  onDismissNote,
  onDismissFinish,
  onDismissCancel,
}: {
  entry: ForkInboxEntry;
  selectedOptionId: string | null;
  comment: string;
  error: string | null;
  busy: boolean;
  commentRef: React.RefObject<HTMLTextAreaElement | null>;
  onPick: (optionId: string) => void;
  onComment: (text: string) => void;
  /** `openThread`: also go to the thread to follow the reply, when the answer has a comment. */
  onSend: (openThread: boolean) => void;
  onSkip: () => void;
  onDismiss: () => void;
  onOpenThread: (() => void) | null;
  onAnnotate: (() => void) | null;
  /** Whether the answer is, or will be, kept on record for the project. */
  recorded: boolean;
  onRecord: () => void;
  /** When the card comes back, while it is snoozed. */
  snoozedUntil: string | null;
  snoozeMenuOpen: boolean;
  /** Opens the snooze choices, or wakes a snoozed card. */
  onSnooze: () => void;
  onSnoozeChoice: (choice: SnoozeChoice) => void;
  /** The dismiss-reason menu, while open: the reason picked so far. */
  dismissMenu: { readonly reason: ForkInboxDismissReason | null } | null;
  dismissNote: string;
  onDismissReason: (reason: ForkInboxDismissReason) => void;
  onDismissNote: (text: string) => void;
  /** Dismisses with the reason picked so far, and the note when `withNote`. */
  onDismissFinish: (withNote: boolean) => void;
  onDismissCancel: () => void;
}) {
  const gt = useGT();
  const kindLabel = useKindLabel();
  const categoryLabel = useCategoryLabel();
  const statusLabel = useStatusLabel();
  const { item } = entry;
  const open = item.status === "open";
  const answerable = isAnswerable(item);
  const option = item.options.find((candidate) => candidate.id === selectedOptionId) ?? null;
  const blocker = answerBlocker(item, option, comment);
  const dismissReasonLabel = (reason: ForkInboxDismissReason) =>
    reason === "handled"
      ? gt`Already handled`
      : reason === "stale"
        ? gt`Stale`
        : reason === "not-relevant"
          ? gt`Not relevant`
          : gt`Wrong context`;
  const onDismissNoteKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault();
      onDismissFinish(event.key === "Enter");
    }
  };
  const snoozeChoiceLabel = (choice: SnoozeChoice) =>
    choice === "later"
      ? gt`In 3 hours`
      : choice === "tomorrow"
        ? gt`Tomorrow 9:00`
        : gt`Monday 9:00`;
  // A comment asks for a reply, in the thread (which opens) or on a new card. A plain pick does not.
  const discussing = comment.trim() !== "";

  const onCommentKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSend(!event.shiftKey);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.currentTarget.closest<HTMLElement>('[tabindex="-1"]')?.focus();
    }
  };

  return (
    <article className="flex flex-col gap-5 rounded-xl border bg-card p-6 shadow-xs sm:p-8">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
          <Badge
            variant={
              ["report", "login", "merge", "alert", "decision"].includes(forkInboxCategoryOf(item))
                ? "warning"
                : "outline"
            }
          >
            <KindIcon item={item} className="size-3" />
            {item.todo
              ? gt`Action item`
              : item.category === null
                ? kindLabel(item.kind)
                : categoryLabel(item.category)}
          </Badge>
          {open && forkInboxGroupOf(item) === "stopped" ? (
            <Badge variant="warning">{gt`Agent stopped`}</Badge>
          ) : null}
          <span>{entry.environmentLabel}</span>
          {entry.topic === null ? null : <span className="truncate">{entry.topic.label}</span>}
          <span>{formatRelativeTimeLabel(item.createdAt)}</span>
          {open ? null : <Badge variant="secondary">{statusLabel(item.status)}</Badge>}
        </div>
        <h2 className="font-semibold text-lg leading-snug">{inboxTitle(item)}</h2>
        {item.risk === null ? null : <RiskChips risk={item.risk} />}
        {item.holdsUp.length > 0 ? (
          <div className="flex flex-wrap gap-1 text-xs">
            <span className="text-muted-foreground">
              <T>Holds up:</T>
            </span>
            {item.holdsUp.map((what) => (
              <Badge key={what} variant="outline">
                {what}
              </Badge>
            ))}
          </div>
        ) : null}
      </header>

      {item.body.trim() !== "" ? (
        <div className="min-w-0 max-w-full text-sm">
          <InboxImageContext value={entry}>
            <ChatMarkdown cwd={undefined} text={item.body} environmentId={entry.environmentId} />
          </InboxImageContext>
        </div>
      ) : null}

      {item.todo && (item.todo.where ?? item.todo.watching) !== null ? (
        <dl className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
          {item.todo.where !== null ? (
            <div className="flex flex-col gap-0.5">
              <dt className="text-muted-foreground text-xs">
                <T>Where</T>
              </dt>
              <dd className="min-w-0">
                <ChatMarkdown
                  cwd={undefined}
                  text={item.todo.where}
                  environmentId={entry.environmentId}
                />
              </dd>
            </div>
          ) : null}
          {item.todo.watching !== null ? (
            <div className="flex flex-col gap-0.5">
              <dt className="text-muted-foreground text-xs">
                <T>The agent closes this card when it sees</T>
              </dt>
              <dd className="min-w-0">
                <ChatMarkdown
                  cwd={undefined}
                  text={item.todo.watching}
                  environmentId={entry.environmentId}
                />
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {item.login !== null && open ? (
        <section className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/8 p-3">
          {item.login.code !== null ? (
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground text-xs">
                <T>Code</T>
              </span>
              <code className="select-all rounded bg-background px-2 py-1 font-mono text-base tracking-wider">
                {item.login.code}
              </code>
            </div>
          ) : null}
          <Button
            variant="default"
            render={<a href={item.login.url} target="_blank" rel="noreferrer noopener" />}
          >
            <ExternalLinkIcon />
            <T>Open the approval page</T>
            <Kbd>g</Kbd>
          </Button>
        </section>
      ) : null}

      {item.links.length > 0 ? (
        <ul className="flex flex-wrap gap-2 text-sm">
          {item.links.map((link) => (
            <li key={link.url}>
              <a
                className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                href={link.url}
                target="_blank"
                rel="noreferrer noopener"
              >
                {link.label}
                <ExternalLinkIcon className="size-3" />
              </a>
            </li>
          ))}
        </ul>
      ) : null}

      {open && dismissMenu !== null ? null : open ? (
        <section className="flex flex-col gap-3">
          {answerable && item.options.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {item.options.map((candidate, index) => {
                const selected = candidate.id === selectedOptionId;
                return (
                  <Button
                    key={candidate.id}
                    variant={
                      selected
                        ? candidate.style === "danger"
                          ? "destructive"
                          : "default"
                        : candidate.style === "danger"
                          ? "destructive-outline"
                          : "outline"
                    }
                    aria-pressed={selected}
                    onClick={() => onPick(candidate.id)}
                  >
                    <Kbd>{index + 1}</Kbd>
                    {candidate.label}
                    {candidate.id === item.recommendation ? (
                      <span className="text-xs opacity-70">
                        <T>(recommended)</T>
                      </span>
                    ) : null}
                  </Button>
                );
              })}
            </div>
          ) : null}
          <Textarea
            ref={commentRef}
            value={comment}
            onChange={(event) => onComment(event.target.value)}
            onKeyDown={onCommentKey}
            placeholder={
              option?.requiresComment === true
                ? gt`Say why (required). ⌘/Ctrl+Enter: the agent replies in the thread, which opens. Add Shift: it replies on a new card and you stay here.`
                : gt`Comment (optional). ⌘/Ctrl+Enter: the agent replies in the thread, which opens. Add Shift: it replies on a new card and you stay here.`
            }
            rows={3}
          />
          {answerable && item.todo === undefined ? (
            <label className="flex w-fit items-center gap-2 text-muted-foreground text-sm">
              <Checkbox checked={recorded} disabled={busy} onCheckedChange={onRecord} />
              <T>Keep this answer on record for the project</T>
              <Kbd>r</Kbd>
            </label>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {!answerable ? (
              <Button variant="outline" disabled={busy} onClick={onDismiss}>
                <CircleCheckIcon />
                {item.kind === "login" ? (
                  <T>Dismiss</T>
                ) : forkInboxCategoryOf(item) === "report" ? (
                  <T>Read</T>
                ) : (
                  <T>Got it</T>
                )}
                <Kbd>d</Kbd>
              </Button>
            ) : null}
            {answerable || discussing ? (
              <Button disabled={blocker !== null || busy} onClick={() => onSend(true)}>
                {discussing ? <T>Reply in the thread</T> : <T>Send</T>}
                <Kbd>↵</Kbd>
              </Button>
            ) : null}
            {discussing ? (
              <Button
                variant="outline"
                disabled={blocker !== null || busy}
                onClick={() => onSend(false)}
              >
                <T>Reply on a card</T>
                <Kbd>⇧↵</Kbd>
              </Button>
            ) : null}
            {onAnnotate !== null ? (
              <Button variant="ghost-muted" disabled={busy} onClick={onAnnotate}>
                <HighlighterIcon />
                <T>Annotate</T>
                <Kbd>a</Kbd>
              </Button>
            ) : null}
            {answerable ? (
              <>
                <Button variant="ghost-muted" disabled={busy} onClick={onSkip}>
                  <T>Skip</T>
                  <Kbd>s</Kbd>
                </Button>
                <Button variant="ghost-muted" disabled={busy} onClick={onDismiss}>
                  <T>Dismiss</T>
                  <Kbd>d</Kbd>
                </Button>
              </>
            ) : null}
            {onOpenThread !== null ? (
              <Button variant="ghost-muted" onClick={onOpenThread}>
                <T>Open thread</T>
                <Kbd>o</Kbd>
              </Button>
            ) : null}
            <span className="text-muted-foreground text-xs">
              {answerable && blocker === "pick"
                ? gt`Pick an option or write a comment.`
                : blocker === "comment"
                  ? gt`This option needs a comment.`
                  : null}
            </span>
          </div>
        </section>
      ) : (
        <div className="flex flex-col gap-1 text-muted-foreground text-sm">
          {item.resolution?.optionLabel ? (
            <span>
              <T>Picked:</T> {item.resolution.optionLabel}
            </span>
          ) : null}
          {item.resolution?.comment ? <span>{item.resolution.comment}</span> : null}
          {item.status === "answered" && item.todo === undefined ? (
            <label className="flex w-fit items-center gap-2 py-1">
              <Checkbox checked={recorded} disabled={busy} onCheckedChange={onRecord} />
              <T>On record for the project</T>
              <Kbd>r</Kbd>
            </label>
          ) : null}
          {onOpenThread !== null ? (
            <div>
              <Button variant="ghost-muted" onClick={onOpenThread}>
                <T>Open thread</T>
                <Kbd>o</Kbd>
              </Button>
            </div>
          ) : null}
        </div>
      )}
      {open && dismissMenu !== null ? (
        <div className="flex flex-wrap items-center gap-2 border-t pt-4 text-sm">
          {dismissMenu.reason === null ? (
            <>
              <span className="text-muted-foreground">
                <T>Dismiss because</T>
              </span>
              {DISMISS_REASONS.map((reason, index) => (
                <Button
                  key={reason}
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => onDismissReason(reason)}
                >
                  <Kbd>{index + 1}</Kbd>
                  {dismissReasonLabel(reason)}
                </Button>
              ))}
              <Button
                variant="ghost-muted"
                size="sm"
                disabled={busy}
                autoFocus
                onClick={() => onDismissFinish(false)}
              >
                <T>No reason</T>
                <Kbd>Esc</Kbd>
              </Button>
              <Button variant="ghost-muted" size="sm" onClick={onDismissCancel}>
                <T>Cancel</T>
                <Kbd>d</Kbd>
              </Button>
            </>
          ) : (
            <>
              <span className="text-muted-foreground">
                {dismissReasonLabel(dismissMenu.reason)}
              </span>
              <Input
                className="min-w-48 flex-1"
                autoFocus
                value={dismissNote}
                disabled={busy}
                placeholder={gt`Note (optional). Enter dismisses.`}
                aria-label={gt`Dismiss note`}
                onChange={(event) => onDismissNote(event.target.value)}
                onKeyDown={onDismissNoteKey}
              />
              <Button size="sm" disabled={busy} onClick={() => onDismissFinish(true)}>
                <T>Dismiss</T>
                <Kbd>↵</Kbd>
              </Button>
            </>
          )}
        </div>
      ) : null}
      {open ? (
        <div className="flex flex-wrap items-center gap-2 border-t pt-4 text-sm">
          {snoozedUntil !== null ? (
            <>
              <span className="text-muted-foreground">
                {gt`Snoozed until ${{ until: formatSnoozeTime(snoozedUntil) }}`}
              </span>
              <Button variant="ghost-muted" size="sm" disabled={busy} onClick={onSnooze}>
                <AlarmClockIcon />
                <T>Wake now</T>
                <Kbd>z</Kbd>
              </Button>
            </>
          ) : snoozeMenuOpen ? (
            <>
              <span className="text-muted-foreground">
                <T>Snooze until</T>
              </span>
              {SNOOZE_CHOICES.map((choice, index) => (
                <Button
                  key={choice}
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => onSnoozeChoice(choice)}
                >
                  <Kbd>{index + 1}</Kbd>
                  {snoozeChoiceLabel(choice)}
                </Button>
              ))}
              <Button variant="ghost-muted" size="sm" onClick={onSnooze}>
                <T>Cancel</T>
                <Kbd>Esc</Kbd>
              </Button>
            </>
          ) : (
            <Button variant="ghost-muted" size="sm" disabled={busy} onClick={onSnooze}>
              <AlarmClockIcon />
              <T>Snooze</T>
              <Kbd>z</Kbd>
            </Button>
          )}
        </div>
      ) : null}
      {error !== null ? <p className="text-destructive-foreground text-sm">{error}</p> : null}
    </article>
  );
}

function PushSettings({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const resolve = useMessages();
  const support = pushSupport();
  const config = useAtomValue(
    environmentQueryDataAtom(forkInboxPushConfig({ environmentId, input: {} })),
  );
  const subscribeCommand = useAtomCommand(forkInboxPushSubscribe, { reportFailure: false });
  const unsubscribeCommand = useAtomCommand(forkInboxPushUnsubscribe, { reportFailure: false });
  const settingsCommand = useAtomCommand(forkInboxPushSettings, { reportFailure: false });
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [quiet, setQuiet] = useState<{ enabled: boolean; start: string; end: string } | null>(null);
  const quietHours = quiet ?? config?.settings.quietHours ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the browser's push subscription, which lives outside React.
  useEffect(() => {
    let live = true;
    void currentSubscription().then((current) => {
      if (live) setSubscribed(current !== null);
    });
    return () => {
      live = false;
    };
  }, []);

  const turnOn = async () => {
    if (config === null) return;
    setMessage(null);
    try {
      const subscription = await subscribe(config.publicKey);
      const result = await subscribeCommand({
        environmentId,
        input: { subscription, label: deviceLabel() },
      });
      if (result._tag === "Success") {
        setSubscribed(true);
        setMessage(gt`On. A test notification is on its way.`);
      } else {
        setMessage(formatEnvironmentQueryError(result.cause, resolve));
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };

  const turnOff = async () => {
    const endpoint = await unsubscribe();
    if (endpoint !== null) await unsubscribeCommand({ environmentId, input: { endpoint } });
    setSubscribed(false);
    setMessage(null);
  };

  const saveQuiet = async (next: { enabled: boolean; start: string; end: string }) => {
    setQuiet(next);
    await settingsCommand({ environmentId, input: { quietHours: next } });
    appAtomRegistry.refresh(forkInboxPushConfig({ environmentId, input: {} }));
  };

  return (
    <section className="flex flex-col gap-3 rounded-lg border p-3 text-sm">
      <h3 className="font-medium">
        <T>Notifications</T>
      </h3>
      {support.type === "insecure" ? (
        <p className="text-muted-foreground">
          <T>
            This page is not on https, so it cannot get notifications. Open it at this computer's
            Tailscale https address (Settings → Connections) and add it to your home screen.
          </T>
        </p>
      ) : support.type === "unsupported" ? (
        <p className="text-muted-foreground">
          <T>
            This window cannot get notifications. Open the Inbox in a browser, or as a home-screen
            web app on your phone.
          </T>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {subscribed === true ? (
            <Button variant="outline" onClick={() => void turnOff()}>
              <BellOffIcon />
              <T>Turn off on this device</T>
            </Button>
          ) : (
            <Button disabled={config === null || subscribed === null} onClick={() => void turnOn()}>
              <BellIcon />
              <T>Notify this device</T>
            </Button>
          )}
          <span className="text-muted-foreground text-xs">
            <T>Decisions and logins only. Several within a few minutes come as one.</T>
          </span>
        </div>
      )}
      {message !== null ? <p className="text-muted-foreground text-xs">{message}</p> : null}
      {quietHours !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <Switch
            checked={quietHours.enabled}
            onCheckedChange={(enabled) => void saveQuiet({ ...quietHours, enabled })}
            aria-label={gt`Quiet hours`}
          />
          <span>
            <T>Quiet hours</T>
          </span>
          <Input
            className="w-24"
            type="time"
            value={quietHours.start}
            aria-label={gt`Quiet hours start`}
            onChange={(event) => void saveQuiet({ ...quietHours, start: event.target.value })}
          />
          <span className="text-muted-foreground">–</span>
          <Input
            className="w-24"
            type="time"
            value={quietHours.end}
            aria-label={gt`Quiet hours end`}
            onChange={(event) => void saveQuiet({ ...quietHours, end: event.target.value })}
          />
          <span className="text-muted-foreground text-xs">
            <T>(this computer's time; what comes in then arrives as one notification after)</T>
          </span>
        </div>
      ) : null}
    </section>
  );
}

const formatSnoozeTime = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });

/** Annotation drafts for a card are kept under this key until sent or discarded. */
const annotateDraftKey = (entry: ForkInboxEntry): string => `inbox:${entryKey(entry)}`;

/** Annotation mode over a card's text; the result is sent as the answer to the card's thread. */
function CardAnnotate({
  entry,
  onClose,
  onSend,
}: {
  entry: ForkInboxEntry;
  onClose: () => void;
  onSend: (annotations: ReadonlyArray<Annotation>, openThread: boolean) => void;
}) {
  const gt = useGT();
  const { item } = entry;
  const text = item.body.trim() !== "" ? item.body : item.title;
  return (
    <InboxImageContext value={entry}>
      <AnnotateSurface
        draftKey={annotateDraftKey(entry)}
        replies={[{ messageId: MessageId.make(`fork-inbox-card:${item.id}`), text }]}
        initialMessageId={null}
        environmentId={entry.environmentId}
        title={gt`Annotate card: ${{ title: item.title }}`}
        emptyText=""
        onClose={onClose}
        onFinish={(annotations, primary) => {
          onSend(annotations, primary);
          return true;
        }}
        sendLabel={gt`Reply in the thread`}
        sendHint={gt`send; the reply comes in the thread, which opens`}
        secondaryLabel={gt`Reply on a card`}
        secondaryHint={gt`send; the reply comes on a new card`}
      />
    </InboxImageContext>
  );
}

export function InboxPage() {
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  return localEnvironmentId === null ? null : (
    <InboxPageBody localEnvironmentId={localEnvironmentId} />
  );
}

/** The last answer, while it can still be taken back. */
function HeldAnswerBar({
  entry,
  count,
  onUndo,
}: {
  entry: ForkInboxEntry;
  count: number;
  onUndo: () => void;
}) {
  const gt = useGT();
  const { held, item } = entry;
  const option = item.options.find((candidate) => candidate.id === held?.optionId);
  const what =
    held?.action === "dismiss"
      ? gt`Dismissed`
      : held?.action === "skip"
        ? gt`Skipped`
        : (option?.label ?? gt`Comment`);
  return (
    <div role="status" className="shrink-0 border-t bg-background pb-safe">
      <div className="flex items-center gap-3 px-4 py-2 text-sm">
        <p className="min-w-0 flex-1 truncate">
          <span className="font-medium">{what}</span>
          <span className="text-muted-foreground"> · {inboxTitle(item)}</span>
        </p>
        {count > 1 ? (
          <span className="shrink-0 text-muted-foreground text-xs">
            {gt`${{ count: count - 1 }} more`}
          </span>
        ) : null}
        <Button variant="outline" size="sm" onClick={onUndo}>
          <T>Undo</T>
          <Kbd>u</Kbd>
        </Button>
      </div>
    </div>
  );
}

function InboxPageBody({ localEnvironmentId }: { localEnvironmentId: EnvironmentId }) {
  const gt = useGT();
  const resolve = useMessages();
  const list = useAtomValue(
    environmentQueryDataAtom(forkInboxList({ environmentId: localEnvironmentId, input: {} })),
  );
  const entries = list?.entries ?? [];
  const unreachable = list?.unreachable ?? [];
  const answerCommand = useAtomCommand(forkInboxAnswer, { reportFailure: false });
  const presenceCommand = useAtomCommand(forkInboxPresence, { reportFailure: false });
  const openThread = useOpenThread(localEnvironmentId);
  const shells = useQuietThreadShells();
  const asking = shells.filter((shell) => shell.archivedAt === null && shell.hasPendingUserInput);
  // A subagent's question is answered in its own view, which the thread leads to.
  const subagentQuestions = shells.filter(
    (shell) =>
      shell.archivedAt === null &&
      !shell.hasPendingUserInput &&
      shell.pendingSubagentRequest === "user_input",
  );

  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [picks, setPicks] = useState<ReadonlyMap<string, string>>(new Map());
  const [comments, setComments] = useState<ReadonlyMap<string, string>>(new Map());
  const [recordKeys, setRecordKeys] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [questionDrafts, setQuestionDrafts] = useState<
    ReadonlyMap<RuntimeRequestId, QuestionDraft>
  >(new Map());
  const [order, setOrder] = useState<ReadonlyArray<string>>([]);
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  // The card list stays hidden until asked for: the card itself is the page.
  const [listOpen, setListOpen] = useState(false);
  const [annotatingKey, setAnnotatingKey] = useState<string | null>(null);
  const [snoozeMenuKey, setSnoozeMenuKey] = useState<string | null>(null);
  const [dismissMenu, setDismissMenu] = useState<{
    readonly key: string;
    readonly reason: ForkInboxDismissReason | null;
  } | null>(null);
  const [dismissNote, setDismissNote] = useState("");
  const nowMs = useInboxClock();
  const cardPaneRef = useRef<HTMLElement | null>(null);
  const commentRef = useRef<HTMLTextAreaElement | null>(null);
  const sendQuestionRef = useRef<(() => void) | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);

  const openEntries = entries.filter(
    (entry) => entry.item.status === "open" && !isHeld(entry) && !isSnoozed(entry.item, nowMs),
  );
  const heldEntry = lastHeld(entries);
  const heldCount = entries.filter(isHeld).length;
  const snoozedEntries = entries.filter(
    (entry) => entry.item.status === "open" && !isHeld(entry) && isSnoozed(entry.item, nowMs),
  );
  const closedEntries = entries.filter((entry) => entry.item.status !== "open");
  const cardRow = (entry: ForkInboxEntry) => ({
    key: entryKey(entry),
    open: entry.item.status === "open",
    entry,
    shell: null,
  });
  type Row = InboxRow &
    (
      | { readonly entry: ForkInboxEntry; readonly shell: null }
      | { readonly entry: null; readonly shell: (typeof shells)[number] }
    );
  const openRows = withQuestions<Row>(
    openEntries.map(cardRow),
    asking.map((shell) => ({
      key: `question:${shell.environmentId}:${shell.id}`,
      open: true,
      entry: null,
      shell,
    })),
  );
  const nextOrder = list === null ? order : settledOrder(order, openRows);
  if (nextOrder !== order) setOrder(nextOrder);
  const { settled, fresh } = splitByOrder(nextOrder, openRows);
  const navigable = showClosed ? [...settled, ...closedEntries.map(cardRow)] : settled;
  // A snoozed card shows only when picked from its list; h/l move among the others.
  const focusedRowNow =
    snoozedEntries.map(cardRow).find((row) => row.key === focusKey) ??
    focusedRow(navigable, focusKey);
  const focusedKey = focusedRowNow?.key ?? null;
  const focused = focusedRowNow?.entry ?? null;
  const focusedQuestion = focusedRowNow?.shell ?? null;
  const showNew = () => {
    // The card being read stays in view while the order catches up.
    setFocusKey(focusedKey);
    setOrder(openRows.map((row) => row.key));
    pageRef.current?.focus();
  };
  const annotating =
    annotatingKey === null
      ? null
      : (entries.find((entry) => entryKey(entry) === annotatingKey) ?? null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tells the server an Inbox is open, so it holds notifications while the user is looking.
  useEffect(() => {
    const report = () => {
      if (document.visibilityState === "visible") {
        void presenceCommand({ environmentId: localEnvironmentId, input: {} });
      }
    };
    report();
    const timer = window.setInterval(report, PRESENCE_INTERVAL_MS);
    document.addEventListener("visibilitychange", report);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", report);
    };
  }, [localEnvironmentId, presenceCommand]);

  const setIn = <V,>(map: ReadonlyMap<string, V>, key: string, value: V | undefined) => {
    const next = new Map(map);
    if (value === undefined) next.delete(key);
    else next.set(key, value);
    return next;
  };

  // An answer that could not be sent is filled in again.
  const failed = (entry: ForkInboxEntry) => (entry.held?.error == null ? null : entry.held);
  const pickOf = (entry: ForkInboxEntry) =>
    picks.get(entryKey(entry)) ?? failed(entry)?.optionId ?? null;
  const commentOf = (entry: ForkInboxEntry) =>
    comments.get(entryKey(entry)) ?? failed(entry)?.comment ?? "";

  const refreshList = () =>
    appAtomRegistry.refresh(forkInboxList({ environmentId: localEnvironmentId, input: {} }));

  const run = async (
    entry: ForkInboxEntry,
    action: "answer" | "skip" | "dismiss",
    options: {
      readonly annotations?: string;
      readonly openThread?: boolean;
      readonly dismissReason?: ForkInboxDismissReason | null;
      readonly dismissNote?: string;
    } = {},
  ) => {
    const key = entryKey(entry);
    const optionId = pickOf(entry);
    const comment = [commentOf(entry), options.annotations ?? ""]
      .filter((part) => part.trim() !== "")
      .join("\n\n");
    const option = entry.item.options.find((candidate) => candidate.id === optionId) ?? null;
    if (action === "answer" && answerBlocker(entry.item, option, comment) !== null) return;
    // A comment taken to its thread goes at once: the user is there to read the reply.
    const opensThread = action === "answer" && options.openThread === true && comment.trim() !== "";
    setBusyKey(key);
    setErrors((current) => setIn(current, key, undefined));
    const result = await answerCommand({
      environmentId: localEnvironmentId,
      input: {
        environmentId: entry.environmentId,
        id: entry.item.id,
        action,
        ...(opensThread ? {} : { hold: true }),
        // A pick of a button the poster has since removed is dropped, not sent.
        ...(action === "answer" && option !== null ? { optionId: option.id } : {}),
        ...(action !== "dismiss" && comment.trim() !== "" ? { comment } : {}),
        // With a comment, where the user will read the reply: the thread they open, or a card.
        ...(action === "answer" && comment.trim() !== ""
          ? { replyIn: options.openThread === true ? "thread" : "card" }
          : {}),
        ...(action === "answer" && recordKeys.get(key) === true ? { record: true } : {}),
        ...(action === "dismiss" && options.dismissReason
          ? { dismissReason: options.dismissReason }
          : {}),
        ...(action === "dismiss" && options.dismissNote?.trim()
          ? { dismissNote: options.dismissNote.trim() }
          : {}),
      },
    });
    setBusyKey(null);
    if (result._tag === "Success") {
      setFocusKey(nextOpenAfter(settled, key));
      setPicks((current) => setIn(current, key, undefined));
      setComments((current) => setIn(current, key, undefined));
      setRecordKeys((current) => setIn(current, key, undefined));
      if (options.annotations !== undefined) discardAnnotations(annotateDraftKey(entry));
      // The server sends the held answer by then; the list says whether that worked.
      if (!opensThread) window.setTimeout(refreshList, HELD_REFRESH_MS);
      const destination = result.value.item?.resolution?.deliveredTo;
      if (options.openThread === true && destination) {
        openThread(destination.environmentId, destination.threadId);
      } else {
        pageRef.current?.focus();
      }
    } else {
      setErrors((current) =>
        setIn(current, key, formatEnvironmentQueryError(result.cause, resolve)),
      );
    }
    appAtomRegistry.refresh(forkInboxList({ environmentId: localEnvironmentId, input: {} }));
  };

  /** Takes back an answer that has not been sent yet, and fills it in on its card again. */
  const undo = async (entry: ForkInboxEntry) => {
    const { held } = entry;
    if (held === null) return;
    const key = entryKey(entry);
    const result = await answerCommand({
      environmentId: localEnvironmentId,
      input: { environmentId: entry.environmentId, id: entry.item.id, action: "undo" },
    });
    if (result._tag === "Success") {
      setPicks((current) => setIn(current, key, held.optionId ?? undefined));
      setComments((current) => setIn(current, key, held.comment ?? undefined));
      setOrder((current) => (current.includes(key) ? current : [...current, key]));
      setFocusKey(key);
    }
    refreshList();
    pageRef.current?.focus();
  };

  const pick = (key: string, optionId: string) =>
    setPicks((current) =>
      setIn(current, key, current.get(key) === optionId ? undefined : optionId),
    );

  const isRecorded = (entry: ForkInboxEntry) =>
    recordKeys.get(entryKey(entry)) ?? entry.item.resolution?.record !== undefined;

  /** Keeps the answer on record: with the answer on an open card, at once on an answered one. */
  const toggleRecord = async (entry: ForkInboxEntry) => {
    const key = entryKey(entry);
    const record = !isRecorded(entry);
    setRecordKeys((current) => setIn(current, key, record));
    if (entry.item.status === "open") return;
    setBusyKey(key);
    setErrors((current) => setIn(current, key, undefined));
    const result = await answerCommand({
      environmentId: localEnvironmentId,
      input: { environmentId: entry.environmentId, id: entry.item.id, action: "record", record },
    });
    setBusyKey(null);
    if (result._tag === "Failure") {
      setRecordKeys((current) => setIn(current, key, undefined));
      setErrors((current) =>
        setIn(current, key, formatEnvironmentQueryError(result.cause, resolve)),
      );
    }
    appAtomRegistry.refresh(forkInboxList({ environmentId: localEnvironmentId, input: {} }));
  };

  /** Snoozes a card until `until`, or wakes it with null. */
  const snooze = async (entry: ForkInboxEntry, until: Date | null) => {
    const key = entryKey(entry);
    setSnoozeMenuKey(null);
    setBusyKey(key);
    setErrors((current) => setIn(current, key, undefined));
    const result = await answerCommand({
      environmentId: localEnvironmentId,
      input: {
        environmentId: entry.environmentId,
        id: entry.item.id,
        action: "snooze",
        snoozeUntil: until === null ? null : until.toISOString(),
      },
    });
    setBusyKey(null);
    if (result._tag === "Success") {
      setFocusKey(until === null ? key : nextOpenAfter(settled, key));
      if (until === null) setOrder((current) => [...current.filter((id) => id !== key), key]);
      pageRef.current?.focus();
    } else {
      setErrors((current) =>
        setIn(current, key, formatEnvironmentQueryError(result.cause, resolve)),
      );
    }
    appAtomRegistry.refresh(forkInboxList({ environmentId: localEnvironmentId, input: {} }));
  };

  /** Asks why before dismissing, except on cards that are only read. */
  const startDismiss = (entry: ForkInboxEntry) => {
    if (!asksDismissReason(entry.item)) {
      void run(entry, "dismiss");
      return;
    }
    setSnoozeMenuKey(null);
    setDismissNote("");
    setDismissMenu({ key: entryKey(entry), reason: null });
  };

  const finishDismiss = (entry: ForkInboxEntry, withNote: boolean) => {
    const reason = dismissMenu?.key === entryKey(entry) ? dismissMenu.reason : null;
    setDismissMenu(null);
    pageRef.current?.focus();
    void run(entry, "dismiss", {
      dismissReason: reason,
      ...(withNote ? { dismissNote } : {}),
    });
  };

  const cancelDismiss = () => {
    setDismissMenu(null);
    pageRef.current?.focus();
  };

  const toggleSnooze = (entry: ForkInboxEntry) => {
    if (isSnoozed(entry.item, nowMs)) {
      void snooze(entry, null);
      return;
    }
    const key = entryKey(entry);
    setDismissMenu(null);
    setSnoozeMenuKey((current) => (current === key ? null : key));
  };

  const sendAnnotations = (
    entry: ForkInboxEntry,
    annotations: ReadonlyArray<Annotation>,
    openThreadAfter: boolean,
  ) => {
    setAnnotatingKey(null);
    pageRef.current?.focus();
    void run(entry, "answer", {
      annotations: annotationsAnswerText(annotations),
      openThread: openThreadAfter,
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Portals (expanded diagrams, code menus and annotations) own their keys.
    if (annotatingKey !== null || !event.currentTarget.contains(event.target as Node)) return;
    const target = event.target as HTMLElement;
    if (target.closest("textarea, input, [contenteditable=true]")) return;
    if (
      focused !== null &&
      dismissMenu?.key === entryKey(focused) &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      // Let Enter activate a focused reason or Cancel, never the card's previous answer.
      if (event.key === "Enter" && target.closest("button")) return;
      const menu = dismissMenuKey(event.key);
      if (menu !== null) {
        event.preventDefault();
        if (menu.type === "cancel") cancelDismiss();
        else if (menu.type === "noReason") finishDismiss(focused, false);
        else setDismissMenu({ key: entryKey(focused), reason: menu.reason });
      }
      return;
    }
    if (
      focused !== null &&
      snoozeMenuKey === entryKey(focused) &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      const choice = SNOOZE_CHOICES[Number(event.key) - 1];
      if (choice !== undefined) {
        event.preventDefault();
        void snooze(focused, snoozeUntil(choice, nowMs));
        return;
      }
      if (event.key === "Escape" || event.key === "z") {
        event.preventDefault();
        setSnoozeMenuKey(null);
        return;
      }
    }
    const action = keyAction(event);
    if (action === null) return;
    if (action.type === "scroll" || action.type === "scrollPage") {
      const card = cardPaneRef.current;
      if (card === null) return;
      event.preventDefault();
      // Narrow layouts scroll the whole page. On desktop the card and list scroll separately.
      const pane = getComputedStyle(card).overflowY === "auto" ? card : event.currentTarget;
      const distance =
        action.type === "scroll" ? 80 : pane.clientHeight * (event.key === " " ? 0.85 : 1);
      pane.scrollBy({ top: action.step * distance, behavior: "smooth" });
      return;
    }
    if (action.type === "toggleList") {
      event.preventDefault();
      setListOpen((current) => !current);
      return;
    }
    if (action.type === "move") {
      event.preventDefault();
      setFocusKey(stepFrom(navigable, focusKey, action.step));
      return;
    }
    if (action.type === "showNew") {
      event.preventDefault();
      if (fresh.length > 0) showNew();
      return;
    }
    if (action.type === "undo") {
      event.preventDefault();
      if (heldEntry !== null) void undo(heldEntry);
      return;
    }
    if (focusedQuestion !== null) {
      // The question panel takes the digits itself.
      if (action.type === "comment") {
        event.preventDefault();
        commentRef.current?.focus();
      } else if (action.type === "send" && !target.closest("a, button:not([aria-pressed])")) {
        event.preventDefault();
        sendQuestionRef.current?.();
      } else if (action.type === "openThread") {
        event.preventDefault();
        openThread(focusedQuestion.environmentId, focusedQuestion.id);
      }
      return;
    }
    if (focused === null) return;
    const key = entryKey(focused);
    switch (action.type) {
      case "pick": {
        const option = focused.item.options[action.index];
        if (option === undefined || !isAnswerable(focused.item)) return;
        event.preventDefault();
        pick(key, option.id);
        if (option.requiresComment) commentRef.current?.focus();
        return;
      }
      case "comment":
        if (focused.item.status !== "open") return;
        event.preventDefault();
        commentRef.current?.focus();
        return;
      case "send":
        if (focused.item.status !== "open") return;
        if (target.closest("a, button:not([aria-pressed])")) return;
        event.preventDefault();
        void run(focused, "answer", { openThread: action.openThread });
        return;
      case "snooze":
        if (focused.item.status !== "open") return;
        event.preventDefault();
        toggleSnooze(focused);
        return;
      case "annotate":
        if (!canAnnotate(focused.item)) return;
        event.preventDefault();
        setAnnotatingKey(key);
        return;
      case "record":
        if (focused.item.todo !== undefined) return;
        if (!isAnswerable(focused.item) && focused.item.status !== "answered") return;
        event.preventDefault();
        void toggleRecord(focused);
        return;
      case "skip":
        if (!isAnswerable(focused.item)) return;
        event.preventDefault();
        void run(focused, "skip");
        return;
      case "dismiss":
        if (focused.item.status !== "open") return;
        event.preventDefault();
        startDismiss(focused);
        return;
      case "openThread": {
        const destination = inboxThread(focused);
        if (destination === null) return;
        event.preventDefault();
        openThread(destination.environmentId, destination.threadId);
        return;
      }
      case "openLogin":
        if (focused.item.login === null || focused.item.status !== "open") return;
        event.preventDefault();
        window.open(focused.item.login.url, "_blank", "noopener,noreferrer");
        return;
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The page takes the keyboard when it opens, so j/k work at once.
  useEffect(() => {
    pageRef.current?.focus();
  }, []);

  const focusedThread = focused === null ? null : inboxThread(focused);

  return (
    <SidebarInset
      {...workspaceAreaProps("inbox", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} reserveNativeControls className="bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt`Inbox breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Inbox</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {list === null ? null : (
            <span className="text-muted-foreground text-xs">
              {gt`${{ open: openRows.length }} open`}
            </span>
          )}
          <Button
            variant={listOpen ? "secondary" : "ghost-muted"}
            size="sm"
            className="ms-auto"
            aria-pressed={listOpen}
            onClick={() => {
              setListOpen((current) => !current);
              pageRef.current?.focus();
            }}
          >
            <PanelRightIcon />
            <T>Cards</T>
            <Kbd>b</Kbd>
          </Button>
        </WorkspacePageHeader>

        <div
          ref={pageRef}
          tabIndex={-1}
          onKeyDown={onKeyDown}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto outline-none md:flex-row md:overflow-hidden"
        >
          <main
            ref={cardPaneRef}
            className="scrollbar-gutter-both min-w-0 flex-1 px-4 py-6 md:overflow-y-auto md:px-8"
          >
            <div className="mx-auto flex min-h-full w-full max-w-(--chat-content-max-width) flex-col justify-center gap-3">
              {unreachable.length > 0 ? (
                <p className="rounded-md bg-warning/8 px-2 py-1 text-warning-foreground text-xs">
                  {gt`Could not reach: ${{ machines: unreachable.join(", ") }}`}
                </p>
              ) : null}
              {fresh.length > 0 ? (
                <Button variant="outline" size="sm" className="self-center" onClick={showNew}>
                  {gt`Show ${{ count: fresh.length }} new`}
                  <Kbd>n</Kbd>
                </Button>
              ) : null}
              {focusedRowNow?.open === true &&
              settled.length > 1 &&
              settled.includes(focusedRowNow) ? (
                <p className="text-muted-foreground text-xs">
                  {gt`${{ position: settled.indexOf(focusedRowNow) + 1 }} of ${{ total: settled.length }} open`}
                </p>
              ) : null}
              {focusedQuestion !== null ? (
                <InboxQuestionCard
                  key={focusedKey}
                  shell={focusedQuestion}
                  drafts={questionDrafts}
                  onDraft={(requestId, draft) =>
                    setQuestionDrafts((current) => new Map(current).set(requestId, draft))
                  }
                  commentRef={commentRef}
                  sendRef={sendQuestionRef}
                  onDone={() => {
                    if (focusedKey !== null) setFocusKey(nextOpenAfter(settled, focusedKey));
                    pageRef.current?.focus();
                  }}
                  onOpenThread={() => openThread(focusedQuestion.environmentId, focusedQuestion.id)}
                />
              ) : focused === null ? (
                <div className="flex flex-col items-center gap-2 py-16 text-center text-muted-foreground">
                  <InboxIcon className="size-8" />
                  <p>{list === null ? <T>Loading cards…</T> : <T>Nothing needs you.</T>}</p>
                </div>
              ) : (
                <>
                  <CardDetail
                    key={focusedKey}
                    entry={focused}
                    selectedOptionId={pickOf(focused)}
                    comment={commentOf(focused)}
                    error={errors.get(entryKey(focused)) ?? focused.held?.error ?? null}
                    busy={busyKey === entryKey(focused)}
                    commentRef={commentRef}
                    onPick={(optionId) => pick(entryKey(focused), optionId)}
                    onComment={(text) =>
                      setComments((current) => setIn(current, entryKey(focused), text))
                    }
                    onSend={(openThreadAfter) =>
                      void run(focused, "answer", { openThread: openThreadAfter })
                    }
                    onSkip={() => void run(focused, "skip")}
                    onDismiss={() => startDismiss(focused)}
                    onOpenThread={
                      focusedThread === null
                        ? null
                        : () => openThread(focusedThread.environmentId, focusedThread.threadId)
                    }
                    onAnnotate={
                      canAnnotate(focused.item) ? () => setAnnotatingKey(entryKey(focused)) : null
                    }
                    recorded={isRecorded(focused)}
                    onRecord={() => void toggleRecord(focused)}
                    snoozedUntil={isSnoozed(focused.item, nowMs) ? focused.item.snoozedUntil : null}
                    snoozeMenuOpen={snoozeMenuKey === entryKey(focused)}
                    onSnooze={() => toggleSnooze(focused)}
                    onSnoozeChoice={(choice) => void snooze(focused, snoozeUntil(choice, nowMs))}
                    dismissMenu={dismissMenu?.key === entryKey(focused) ? dismissMenu : null}
                    dismissNote={dismissNote}
                    onDismissReason={(reason) => setDismissMenu({ key: entryKey(focused), reason })}
                    onDismissNote={setDismissNote}
                    onDismissFinish={(withNote) => finishDismiss(focused, withNote)}
                    onDismissCancel={cancelDismiss}
                  />
                </>
              )}
              <p className="hidden text-center text-muted-foreground text-xs md:block">
                <T>
                  j/k scroll · Page Up/Down page · Ctrl+U/D half page · h/l previous/next card · 1–9
                  pick · c comment · Enter send (with a comment, the reply comes in the thread,
                  which opens) · Shift+Enter send, reply on a card · a annotate · r keep on record ·
                  z snooze · s skip · d dismiss · u undo · n show new · o open thread · g open login
                  page · b card list
                </T>
              </p>
            </div>
          </main>

          <aside
            className={`${listOpen ? "flex" : "hidden"} w-full shrink-0 flex-col gap-4 border-t px-3 py-4 md:w-72 md:overflow-y-auto md:border-t-0 md:border-l`}
          >
            <nav className="flex flex-col gap-0.5">
              {settled.map((row) =>
                row.shell === null ? (
                  <CardRow
                    key={row.key}
                    entry={row.entry}
                    focused={row.key === focusedKey}
                    onFocus={() => setFocusKey(row.key)}
                  />
                ) : (
                  <button
                    key={row.key}
                    type="button"
                    className={cn(
                      "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                      row.key === focusedKey
                        ? "bg-accent outline outline-1 outline-ring/50"
                        : "hover:bg-accent/50",
                    )}
                    onClick={() => setFocusKey(row.key)}
                  >
                    <MessageCircleQuestionIcon className="mt-0.5 size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{row.shell.title}</span>
                  </button>
                ),
              )}
            </nav>
            {snoozedEntries.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                <h3 className="px-2 text-muted-foreground text-xs">
                  {gt`Snoozed (${{ count: snoozedEntries.length }})`}
                </h3>
                {snoozedEntries.map((entry) => (
                  <CardRow
                    key={entryKey(entry)}
                    entry={entry}
                    focused={entryKey(entry) === focusedKey}
                    onFocus={() => setFocusKey(entryKey(entry))}
                  />
                ))}
              </div>
            ) : null}
            {closedEntries.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                <button
                  type="button"
                  className="px-2 text-left text-muted-foreground text-xs hover:text-foreground"
                  onClick={() => setShowClosed((current) => !current)}
                >
                  {showClosed
                    ? gt`Hide closed today`
                    : gt`Closed today (${{ closed: closedEntries.length }})`}
                </button>
                {showClosed
                  ? closedEntries.map((entry) => (
                      <CardRow
                        key={entryKey(entry)}
                        entry={entry}
                        focused={entryKey(entry) === focusedKey}
                        onFocus={() => setFocusKey(entryKey(entry))}
                      />
                    ))
                  : null}
              </div>
            ) : null}
            {subagentQuestions.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                <h3 className="px-2 text-muted-foreground text-xs">
                  <T>Questions from subagents</T>
                </h3>
                {subagentQuestions.map((shell) => (
                  <button
                    key={`${shell.environmentId}:${shell.id}`}
                    type="button"
                    className="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/50"
                    onClick={() => openThread(shell.environmentId, shell.id)}
                  >
                    <MessageCircleQuestionIcon className="mt-0.5 size-4 shrink-0" />
                    <span className="line-clamp-2 min-w-0 flex-1">{shell.title}</span>
                  </button>
                ))}
              </div>
            ) : null}
            <PushSettings environmentId={localEnvironmentId} />
          </aside>
        </div>
      </div>
      {heldEntry !== null ? (
        <HeldAnswerBar entry={heldEntry} count={heldCount} onUndo={() => void undo(heldEntry)} />
      ) : null}
      {annotating !== null ? (
        <CardAnnotate
          key={annotatingKey}
          entry={annotating}
          onClose={() => {
            setAnnotatingKey(null);
            pageRef.current?.focus();
          }}
          onSend={(annotations, openThreadAfter) =>
            sendAnnotations(annotating, annotations, openThreadAfter)
          }
        />
      ) : null}
    </SidebarInset>
  );
}
