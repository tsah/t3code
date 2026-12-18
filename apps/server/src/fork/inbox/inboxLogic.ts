/**
 * Fork-only: the Inbox's pure rules — how a post becomes a card, how cards sort, and the text an
 * answer is sent as. Kept free of services so they test without a server.
 */
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import {
  type ForkInboxBlocking,
  type ForkInboxCategory,
  FORK_INBOX_BLOCKING_CATEGORIES,
  FORK_INBOX_CATEGORY_RANK,
  FORK_INBOX_GROUPS,
  forkInboxClosedByOf,
  FORK_INBOX_STRUCTURED_CATEGORIES,
  FORK_INBOX_TODO_OPTIONS,
  forkInboxCategoryOf,
  forkInboxGroupOf,
  type ForkInboxDismissReason,
  type ForkInboxEntry,
  type ForkInboxItem,
  type ForkInboxOption,
  type ForkInboxOptionInput,
  type ForkInboxPostInput,
  type ForkInboxQuietHours,
  type ForkInboxReplyIn,
  type ForkInboxRisk,
  type ForkInboxUpdateInput,
  type ThreadId,
} from "@t3tools/contracts";

/** Categories that push as soon as they arrive. */
export const URGENT_CATEGORIES: ReadonlySet<ForkInboxCategory> = new Set([
  "report",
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

/**
 * A bare PR or ticket number: a hash and digits, "PR" and digits, or a ticket key. The user does
 * not know these by heart, so merge and design cards keep them in `links`.
 */
const PR_REFERENCE = /(^|[^\w&])#\d+\b|\bPR\s*#?\d+\b/i;
const TICKET_REFERENCE = /\b([A-Z][A-Z0-9]{1,9})-\d{2,}\b/g;
/** Standards and algorithms that look like ticket keys. */
const NOT_TICKETS = new Set(["SHA", "ISO", "UTF", "RFC", "AES", "RSA", "HTTP", "TLS", "IPV"]);

const bareReference = (value: string): string | null => {
  const pr = PR_REFERENCE.exec(value);
  if (pr !== null) return pr[0].trim();
  for (const ticket of value.matchAll(TICKET_REFERENCE)) {
    if (!NOT_TICKETS.has(ticket[1]!)) return ticket[0];
  }
  return null;
};

const checkNoReference = (field: string, value: string) => {
  const match = bareReference(value);
  if (match !== null) {
    throw new InboxInputError({
      message: `${field} "${value}" names "${match}". Say what it is in plain words and put PR and ticket numbers in links.`,
    });
  }
};

interface Structure {
  readonly title: string;
  readonly area: string | null;
  readonly task: string | null;
  readonly risk: ForkInboxRisk | null;
}

/**
 * The title, area, task and risk a card ends up with. Merge and design cards are built from
 * `area` and `task` and refuse a free title; a merge card needs `risk`. Other cards keep a free
 * title and refuse the structured fields. `previous` is the card an update changes: a merge or
 * design card posted before these fields existed keeps its title until it gets an area and task.
 */
const structure = (input: {
  readonly category: ForkInboxCategory;
  readonly title: string | undefined;
  readonly area: string | undefined;
  readonly task: string | undefined;
  readonly risk: ForkInboxRisk | null | undefined;
  readonly previous: Structure | null;
}): Structure => {
  const { category, previous } = input;
  if (!FORK_INBOX_STRUCTURED_CATEGORIES.has(category)) {
    if (input.area !== undefined || input.task !== undefined || (input.risk ?? null) !== null) {
      throw new InboxInputError({
        message: `area, task and risk are for merge and design cards; a ${category} card takes a title.`,
      });
    }
    const title = input.title ?? previous?.title;
    if (title === undefined) {
      throw new InboxInputError({ message: `A ${category} card needs a title.` });
    }
    return { title, area: null, task: null, risk: null };
  }
  if (input.title !== undefined) {
    throw new InboxInputError({
      message: `A ${category} card takes area and task instead of a title; its title is "<area>: <task>".`,
    });
  }
  const area = input.area ?? previous?.area ?? null;
  const task = input.task ?? previous?.task ?? null;
  const risk = input.risk === undefined ? (previous?.risk ?? null) : input.risk;
  if (area === null && task === null && previous !== null && input.risk === undefined) {
    // An older card with a free title, changed in other ways: leave it as it was.
    return previous;
  }
  if (area === null || task === null) {
    throw new InboxInputError({
      message: `A ${category} card needs both area (the epic or area, in plain words) and task (the change, in plain words).`,
    });
  }
  checkNoReference("area", area);
  checkNoReference("task", task);
  if (category === "merge" && risk === null) {
    throw new InboxInputError({
      message: "A merge card needs risk: {change, design: LOW|MEDIUM|HIGH, designAccepted}.",
    });
  }
  return { title: `${area}: ${task}`, area, task, risk };
};

/** What waits on a card. `holdsUp` alone says `holds-up`; the two must agree. */
const statedBlocking = (input: {
  readonly category: ForkInboxCategory;
  readonly blocking: ForkInboxBlocking | undefined;
  readonly holdsUp: ReadonlyArray<string>;
}): ForkInboxBlocking | null => {
  const { blocking, category, holdsUp } = input;
  if (blocking === undefined) {
    if (holdsUp.length > 0) return "holds-up";
    if (!FORK_INBOX_BLOCKING_CATEGORIES.has(category)) return null;
    throw new InboxInputError({
      message: `A ${category} card must say what waits on it. Set blocking to "stopped" (this thread cannot go on without the answer), "holds-up" with holdsUp naming the work that waits, or "nothing".`,
    });
  }
  if (blocking === "holds-up" && holdsUp.length === 0) {
    throw new InboxInputError({
      message: 'blocking "holds-up" needs holdsUp: name the work that waits on this card.',
    });
  }
  if (blocking === "nothing" && holdsUp.length > 0) {
    throw new InboxInputError({
      message: 'blocking "nothing" contradicts holdsUp. Use "holds-up", or leave holdsUp empty.',
    });
  }
  return blocking;
};

/** A card answered or dismissed by the user blocks new cards on its subject this long. */
export const SUBJECT_BLOCK_MS = 7 * 24 * 60 * 60 * 1000;

const PR_URL = /^https?:\/\/(?:www\.)?github\.com\/([^/\s?#]+)\/([^/\s?#]+)\/pull\/(\d+)/i;
const LINEAR_URL = /^https?:\/\/linear\.app\/[^/\s]+\/issue\/([a-z][a-z0-9]{1,9}-\d+)/i;
const TICKET_KEY = /\b([A-Z][A-Z0-9]{1,9})-\d+\b/g;
const PR_SUBJECT = /^pr:([^/\s]+)\/([^#\s]+)#(\d+)$/i;
const TICKET_SUBJECT = /^ticket:([a-z][a-z0-9]{1,9}-\d+)$/i;

const subjectOfUrl = (url: string): string | null => {
  const pr = PR_URL.exec(url.trim());
  if (pr !== null) return `pr:${pr[1]!.toLowerCase()}/${pr[2]!.toLowerCase()}#${pr[3]}`;
  const ticket = LINEAR_URL.exec(url.trim());
  return ticket === null ? null : `ticket:${ticket[1]!.toUpperCase()}`;
};

const ticketsIn = (text: string | null): ReadonlyArray<string> =>
  text === null
    ? []
    : [...text.matchAll(TICKET_KEY)]
        .filter((match) => !NOT_TICKETS.has(match[1]!))
        .map((match) => `ticket:${match[0]}`);

/** A poster's subject in its usual form: a PR or Linear URL becomes its subject. */
const normalizeSubject = (raw: string): string => {
  const value = raw.trim();
  const fromUrl = subjectOfUrl(value);
  if (fromUrl !== null) return fromUrl;
  const pr = PR_SUBJECT.exec(value);
  if (pr !== null) return `pr:${pr[1]!.toLowerCase()}/${pr[2]!.toLowerCase()}#${pr[3]}`;
  const ticket = TICKET_SUBJECT.exec(value);
  return ticket === null ? value : `ticket:${ticket[1]!.toUpperCase()}`;
};

/**
 * What a card is about: the threads it names in aboutThreadIds, the GitHub PRs and Linear issues
 * in its links, ticket keys in its area and task, and the poster's own subjects.
 */
export const cardSubjects = (input: {
  readonly aboutThreadIds: ReadonlyArray<string>;
  readonly links: ReadonlyArray<{ readonly url: string }>;
  readonly area: string | null;
  readonly task: string | null;
  readonly explicit: ReadonlyArray<string>;
}): ReadonlyArray<string> => [
  ...new Set([
    ...input.aboutThreadIds.map((id) => `thread:${id}`),
    ...input.links.flatMap((link) => subjectOfUrl(link.url) ?? []),
    ...ticketsIn(input.area),
    ...ticketsIn(input.task),
    ...input.explicit.map(normalizeSubject).filter((subject) => subject !== ""),
  ]),
];

/**
 * Two cards of one category that share a subject. Cards without subjects match nothing, and
 * two cards with different dedupe keys never match: each key names its own card.
 */
export const sameSubject = (a: ForkInboxItem, b: ForkInboxItem): boolean =>
  forkInboxCategoryOf(a) === forkInboxCategoryOf(b) &&
  (a.dedupeKey === null || b.dedupeKey === null || a.dedupeKey === b.dedupeKey) &&
  a.subjects.some((subject) => b.subjects.includes(subject));

/**
 * Whether a closed card keeps `fresh` from being posted: the user closed it less than
 * `SUBJECT_BLOCK_MS` ago, it is about the same subject, and `fresh` names no other version.
 */
export const blocksPost = (closed: ForkInboxItem, fresh: ForkInboxItem, nowMs: number): boolean =>
  closed.status !== "open" &&
  closed.resolution !== null &&
  forkInboxClosedByOf(closed) === "user" &&
  nowMs - Date.parse(closed.resolution.resolvedAt) < SUBJECT_BLOCK_MS &&
  (fresh.subjectVersion === null || fresh.subjectVersion === closed.subjectVersion) &&
  sameSubject(closed, fresh);

/** How long the answer thread must be quiet before a question discussed there may come back. */
const DISCUSSION_IDLE_MS = 60 * 60 * 1000;

// Narrow on purpose: a miss costs one more card, a false match hides an open question for days.
const STOP_REQUESTS = [
  /\b(?:stop|quit)\s+(?:\w+\s+){0,2}?(?:(?:re)?posting|sending|asking|pinging|reminding|notifying|cards?|notices?|notifications?)\b/i,
  /\b(?:don['’]?t|do not|never)\s+(?:ever\s+)?(?:ask|ping|remind|notify|send)\s+me\b(?![^.!?\n]*\b(?:yet|until|before|unless)\b)/i,
  /\b(?:don['’]?t|do not|never)\s+(?:ever\s+)?(?:(?:re)?post|send|make|create)\s+(?:\w+\s+){0,3}?(?:cards?|notices?|notifications?|again)\b(?![^.!?\n]*\b(?:yet|until|before|unless)\b)/i,
  /\bno more\s+(?:\w+\s+){0,3}?(?:cards?|notices?|notifications?|reminders?)\b/i,
  /(?:\bnot|n['’]t|\bnever) have been (?:a |an |in )?(?:the )?(?:card|notice|inbox)\b/i,
  /\bsuppress\s+(?:\w+\s+){0,3}?(?:cards?|notices?|notifications?)\b/i,
];

/** Whether a comment asks for no more cards. Quoted lines are the card's words, not the user's. */
const asksToStop = (comment: string): boolean => {
  const own = comment.replace(/^\s*>.*$/gm, "");
  return STOP_REQUESTS.some((pattern) => pattern.test(own));
};

/**
 * What a card the user closed means for a repost. A comment with no option leaves the question
 * open: it may return at once, or after the discussion if the user chose to talk in the thread.
 */
export const repostRule = (closed: ForkInboxItem): "blocked" | "allowed" | "after-discussion" => {
  const resolution = closed.resolution;
  if (
    closed.status !== "answered" ||
    resolution === null ||
    resolution.optionId !== null ||
    resolution.comment === null ||
    asksToStop(resolution.comment)
  ) {
    return "blocked";
  }
  return resolution.replyIn === "card" ? "allowed" : "after-discussion";
};

/**
 * Whether a thread went `DISCUSSION_IDLE_MS` without a run after the user's last word. The
 * reposting agent is usually this thread in a new run, so a quiet hour that has ended counts.
 */
export const discussionWentIdle = (input: {
  readonly lastWordMs: number;
  readonly runs: ReadonlyArray<{ readonly fromMs: number; readonly toMs: number | null }>;
  readonly nowMs: number;
}): boolean => {
  let quietFrom = input.lastWordMs;
  for (const run of input.runs.toSorted((a, b) => a.fromMs - b.fromMs)) {
    const to = run.toMs ?? input.nowMs;
    if (to <= quietFrom) continue;
    if (run.fromMs - quietFrom >= DISCUSSION_IDLE_MS) return true;
    quietFrom = to;
  }
  return input.nowMs - quietFrom >= DISCUSSION_IDLE_MS;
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
  if (post.todo !== undefined && (post.kind !== "decision" || post.options?.length)) {
    throw new InboxInputError({
      message: "An action item (todo) has kind decision and no options: its answers are fixed.",
    });
  }
  const options = post.todo ? FORK_INBOX_TODO_OPTIONS : normalizeOptions(post.options);
  const recommendation = post.recommendation ?? null;
  checkRecommendation(recommendation, options);
  const expiresAt = post.expiresAt ?? null;
  checkExpiry(expiresAt);
  if (post.kind === "login" && post.login === undefined) {
    throw new InboxInputError({ message: "A login card needs `login` with its url." });
  }
  const category = post.category ?? null;
  const placedAs = forkInboxCategoryOf({ kind: post.kind, category });
  const holdsUp = (post.holdsUp ?? []).filter((what) => what.trim() !== "");
  const shaped = structure({
    category: placedAs,
    title: post.title,
    area: post.area,
    task: post.task,
    risk: post.risk,
    previous: null,
  });
  return {
    id: input.id,
    kind: post.kind,
    category,
    status: "open",
    ...shaped,
    body: post.body ?? "",
    options,
    recommendation,
    links: post.links ?? [],
    login: post.login ?? null,
    ...(post.todo === undefined
      ? {}
      : {
          todo: {
            where: post.todo.where?.trim() || null,
            watching: post.todo.watching?.trim() || null,
          },
        }),
    sourceThreadId: input.sourceThreadId,
    answerToThreadId: input.answerToThreadId,
    dedupeKey: post.dedupeKey ?? null,
    supersedes: post.supersedes ?? null,
    holdsUp,
    blocking: statedBlocking({ category: placedAs, blocking: post.blocking, holdsUp }),
    aboutThreadIds: [...new Set(post.aboutThreads ?? [])],
    subjects: cardSubjects({
      aboutThreadIds: post.aboutThreads ?? [],
      links: post.links ?? [],
      area: shaped.area,
      task: shaped.task,
      explicit: post.subjects ?? [],
    }),
    subjectVersion: post.subjectVersion ?? null,
    expiresAt,
    snoozedUntil: null,
    history: { updates: 0, snoozes: 0 },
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
): ForkInboxItem =>
  // A new report replaces the old one as a new card, so it is announced again.
  forkInboxCategoryOf(fresh) === "report"
    ? { ...fresh, supersedes: existing.id }
    : {
        ...fresh,
        id: existing.id,
        // A snooze is the user's; a new version of the card does not undo it.
        snoozedUntil: existing.snoozedUntil,
        history: { ...existing.history, updates: existing.history.updates + 1 },
        // A card found by its subject keeps its key, so a repost under either finds it.
        dedupeKey: fresh.dedupeKey ?? existing.dedupeKey,
        subjects: [...new Set([...existing.subjects, ...fresh.subjects])],
        subjectVersion: fresh.subjectVersion ?? existing.subjectVersion,
        // A repost naming the card it lands on replaces nothing: the card keeps what it replaced.
        supersedes: fresh.supersedes === existing.id ? existing.supersedes : fresh.supersedes,
        createdAt: existing.createdAt,
        updatedAt: now,
      };

export const applyUpdate = (
  item: ForkInboxItem,
  update: ForkInboxUpdateInput,
  now: string,
): ForkInboxItem => {
  if (item.todo !== undefined && update.options !== undefined) {
    throw new InboxInputError({ message: "An action item's answers are fixed." });
  }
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
  const category = update.category === undefined ? item.category : update.category;
  const before = forkInboxCategoryOf(item);
  const after = forkInboxCategoryOf({ kind: item.kind, category });
  const structuredBefore = FORK_INBOX_STRUCTURED_CATEGORIES.has(before);
  const shaped = structure({
    category: after,
    title: update.title,
    area: update.area,
    task: update.task,
    risk: update.risk,
    // A card moving into or out of merge and design is shaped afresh, except that a card
    // leaving them keeps its title.
    previous:
      structuredBefore === FORK_INBOX_STRUCTURED_CATEGORIES.has(after)
        ? item
        : structuredBefore
          ? { title: item.title, area: null, task: null, risk: null }
          : null,
  });
  const links = update.links ?? item.links;
  const removed = new Set((update.removeSubjects ?? []).map(normalizeSubject));
  const holdsUp =
    update.holdsUp?.filter((what) => what.trim() !== "") ??
    (update.blocking === "nothing" ? [] : item.holdsUp);
  // New holdsUp alone restates what waits, except on a card whose poster is stopped.
  const blocking =
    update.blocking ??
    (update.holdsUp === undefined || item.blocking === "stopped"
      ? item.blocking
      : holdsUp.length > 0
        ? "holds-up"
        : "nothing");
  return {
    ...item,
    ...shaped,
    category,
    body: update.body ?? item.body,
    options,
    recommendation,
    links,
    // Subjects stay until removeSubjects names them. Only changed fields add new ones, so a
    // removed subject does not come back from a link or ticket the card still has.
    subjects: [
      ...new Set([
        ...item.subjects,
        ...cardSubjects({
          aboutThreadIds: [],
          links: update.links ?? [],
          area: shaped.area === item.area ? null : shaped.area,
          task: shaped.task === item.task ? null : shaped.task,
          explicit: update.subjects ?? [],
        }),
      ]),
    ].filter((subject) => !removed.has(subject)),
    subjectVersion:
      update.subjectVersion === undefined ? item.subjectVersion : update.subjectVersion,
    login: update.login === undefined ? item.login : update.login,
    holdsUp,
    blocking: blocking === null ? null : statedBlocking({ category: after, blocking, holdsUp }),
    expiresAt,
    history: { ...item.history, updates: item.history.updates + 1 },
    updatedAt: now,
  };
};

export const isExpired = (item: ForkInboxItem, nowMs: number): boolean =>
  item.status === "open" && item.expiresAt !== null && Date.parse(item.expiresAt) <= nowMs;

/** Parent links from a card's thread up to its topic are followed this far at most. */
const TOPIC_DEPTH = 32;

/**
 * The thread whose work a card belongs to: the topmost launcher above its poster, not counting
 * `manager`, the one thread that oversees everything. Null for the manager's own cards and for
 * cards of no thread.
 */
export const topicThread = (
  item: ForkInboxItem,
  parents: ReadonlyMap<ThreadId, ThreadId>,
  manager: ThreadId | null,
): ThreadId | null => {
  let thread = item.sourceThreadId ?? item.answerToThreadId ?? item.aboutThreadIds[0] ?? null;
  if (thread === null || thread === manager) return null;
  for (let depth = 0; depth < TOPIC_DEPTH; depth++) {
    const parent = parents.get(thread);
    if (parent === undefined || parent === manager) return thread;
    thread = parent;
  }
  return thread;
};

const topicKeyOf = (entry: ForkInboxEntry): string =>
  `${entry.environmentId}:${entry.topic?.key ?? `card:${entry.item.id}`}`;

/**
 * The Inbox's order. Open cards go by what waits on them (`forkInboxGroupOf`). Within a group,
 * cards of one topic stay together: the topic waiting longest first, and in it the oldest card.
 * A snoozed card does not count as its topic's oldest. Reports, sign-ins and alerts go by
 * category instead of topic. Closed cards follow, newest first.
 */
export const sortEntries = (
  entries: ReadonlyArray<ForkInboxEntry>,
  nowMs: number,
): Array<ForkInboxEntry> => {
  const placed = entries.map((entry) => {
    const { item } = entry;
    const group = forkInboxGroupOf(item);
    const rank = FORK_INBOX_CATEGORY_RANK[forkInboxCategoryOf(item)];
    const topic = group === "first" ? `category:${rank}` : topicKeyOf(entry);
    const awake = item.snoozedUntil === null || Date.parse(item.snoozedUntil) <= nowMs;
    return { entry, open: item.status === "open", group, rank, topic, awake };
  });
  const since = new Map<string, string>();
  for (const { entry, open, group, topic, awake } of placed) {
    if (!open || !awake) continue;
    const key = `${group}:${topic}`;
    const oldest = since.get(key);
    if (oldest === undefined || entry.item.createdAt < oldest) since.set(key, entry.item.createdAt);
  }
  const sinceOf = ({ entry, group, topic }: (typeof placed)[number]) =>
    since.get(`${group}:${topic}`) ?? entry.item.createdAt;
  return placed
    .sort((a, b) => {
      if (a.open !== b.open) return a.open ? -1 : 1;
      if (!a.open) return b.entry.item.updatedAt.localeCompare(a.entry.item.updatedAt);
      return (
        FORK_INBOX_GROUPS.indexOf(a.group) - FORK_INBOX_GROUPS.indexOf(b.group) ||
        (a.group === "first" ? a.rank - b.rank : 0) ||
        sinceOf(a).localeCompare(sinceOf(b)) ||
        a.topic.localeCompare(b.topic) ||
        a.entry.item.createdAt.localeCompare(b.entry.item.createdAt) ||
        a.rank - b.rank
      );
    })
    .map(({ entry }) => entry);
};

/** Card text longer than this is cut; the full card is one `t3_inbox_get` away. */
const CONTEXT_BODY_MAX = 3000;

/**
 * What the card said, for a thread that gets the answer but did not post the card (a worker a
 * manager posted for): without it the thread sees only the title and the user's words.
 */
const cardContext = (item: ForkInboxItem): ReadonlyArray<string> => {
  const poster = item.sourceThreadId === null ? "a script" : `thread ${item.sourceThreadId}`;
  const lines = [`The card, posted by ${poster} for you:`];
  if (item.area !== null) lines.push(`Area: ${item.area}`);
  if (item.task !== null) lines.push(`Task: ${item.task}`);
  if (item.risk !== null) {
    lines.push(
      `Risk: change ${item.risk.change}, design ${item.risk.design}, design ${item.risk.designAccepted ? "accepted" : "not accepted yet"}`,
    );
  }
  const body = item.body.trim();
  if (body !== "") {
    const cut = body.length > CONTEXT_BODY_MAX;
    const shown = cut ? `${body.slice(0, CONTEXT_BODY_MAX).trimEnd()} …` : body;
    lines.push(...shown.split("\n").map((line) => (line === "" ? ">" : `> ${line}`)));
    if (cut) lines.push(`(Card text cut; t3_inbox_get ${item.id} has all of it.)`);
  }
  if (item.options.length > 0) {
    lines.push(
      `Options: ${item.options
        .map((option) =>
          option.id === item.recommendation ? `${option.label} (recommended)` : option.label,
        )
        .join(", ")}`,
    );
  }
  for (const link of item.links) lines.push(`Link: ${link.label} ${link.url}`);
  return lines;
};

/** Remove login material even if it was repeated in the title or pasted into a comment. */
export function safeComment(item: ForkInboxItem, raw: string | undefined): string | null {
  let text = raw?.trim();
  if (!text) return null;
  for (const value of [item.login?.url, item.login?.code]) {
    if (value) text = text.replaceAll(value, "[redacted]");
  }
  return text;
}

// Tsah: an acknowledgment card for "stop sending these" is itself the noise he asked to stop.
const STOP_REQUEST_EXEMPTION =
  "If the comment only asks to stop or suppress notices, apply it silently: no new card and no reply about it.";

/**
 * The user's answer as the message the answering thread receives. The first line is what
 * agents and the automerge skill match: `[T3 Inbox] <title>: <option label>`. A thread that did
 * not post the card also gets what the card said.
 */
export const answerMessageText = (input: {
  readonly item: ForkInboxItem;
  readonly recipient?: ThreadId;
  readonly action: "answer" | "skip";
  readonly option: ForkInboxOption | null;
  readonly comment: string | null;
  readonly replyIn?: ForkInboxReplyIn | null;
  readonly recorded?: boolean;
}): string => {
  const what =
    input.action === "skip" ? "skipped" : input.option !== null ? input.option.label : "comment";
  const lines = [`[T3 Inbox] ${input.item.title}: ${what}`];
  if (input.comment !== null && input.comment.trim() !== "") {
    lines.push("", input.comment.trim());
    if (input.replyIn === "thread") {
      lines.push(
        "",
        "The user will read your answer in this thread. Answer here; post no new card.",
        STOP_REQUEST_EXEMPTION,
      );
    } else if (input.replyIn === "card") {
      lines.push(
        "",
        "The user is not following this thread. Do what the comment asks (rework, dig, fix), then post the result on a new card (same dedupeKey).",
        `Use subjectVersion reply-${input.item.id} so the acknowledgment does not suppress your reply.`,
        STOP_REQUEST_EXEMPTION,
      );
    }
  }
  if (
    input.item.login === null &&
    input.item.kind !== "login" &&
    (input.recipient ?? input.item.answerToThreadId) !== input.item.sourceThreadId
  ) {
    lines.push("", ...cardContext(input.item));
  }
  if (input.recorded === true) {
    lines.push("", "The user kept this answer on record for the project.");
  }
  const option = input.option === null ? "" : ` · option: ${input.option.id}`;
  lines.push("", `(Inbox card ${input.item.id}${option})`);
  return safeComment(input.item, lines.join("\n")) ?? "";
};

const DISMISS_MEANING: Readonly<Record<ForkInboxDismissReason, string>> = {
  handled: "It is already handled.",
  stale: "It is stale.",
  "not-relevant": "It is not relevant.",
  "wrong-context": "It was posted from the wrong context.",
};

/** What the waiting thread is told when the user dismisses its card without an answer. */
export const dismissalNotice = (
  item: ForkInboxItem,
  reason: ForkInboxDismissReason | null,
  note: string | null,
): { readonly heading: string; readonly body: string } => {
  const safe = (text: string) => safeComment(item, text) ?? "";
  return {
    heading: safe(`[T3 Inbox] ${item.title}: set aside (Inbox card ${item.id})`),
    body: safe(
      [
        ...(reason === null ? [] : [DISMISS_MEANING[reason]]),
        ...(note === null ? [] : [`The user's note: ${note}`]),
        "The user gave no answer. Don't wait on it or post it again unchanged; carry on with what doesn't need it.",
      ].join(" "),
    ),
  };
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

/**
 * A history bound from `2026-12-01` or a full ISO date-time, as ISO. A bare date starts that day
 * (UTC); as an `end` bound it covers that whole day. Null when it is not a date.
 */
export const historyBound = (raw: string, end: boolean): string | null => {
  const value = raw.trim();
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const parsed = DateTime.make(dateOnly ? `${value}T00:00:00.000Z` : value);
  if (parsed._tag === "None") return null;
  return DateTime.formatIso(
    dateOnly && end ? DateTime.add(parsed.value, { days: 1 }) : parsed.value,
  );
};

/** A card as `t3 inbox history --json` prints it, with what a retro wants computed. */
export const historyRow = (item: ForkInboxItem) => {
  const resolution = item.resolution;
  const picked = resolution?.optionId ?? null;
  return {
    ...item,
    answeredAfterSeconds:
      resolution === null
        ? null
        : Math.round((Date.parse(resolution.resolvedAt) - Date.parse(item.createdAt)) / 1000),
    matchedRecommendation:
      item.recommendation === null || picked === null ? null : picked === item.recommendation,
    closedBy: forkInboxClosedByOf(item),
  };
};
