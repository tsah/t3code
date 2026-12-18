import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/**
 * Fork-only: Inbox cards that need the user, posted by agents (`t3_inbox_*`) and scripts
 * (`t3 inbox`). `decision`/`question` take an option or comment, `login` carries a sign-in link
 * and code. Every open card accepts comments. Push behavior depends on category.
 */
export const ForkInboxKind = Schema.Literals(["decision", "question", "login", "info"]);
export type ForkInboxKind = typeof ForkInboxKind.Type;

/**
 * `answered`/`skipped`/`dismissed`: the user closed it from the Inbox. `resolved`: its poster
 * closed it (a login that went through). `expired`: its time ran out or its poster expired it.
 * `superseded`: a newer card replaced it.
 */
export const ForkInboxStatus = Schema.Literals([
  "open",
  "answered",
  "skipped",
  "dismissed",
  "resolved",
  "expired",
  "superseded",
]);
export type ForkInboxStatus = typeof ForkInboxStatus.Type;

/**
 * What a card is about, which sets how it notifies and, with `blocking`, its place in the Inbox
 * (see `forkInboxGroupOf`). A card without one takes it from its kind.
 */
export const ForkInboxCategory = Schema.Literals([
  "report",
  "login",
  "merge",
  "alert",
  "design",
  "decision",
  "info",
]);
export type ForkInboxCategory = typeof ForkInboxCategory.Type;

/** Which of two equally old cards comes first. */
export const FORK_INBOX_CATEGORY_RANK: Readonly<Record<ForkInboxCategory, number>> = {
  report: 0,
  login: 1,
  merge: 2,
  alert: 3,
  design: 4,
  decision: 5,
  info: 6,
};

/** The card's category: its own, else login, info, or decision by kind. */
export const forkInboxCategoryOf = (item: {
  readonly kind: ForkInboxKind;
  readonly category: ForkInboxCategory | null;
}): ForkInboxCategory =>
  item.category ?? (item.kind === "login" ? "login" : item.kind === "info" ? "info" : "decision");

/**
 * What waits for the user's answer, as the poster states it. `stopped`: the poster cannot go on.
 * `holds-up`: it goes on, but the work named in `holdsUp` waits. `nothing`: nothing waits.
 */
export const ForkInboxBlocking = Schema.Literals(["stopped", "holds-up", "nothing"]);
export type ForkInboxBlocking = typeof ForkInboxBlocking.Type;

/** Categories whose cards must state what waits on them. */
export const FORK_INBOX_BLOCKING_CATEGORIES: ReadonlySet<ForkInboxCategory> = new Set([
  "merge",
  "design",
  "decision",
]);

/** What waits on a card; one posted before `blocking` existed is read from its `holdsUp`. */
export const forkInboxBlockingOf = (item: {
  readonly blocking: ForkInboxBlocking | null;
  readonly holdsUp: ReadonlyArray<string>;
}): ForkInboxBlocking => item.blocking ?? (item.holdsUp.length > 0 ? "holds-up" : "nothing");

/**
 * The order of the Inbox: `first` (reports, sign-ins, alerts), then agents stopped on the user,
 * then cards holding up work, then cards nothing waits on, then notes.
 */
export const FORK_INBOX_GROUPS = ["first", "stopped", "holds-up", "nothing", "info"] as const;
export type ForkInboxGroup = (typeof FORK_INBOX_GROUPS)[number];

export const forkInboxGroupOf = (
  item: Parameters<typeof forkInboxCategoryOf>[0] & Parameters<typeof forkInboxBlockingOf>[0],
): ForkInboxGroup => {
  const category = forkInboxCategoryOf(item);
  if (category === "info") return "info";
  return FORK_INBOX_BLOCKING_CATEGORIES.has(category) ? forkInboxBlockingOf(item) : "first";
};

/** How risky a change is, as the poster judges it. */
export const ForkInboxRiskLevel = Schema.Literals(["LOW", "MEDIUM", "HIGH"]);
export type ForkInboxRiskLevel = typeof ForkInboxRiskLevel.Type;

