/**
 * Fork-only: the Inbox across environments. This environment's cards come from its store; each
 * linked environment's come over the link (`ForkInboxLinkHttp` there). An answer goes to the
 * environment that holds the card, which sends it to the answering thread as the user's message.
 */
import { readInboxImage } from "./inboxMedia.ts";
import * as NodeOS from "node:os";
import * as FileSystem from "effect/FileSystem";
import {
  CommandId,
  EnvironmentId,
  ThreadId,
  OrchestratorMcpThreadSendResult,
  FORK_INBOX_LINK_COMMENT_ROUTE,
  FORK_INBOX_LINK_ANSWER_ROUTE,
  FORK_INBOX_LINK_ITEMS_ROUTE,
  FORK_INBOX_LINK_IMAGE_ROUTE,
  type ForkInboxAnswerAction,
  type ForkInboxDismissReason,
  type ForkInboxEntry,
  type ForkInboxHeldAnswer,
  ForkInboxItem,
  ForkInboxRefusedError,
  type ForkInboxReplyIn,
  ForkInboxTopic,
  MessageId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as PeerMcpClient from "../../peer/PeerMcpClient.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as ForkChildBatch from "../ForkChildBatch.ts";
import * as ForkThreadLinks from "../ForkThreadLinks.ts";
import { ForkInboxStore } from "./ForkInboxStore.ts";
import {
  answerMessageText,
  safeComment,
  cardThreads,
  discussionWentIdle,
  dismissalNotice,
  isoAt,
  isThreadDone,
  sortEntries,
  topicThread,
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
  Schema.Struct({
    items: Schema.Array(ForkInboxItem),
    // Absent from a linked machine on an older build.
    topics: Schema.optional(Schema.Record(Schema.String, ForkInboxTopic)),
  }),
);
const decodePeerAnswer = Schema.decodeUnknownOption(Schema.Struct({ item: ForkInboxItem }));
const decodePeerRefusal = Schema.decodeUnknownOption(
  Schema.Struct({
    reason: ForkInboxRefusedError.fields.reason,
    message: Schema.String,
  }),
);

const ALREADY_SENT = "That answer was already sent.";

export interface AnswerInput {
  readonly id: string;
  readonly action: ForkInboxAnswerAction;
  readonly optionId?: string | undefined;
  readonly comment?: string | undefined;
  readonly replyIn?: ForkInboxReplyIn | undefined;
  readonly snoozeUntil?: string | null | undefined;
  readonly dismissReason?: ForkInboxDismissReason | undefined;
  readonly dismissNote?: string | undefined;
  readonly record?: boolean | undefined;
}

const decodeTargets = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String,
      Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId }),
    ),
  ),
);

// Read at send time so existing cards use this installation's current manager.
// Scope the file to this server even when multiple environments share a home.
const commentTarget = Effect.fn("ForkInbox.commentTarget")(function* (here: EnvironmentId) {
  const fs = yield* FileSystem.FileSystem;
  const path = `${NodeOS.homedir()}/.config/t3code-fork/inbox-comments.json`;
  const raw = yield* fs.readFileString(path).pipe(Effect.orElseSucceed(() => ""));
  const targets = decodeTargets(raw);
  return Option.isSome(targets) ? targets.value[here] : undefined;
});

const commentDestination = Effect.fn("ForkInbox.commentDestination")(function* (
  item: ForkInboxItem,
  fromLink: boolean,
) {
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const candidates = new Set([item.answerToThreadId, item.sourceThreadId, ...item.aboutThreadIds]);
  const fallback = yield* commentTarget(here);
  if (here === fallback?.environmentId) candidates.add(fallback.threadId);
  for (const id of candidates) {
    if (id === null) continue;
    const shell = yield* threads
      .getThreadShell(id)
      .pipe(
        Effect.mapError(() =>
          refused("delivery_failed", "Could not check the comment destination. Try again."),
        ),
      );
    if (
      shell !== null &&
      !isThreadDone(shell) &&
      shell.lineage.relationshipToParent !== "subagent"
    ) {
      return { environmentId: here, threadId: id, projectId: shell.projectId };
    }
  }
  // A peer may not use this host as a relay to another linked machine.
  if (fallback && !fromLink && here !== fallback.environmentId)
    return { ...fallback, projectId: null };
  return yield* refused(
    "delivery_failed",
    "No active thread could receive this comment. Check your Inbox comment destination.",
  );
});

