/**
 * Fork-only: the Inbox page's rules, free of React — which card is focused, what a key does, and
 * whether a card's answer can be sent.
 */
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  type ForkInboxDismissReason,
  type ForkInboxEntry,
  forkInboxGroupOf,
  type ForkInboxItem,
  type ForkInboxOption,
} from "@t3tools/contracts";
import { pageKeyFraction, type PageKey } from "../pageKeyFraction";

/** Separate merge notices can have identical titles. Keep the reference visible even in a narrow list. */
export function inboxTitle(item: ForkInboxItem): string {
  if (item.kind !== "info") return item.title;
  const references = new Set<string>();
  for (const { url } of item.links) {
    const link = sourceControlClients.parseChangeRequestUrl(url)?.link;
    if (link) references.add(`${link.repository}#${link.number}`);
  }
  if (references.size !== 1) return item.title;
  const [reference] = references;
  return reference && !item.title.includes(reference) ? `${reference} · ${item.title}` : item.title;
}

export const entryKey = (entry: ForkInboxEntry): string =>
  `${entry.environmentId}:${entry.item.id}`;

/** Something to go through on the page: a card, or a question waiting in a thread. */
export interface InboxRow {
  readonly key: string;
  readonly open: boolean;
}

/** The focused row: the one asked for if it is still listed, else the first open one. */
export function focusedRow<Row extends InboxRow>(
  rows: ReadonlyArray<Row>,
  key: string | null,
): Row | null {
  return rows.find((row) => row.key === key) ?? rows.find((row) => row.open) ?? rows[0] ?? null;
}

/** The row `step` places away, clamped to the ends. */
export function stepFrom(
  rows: ReadonlyArray<InboxRow>,
  key: string | null,
  step: number,
): string | null {
  const current = focusedRow(rows, key);
  if (current === null) return null;
  const index = rows.indexOf(current) + step;
  return rows[Math.min(rows.length - 1, Math.max(0, index))]?.key ?? null;
}

/** After a row closes: the next open one after it, else the first open one, else null. */
export function nextOpenAfter(rows: ReadonlyArray<InboxRow>, closedKey: string): string | null {
  const index = rows.findIndex((row) => row.key === closedKey);
  return (
    [...rows.slice(index + 1), ...rows.slice(0, Math.max(0, index))].find(
      (row) => row.open && row.key !== closedKey,
    )?.key ?? null
  );
}

/**
 * The order the user is reading in, kept while anything in it is still open, so what arrives
 * meanwhile moves nothing. Once all of it is done, the current order takes over.
 */
export const settledOrder = (
  shown: ReadonlyArray<string>,
  rows: ReadonlyArray<InboxRow>,
): ReadonlyArray<string> =>
  rows.length === 0 || rows.some((row) => shown.includes(row.key))
    ? shown
    : rows.map((row) => row.key);

/** The rows in the user's order, and the ones that came since. */
export function splitByOrder<Row extends InboxRow>(
  shown: ReadonlyArray<string>,
  rows: ReadonlyArray<Row>,
): { readonly settled: ReadonlyArray<Row>; readonly fresh: ReadonlyArray<Row> } {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return {
    settled: shown.flatMap((key) => byKey.get(key) ?? []),
    fresh: rows.filter((row) => !shown.includes(row.key)),
  };
}

/** Questions asked inside threads go ahead of the other cards an agent is stopped on. */
export function withQuestions<Row extends InboxRow>(
  cards: ReadonlyArray<Row & { readonly entry: ForkInboxEntry }>,
  questions: ReadonlyArray<Row>,
): ReadonlyArray<Row> {
  const at = cards.findIndex(({ entry }) => forkInboxGroupOf(entry.item) !== "first");
  const split = at === -1 ? cards.length : at;
  return [...cards.slice(0, split), ...questions, ...cards.slice(split)];
}

/** After a reply, follow the server's actual destination, including across machines. */
export function inboxThread(entry: ForkInboxEntry) {
  const { item } = entry;
  if (item.resolution?.deliveredTo) return item.resolution.deliveredTo;
  const threadId = item.answerToThreadId ?? item.sourceThreadId ?? item.aboutThreadIds[0];
  return threadId ? { environmentId: entry.environmentId, threadId } : null;
}

/** All open cards take comments. Only decisions and questions offer answers and Skip. */
export const isAnswerable = (item: ForkInboxItem): boolean =>
  item.status === "open" && (item.kind === "decision" || item.kind === "question");

/** Whether the card's answer is on its way and can still be taken back. */
export const isHeld = (entry: ForkInboxEntry): boolean =>
  entry.item.status === "open" && entry.held !== null && entry.held.error === null;

/** The held answer given last: the one Undo takes back. */
export const lastHeld = (entries: ReadonlyArray<ForkInboxEntry>): ForkInboxEntry | null =>
  entries
    .filter(isHeld)
    .toSorted((left, right) => (left.held?.heldAt ?? "").localeCompare(right.held?.heldAt ?? ""))
    .at(-1) ?? null;

/** Why the answer cannot be sent yet, or null when it can. */
export function answerBlocker(
  item: ForkInboxItem,
  option: ForkInboxOption | null,
  comment: string,
): "closed" | "pick" | "comment" | null {
  if (item.status !== "open") return "closed";
  const hasComment = comment.trim() !== "";
  if (option === null) return hasComment ? null : "pick";
  if (option.requiresComment && !hasComment) return "comment";
  return null;
}