/**
 * The risk a merge or design card asks the user to accept, shown under its title before the
 * body. `change`: what the code change could break. `design`: how far the design could be wrong.
 * `designAccepted`: whether the user already agreed to the design.
 */
export const ForkInboxRisk = Schema.Struct({
  change: ForkInboxRiskLevel,
  design: ForkInboxRiskLevel,
  designAccepted: Schema.Boolean,
});
export type ForkInboxRisk = typeof ForkInboxRisk.Type;

/**
 * Categories whose cards are built from `area` and `task` instead of a free title, so they read
 * the same way every time: "<area>: <task>". A merge card also needs `risk`.
 */
export const FORK_INBOX_STRUCTURED_CATEGORIES: ReadonlySet<ForkInboxCategory> = new Set([
  "merge",
  "design",
]);

export const ForkInboxOptionStyle = Schema.Literals(["default", "primary", "danger"]);
export type ForkInboxOptionStyle = typeof ForkInboxOptionStyle.Type;

export const ForkInboxOption = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  style: ForkInboxOptionStyle,
  /** The user must type a comment to pick it, as for "Reject with comment". */
  requiresComment: Schema.Boolean,
});
export type ForkInboxOption = typeof ForkInboxOption.Type;

export const ForkInboxLink = Schema.Struct({
  label: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
});
export type ForkInboxLink = typeof ForkInboxLink.Type;

/** A sign-in the user approves elsewhere. Never sent in a push or over MCP to other threads. */
export const ForkInboxLogin = Schema.Struct({
  url: TrimmedNonEmptyString,
  code: Schema.NullOr(TrimmedNonEmptyString),
});
export type ForkInboxLogin = typeof ForkInboxLogin.Type;

/**
 * Work only the user can do (a deploy, a click in someone's console). The card is an ordinary
 * decision with the two answers below, so a linked machine on an older build still shows it.
 */
export const ForkInboxTodo = Schema.Struct({
  /** Where to do it: a place, page or command. */
  where: Schema.NullOr(Schema.String),
  /** What the agent watches to see it done; it then closes the card itself. */
  watching: Schema.NullOr(Schema.String),
});
export type ForkInboxTodo = typeof ForkInboxTodo.Type;

export const FORK_INBOX_TODO_OPTIONS: ReadonlyArray<ForkInboxOption> = [
  { id: "done", label: "Done", style: "primary", requiresComment: false },
  { id: "cannot", label: "Can't do it…", style: "default", requiresComment: true },
];

/** An answer the user kept on record, for later threads of the project that got it. */
export const ForkInboxRecord = Schema.Struct({ projectId: Schema.NullOr(ProjectId) });
export type ForkInboxRecord = typeof ForkInboxRecord.Type;

/**
 * Where the user wants the reply to a comment: in the card's thread, which they open and read,
 * or on a new card. Null when there was no comment to reply to.
 */
export const ForkInboxReplyIn = Schema.Literals(["thread", "card"]);
export type ForkInboxReplyIn = typeof ForkInboxReplyIn.Type;

/**
 * Who or what closed a card: the user, its poster, its time running out, the user settling a
 * thread it belongs to, or a newer card replacing it.
 */
export const ForkInboxClosedBy = Schema.Literals([
  "user",
  "poster",
  "expired",
  "about-thread",
  "superseded",
]);
export type ForkInboxClosedBy = typeof ForkInboxClosedBy.Type;

/** Why the user dismissed a card, when they said. */
export const ForkInboxDismissReason = Schema.Literals([
  "handled",
  "stale",
  "not-relevant",
  "wrong-context",
]);
export type ForkInboxDismissReason = typeof ForkInboxDismissReason.Type;

