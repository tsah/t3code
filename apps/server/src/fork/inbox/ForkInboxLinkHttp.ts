/**
 * Fork-only: serves this environment's Inbox cards to the environment linked to it, and takes
 * the user's answers from there. Only a peer link's own session is admitted — the token the
 * linking server keeps in its secret store, never forwarded agent calls (those go to `/mcp`) —
 * so no agent can answer a card as the user.
 */
import {
  managedCapabilityDenial,
  FORK_INBOX_LINK_ANSWER_ROUTE,
  FORK_INBOX_LINK_ITEMS_ROUTE,
  FORK_INBOX_LINK_IMAGE_ROUTE,
  ForkInboxImageRequest,
  FORK_INBOX_LINK_COMMENT_ROUTE,
  ForkInboxAnswerAction,
  ForkInboxDismissReason,
  ForkInboxReplyIn,
  IsoDateTime,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { localImage, answerLocal, cardTopics, storeOrFail } from "./ForkInbox.ts";

const NO_STORE = { "cache-control": "no-store" };

const refusal = (status: number, reason: string, message: string) =>
  HttpServerResponse.jsonUnsafe({ error: reason, reason, message }, { status, headers: NO_STORE });

/** A peer link's session, as on the thread relay: no browser origin, links turned on here. */
const admitLink = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) {
    return refusal(403, "unavailable", "Browsers cannot call this route.");
  }
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const client = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
  if (client._tag === "None") return refusal(401, "unavailable", "Not signed in.");
  if (!client.value.peerLink) {
    return refusal(403, "unavailable", "Only a linked T3 Code server may call this route.");
  }
  const settings = yield* ServerSettings.ServerSettingsService;
  const disabled = managedCapabilityDenial(settings.managedPolicy, "linkedEnvironments");
  if (disabled !== undefined) return refusal(403, "unavailable", disabled);
  return { request, access: client.value.access };
});

const itemsRoute = HttpRouter.add(
  "GET",
  FORK_INBOX_LINK_ITEMS_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const store = yield* storeOrFail.pipe(Effect.option);
    if (store._tag === "None") return refusal(404, "unavailable", "No Inbox here.");
    const items = yield* store.value.list.pipe(Effect.option);
    if (items._tag === "None") return refusal(500, "unavailable", "Reading the Inbox failed.");
    const topics = yield* cardTopics(items.value);
    return HttpServerResponse.jsonUnsafe({ items: items.value, topics }, { headers: NO_STORE });
  }),
);

const decodeAnswer = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String,
    action: ForkInboxAnswerAction,
    optionId: Schema.optional(Schema.String),
    comment: Schema.optional(Schema.String),
    replyIn: Schema.optional(ForkInboxReplyIn),
    snoozeUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
    dismissReason: Schema.optional(ForkInboxDismissReason),
    dismissNote: Schema.optional(Schema.String),
    record: Schema.optional(Schema.Boolean),
  }),
);

const answerRoute = (
  route: typeof FORK_INBOX_LINK_COMMENT_ROUTE | typeof FORK_INBOX_LINK_ANSWER_ROUTE,
) =>
  HttpRouter.add(
    "POST",
    route,
    Effect.gen(function* () {
      const admitted = yield* admitLink;
      if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
      // A read-only link may list cards but not answer them.
      if (admitted.access === "read-only") {
        return refusal(403, "unavailable", "This link is read-only here.");
      }
      const body = yield* admitted.request.json.pipe(Effect.option);
      const input = body._tag === "Some" ? decodeAnswer(body.value) : null;
      if (input === null || input._tag === "None") {
        return refusal(400, "invalid", "The answer is not valid.");
      }
      const answered = yield* answerLocal(input.value, true).pipe(Effect.result);
      if (answered._tag === "Failure") {
        const error = answered.failure;
        return refusal(error.reason === "not_found" ? 404 : 409, error.reason, error.message);
      }
      return HttpServerResponse.jsonUnsafe({ item: answered.success }, { headers: NO_STORE });
    }),
  );

const decodeImage = Schema.decodeUnknownOption(ForkInboxImageRequest);
export const layer = Layer.mergeAll(
  itemsRoute,
  HttpRouter.add(
    "POST",
    FORK_INBOX_LINK_IMAGE_ROUTE,
    Effect.gen(function* () {
      const admitted = yield* admitLink;
      if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
      if (admitted.access === "read-only")
        return refusal(403, "unavailable", "Full access required.");
      const body = yield* admitted.request.json.pipe(Effect.orElseSucceed(() => null));
      const input = decodeImage(body);
      const image = input._tag === "Some" ? yield* localImage(input.value) : null;
      return HttpServerResponse.jsonUnsafe(image, { headers: NO_STORE });
    }),
  ),
  answerRoute(FORK_INBOX_LINK_ANSWER_ROUTE),
  answerRoute(FORK_INBOX_LINK_COMMENT_ROUTE),
);
