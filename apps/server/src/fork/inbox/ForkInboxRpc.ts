/**
 * Fork-only: bodies of the `fork.inbox.*` RPCs the user's app calls. Agents cannot call these:
 * `/mcp` sessions are refused outside `/mcp`, so an answer here is the user's own.
 */
import type {
  EnvironmentId,
  ForkInboxAnswerAction,
  ForkInboxDismissReason,
  ForkInboxPushSettings,
  ForkInboxPushSubscription,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { answerForRpc, listEntries, storeOrFail } from "./ForkInbox.ts";
import { ForkInboxPushError, notePresence, vapidKeysOf } from "./ForkInboxNotifier.ts";
import { DEFAULT_PUSH_SETTINGS } from "./ForkInboxStore.ts";
import { isValidQuietTime } from "./inboxLogic.ts";
import { sendPush } from "./webPush.ts";

export { imageForRpc as image } from "./ForkInbox.ts";
const emptyList = { entries: [], unreachable: [] };

export const listForRpc = listEntries.pipe(
  Effect.catchTags({ ForkInboxRefusedError: () => Effect.succeed(emptyList) }),
);

export const answer = (input: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly action: ForkInboxAnswerAction;
  readonly optionId?: string | undefined;
  readonly comment?: string | undefined;
  readonly replyIn?: "thread" | "card" | undefined;
  readonly snoozeUntil?: string | null | undefined;
  readonly dismissReason?: ForkInboxDismissReason | undefined;
  readonly dismissNote?: string | undefined;
  readonly record?: boolean | undefined;
  readonly hold?: boolean | undefined;
}) => answerForRpc(input);

export const pushConfig = Effect.gen(function* () {
  const store = yield* storeOrFail;
  const keys = yield* vapidKeysOf(store);
  return {
    publicKey: keys.publicKey,
    settings: yield* store.pushSettings,
    subscriptions: (yield* store.subscriptions).length,
  };
}).pipe(Effect.orDie);

/** Saves the device's subscription and sends it one push, so the user sees it works. */
export const pushSubscribe = Effect.fn("ForkInboxRpc.pushSubscribe")(function* (input: {
  readonly subscription: ForkInboxPushSubscription;
  readonly label: string;
}) {
  const store = yield* storeOrFail;
  yield* store.addSubscription({ ...input.subscription, label: input.label || "Browser" });
  const keys = yield* vapidKeysOf(store);
  const nowMs = yield* Clock.currentTimeMillis;
  yield* Effect.tryPromise({
    catch: (cause) => new ForkInboxPushError({ cause }),
    try: () =>
      sendPush({
        nowSeconds: Math.floor(nowMs / 1000),
        target: input.subscription,
        keys,
        subject: "mailto:t3code-fork-inbox@example.com",
        payload: {
          title: "T3 Inbox",
          body: "Notifications are on for this device.",
          url: "/inbox",
          tag: "t3-inbox-test",
        },
      }),
  }).pipe(Effect.ignore);
  return {};
}, Effect.orDie);

export const pushUnsubscribe = Effect.fn("ForkInboxRpc.pushUnsubscribe")(function* (input: {
  readonly endpoint: string;
}) {
  const store = yield* storeOrFail;
  yield* store.removeSubscription(input.endpoint);
  return {};
}, Effect.orDie);

export const pushSettings = Effect.fn("ForkInboxRpc.pushSettings")(function* (
  input: ForkInboxPushSettings,
) {
  const store = yield* storeOrFail;
  const quiet = input.quietHours;
  const valid = isValidQuietTime(quiet.start) && isValidQuietTime(quiet.end);
  return yield* store.setPushSettings(valid ? input : DEFAULT_PUSH_SETTINGS);
}, Effect.orDie);

export const presence = Effect.as(notePresence, {});