export const ForkInboxResolution = Schema.Struct({
  /** The option picked; null for a skip, a dismissal, a comment alone, or a poster's close. */
  optionId: Schema.NullOr(Schema.String),
  optionLabel: Schema.NullOr(Schema.String),
  comment: Schema.NullOr(Schema.String),
  /** `user`: from the Inbox. `poster`: the agent or script that posted it. `server`: expiry. */
  by: Schema.Literals(["user", "poster", "server"]),
  resolvedAt: IsoDateTime,
  /** Actual comment destination, including when a card predates comment support. */
  deliveredTo: Schema.optional(Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId })),
  delivery: Schema.Literals(["sent", "none"]),
  replyIn: Schema.NullOr(ForkInboxReplyIn).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** Null on cards closed before it was recorded; see `forkInboxClosedByOf`. */
  closedBy: Schema.NullOr(ForkInboxClosedBy).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  dismissReason: Schema.NullOr(ForkInboxDismissReason).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  dismissNote: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  record: Schema.optional(ForkInboxRecord),
});
export type ForkInboxResolution = typeof ForkInboxResolution.Type;

/** How often the poster changed an open card (repost or update) and the user snoozed it. */
export const ForkInboxHistory = Schema.Struct({
  updates: Schema.Int,
  snoozes: Schema.Int,
});
export type ForkInboxHistory = typeof ForkInboxHistory.Type;

/**
 * Who closed a card. Cards closed before `closedBy` was recorded are read from their status and
 * resolution; null when that cannot tell.
 */
export const forkInboxClosedByOf = (item: {
  readonly status: ForkInboxStatus;
  readonly resolution: ForkInboxResolution | null;
}): ForkInboxClosedBy | null => {
  const resolution = item.resolution;
  if (item.status === "open" || resolution === null) return null;
  if (resolution.closedBy !== null) return resolution.closedBy;
  if (item.status === "superseded") return "superseded";
  if (item.status === "dismissed" && resolution.comment === "Thread settled") return "about-thread";
  if (resolution.by === "user") return "user";
  if (resolution.by === "poster") return "poster";
  return item.status === "expired" ? "expired" : null;
};

export const ForkInboxItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: ForkInboxKind,
  /** Null: taken from the kind (see `forkInboxCategoryOf`). */
  category: Schema.NullOr(ForkInboxCategory).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  status: ForkInboxStatus,
  /** For a merge or design card, "<area>: <task>". */
  title: TrimmedNonEmptyString,
  /** The epic or area in plain words; merge and design cards only. */
  area: Schema.NullOr(TrimmedNonEmptyString).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** The change in plain words; merge and design cards only. */
  task: Schema.NullOr(TrimmedNonEmptyString).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  risk: Schema.NullOr(ForkInboxRisk).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** Markdown. */
  body: Schema.String,
  options: Schema.Array(ForkInboxOption),
  /** The option id the poster recommends. */
  recommendation: Schema.NullOr(Schema.String),
  links: Schema.Array(ForkInboxLink),
  login: Schema.NullOr(ForkInboxLogin),
  todo: Schema.optional(ForkInboxTodo),
  /** The thread that posted it; null for a script outside any thread. */
  sourceThreadId: Schema.NullOr(ThreadId),
  /** Where the user's answer goes as the user's own message; null to only record it. */
  answerToThreadId: Schema.NullOr(ThreadId),
  dedupeKey: Schema.NullOr(Schema.String),
  /** The card this one replaced. */
  supersedes: Schema.NullOr(Schema.String),
  /** What waits on this card, most important first. */
  holdsUp: Schema.Array(Schema.String),
  /** Null: not stated (see `forkInboxBlockingOf`). */
  blocking: Schema.NullOr(ForkInboxBlocking).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** Other threads the card is about (such as the worker a manager posts for). */
  aboutThreadIds: Schema.Array(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /**
   * What the card is about, set by the server: `thread:<id>`, `pr:<owner>/<repo>#<n>`,
   * `ticket:<KEY-1>`, or the poster's own. Cards of one category sharing one are the same card.
   */
  subjects: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** The version of the subject the card is about, such as a PR head commit. */
  subjectVersion: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  expiresAt: Schema.NullOr(IsoDateTime),
  /** The user put the card away until then; it stays open. Past times mean it is back. */
  snoozedUntil: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  history: ForkInboxHistory.pipe(
    Schema.withDecodingDefault(Effect.succeed({ updates: 0, snoozes: 0 })),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolution: Schema.NullOr(ForkInboxResolution),
});
export type ForkInboxItem = typeof ForkInboxItem.Type;