/**
 * Whether the thread the user commented in has gone quiet since their last word there. A thread
 * this environment cannot see counts as quiet once the comment is old enough.
 */
export const discussionIdle = Effect.fn("ForkInbox.discussionIdle")(
  function* (
    threads: Pick<
      ThreadManagementService.ThreadManagementService["Service"],
      "getThreadShell" | "getThreadRecords"
    >,
    item: ForkInboxItem,
    nowMs: number,
  ) {
    if (item.resolution === null) return false;
    const commentedMs = Date.parse(item.resolution.resolvedAt);
    const threadId = item.resolution.deliveredTo?.threadId ?? item.answerToThreadId;
    const shell = threadId === null ? null : yield* threads.getThreadShell(threadId);
    if (shell === null) return discussionWentIdle({ lastWordMs: commentedMs, runs: [], nowMs });
    const { runs } = yield* threads.getThreadRecords(shell.id, ["runs"]);
    const spokeAt = shell.latestUserAuthoredMessageAt ?? null;
    return discussionWentIdle({
      lastWordMs: Math.max(commentedMs, spokeAt === null ? 0 : DateTime.toEpochMillis(spokeAt)),
      runs: runs.map((run) => ({
        fromMs: DateTime.toEpochMillis(run.requestedAt),
        toMs: run.completedAt === null ? null : DateTime.toEpochMillis(run.completedAt),
      })),
      nowMs,
    });
  },
  Effect.orElseSucceed(() => false),
);

/** The project whose later threads a recorded answer is for: the one its thread works in. */
const recordFor = Effect.fn("ForkInbox.recordFor")(function* (item: ForkInboxItem) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  for (const id of cardThreads(item)) {
    const shell = yield* threads.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
    if (shell !== null) return { projectId: shell.projectId };
  }
  return { projectId: null };
});

/**
 * How to tell the card's thread not to wait for a card the user dismisses; null when nothing
 * waits on it or the thread is done. It goes out with what
 * launched threads report, so clearing several cards costs the thread one turn, not one each.
 */
const dismissalTeller = Effect.fn("ForkInbox.dismissalTeller")(function* (
  item: ForkInboxItem,
  input: AnswerInput,
) {
  const threadId = item.answerToThreadId;
  if (item.kind === "info" || threadId === null) return null;
  const batch = yield* Effect.serviceOption(ForkChildBatch.ForkChildBatch);
  if (batch._tag === "None") return null;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  if (shell === null || isThreadDone(shell)) return null;
  return batch.value.enqueue({
    id: `fork-inbox-dismiss:${item.id}`,
    parentThreadId: threadId,
    childThreadId: threadId,
    childTitle: "T3 Inbox",
    ...dismissalNotice(item, input.dismissReason ?? null, input.dismissNote?.trim() || null),
    urgent: false,
  });
});

/**
 * Closes a card on this environment with the user's answer and, for an answer or a skip, sends
 * it to the card's answering thread as the user's own message. If that send fails, the card
 * opens again so the user can retry.
 */
