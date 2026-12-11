/**
 * Fork-only: the Inbox across environments. This environment's cards come from its store; each
 * linked environment's come over the link (`ForkInboxLinkHttp` there). An answer goes to the
 * environment that holds the card, which sends it to the answering thread as the user's message.
 */
import {
  CommandId,
  type EnvironmentId,
  FORK_INBOX_LINK_ANSWER_ROUTE,
  FORK_INBOX_LINK_ITEMS_ROUTE,
  type ForkInboxAnswerAction,
  type ForkInboxDismissReason,
  type ForkInboxEntry,
  ForkInboxItem,
  ForkInboxRefusedError,
  type ForkInboxReplyIn,
  MessageId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import { ForkInboxStore } from "./ForkInboxStore.ts";
import {
  answerMessageText,
  cardThreads,
  compareEntries,
  isoAt,
  isThreadDone,
} from "./inboxLogic.ts";

const PEER_TIMEOUT_MS = 5_000;

const refused = (reason: ForkInboxRefusedError["reason"], message: string) =>
  new ForkInboxRefusedError({ reason, message });

const unavailable = refused("unavailable", "The Inbox is not available on this server.");

export const storeOrFail = Effect.serviceOption(ForkInboxStore).pipe(
  Effect.flatMap((store) =>
    store._tag === "Some" ? Effect.succeed(store.value) : Effect.fail(unavailable),
  ),
);

const decodePeerItems = Schema.decodeUnknownOption(
  Schema.Struct({ items: Schema.Array(ForkInboxItem) }),
);
const decodePeerAnswer = Schema.decodeUnknownOption(Schema.Struct({ item: ForkInboxItem }));
const decodePeerRefusal = Schema.decodeUnknownOption(
  Schema.Struct({
    reason: ForkInboxRefusedError.fields.reason,
    message: Schema.String,
  }),
);

export interface AnswerInput {
  readonly id: string;
  readonly action: ForkInboxAnswerAction;
  readonly optionId?: string | undefined;
  readonly comment?: string | undefined;
  readonly replyIn?: ForkInboxReplyIn | undefined;
  readonly snoozeUntil?: string | null | undefined;
  readonly dismissReason?: ForkInboxDismissReason | undefined;
  readonly dismissNote?: string | undefined;
}

/**
 * Closes a card on this environment with the user's answer and, for an answer or a skip, sends
 * it to the card's answering thread as the user's own message. If that send fails, the card
 * opens again so the user can retry.
 */
export const answerLocal = Effect.fn("ForkInbox.answerLocal")(function* (input: AnswerInput) {
  const store = yield* storeOrFail;
  const item = yield* store.get(input.id).pipe(Effect.orDie);
  if (item === null) return yield* refused("not_found", `No Inbox card ${input.id} here.`);
  if (item.status !== "open") {
    return yield* refused("closed", `This card is already ${item.status}.`);
  }
  if (input.action === "snooze") {
    if (input.snoozeUntil === undefined) {
      return yield* refused("invalid", "Say when the card should come back.");
    }
    return yield* store.snooze({ id: item.id, until: input.snoozeUntil }).pipe(
      Effect.catchTags({
        ForkInboxInputError: (error) =>
          Effect.fail(
            refused(error.reason === "not_found" ? "not_found" : "closed", error.message),
          ),
        ForkInboxStoreError: Effect.die,
      }),
    );
  }
  const comment = input.comment?.trim() ? input.comment.trim() : null;
  let option = null as (typeof item.options)[number] | null;
  if (input.action === "answer") {
    if (input.optionId !== undefined) {
      option = item.options.find((candidate) => candidate.id === input.optionId) ?? null;
      if (option === null) return yield* refused("invalid", "That option is not on this card.");
      if (option.requiresComment && comment === null) {
        return yield* refused("invalid", `"${option.label}" needs a comment.`);
      }
    } else if (comment === null) {
      return yield* refused("invalid", "Pick an option or write a comment.");
    }
    // A keep-open option only wakes the waiting script; the card stays open.
    if (option?.keepOpen === true) {
      return yield* store.tap({ id: item.id, optionId: option.id }).pipe(
        Effect.catchTags({
          ForkInboxInputError: (error) =>
            Effect.fail(
              refused(error.reason === "not_found" ? "not_found" : "closed", error.message),
            ),
          ForkInboxStoreError: Effect.die,
        }),
      );
    }
  }
  const dismissing = input.action === "dismiss";
  const delivers = !dismissing && item.answerToThreadId !== null;
  const at = isoAt(yield* Clock.currentTimeMillis);
  const closedItem = yield* store
    .close({
      id: item.id,
      status:
        input.action === "answer" ? "answered" : input.action === "skip" ? "skipped" : "dismissed",
      resolution: {
        optionId: option?.id ?? null,
        optionLabel: option?.label ?? null,
        comment,
        by: "user",
        resolvedAt: at,
        delivery: delivers ? "sent" : "none",
        // Only a comment asks for a reply; a card no thread answers can only reply on a card.
        replyIn:
          comment === null || input.action === "dismiss"
            ? null
            : item.answerToThreadId === null
              ? "card"
              : (input.replyIn ?? "thread"),
        closedBy: "user",
        dismissReason: dismissing ? (input.dismissReason ?? null) : null,
        dismissNote: dismissing && input.dismissNote?.trim() ? input.dismissNote.trim() : null,
      },
    })
    .pipe(
      Effect.catchTags({
        ForkInboxInputError: (error) =>
          Effect.fail(
            refused(error.reason === "not_found" ? "not_found" : "closed", error.message),
          ),
        ForkInboxStoreError: Effect.die,
      }),
    );
  if (!delivers || item.answerToThreadId === null) return closedItem;

  const threads = yield* ThreadManagementService.ThreadManagementService;
  const threadId = item.answerToThreadId;
  const deliveryFailed = (message: string) =>
    store
      .reopen(item.id)
      .pipe(Effect.orDie, Effect.andThen(Effect.fail(refused("delivery_failed", message))));
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.option);
  if (shell._tag === "None" || shell.value === null || shell.value.deletedAt !== null) {
    return yield* deliveryFailed("The thread this card answers to is gone.");
  }
  // Ids come from the card, so a repeated answer replays instead of sending twice.
  const messageId = MessageId.make(`fork-inbox:${item.id}`);
  const sent = yield* threads
    .sendToThread({
      projectId: shell.value.projectId,
      commandId: CommandId.make(`fork-inbox:${item.id}`),
      threadId,
      messageId,
      text: answerMessageText({
        item,
        action: input.action === "skip" ? "skip" : "answer",
        option,
        comment,
        replyIn: closedItem.resolution?.replyIn ?? null,
      }),
      attachments: [],
      mode: "auto",
      // The user's own click: counted as the user's order, as the composer's send is.
      createdBy: "user",
      creationSource: "web",
    })
    .pipe(Effect.result);
  if (sent._tag === "Failure") {
    yield* Effect.logWarning("fork.inbox.delivery-failed", { id: item.id, error: sent.failure });
    return yield* deliveryFailed("Sending the answer to its thread failed; try again.");
  }
  return closedItem;
});