/**
 * The work a card belongs to, so cards on it are listed together: the manager thread its poster
 * was launched under, or the card's area. `key` is unique within one environment.
 */
export const ForkInboxTopic = Schema.Struct({ key: Schema.String, label: Schema.String });
export type ForkInboxTopic = typeof ForkInboxTopic.Type;

/**
 * The user's answer to an open card while it can still be taken back: their server sends it after
 * a short wait. `error` is set once sending failed; the card then needs an answer again.
 */
export const ForkInboxHeldAnswer = Schema.Struct({
  action: Schema.Literals(["answer", "skip", "dismiss"]),
  optionId: Schema.NullOr(Schema.String),
  comment: Schema.NullOr(Schema.String),
  heldAt: IsoDateTime,
  error: Schema.NullOr(Schema.String),
});
export type ForkInboxHeldAnswer = typeof ForkInboxHeldAnswer.Type;

/** A card as the user's app lists it: with the environment it lives on. */
export const ForkInboxEntry = Schema.Struct({
  environmentId: EnvironmentId,
  environmentLabel: Schema.String,
  item: ForkInboxItem,
  topic: Schema.NullOr(ForkInboxTopic).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  held: Schema.NullOr(ForkInboxHeldAnswer).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});
export type ForkInboxEntry = typeof ForkInboxEntry.Type;

export const ForkInboxOptionInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  style: Schema.optional(ForkInboxOptionStyle),
  requiresComment: Schema.optional(Schema.Boolean),
});
export type ForkInboxOptionInput = typeof ForkInboxOptionInput.Type;

/** What an agent or script posts. */
export const ForkInboxPostInput = Schema.Struct({
  kind: ForkInboxKind,
  category: Schema.optional(ForkInboxCategory),
  /** Every card but merge and design. */
  title: Schema.optional(TrimmedNonEmptyString),
  /** Merge and design cards: the title is made from these. */
  area: Schema.optional(TrimmedNonEmptyString),
  task: Schema.optional(TrimmedNonEmptyString),
  /** Required for merge, optional for design, refused elsewhere. */
  risk: Schema.optional(ForkInboxRisk),
  body: Schema.optional(Schema.String),
  options: Schema.optional(Schema.Array(ForkInboxOptionInput)),
  recommendation: Schema.optional(Schema.String),
  links: Schema.optional(Schema.Array(ForkInboxLink)),
  login: Schema.optional(ForkInboxLogin),
  /** Makes a decision card an action item; the server supplies its options. */
  todo: Schema.optional(
    Schema.Struct({
      where: Schema.optional(Schema.String),
      watching: Schema.optional(Schema.String),
    }),
  ),
  /** Defaults to the posting thread. Must be a thread on this environment. */
  answerTo: Schema.optional(Schema.NullOr(ThreadId)),
  /** An open card with the same key is updated instead of a new one posted. */
  dedupeKey: Schema.optional(TrimmedNonEmptyString),
  /** A card id this one replaces; that card closes as `superseded`. */
  supersedes: Schema.optional(TrimmedNonEmptyString),
  holdsUp: Schema.optional(Schema.Array(Schema.String)),
  /** Merge, design and decision cards need this or a `holdsUp`. */
  blocking: Schema.optional(ForkInboxBlocking),
  /** Threads the card is about besides the poster and answer thread. */
  aboutThreads: Schema.optional(Schema.Array(ThreadId)),
  /** Subjects besides those read from aboutThreads, links, area and task. */
  subjects: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  /** A new version (such as a PR head commit) is not blocked by an answer to an older one. */
  subjectVersion: Schema.optional(TrimmedNonEmptyString),
  expiresAt: Schema.optional(IsoDateTime),
});
export type ForkInboxPostInput = typeof ForkInboxPostInput.Type;

