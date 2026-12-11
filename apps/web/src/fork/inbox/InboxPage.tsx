/**
 * Fork-only: the Inbox page. Cards from this computer's server and its linked environments,
 * reviewed one at a time from the keyboard (or by tapping, on a phone): pick an option with 1–9,
 * add a comment with c, send with Enter. An answer goes to the card's thread as the user's own
 * message. Questions agents asked inside threads are listed below, to open there.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type ForkInboxEntry,
  type ForkInboxCategory,
  forkInboxCategoryOf,
  type ForkInboxDismissReason,
  type ForkInboxItem,
  MessageId,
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
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../../components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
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
  isSnoozed,
  SNOOZE_CHOICES,
  type SnoozeChoice,
  snoozeUntil,
  focusedEntry,
  isAnswerable,
  keyAction,
  nextOpenAfter,
  stepFrom,
} from "./inboxView";

const PRESENCE_INTERVAL_MS = 20_000;

function KindIcon({ kind, className }: { kind: ForkInboxItem["kind"]; className?: string }) {
  const Icon =
    kind === "login"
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
      <KindIcon kind={item.kind} className="mt-0.5" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{item.title}</span>
        <span className="block truncate text-muted-foreground text-xs">
          {entry.environmentLabel}
          {open ? null : ` · ${statusLabel(item.status)}`}
          {open && item.holdsUp.length > 0 ? ` · ${item.holdsUp.join(", ")}` : null}
        </span>
      </span>
    </button>
  );
}

function CardDetail({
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
  // Once the poster replaces the tapped button, the card has moved on.
  const tappedOption =
    item.lastTap === null
      ? null
      : (item.options.find((candidate) => candidate.id === item.lastTap?.optionId) ?? null);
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
  const discussing = onOpenThread !== null && comment.trim() !== "";

  const onCommentKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSend(!event.shiftKey);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.currentTarget.blur();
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
            <KindIcon kind={item.kind} className="size-3" />
            {item.category === null ? kindLabel(item.kind) : categoryLabel(item.category)}
          </Badge>
          <span>{entry.environmentLabel}</span>
          <span>{formatRelativeTimeLabel(item.createdAt)}</span>
          {open ? null : <Badge variant="secondary">{statusLabel(item.status)}</Badge>}
        </div>
        <h2 className="font-semibold text-lg leading-snug">{item.title}</h2>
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
        <div className="text-sm">
          <ChatMarkdown cwd={undefined} text={item.body} environmentId={entry.environmentId} />
        </div>
      ) : null}

      {tappedOption !== null && open ? (
        <p className="text-muted-foreground text-sm">
          {gt`You picked ${{ option: tappedOption.label }} ${{ when: formatRelativeTimeLabel(item.lastTap?.at ?? item.updatedAt) }}. This card updates when it is ready.`}
        </p>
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

      {open && dismissMenu !== null ? null : answerable ? (
        <section className="flex flex-col gap-3">
          {item.options.length > 0 ? (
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
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={blocker !== null || busy} onClick={() => onSend(true)}>
              {discussing ? <T>Reply in the thread</T> : <T>Send</T>}
              <Kbd>↵</Kbd>
            </Button>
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
            <Button variant="ghost-muted" disabled={busy} onClick={onSkip}>
              <T>Skip</T>
              <Kbd>s</Kbd>
            </Button>
            <Button variant="ghost-muted" disabled={busy} onClick={onDismiss}>
              <T>Dismiss</T>
              <Kbd>d</Kbd>
            </Button>
            {onOpenThread !== null ? (
              <Button variant="ghost-muted" onClick={onOpenThread}>
                <T>Open thread</T>
                <Kbd>o</Kbd>
              </Button>
            ) : null}
            <span className="text-muted-foreground text-xs">
              {blocker === "pick"
                ? gt`Pick an option or write a comment.`
                : blocker === "comment"
                  ? gt`This option needs a comment.`
                  : null}
            </span>
          </div>
        </section>
      ) : open ? (
        <div className="flex flex-wrap items-center gap-2">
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
          {onAnnotate !== null ? (
            <Button variant="ghost-muted" disabled={busy} onClick={onAnnotate}>
              <HighlighterIcon />
              <T>Annotate</T>
              <Kbd>a</Kbd>
            </Button>
          ) : null}
          {onOpenThread !== null ? (
            <Button variant="ghost-muted" onClick={onOpenThread}>
              <T>Open thread</T>
              <Kbd>o</Kbd>
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-1 text-muted-foreground text-sm">
          {item.resolution?.optionLabel ? (
            <span>
              <T>Picked:</T> {item.resolution.optionLabel}
            </span>
          ) : null}
          {item.resolution?.comment ? <span>{item.resolution.comment}</span> : null}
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
  );
}

export function InboxPage() {
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  return localEnvironmentId === null ? null : (
    <InboxPageBody localEnvironmentId={localEnvironmentId} />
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
  const threadQuestions = shells.filter(
    (shell) =>
      shell.archivedAt === null &&
      (shell.hasPendingUserInput || shell.pendingSubagentRequest === "user_input"),
  );

  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [picks, setPicks] = useState<ReadonlyMap<string, string>>(new Map());
  const [comments, setComments] = useState<ReadonlyMap<string, string>>(new Map());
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
  const pageRef = useRef<HTMLDivElement | null>(null);

  const openEntries = entries.filter(
    (entry) => entry.item.status === "open" && !isSnoozed(entry.item, nowMs),
  );
  const snoozedEntries = entries.filter(
    (entry) => entry.item.status === "open" && isSnoozed(entry.item, nowMs),
  );
  const closedEntries = entries.filter((entry) => entry.item.status !== "open");
  const navigable = showClosed ? entries : openEntries;
  // A snoozed card shows only when picked from its list; h/l move among the others.
  const focused =
    snoozedEntries.find((entry) => entryKey(entry) === focusKey) ??
    focusedEntry(navigable, focusKey);
  const focusedKey = focused === null ? null : entryKey(focused);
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
    const optionId = picks.get(key);
    const comment = [comments.get(key) ?? "", options.annotations ?? ""]
      .filter((part) => part.trim() !== "")
      .join("\n\n");
    const option = entry.item.options.find((candidate) => candidate.id === optionId) ?? null;
    if (action === "answer" && answerBlocker(entry.item, option, comment) !== null) return;
    // A keep-open option wakes the poster's script; the card stays, to be updated by it.
    const keepsOpen = action === "answer" && option?.keepOpen === true;
    setBusyKey(key);
    setErrors((current) => setIn(current, key, undefined));
    const result = await answerCommand({
      environmentId: localEnvironmentId,
      input: {
        environmentId: entry.environmentId,
        id: entry.item.id,
        action,
        // A pick of a button the poster has since removed is dropped, not sent.
        ...(action === "answer" && option !== null ? { optionId: option.id } : {}),
        ...(action !== "dismiss" && comment.trim() !== "" ? { comment } : {}),
        // With a comment, where the user will read the reply: the thread they open, or a card.
        ...(action === "answer" && comment.trim() !== "" && !keepsOpen
          ? { replyIn: options.openThread === true && threadOf(entry) !== null ? "thread" : "card" }
          : {}),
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
      setFocusKey(keepsOpen ? key : nextOpenAfter(openEntries, key));
      setPicks((current) => setIn(current, key, undefined));
      setComments((current) => setIn(current, key, undefined));
      if (options.annotations !== undefined) discardAnnotations(annotateDraftKey(entry));
      const threadId = threadOf(entry);
      // Only a comment or annotations start a discussion worth following in the thread.
      if (!keepsOpen && options.openThread === true && comment.trim() !== "" && threadId !== null) {
        openThread(entry.environmentId, threadId);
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

  const threadOf = (entry: ForkInboxEntry) =>
    entry.item.answerToThreadId ?? entry.item.sourceThreadId;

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
      setFocusKey(until === null ? key : nextOpenAfter(openEntries, key));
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
    // Keys in annotate mode reach here through its portal; they are its own.
    if (annotatingKey !== null) return;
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
    const action = keyAction({
      key: event.key,
      modifier: event.metaKey || event.ctrlKey || event.altKey,
      shift: event.shiftKey,
    });
    if (action === null) return;
    if (action.type === "scroll" || action.type === "scrollPage") {
      const pane = cardPaneRef.current;
      if (pane === null) return;
      event.preventDefault();
      const distance = action.type === "scroll" ? 80 : pane.clientHeight * 0.85;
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
    if (focused === null) return;
    const key = entryKey(focused);
    switch (action.type) {
      case "pick": {
        const option = focused.item.options[action.index];
        if (option === undefined || !isAnswerable(focused.item)) return;
        event.preventDefault();
        setPicks((current) => setIn(current, key, option.id));
        if (option.requiresComment) commentRef.current?.focus();
        return;
      }
      case "comment":
        if (!isAnswerable(focused.item)) return;
        event.preventDefault();
        commentRef.current?.focus();
        return;
      case "send":
        if (!isAnswerable(focused.item)) return;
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
        const threadId = threadOf(focused);
        if (threadId === null) return;
        event.preventDefault();
        openThread(focused.environmentId, threadId);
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

  const focusedThread = focused === null ? null : threadOf(focused);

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
          <span className="text-muted-foreground text-xs">
            {gt`${{ open: openEntries.length }} open`}
          </span>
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
              {focused === null ? (
                <div className="flex flex-col items-center gap-2 py-16 text-center text-muted-foreground">
                  <InboxIcon className="size-8" />
                  <p>
                    <T>Nothing needs you.</T>
                  </p>
                </div>
              ) : (
                <>
                  {focused.item.status === "open" && openEntries.length > 1 ? (
                    <p className="text-muted-foreground text-xs">
                      {gt`${{ position: openEntries.indexOf(focused) + 1 }} of ${{ total: openEntries.length }} open`}
                    </p>
                  ) : null}
                  <CardDetail
                    key={focusedKey}
                    entry={focused}
                    selectedOptionId={picks.get(entryKey(focused)) ?? null}
                    comment={comments.get(entryKey(focused)) ?? ""}
                    error={errors.get(entryKey(focused)) ?? null}
                    busy={busyKey === entryKey(focused)}
                    commentRef={commentRef}
                    onPick={(optionId) =>
                      setPicks((current) => setIn(current, entryKey(focused), optionId))
                    }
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
                        : () => openThread(focused.environmentId, focusedThread)
                    }
                    onAnnotate={
                      canAnnotate(focused.item) ? () => setAnnotatingKey(entryKey(focused)) : null
                    }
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
                  j/k scroll · h/l previous/next card · 1–9 pick · c comment · Enter send (with a
                  comment, the reply comes in the thread, which opens) · Shift+Enter send, reply on
                  a card · a annotate · z snooze · s skip · d dismiss · o open thread · g open login
                  page · b card list
                </T>
              </p>
            </div>
          </main>

          <aside
            className={`${listOpen ? "flex" : "hidden"} w-full shrink-0 flex-col gap-4 border-t px-3 py-4 md:w-72 md:overflow-y-auto md:border-t-0 md:border-l`}
          >
            <nav className="flex flex-col gap-0.5">
              {openEntries.map((entry) => (
                <CardRow
                  key={entryKey(entry)}
                  entry={entry}
                  focused={entryKey(entry) === focusedKey}
                  onFocus={() => setFocusKey(entryKey(entry))}
                />
              ))}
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
            {threadQuestions.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                <h3 className="px-2 text-muted-foreground text-xs">
                  <T>Questions waiting in threads</T>
                </h3>
                {threadQuestions.map((shell) => (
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
