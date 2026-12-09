/**
 * Fork-only: the Inbox's pure rules — how a post becomes a card, how cards sort, and the text an
 * answer is sent as. Kept free of services so they test without a server.
 */
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import {
  type ForkInboxCategory,
  FORK_INBOX_CATEGORY_RANK,
  forkInboxCategoryOf,
  type ForkInboxEntry,
  type ForkInboxItem,
  type ForkInboxOption,
  type ForkInboxOptionInput,
  type ForkInboxPostInput,
  type ForkInboxQuietHours,
  type ForkInboxUpdateInput,
  type ThreadId,
} from "@t3tools/contracts";

/** Categories that push as soon as they arrive. */
export const URGENT_CATEGORIES: ReadonlySet<ForkInboxCategory> = new Set([
  "login",
  "merge",
  "alert",
]);
/** Categories that push only in a batch, at most once per `DIGEST_INTERVAL_MS`. Info never pushes. */
export const BATCHED_CATEGORIES: ReadonlySet<ForkInboxCategory> = new Set(["design", "decision"]);

/** Closed cards stay listed this long, so the user sees what was just answered. */
export const CLOSED_VISIBLE_MS = 24 * 60 * 60 * 1000;

const MAX_OPTIONS = 9;

export class InboxInputError extends Schema.TaggedError<InboxInputError>()("InboxInputError", {
  message: Schema.String,
}) {}

const normalizeOptions = (
  options: ReadonlyArray<ForkInboxOptionInput> | undefined,
): ReadonlyArray<ForkInboxOption> => {
  const list = options ?? [];
  if (list.length > MAX_OPTIONS) {
    throw new InboxInputError({ message: `A card has at most ${MAX_OPTIONS} options.` });
  }
  const seen = new Set<string>();
  return list.map((option) => {
    if (seen.has(option.id))
      throw new InboxInputError({ message: `Option id "${option.id}" is repeated.` });
    seen.add(option.id);
    return {
      id: option.id,
      label: option.label,
      style: option.style ?? "default",
      requiresComment: option.requiresComment ?? false,
      keepOpen: option.keepOpen ?? false,
    };
  });
};

const checkRecommendation = (
  recommendation: string | null,
  options: ReadonlyArray<ForkInboxOption>,
) => {
  if (recommendation !== null && !options.some((option) => option.id === recommendation)) {
    throw new InboxInputError({
      message: `The recommendation "${recommendation}" is not one of the options.`,
    });
  }
};

const checkExpiry = (expiresAt: string | null) => {
  if (expiresAt !== null && Number.isNaN(Date.parse(expiresAt))) {
    throw new InboxInputError({ message: `expiresAt "${expiresAt}" is not an ISO date-time.` });
  }
};

/** A new card from a post. `answerTo` is already resolved to a thread or null. */
export const cardFromPost = (input: {
  readonly id: string;
  readonly post: ForkInboxPostInput;
  readonly sourceThreadId: ThreadId | null;
  readonly answerToThreadId: ThreadId | null;
  readonly now: string;
}): ForkInboxItem => {
  const { post } = input;
  const options = normalizeOptions(post.options);
  const recommendation = post.recommendation ?? null;
  checkRecommendation(recommendation, options);
  const expiresAt = post.expiresAt ?? null;
  checkExpiry(expiresAt);
  if (post.kind === "login" && post.login === undefined) {
    throw new InboxInputError({ message: "A login card needs `login` with its url." });
  }
  return {
    id: input.id,
    kind: post.kind,
    category: post.category ?? null,
    status: "open",
    title: post.title,
    body: post.body ?? "",
    options,
    recommendation,
    links: post.links ?? [],
    login: post.login ?? null,
    sourceThreadId: input.sourceThreadId,
    answerToThreadId: input.answerToThreadId,
    dedupeKey: post.dedupeKey ?? null,
    supersedes: post.supersedes ?? null,
    holdsUp: post.holdsUp ?? [],
    aboutThreadIds: [...new Set(post.aboutThreads ?? [])],
    expiresAt,
    snoozedUntil: null,
    lastTap: null,
    createdAt: input.now,
    updatedAt: input.now,
    resolution: null,
  };
};

/** A repost with the same dedupe key: the new content on the old card, which keeps its id. */
export const repostOnto = (
  existing: ForkInboxItem,
  fresh: ForkInboxItem,
  now: string,
): ForkInboxItem => ({
  ...fresh,
  id: existing.id,
  // A snooze is the user's; a new version of the card does not undo it.
  snoozedUntil: existing.snoozedUntil,
  lastTap: existing.lastTap,
  createdAt: existing.createdAt,
  updatedAt: now,
});

