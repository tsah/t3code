/**
 * Fork-only: web push for new cards here and on linked environments, by category: login, merge
 * and alert at once; design and decision batched (at most every `DIGEST_INTERVAL_MS`); info
 * never. Quiet hours hold pushes; an open Inbox page counts cards as seen.
 */
import { forkInboxCategoryOf, type ForkInboxItem } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { closeCardsOfDoneThreads, listEntries } from "./ForkInbox.ts";
import { ForkInboxStore } from "./ForkInboxStore.ts";
import {
  BATCHED_CATEGORIES,
  inQuietHours,
  isSnoozed,
  localMinutesOfDay,
  URGENT_CATEGORIES,
} from "./inboxLogic.ts";
import { createVapidJwk, sendPush, vapidKeysFrom } from "./webPush.ts";

const TICK = Duration.seconds(15);
export class ForkInboxPushError extends Schema.TaggedError<ForkInboxPushError>()(
  "ForkInboxPushError",
  { cause: Schema.Defect() },
) {}

const BUNDLE_WINDOW_MS = 3 * 60 * 1000;
const DIGEST_INTERVAL_MS = 30 * 60 * 1000;
/** An Inbox page reports every 20 seconds while it is visible. */
const PRESENCE_FRESH_MS = 50 * 1000;
const VAPID_SUBJECT = "mailto:t3code-fork-inbox@example.com";

let lastPresenceMs = 0;
let lastSentMs = 0;
/** The last push that carried batched cards. */
let lastDigestMs = 0;

/** Called by `fork.inbox.presence` while an Inbox page is visible. */
export const notePresence = Effect.map(Clock.currentTimeMillis, (ms) => {
  lastPresenceMs = ms;
});

export const vapidKeysOf = (store: ForkInboxStore["Service"]) =>
  store.vapidKey(createVapidJwk).pipe(Effect.map(vapidKeysFrom));

export interface PushMessage {
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly tag: string;
}

type PushCard = Pick<ForkInboxItem, "kind" | "category" | "title">;

const cardTitle = (card: PushCard) => {
  switch (forkInboxCategoryOf(card)) {
    case "report":
      return "Report";
    case "login":
      return "Login request";
    case "merge":
      return "Merge waiting";
    case "alert":
      return "Alert";
    case "design":
      return "Design call";
    default:
      return "Decision needed";
  }
};

/** What one push says, given every open notifying card and the ones not yet announced. */
export const pushMessage = (
  open: ReadonlyArray<PushCard>,
  fresh: ReadonlyArray<PushCard>,
): PushMessage => {
  const only = fresh[0];
  if (open.length === 1 && fresh.length === 1 && only !== undefined) {
    return { title: cardTitle(only), body: only.title, url: "/inbox", tag: "t3-inbox" };
  }
  const titles = fresh.slice(0, 3).map((card) => card.title);
  const more = fresh.length > 3 ? ` and ${fresh.length - 3} more` : "";
  return {
    title: `${open.length} cards waiting`,
    body: `${titles.join(" · ")}${more}`,
    url: "/inbox",
    tag: "t3-inbox",
  };
};

const tick = Effect.fn("ForkInboxNotifier.tick")(function* (store: ForkInboxStore["Service"]) {
  yield* closeCardsOfDoneThreads(store);
  const { entries } = yield* listEntries;
  const nowMs = yield* Clock.currentTimeMillis;
  const open = entries.filter((entry) => {
    const category = forkInboxCategoryOf(entry.item);
    return (
      entry.item.status === "open" &&
      entry.held === null &&
      (URGENT_CATEGORIES.has(category) || BATCHED_CATEGORIES.has(category)) &&
      !isSnoozed(entry.item, nowMs)
    );
  });
  if (open.length === 0) return;
  const notified = yield* store.notifiedKeys;
  // A card back from a snooze gets a new key, so it notifies again.
  const keyOf = (entry: (typeof open)[number]) =>
    entry.item.snoozedUntil === null
      ? `${entry.environmentId}:${entry.item.id}`
      : `${entry.environmentId}:${entry.item.id}@${entry.item.snoozedUntil}`;
  const fresh = open.filter((entry) => !notified.has(keyOf(entry)));
  if (fresh.length === 0) return;

  const subscriptions = yield* store.subscriptions;
  const now = yield* Clock.currentTimeMillis;
  if (subscriptions.length === 0 || now - lastPresenceMs < PRESENCE_FRESH_MS) {
    yield* store.markNotified(fresh.map(keyOf));
    return;
  }
  const settings = yield* store.pushSettings;
  if (inQuietHours(settings.quietHours, localMinutesOfDay(now))) return;
  if (now - lastSentMs < BUNDLE_WINDOW_MS) return;
  // Batched cards alone wait for the digest; an urgent card takes them along.
  const urgent = fresh.some((entry) => URGENT_CATEGORIES.has(forkInboxCategoryOf(entry.item)));
  if (!urgent && now - lastDigestMs < DIGEST_INTERVAL_MS) return;

  const message = pushMessage(
    open.map((entry) => entry.item),
    fresh.map((entry) => entry.item),
  );
  const keys = yield* vapidKeysOf(store);
  yield* Effect.forEach(
    subscriptions,
    (subscription) =>
      Effect.tryPromise({
        catch: (cause) => new ForkInboxPushError({ cause }),
        try: () =>
          sendPush({
            target: subscription,
            keys,
            subject: VAPID_SUBJECT,
            payload: message,
            nowSeconds: Math.floor(now / 1000),
          }),
      }).pipe(
        Effect.flatMap((outcome) =>
          outcome === "gone" ? store.removeSubscription(subscription.endpoint) : Effect.void,
        ),
        Effect.catch((error) =>
          Effect.logWarning("fork.inbox.push-failed", { label: subscription.label, error }),
        ),
      ),
    { concurrency: 4, discard: true },
  );
  lastSentMs = now;
  lastDigestMs = now;
  yield* store.markNotified(fresh.map(keyOf));
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* Effect.serviceOption(ForkInboxStore);
    if (store._tag === "None") return;
    yield* tick(store.value).pipe(
      Effect.catchCause((cause) => Effect.logWarning("fork.inbox.notifier-tick-failed", cause)),
      Effect.repeat(Schedule.spaced(TICK)),
      Effect.forkScoped,
    );
  }),
);