/** Changes to an open card; omitted fields stay. */
export const ForkInboxUpdateInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.optional(TrimmedNonEmptyString),
  area: Schema.optional(TrimmedNonEmptyString),
  task: Schema.optional(TrimmedNonEmptyString),
  risk: Schema.optional(Schema.NullOr(ForkInboxRisk)),
  body: Schema.optional(Schema.String),
  category: Schema.optional(Schema.NullOr(ForkInboxCategory)),
  options: Schema.optional(Schema.Array(ForkInboxOptionInput)),
  recommendation: Schema.optional(Schema.NullOr(Schema.String)),
  links: Schema.optional(Schema.Array(ForkInboxLink)),
  login: Schema.optional(Schema.NullOr(ForkInboxLogin)),
  holdsUp: Schema.optional(Schema.Array(Schema.String)),
  blocking: Schema.optional(ForkInboxBlocking),
  /** Added to the card's subjects. */
  subjects: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  /** Taken off the card's subjects, so it stops matching posts about them. */
  removeSubjects: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  subjectVersion: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  expiresAt: Schema.optional(Schema.NullOr(IsoDateTime)),
});
export type ForkInboxUpdateInput = typeof ForkInboxUpdateInput.Type;

/** The user's answer from the Inbox. */
export const ForkInboxAnswerAction = Schema.Literals([
  "answer",
  "skip",
  "dismiss",
  "snooze",
  // Keeps an answered card on record, or takes it off.
  "record",
  // Takes back a held answer.
  "undo",
]);
export type ForkInboxAnswerAction = typeof ForkInboxAnswerAction.Type;

export const ForkInboxAnswerInput = Schema.Struct({
  environmentId: EnvironmentId,
  id: TrimmedNonEmptyString,
  action: ForkInboxAnswerAction,
  optionId: Schema.optional(Schema.String),
  comment: Schema.optional(Schema.String),
  /** With a comment: where the user will read the reply. */
  replyIn: Schema.optional(ForkInboxReplyIn),
  /** For `snooze`: when the card comes back; null wakes it now. */
  snoozeUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** For `answer` and `record`: whether the answer is kept on record. */
  record: Schema.optional(Schema.Boolean),
  /** For `dismiss`: why, and an optional note. The answering thread is told, batched. */
  dismissReason: Schema.optional(ForkInboxDismissReason),
  dismissNote: Schema.optional(Schema.String),
  /** For `answer`, `skip` and `dismiss`: wait before sending, so `undo` can take it back. */
  hold: Schema.optional(Schema.Boolean),
});
export type ForkInboxAnswerInput = typeof ForkInboxAnswerInput.Type;

export class ForkInboxRefusedError extends Schema.TaggedError<ForkInboxRefusedError>()(
  "ForkInboxRefusedError",
  {
    reason: Schema.Literals([
      "not_found",
      "closed",
      "invalid",
      "unreachable",
      "delivery_failed",
      "unavailable",
    ]),
    message: Schema.String,
  },
) {}

export const ForkInboxQuietHours = Schema.Struct({
  enabled: Schema.Boolean,
  /** `HH:MM` in the server's local time. */
  start: Schema.String,
  end: Schema.String,
});
export type ForkInboxQuietHours = typeof ForkInboxQuietHours.Type;

export const ForkInboxPushSettings = Schema.Struct({
  quietHours: ForkInboxQuietHours,
});
export type ForkInboxPushSettings = typeof ForkInboxPushSettings.Type;

export const ForkInboxPushSubscription = Schema.Struct({
  endpoint: TrimmedNonEmptyString,
  keys: Schema.Struct({ p256dh: TrimmedNonEmptyString, auth: TrimmedNonEmptyString }),
});
export type ForkInboxPushSubscription = typeof ForkInboxPushSubscription.Type;

/** How an environment serves its own cards to the environment linked to it. */
export const FORK_INBOX_LINK_ITEMS_ROUTE = "/api/fork/inbox/link/items";
// Separate route so an older peer cannot silently close a threadless card without delivery.
export const FORK_INBOX_LINK_COMMENT_ROUTE = "/api/fork/inbox/link/comment";
export const FORK_INBOX_LINK_ANSWER_ROUTE = "/api/fork/inbox/link/answer";