export const applyUpdate = (
  item: ForkInboxItem,
  update: ForkInboxUpdateInput,
  now: string,
): ForkInboxItem => {
  const options = update.options === undefined ? item.options : normalizeOptions(update.options);
  const recommendation =
    update.recommendation === undefined
      ? options.some((option) => option.id === item.recommendation)
        ? item.recommendation
        : null
      : update.recommendation;
  checkRecommendation(recommendation, options);
  const expiresAt = update.expiresAt === undefined ? item.expiresAt : update.expiresAt;
  checkExpiry(expiresAt);
  return {
    ...item,
    title: update.title ?? item.title,
    category: update.category === undefined ? item.category : update.category,
    body: update.body ?? item.body,
    options,
    recommendation,
    links: update.links ?? item.links,
    login: update.login === undefined ? item.login : update.login,
    holdsUp: update.holdsUp ?? item.holdsUp,
    expiresAt,
    updatedAt: now,
  };
};

export const isExpired = (item: ForkInboxItem, nowMs: number): boolean =>
  item.status === "open" && item.expiresAt !== null && Date.parse(item.expiresAt) <= nowMs;

/**
 * Open cards first, by category: login, merge, alert, design, decision, info. Within one, cards
 * that hold up more work come first, then the oldest. Closed cards follow, newest first.
 */
export const compareEntries = (a: ForkInboxEntry, b: ForkInboxEntry): number => {
  const aOpen = a.item.status === "open";
  const bOpen = b.item.status === "open";
  if (aOpen !== bOpen) return aOpen ? -1 : 1;
  if (!aOpen) return b.item.updatedAt.localeCompare(a.item.updatedAt);
  const rank =
    FORK_INBOX_CATEGORY_RANK[forkInboxCategoryOf(a.item)] -
    FORK_INBOX_CATEGORY_RANK[forkInboxCategoryOf(b.item)];
  if (rank !== 0) return rank;
  const holds = b.item.holdsUp.length - a.item.holdsUp.length;
  if (holds !== 0) return holds;
  return a.item.createdAt.localeCompare(b.item.createdAt);
};

/**
 * The user's answer as the message the answering thread receives. The first line is what
 * agents and the automerge skill match: `[T3 Inbox] <title>: <option label>`.
 */
export const answerMessageText = (input: {
  readonly item: ForkInboxItem;
  readonly action: "answer" | "skip";
  readonly option: ForkInboxOption | null;
  readonly comment: string | null;
}): string => {
  const what =
    input.action === "skip" ? "skipped" : input.option !== null ? input.option.label : "comment";
  const lines = [`[T3 Inbox] ${input.item.title}: ${what}`];
  if (input.comment !== null && input.comment.trim() !== "") lines.push("", input.comment.trim());
  const option = input.option === null ? "" : ` · option: ${input.option.id}`;
  lines.push("", `(Inbox card ${input.item.id}${option})`);
  return lines.join("\n");
};

const minutesOf = (hhmm: string): number | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (match === null) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
};

/** Whether a local time of day falls in quiet hours, which may span midnight. */
export const inQuietHours = (quiet: ForkInboxQuietHours, minutesOfDay: number): boolean => {
  if (!quiet.enabled) return false;
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  if (start === null || end === null || start === end) return false;
  const now = minutesOfDay;
  return start < end ? now >= start && now < end : now >= start || now < end;
};

/** An epoch time as an ISO date-time. */
export const isoAt = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

/** The minute of the day at `ms` in this machine's own time zone. */
export const localMinutesOfDay = (ms: number): number => {
  const parts = DateTime.toParts(
    DateTime.makeZonedUnsafe(ms, { timeZone: DateTime.zoneMakeLocal() }),
  );
  return parts.hour * 60 + parts.minute;
};

export const isValidQuietTime = (hhmm: string): boolean => minutesOf(hhmm) !== null;

/** The threads a card belongs to: its poster, its answer thread, and the threads it is about. */
export const cardThreads = (
  item: ForkInboxItem,
): ReadonlyArray<NonNullable<ForkInboxItem["sourceThreadId"]>> => [
  ...new Set(
    [item.sourceThreadId, item.answerToThreadId, ...item.aboutThreadIds].filter(
      (id) => id !== null,
    ),
  ),
];

/**
 * A thread the user is done with: settled by hand, archived or deleted. A thread this machine
 * does not know (null) is not done: it may live on another machine, such as a peer that posted
 * here, and its state is unknown.
 */
export const isThreadDone = (
  shell: {
    readonly settledOverride: "settled" | "active" | null;
    readonly archivedAt: unknown;
    readonly deletedAt: unknown;
  } | null,
): boolean =>
  shell !== null &&
  (shell.settledOverride === "settled" || shell.archivedAt !== null || shell.deletedAt !== null);

/** Whether the user put the card away and its time has not come yet. */
export const isSnoozed = (item: ForkInboxItem, nowMs: number): boolean =>
  item.snoozedUntil !== null && Date.parse(item.snoozedUntil) > nowMs;