export const answerLocal = Effect.fn("ForkInbox.answerLocal")(function* (
  input: AnswerInput,
  fromLink = false,
) {
  const store = yield* storeOrFail;
  const item = yield* store.get(input.id).pipe(Effect.orDie);
  if (item === null) return yield* refused("not_found", `No Inbox card ${input.id} here.`);
  if (input.action === "undo") return yield* refused("closed", ALREADY_SENT);
  if (input.action === "record") {
    const record = input.record === true ? yield* recordFor(item) : null;
    return yield* store.setRecord({ id: item.id, record }).pipe(
      Effect.catchTags({
        ForkInboxInputError: (error) => Effect.fail(refused(error.reason, error.message)),
        ForkInboxStoreError: Effect.die,
      }),
    );
  }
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
  const comment = input.action === "dismiss" ? null : safeComment(item, input.comment);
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
  }
  const dismissing = input.action === "dismiss";
  const destination =
    input.action === "answer" && comment !== null
      ? yield* commentDestination(item, fromLink)
      : null;
  const threadId = destination?.threadId ?? item.answerToThreadId;
  const delivers = !dismissing && threadId !== null;
  const tellDismissed = dismissing ? yield* dismissalTeller(item, input) : null;
  const record =
    input.action === "answer" && input.record === true ? yield* recordFor(item) : undefined;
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
        delivery: delivers || tellDismissed !== null ? "sent" : "none",
        ...(destination === null
          ? {}
          : {
              deliveredTo: {
                environmentId: destination.environmentId,
                threadId: destination.threadId,
              },
            }),
        replyIn: comment === null ? null : (input.replyIn ?? (destination ? "thread" : "card")),
        closedBy: "user",
        dismissReason: dismissing ? (input.dismissReason ?? null) : null,
        dismissNote: dismissing && input.dismissNote?.trim() ? input.dismissNote.trim() : null,
        ...(record === undefined ? {} : { record }),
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
  if (tellDismissed !== null) yield* tellDismissed;
  if (!delivers || threadId === null) return closedItem;

  const threads = yield* ThreadManagementService.ThreadManagementService;

  const deliveryFailed = (message: string) =>
    store
      .reopen(item.id)
      .pipe(Effect.orDie, Effect.andThen(Effect.fail(refused("delivery_failed", message))));
  const text = answerMessageText({
    item,
    recipient: threadId,
    action: input.action === "skip" ? "skip" : "answer",
    option,
    comment,
    replyIn: closedItem.resolution?.replyIn ?? null,
    recorded: record !== undefined,
  });
  if (destination?.projectId === null) {
    const peer = yield* Effect.serviceOption(PeerMcpClient.PeerMcpClient);
    if (Option.isNone(peer))
      return yield* deliveryFailed("The linked machine is unavailable. Try again.");
    const sent = yield* peer.value
      .call({
        environmentId: destination.environmentId,
        tool: "t3_thread_send",
        arguments: { threadId, message: text, clientRequestId: `fork-inbox:${item.id}` },
        limits: { runtimeMode: "full-access", interactionMode: "default" },
        success: OrchestratorMcpThreadSendResult,
      })
      .pipe(Effect.result);
    if (sent._tag === "Failure")
      return yield* deliveryFailed(
        "Could not deliver the comment to the linked thread. Try again.",
      );
    return closedItem;
  }
  const shell =
    destination ?? (yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null)));
  if (shell === null || ("deletedAt" in shell && shell.deletedAt !== null)) {
    return yield* deliveryFailed("The thread this card answers to is gone.");
  }
  // Ids come from the card, so a repeated answer replays instead of sending twice.
  const messageId = MessageId.make(`fork-inbox:${item.id}`);
  const sent = yield* threads
    .sendToThread({
      projectId: shell.projectId,
      commandId: CommandId.make(`fork-inbox:${item.id}`),
      threadId,
      messageId,
      text,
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

const peerRequest = Effect.fn("ForkInbox.peerRequest")(
  function* (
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
    const response = yield* client.value
      .execute(request)
      .pipe(Effect.mapError(() => "unreachable" as const));
    const json: unknown = yield* response.json.pipe(Effect.orElseSucceed(() => null));
    return { status: response.status, json };
  },
  // Over the whole request: finding a sleeping machine's address can itself take long.
  Effect.timeout(Duration.millis(PEER_TIMEOUT_MS)),
  Effect.catchTags({ TimeoutError: () => Effect.fail("unreachable" as const) }),
);

/**
 * The topic of each open card, by card id: the manager thread its poster was launched under, else
 * the card's area.
 */
export const cardTopics = Effect.fn("ForkInbox.cardTopics")(function* (
  items: ReadonlyArray<ForkInboxItem>,
) {
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const target = yield* commentTarget(here);
  const manager = target?.environmentId === here ? target.threadId : null;
  const links = yield* Effect.serviceOption(ForkThreadLinks.ForkThreadLinks);
  const rows =
    links._tag === "None" ? [] : yield* links.value.list.pipe(Effect.orElseSucceed(() => []));
  const parents = new Map(rows.map((row) => [row.childThreadId, row.parentThreadId]));
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const titles = new Map<ThreadId, string | null>();
  const topics: Record<string, ForkInboxTopic> = {};
  for (const item of items) {
    if (item.status !== "open") continue;
    const thread = topicThread(item, parents, manager);
    if (thread !== null && !titles.has(thread)) {
      const shell = yield* threads.getThreadShell(thread).pipe(Effect.orElseSucceed(() => null));
      titles.set(thread, shell?.title ?? null);
    }
    const title = thread === null ? null : titles.get(thread);
    if (thread !== null && title) topics[item.id] = { key: `thread:${thread}`, label: title };
    else if (item.area !== null)
      topics[item.id] = { key: `area:${item.area.toLowerCase()}`, label: item.area };
  }
  return topics;
});

/** How long an answer can be taken back before it is sent. */
export const ANSWER_HOLD = Duration.seconds(12);

interface Held {
  readonly answer: ForkInboxHeldAnswer;
  readonly sending: boolean;
}

/**
 * Answers waiting to be sent, and those that failed, by card. Kept in memory: after a restart the
 * card is simply open again. Agents see the card as open until its answer goes out.
 */
const heldAnswers = new Map<string, Held>();
const heldKey = (environmentId: EnvironmentId, id: string) => `${environmentId}:${id}`;

const heldAnswer = (environmentId: EnvironmentId, item: ForkInboxItem) =>
  item.status === "open"
    ? (heldAnswers.get(heldKey(environmentId, item.id))?.answer ?? null)
    : null;

/** An image in a card here, read with this machine's GitHub sign-in; null when it cannot be. */
export const localImage = Effect.fn("ForkInbox.localImage")(
  function* (input: { id: string; url: string }) {
    const store = yield* storeOrFail;
    const item = yield* store.get(input.id);
    return item ? yield* readInboxImage(item, input.url) : null;
  },
  Effect.orElseSucceed(() => null),
);

export const imageForRpc = Effect.fn("ForkInbox.image")(
  function* (input: { environmentId: EnvironmentId; id: string; url: string }) {
    const environment = yield* ServerEnvironment.ServerEnvironment;
    if ((yield* environment.getDescriptor).environmentId === input.environmentId)
      return yield* localImage(input);
    const response = yield* peerRequest(input.environmentId, FORK_INBOX_LINK_IMAGE_ROUTE, {
      method: "POST",
      body: { id: input.id, url: input.url },
    });
    return response.status === 200 &&
      typeof response.json === "string" &&
      /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/.test(response.json)
      ? response.json
      : null;
  },
  Effect.orElseSucceed(() => null),
);

type PeerCards =
  | "unreachable"
  | {
      readonly items: ReadonlyArray<ForkInboxItem>;
      readonly topics: Readonly<Record<string, ForkInboxTopic>>;
    };

const PEER_FRESH_WAIT_MS = 300;

/**
 * What each linked machine last answered, so a slow or sleeping one does not hold up the list.
 * `since` numbers the request it came from: a reply to an older request never replaces it.
 */
const lastPeerCards = new Map<
  EnvironmentId,
  { readonly since: number; readonly cards: PeerCards }
>();
let peerReads = 0;

const readPeerCards = Effect.fn("ForkInbox.readPeerCards")(function* (
  environmentId: EnvironmentId,
) {
  const since = ++peerReads;
  const cards = yield* peerRequest(environmentId, FORK_INBOX_LINK_ITEMS_ROUTE, {
    method: "GET",
  }).pipe(
    Effect.map((response): PeerCards => {
      // 404: the peer runs a build without the Inbox (upstream T3 Code); it has no cards.
      if (response.status === 404) return { items: [], topics: {} };
      const decoded = response.status === 200 ? decodePeerItems(response.json) : Option.none();
      return Option.isSome(decoded)
        ? { items: decoded.value.items, topics: decoded.value.topics ?? {} }
        : "unreachable";
    }),
    Effect.orElseSucceed((): PeerCards => "unreachable"),
  );
  const last = lastPeerCards.get(environmentId);
  if (last !== undefined && last.since > since) return last.cards;
  lastPeerCards.set(environmentId, { since, cards });
  return cards;
});

/** A linked machine's cards: fresh when it answers quickly, else as it last answered. */
const peerCards = Effect.fn("ForkInbox.peerCards")(function* (environmentId: EnvironmentId) {
  const last = lastPeerCards.get(environmentId);
  if (last === undefined) return yield* readPeerCards(environmentId);
  const reading = yield* Effect.forkDetach(readPeerCards(environmentId));
  if (last.cards === "unreachable") return last.cards;
  const fresh = yield* Fiber.join(reading).pipe(Effect.timeoutOption(PEER_FRESH_WAIT_MS));
  return Option.getOrElse(fresh, () => last.cards);
});

/** Puts a card a linked machine just changed in its last answer, ahead of reads already under way. */
const notePeerCard = (environmentId: EnvironmentId, item: ForkInboxItem) => {
  const last = lastPeerCards.get(environmentId);
  if (last === undefined || last.cards === "unreachable") return;
  lastPeerCards.set(environmentId, {
    since: ++peerReads,
    cards: {
      ...last.cards,
      items: last.cards.items.map((card) => (card.id === item.id ? item : card)),
    },
  });
};

/** This environment's cards and every linked environment's, sorted for review. */
export const listEntries = Effect.gen(function* () {
  const store = yield* storeOrFail;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  const local = yield* store.list.pipe(Effect.orDie);
  const topics = yield* cardTopics(local);
  const entries: Array<ForkInboxEntry> = local.map((item) => ({
    environmentId: descriptor.environmentId,
    environmentLabel: descriptor.label,
    item,
    topic: topics[item.id] ?? null,
    held: heldAnswer(descriptor.environmentId, item),
  }));
  const unreachable: Array<string> = [];
  const remote = yield* Effect.forEach(
    yield* peers,
    (peer) => Effect.map(peerCards(peer.environmentId), (cards) => ({ peer, cards })),
    { concurrency: "unbounded" },
  );
  for (const { peer, cards } of remote) {
    if (cards === "unreachable") {
      unreachable.push(peer.label);
      continue;
    }
    for (const item of cards.items) {
      entries.push({
        environmentId: peer.environmentId,
        environmentLabel: peer.label,
        item,
        topic: cards.topics[item.id] ?? null,
        held: heldAnswer(peer.environmentId, item),
      });
    }
  }
  return { entries: sortEntries(entries, yield* Clock.currentTimeMillis), unreachable };
}).pipe(Effect.withSpan("ForkInbox.listEntries"));

type RoutedAnswer = AnswerInput & { readonly environmentId: EnvironmentId };

/** Answers here, or on the linked environment holding the card. */
const sendAnswer = Effect.fn("ForkInbox.sendAnswer")(function* (input: RoutedAnswer) {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const here = yield* environment.getEnvironmentId;
  if (input.environmentId === here) return { item: yield* answerLocal(input) };
  const route =
    input.action === "answer" && input.comment?.trim()
      ? FORK_INBOX_LINK_COMMENT_ROUTE
      : FORK_INBOX_LINK_ANSWER_ROUTE;
  const response = yield* peerRequest(input.environmentId, route, {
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
      ...(input.record === undefined ? {} : { record: input.record }),
    },
  }).pipe(
    Effect.mapError(() =>
      refused("unreachable", "The machine holding this card did not answer. Try again."),
    ),
  );
  if (response.status === 200) {
    const decoded = decodePeerAnswer(response.json);
    if (decoded._tag === "Some") {
      notePeerCard(input.environmentId, decoded.value.item);
      return { item: decoded.value.item };
    }
  }
  const refusal = decodePeerRefusal(response.json);
  if (refusal._tag === "Some") return yield* refused(refusal.value.reason, refusal.value.message);
  return yield* refused(
    "unreachable",
    `The machine holding this card refused (${response.status}).`,
  );
});

/** When a card here last changed; null for a linked machine's card. */
const cardVersion = Effect.fn("ForkInbox.cardVersion")(function* (input: RoutedAnswer) {
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  if (input.environmentId !== here) return null;
  const item = yield* (yield* storeOrFail).get(input.id).pipe(Effect.orDie);
  if (item === null) return yield* refused("not_found", `No Inbox card ${input.id} here.`);
  if (item.status !== "open")
    return yield* refused("closed", `This card is already ${item.status}.`);
  return item.updatedAt;
});

const holdAnswer = Effect.fn("ForkInbox.holdAnswer")(function* (
  input: RoutedAnswer,
  action: ForkInboxHeldAnswer["action"],
) {
  const key = heldKey(input.environmentId, input.id);
  const version = yield* cardVersion(input);
  const held: Held = {
    answer: {
      action,
      optionId: input.optionId ?? null,
      comment: input.comment ?? null,
      heldAt: isoAt(yield* Clock.currentTimeMillis),
      error: null,
    },
    sending: false,
  };
  const send = Effect.gen(function* () {
    // Taken back meanwhile, and perhaps answered anew.
    if (heldAnswers.get(key) !== held) return;
    heldAnswers.set(key, { ...held, sending: true });
    if ((yield* cardVersion(input)) !== version) {
      return yield* refused("invalid", "The card changed before your answer was sent. Check it.");
    }
    yield* sendAnswer(input);
    heldAnswers.delete(key);
  }).pipe(
    Effect.catchCause((cause) => {
      const error = Cause.findErrorOption(cause);
      heldAnswers.set(key, {
        answer: {
          ...held.answer,
          error: Option.isSome(error) ? error.value.message : "Sending the answer failed.",
        },
        sending: false,
      });
      return Effect.logWarning("fork.inbox.held-answer-failed", { id: input.id, cause });
    }),
  );
  const current = heldAnswers.get(key);
  if (current !== undefined && current.answer.error === null) {
    return yield* refused("closed", "This card already has an answer waiting to be sent.");
  }
  heldAnswers.set(key, held);
  // Outlives the request: the user may close the app before the answer goes out.
  yield* send.pipe(Effect.delay(ANSWER_HOLD), Effect.forkDetach);
});

/** Body of `fork.inbox.answer`: sends an answer, holds it first, or takes a held one back. */
export const answerForRpc = Effect.fn("ForkInbox.answerForRpc")(function* (
  input: RoutedAnswer & { readonly hold?: boolean | undefined },
) {
  const { hold, ...answer } = input;
  const key = heldKey(input.environmentId, input.id);
  const { action } = input;
  if (action === "undo") {
    const held = heldAnswers.get(key);
    if (held === undefined || held.sending || held.answer.error !== null) {
      return yield* refused("closed", ALREADY_SENT);
    }
    heldAnswers.delete(key);
    return { item: null };
  }
  if (hold === true && (action === "answer" || action === "skip" || action === "dismiss")) {
    yield* holdAnswer(answer, action);
    return { item: null };
  }
  const waiting = heldAnswers.get(key);
  if (waiting !== undefined && waiting.answer.error === null) {
    return yield* refused("closed", "This card already has an answer waiting to be sent.");
  }
  const sent = yield* sendAnswer(answer);
  heldAnswers.delete(key);
  return sent;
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