export const FORK_INBOX_LINK_IMAGE_ROUTE = "/api/fork/inbox/link/image";
export const FORK_INBOX_IMAGE_METHOD = "fork.inbox.image";
export const ForkInboxImageRequest = Schema.Struct({
  id: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
});
export const WsForkInboxImageRpc = Rpc.make(FORK_INBOX_IMAGE_METHOD, {
  payload: Schema.Struct({ environmentId: EnvironmentId, ...ForkInboxImageRequest.fields }),
  success: Schema.NullOr(Schema.String),
  error: EnvironmentAuthorizationError,
});

export const FORK_INBOX_LIST_METHOD = "fork.inbox.list";
export const FORK_INBOX_ANSWER_METHOD = "fork.inbox.answer";
export const FORK_INBOX_PUSH_CONFIG_METHOD = "fork.inbox.pushConfig";
export const FORK_INBOX_PUSH_SUBSCRIBE_METHOD = "fork.inbox.pushSubscribe";
export const FORK_INBOX_PUSH_UNSUBSCRIBE_METHOD = "fork.inbox.pushUnsubscribe";
export const FORK_INBOX_PUSH_SETTINGS_METHOD = "fork.inbox.pushSettings";
export const FORK_INBOX_PRESENCE_METHOD = "fork.inbox.presence";

/** Open cards here and on every linked environment, plus the last day's closed ones. */
export const WsForkInboxListRpc = Rpc.make(FORK_INBOX_LIST_METHOD, {
  payload: Schema.Struct({}),
  success: Schema.Struct({
    entries: Schema.Array(ForkInboxEntry),
    /** Linked environments whose cards could not be read, by label. */
    unreachable: Schema.Array(Schema.String),
  }),
  error: EnvironmentAuthorizationError,
});

export const WsForkInboxAnswerRpc = Rpc.make(FORK_INBOX_ANSWER_METHOD, {
  payload: ForkInboxAnswerInput,
  /** Null for a held answer and its undo, which leave the card as it is. */
  success: Schema.Struct({ item: Schema.NullOr(ForkInboxItem) }),
  error: Schema.Union([EnvironmentAuthorizationError, ForkInboxRefusedError]),
});

export const WsForkInboxPushConfigRpc = Rpc.make(FORK_INBOX_PUSH_CONFIG_METHOD, {
  payload: Schema.Struct({}),
  success: Schema.Struct({
    /** The VAPID public key, base64url, for `PushManager.subscribe`. */
    publicKey: Schema.String,
    settings: ForkInboxPushSettings,
    subscriptions: Schema.Int,
  }),
  error: EnvironmentAuthorizationError,
});

export const WsForkInboxPushSubscribeRpc = Rpc.make(FORK_INBOX_PUSH_SUBSCRIBE_METHOD, {
  payload: Schema.Struct({ subscription: ForkInboxPushSubscription, label: Schema.String }),
  success: Schema.Struct({}),
  error: EnvironmentAuthorizationError,
});

export const WsForkInboxPushUnsubscribeRpc = Rpc.make(FORK_INBOX_PUSH_UNSUBSCRIBE_METHOD, {
  payload: Schema.Struct({ endpoint: Schema.String }),
  success: Schema.Struct({}),
  error: EnvironmentAuthorizationError,
});

export const WsForkInboxPushSettingsRpc = Rpc.make(FORK_INBOX_PUSH_SETTINGS_METHOD, {
  payload: ForkInboxPushSettings,
  success: ForkInboxPushSettings,
  error: EnvironmentAuthorizationError,
});

/** The Inbox page is open on some device: hold notifications while it is. */
export const WsForkInboxPresenceRpc = Rpc.make(FORK_INBOX_PRESENCE_METHOD, {
  payload: Schema.Struct({}),
  success: Schema.Struct({}),
  error: EnvironmentAuthorizationError,
});