export type InboxKeyAction =
  | { readonly type: "move"; readonly step: number }
  | { readonly type: "scroll"; readonly step: number }
  | { readonly type: "scrollPage"; readonly step: number }
  | { readonly type: "pick"; readonly index: number }
  | { readonly type: "comment" }
  | { readonly type: "send"; readonly openThread: boolean }
  | { readonly type: "skip" }
  | { readonly type: "dismiss" }
  | { readonly type: "openThread" }
  | { readonly type: "annotate" }
  | { readonly type: "snooze" }
  | { readonly type: "openLogin" }
  | { readonly type: "toggleList" }
  | { readonly type: "record" }
  | { readonly type: "undo" }
  | { readonly type: "showNew" };

/**
 * What a key does on the page, outside the comment box: j/k scroll the card, h/l move between
 * cards, b shows or hides the card list, the rest act on the card.
 */
export function keyAction(input: PageKey): InboxKeyAction | null {
  const page = pageKeyFraction(input);
  if (page !== null) return { type: "scrollPage", step: page };
  if (input.metaKey || input.altKey || input.ctrlKey) return null;
  switch (input.key) {
    case "j":
    case "ArrowDown":
      return { type: "scroll", step: 1 };
    case "k":
    case "ArrowUp":
      return { type: "scroll", step: -1 };
    case " ":
      return { type: "scrollPage", step: input.shiftKey === true ? -1 : 1 };
    case "l":
    case "ArrowRight":
      return { type: "move", step: 1 };
    case "h":
    case "ArrowLeft":
      return { type: "move", step: -1 };
    case "c":
      return { type: "comment" };
    case "Enter":
      return { type: "send", openThread: input.shiftKey !== true };
    case "s":
      return { type: "skip" };
    case "d":
      return { type: "dismiss" };
    case "o":
      return { type: "openThread" };
    case "a":
      return { type: "annotate" };
    case "z":
      return { type: "snooze" };
    case "g":
      return { type: "openLogin" };
    case "b":
      return { type: "toggleList" };
    case "r":
      return { type: "record" };
    case "u":
      return { type: "undo" };
    case "n":
      return { type: "showNew" };
  }
  if (/^[1-9]$/.test(input.key)) return { type: "pick", index: Number(input.key) - 1 };
  return null;
}

/** Open cards that ask the user to decide or sign in, not snoozed: the sidebar's count. */
export const waitingCount = (entries: ReadonlyArray<ForkInboxEntry>, nowMs: number): number =>
  entries.filter(
    (entry) =>
      entry.item.status === "open" &&
      entry.item.kind !== "info" &&
      !isHeld(entry) &&
      !isSnoozed(entry.item, nowMs),
  ).length;

/** Whether the user put the card away and its time has not come yet. */
export const isSnoozed = (item: ForkInboxItem, nowMs: number): boolean =>
  item.snoozedUntil !== null && Date.parse(item.snoozedUntil) > nowMs;

export type SnoozeChoice = "later" | "tomorrow" | "nextWeek";
export const SNOOZE_CHOICES: ReadonlyArray<SnoozeChoice> = ["later", "tomorrow", "nextWeek"];

/**
 * When a snooze ends, in local time: `later` in 3 hours, `tomorrow` at 9:00, `nextWeek` on the
 * coming Monday at 9:00.
 */
export function snoozeUntil(choice: SnoozeChoice, nowMs: number): Date {
  if (choice === "later") return new Date(nowMs + 3 * 60 * 60 * 1000);
  const date = new Date(nowMs);
  const days = choice === "tomorrow" ? 1 : (8 - date.getDay()) % 7 || 7;
  date.setDate(date.getDate() + days);
  date.setHours(9, 0, 0, 0);
  return date;
}

export const DISMISS_REASONS: ReadonlyArray<ForkInboxDismissReason> = [
  "handled",
  "stale",
  "not-relevant",
  "wrong-context",
];

/** Dismissing asks why, except on info cards, whose button just says they were read. */
export const asksDismissReason = (item: ForkInboxItem): boolean =>
  item.status === "open" && item.kind !== "info";

/**
 * A key in the open dismiss-reason menu: 1–4 pick a reason, Enter or Esc dismisses without one (the user
 * is never held up), `d` closes the menu and keeps the card.
 */
export function dismissMenuKey(
  key: string,
):
  | { readonly type: "reason"; readonly reason: ForkInboxDismissReason }
  | { readonly type: "noReason" }
  | { readonly type: "cancel" }
  | null {
  if (key === "Escape" || key === "Enter") return { type: "noReason" };
  if (key === "d") return { type: "cancel" };
  const reason = /^[1-9]$/.test(key) ? DISMISS_REASONS[Number(key) - 1] : undefined;
  return reason === undefined ? null : { type: "reason", reason };
}

/** An open card whose answer has a thread to go to can be annotated. */
export const canAnnotate = (item: ForkInboxItem): boolean =>
  item.status === "open" && item.answerToThreadId !== null;

/** Card annotations as answer text: each quote as a block quote, its note below it, in text order. */
export function annotationsAnswerText(
  annotations: ReadonlyArray<{
    readonly start: number;
    readonly note: string;
    readonly selector: { readonly text: string };
  }>,
): string {
  return annotations
    .toSorted((left, right) => left.start - right.start)
    .map((annotation) => {
      const quote = annotation.selector.text
        .trim()
        .split("\n")
        .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
        .join("\n");
      const note = annotation.note.trim();
      return note === "" ? quote : `${quote}\n\n${note}`;
    })
    .join("\n\n");
}