interface Peer {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

/** The linked environments to ask, skipping expired links. Empty when a managed policy turns links off. */
const peers = Effect.gen(function* () {
  const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  if (links._tag === "None") return [] as ReadonlyArray<Peer>;
  if (links.value.disabled !== undefined) return [] as ReadonlyArray<Peer>;
  const names = yield* links.value.names.pipe(Effect.orElseSucceed(() => []));
  return names.map((name) => ({ environmentId: name.environmentId, label: name.label }));
});

const peerRequest = Effect.fn("ForkInbox.peerRequest")(function* (
  environmentId: EnvironmentId,
  route: string,
  init: { readonly method: "GET" | "POST"; readonly body?: unknown },
) {
  const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  if (links._tag === "None") return yield* Effect.fail("no_links" as const);
  const resolved = yield* links.value
    .resolve(environmentId)
    .pipe(Effect.mapError(() => "unreachable" as const));
  const client = yield* Effect.serviceOption(HttpClient.HttpClient);
  if (client._tag === "None") return yield* Effect.fail("unreachable" as const);
  const base = HttpClientRequest.make(init.method)(`${resolved.url}${route}`).pipe(
    HttpClientRequest.bearerToken(resolved.token),
  );
  const request =
    init.body === undefined
      ? base
      : yield* HttpClientRequest.bodyJson(base, init.body).pipe(
          Effect.mapError(() => "unreachable" as const),
        );
  const response = yield* client.value.execute(request).pipe(
    Effect.timeout(Duration.millis(PEER_TIMEOUT_MS)),
    Effect.mapError(() => "unreachable" as const),
  );
  const json: unknown = yield* response.json.pipe(Effect.orElseSucceed(() => null));
  return { status: response.status, json };
});

/** This environment's cards and every linked environment's, sorted for review. */
export const listEntries = Effect.gen(function* () {
  const store = yield* storeOrFail;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  const local = yield* store.list.pipe(Effect.orDie);
  const entries: Array<ForkInboxEntry> = local.map((item) => ({
    environmentId: descriptor.environmentId,
    environmentLabel: descriptor.label,
    item,
  }));
  const unreachable: Array<string> = [];
  const remote = yield* Effect.forEach(
    yield* peers,
    (peer) =>
      peerRequest(peer.environmentId, FORK_INBOX_LINK_ITEMS_ROUTE, { method: "GET" }).pipe(
        Effect.map((response) => ({ peer, response: Option.some(response) })),
        Effect.orElseSucceed(() => ({ peer, response: Option.none() })),
      ),
    { concurrency: "unbounded" },
  );
  for (const { peer, response } of remote) {
    if (Option.isNone(response)) {
      unreachable.push(peer.label);
      continue;
    }
    // 404: the peer runs a build without the Inbox (upstream T3 Code); it has no cards.
    if (response.value.status === 404) continue;
    const decoded = response.value.status === 200 ? decodePeerItems(response.value.json) : null;
    if (decoded === null || decoded._tag === "None") {
      unreachable.push(peer.label);
      continue;
    }
    for (const item of decoded.value.items) {
      entries.push({ environmentId: peer.environmentId, environmentLabel: peer.label, item });
    }
  }
  entries.sort(compareEntries);
  return { entries, unreachable };
}).pipe(Effect.withSpan("ForkInbox.listEntries"));

/** Body of `fork.inbox.answer`: answers here, or on the linked environment holding the card. */
export const answerForRpc = Effect.fn("ForkInbox.answerForRpc")(function* (
  input: AnswerInput & { readonly environmentId: EnvironmentId },
) {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const here = yield* environment.getEnvironmentId;
  if (input.environmentId === here) return { item: yield* answerLocal(input) };
  const response = yield* peerRequest(input.environmentId, FORK_INBOX_LINK_ANSWER_ROUTE, {
    method: "POST",
    body: {
      id: input.id,
      action: input.action,
      ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
      ...(input.comment === undefined ? {} : { comment: input.comment }),
      ...(input.replyIn === undefined ? {} : { replyIn: input.replyIn }),
      ...(input.snoozeUntil === undefined ? {} : { snoozeUntil: input.snoozeUntil }),
      ...(input.dismissReason === undefined ? {} : { dismissReason: input.dismissReason }),
      ...(input.dismissNote === undefined ? {} : { dismissNote: input.dismissNote }),
    },
  }).pipe(
    Effect.mapError(() =>
      refused("unreachable", "The machine holding this card did not answer. Try again."),
    ),
  );
  if (response.status === 200) {
    const decoded = decodePeerAnswer(response.json);
    if (decoded._tag === "Some") return { item: decoded.value.item };
  }
  const refusal = decodePeerRefusal(response.json);
  if (refusal._tag === "Some") return yield* refused(refusal.value.reason, refusal.value.message);
  return yield* refused(
    "unreachable",
    `The machine holding this card refused (${response.status}).`,
  );
});

/**
 * Dismisses this machine's open cards whose thread the user is done with (settled, archived or
 * deleted), so settling a thread clears its cards from the Inbox. Nothing is sent to the thread.
 */
export const closeCardsOfDoneThreads = Effect.fn("ForkInbox.closeCardsOfDoneThreads")(function* (
  store: ForkInboxStore["Service"],
) {
  const threads = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
  if (threads._tag === "None") return;
  const open = (yield* store.list).filter((item) => item.status === "open");
  for (const item of open) {
    const ids = cardThreads(item);
    if (ids.length === 0) continue;
    const shells = yield* Effect.forEach(ids, (id) =>
      threads.value.getThreadShell(id).pipe(Effect.orElseSucceed(() => undefined)),
    );
    // A lookup that failed is unknown, not gone: keep the card.
    if (shells.some((shell) => shell === undefined)) continue;
    if (!shells.some((shell) => isThreadDone(shell ?? null))) continue;
    const resolvedAt = isoAt(yield* Clock.currentTimeMillis);
    yield* store
      .close({
        id: item.id,
        status: "dismissed",
        resolution: {
          optionId: null,
          optionLabel: null,
          comment: "Thread settled",
          by: "user",
          resolvedAt,
          delivery: "none",
          replyIn: null,
          closedBy: "about-thread",
          dismissReason: null,
          dismissNote: null,
        },
      })
      .pipe(Effect.ignore);
  }
});
