/**
 * Fork-only: the Inbox page's rules, free of React — which card is focused, what a key does, and
 * whether a card's answer can be sent.
 */
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type {
  ForkInboxDismissReason,
  ForkInboxEntry,
  ForkInboxItem,
  ForkInboxOption,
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

/** The focused card: the one asked for if it is still listed, else the first open one. */
export function focusedEntry(
  entries: ReadonlyArray<ForkInboxEntry>,
  key: string | null,
): ForkInboxEntry | null {
  if (key !== null) {
    const found = entries.find((entry) => entryKey(entry) === key);
    if (found !== undefined) return found;
  }
  return entries.find((entry) => entry.item.status === "open") ?? entries[0] ?? null;
}

/** The card `step` places away among `entries`, clamped to the ends. */
export function stepFrom(
  entries: ReadonlyArray<ForkInboxEntry>,
  key: string | null,
  step: number,
): string | null {
  if (entries.length === 0) return null;
  const current = focusedEntry(entries, key);
  const index = current === null ? 0 : entries.indexOf(current);
  const next = entries[Math.min(entries.length - 1, Math.max(0, index + step))];
  return next === undefined ? null : entryKey(next);
}

/** After a card closes: the next open card after it, else the first open one, else null. */
export function nextOpenAfter(
  entries: ReadonlyArray<ForkInboxEntry>,
  closedKey: string,
): string | null {
  const index = entries.findIndex((entry) => entryKey(entry) === closedKey);
  const after = entries
    .slice(index + 1)
    .concat(entries.slice(0, Math.max(0, index)))
    .find((entry) => entry.item.status === "open" && entryKey(entry) !== closedKey);
  return after === undefined ? null : entryKey(after);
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
  | { readonly type: "toggleList" };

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
  }
  if (/^[1-9]$/.test(input.key)) return { type: "pick", index: Number(input.key) - 1 };
  return null;
}

/** Open cards that ask the user to decide or sign in, not snoozed: the sidebar's count. */
export const waitingCount = (entries: ReadonlyArray<ForkInboxEntry>, nowMs: number): number =>
  entries.filter(
    (entry) =>
      entry.item.status === "open" && entry.item.kind !== "info" && !isSnoozed(entry.item, nowMs),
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
