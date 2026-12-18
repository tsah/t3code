/**
 * Fork-only: MCP tools that post and manage Inbox cards on this environment. Agents call them;
 * the `t3 inbox` CLI calls them for scripts. Nothing here answers a card: only the user's app
 * does, over the `fork.inbox.answer` RPC.
 */
import {
  ForkInboxItem,
  ForkInboxLink,
  ForkInboxLogin,
  ForkInboxPostInput,
  ForkInboxRisk,
  ForkInboxUpdateInput,
  OrchestratorMcpFailure,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { discussionIdle } from "./ForkInbox.ts";
import { type ForkInboxInputError, ForkInboxStore } from "./ForkInboxStore.ts";
import { historyBound, isoAt } from "./inboxLogic.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

const fail = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });

const OptionParam = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  style: Schema.optional(Schema.Literals(["default", "primary", "danger"])),
  requiresComment: Schema.optional(Schema.Boolean),
});

const cardBodyHint =
  "Markdown. Prefer a fenced mermaid diagram for flows or dependencies, or a short language-tagged code block for implementation details, whenever useful. Lead with the takeaway. Omit secrets.";

const InboxPostTool = Tool.make("t3_inbox_post", {
  ...shared,
  description:
    "Post a card to the user's Inbox for something only the user can decide or do. kind: decision (pick an option), question, login (sign-in link and code), info (FYI). category sets its push, and with `blocking` its place: report (a status report, sorted first; a repost under its dedupeKey replaces it and pushes again), login, merge, alert push at once; design, decision push in a batch at most every 30 min; info never (default from kind). The user's pick comes back to `answerTo` (default: this thread) as the user's own message: `[T3 Inbox] <title>: <option label>`, their comment, the card's content when `answerTo` did not post it, then `(Inbox card <id> · option: <id>)`. A dismissal comes back as `set aside`: stop waiting on it. An open card with the same `dedupeKey`, or category and a shared subject (aboutThreads, PR/Linear links, ticket keys, `subjects`) and no different `dedupeKey`, is updated instead; if the user closed one in the last 7 days, nothing is posted and that card returns with `suppressed: true`. Returns the card; check it later with t3_inbox_get.",
  parameters: Schema.Struct({
    kind: ForkInboxPostInput.fields.kind,
    category: ForkInboxPostInput.fields.category,
    title: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "Every category but merge and design.",
    }),
    area: Schema.optional(TrimmedNonEmptyString).annotate({
      description:
        'merge/design (required): the epic or area in plain words, e.g. "Admin LLM error logs". The title becomes "<area>: <task>". No PR or ticket numbers (#12, PR 12, ABC-123); put those in links.',
    }),
    task: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "merge/design (required): the change in plain words.",
    }),
    risk: Schema.optional(ForkInboxRisk).annotate({
      description: "Required for merge, optional for design. Shown under the title.",
    }),
    body: Schema.optional(Schema.String).annotate({ description: cardBodyHint }),
    options: Schema.optional(Schema.Array(OptionParam)).annotate({
      description:
        "Up to 9. `requiresComment` makes the user type why, as for a rejection. Every submitted choice closes the card. Use a new card for a follow-up.",
    }),
    recommendation: Schema.optional(Schema.String).annotate({ description: "An option id." }),
    links: Schema.optional(Schema.Array(ForkInboxLink)),
    login: Schema.optional(ForkInboxLogin),
    todo: ForkInboxPostInput.fields.todo.annotate({
      description:
        "Work only the user can do, such as a deploy: kind decision, no options; the user answers Done or Can't do it. where: the page, place or command. watching: what you check to see it done; when it is, call t3_inbox_resolve.",
    }),
    answerTo: Schema.optional(Schema.NullOr(ThreadId)).annotate({
      description:
        "Local answer thread. Null records choices only. Comments still reach a relevant thread.",
    }),
    dedupeKey: Schema.optional(TrimmedNonEmptyString),
    supersedes: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "A card id this replaces.",
    }),
    holdsUp: Schema.optional(Schema.Array(Schema.String)).annotate({
      description: "What waits on this card.",
    }),
    blocking: ForkInboxPostInput.fields.blocking.annotate({
      description:
        "merge/design/decision (required): stopped (this thread cannot go on without the answer), holds-up (name what waits in holdsUp), or nothing. Sorts the card, so say what is true.",
    }),
    aboutThreads: Schema.optional(Schema.Array(ThreadId)).annotate({
      description:
        "Threads on this environment the card is about (e.g. the worker you post for). When the user settles, archives or deletes any of them, or the poster or answer thread, the card closes.",
    }),
    subjects: Schema.optional(Schema.Array(TrimmedNonEmptyString)).annotate({
      description: "E.g. pr:owner/repo#12, ticket:ABC-12.",
    }),
    subjectVersion: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "E.g. a PR head commit; a new one is not suppressed.",
    }),
    expiresAt: Schema.optional(Schema.String).annotate({ description: "ISO date-time." }),
    postedFrom: Schema.optional(ThreadId).annotate({
      description: "For scripts outside a thread: the thread they run for. Ignored from a thread.",
    }),
  }),
  success: Schema.Struct({
    item: ForkInboxItem,
    suppressed: Schema.optional(Schema.Literal(true)),
  }),
})
  .annotate(Tool.Title, "Post an Inbox card")
  .annotate(Tool.Destructive, false);

const InboxUpdateTool = Tool.make("t3_inbox_update", {
  ...shared,
  description: `Change an open Inbox card this thread posted or answers to. Omitted fields stay. Body: ${cardBodyHint}`,
  parameters: ForkInboxUpdateInput,
  success: Schema.Struct({ item: ForkInboxItem }),
})
  .annotate(Tool.Title, "Update an Inbox card")
  .annotate(Tool.Destructive, false);

const InboxResolveTool = Tool.make("t3_inbox_resolve", {
  ...shared,
  description:
    "Close an open Inbox card yourself: `resolved` when it no longer needs the user (the login went through, the question settled), `expired` when its time ran out. Nothing is sent to any thread.",
  parameters: Schema.Struct({
    id: TrimmedNonEmptyString,
    outcome: Schema.Literals(["resolved", "expired"]),
    note: Schema.optional(Schema.String),
  }),
  success: Schema.Struct({ item: ForkInboxItem }),
})
  .annotate(Tool.Title, "Close an Inbox card")
  .annotate(Tool.Destructive, false);

const InboxGetTool = Tool.make("t3_inbox_get", {
  ...shared,
  description:
    "Read one Inbox card: `status` (open, answered, skipped, dismissed, resolved, expired, superseded) and the user's `resolution`.",
  parameters: Schema.Struct({ id: TrimmedNonEmptyString }),
  success: Schema.Struct({ item: ForkInboxItem }),
})
  .annotate(Tool.Title, "Read an Inbox card")
  .annotate(Tool.Readonly, true);

const InboxListTool = Tool.make("t3_inbox_list", {
  ...shared,
  description:
    "This thread's Inbox cards (posted by it or answering to it): open ones, and those closed in the last day. With since/until: every card created in that window, oldest first. With decisions: answers the user kept on record for this project, from any thread, newest first; check them before asking something they may settle.",
  parameters: Schema.Struct({
    openOnly: Schema.optional(Schema.Boolean),
    decisions: Schema.optional(Schema.Boolean),
    since: Schema.optional(Schema.String).annotate({ description: "ISO date or date-time." }),
    until: Schema.optional(Schema.String).annotate({ description: "ISO date or date-time." }),
  }),
  success: Schema.Struct({ items: Schema.Array(ForkInboxItem) }),
})
  .annotate(Tool.Title, "List Inbox cards")
  .annotate(Tool.Readonly, true);

export const ForkInboxToolkit = Toolkit.make(
  InboxPostTool,
  InboxUpdateTool,
  InboxResolveTool,
  InboxGetTool,
  InboxListTool,
);

const store = Effect.serviceOption(ForkInboxStore).pipe(
  Effect.flatMap((service) =>
    service._tag === "Some"
      ? Effect.succeed(service.value)
      : Effect.fail(fail("orchestration_error", "The Inbox is not available on this server.")),
  ),
);

const fromStore = (error: ForkInboxInputError | { readonly _tag: "ForkInboxStoreError" }) =>
  error._tag === "ForkInboxInputError"
    ? fail(error.reason === "invalid" ? "invalid_request" : "task_not_found", error.message)
    : fail("orchestration_error", "The Inbox store failed.");

/**
 * Who is calling. Another environment's link may not touch this Inbox: its cards belong to the
 * agents and scripts here, and the user answers them from the app.
 */
const caller = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) =>
    scope.client?.linked === true
      ? Effect.fail(fail("capability_denied", "The Inbox takes cards from this machine only."))
      : Effect.succeed({ threadId: scope.thread?.threadId ?? null }),
  ),
);

/** A thread may see and change only its own cards; a client such as the CLI may see all. */
const mine = (item: ForkInboxItem, threadId: ThreadId | null) =>
  threadId === null || item.sourceThreadId === threadId || item.answerToThreadId === threadId;

/** Another thread's card, as a post it blocked or a read may show it: without its sign-in. */
const shown = (item: ForkInboxItem, threadId: ThreadId | null): ForkInboxItem =>
  mine(item, threadId) ? item : { ...item, login: null };

const ownedItem = Effect.fn("ForkInboxToolkit.ownedItem")(function* (
  id: string,
  readClosed = false,
) {
  const who = yield* caller;
  const inbox = yield* store;
  const item = yield* inbox.get(id).pipe(Effect.mapError(fromStore));
  // A closed card may have blocked this thread's post on the same subject, so it may read it.
  if (item === null || !(mine(item, who.threadId) || (readClosed && item.status !== "open"))) {
    return yield* fail("task_not_found", `No Inbox card ${id} for this thread.`);
  }
  return shown(item, who.threadId);
});

const existingThread = Effect.fn("ForkInboxToolkit.existingThread")(function* (threadId: ThreadId) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(threadId)
    .pipe(Effect.mapError(() => fail("orchestration_error", "Reading threads failed.")));
  if (shell === null || shell.deletedAt !== null) {
    return yield* fail(
      "thread_not_found",
      `Thread ${threadId} is not on this environment, so it cannot get the answer.`,
    );
  }
  return threadId;
});

export const layer = McpToolAccess.toLayer(ForkInboxToolkit, {
  t3_inbox_post: McpToolAccess.writesWithCapability((input) =>
    Effect.gen(function* () {
      const who = yield* caller;
      const source = who.threadId ?? input.postedFrom ?? null;
      const answerTarget = input.answerTo === undefined ? source : input.answerTo;
      const answerToThreadId = answerTarget === null ? null : yield* existingThread(answerTarget);
      const inbox = yield* store;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const { postedFrom: _postedFrom, ...post } = input;
      const item = yield* inbox
        .post({
          post,
          sourceThreadId: source,
          answerToThreadId,
          discussionIdle: (closed, nowMs) => discussionIdle(threads, closed, nowMs),
        })
        .pipe(Effect.mapError(fromStore));
      // A closed card back means one the user closed on this subject blocked the post.
      return item.status === "open"
        ? { item }
        : { item: shown(item, who.threadId), suppressed: true as const };
    }),
  ),
  t3_inbox_update: McpToolAccess.writesWithCapability((input) =>
    Effect.gen(function* () {
      yield* ownedItem(input.id);
      const inbox = yield* store;
      return { item: yield* inbox.update(input).pipe(Effect.mapError(fromStore)) };
    }),
  ),
  t3_inbox_resolve: McpToolAccess.writesWithCapability((input) =>
    Effect.gen(function* () {
      yield* ownedItem(input.id);
      const inbox = yield* store;
      const at = isoAt(yield* Clock.currentTimeMillis);
      const item = yield* inbox
        .close({
          id: input.id,
          status: input.outcome,
          resolution: {
            optionId: null,
            optionLabel: null,
            comment: input.note?.trim() ? input.note.trim() : null,
            by: "poster",
            resolvedAt: at,
            delivery: "none",
            replyIn: null,
            closedBy: "poster",
            dismissReason: null,
            dismissNote: null,
          },
        })
        .pipe(Effect.mapError(fromStore));
      return { item };
    }),
  ),
  t3_inbox_get: McpToolAccess.reads((input) =>
    ownedItem(input.id, true).pipe(Effect.map((item) => ({ item }))),
  ),
  t3_inbox_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const who = yield* caller;
      const inbox = yield* store;
      if (input.decisions === true) {
        if (who.threadId === null) {
          return { items: yield* inbox.records(null).pipe(Effect.mapError(fromStore)) };
        }
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const shell = yield* threads
          .getThreadShell(who.threadId)
          .pipe(Effect.mapError(() => fail("orchestration_error", "Reading threads failed.")));
        if (shell === null) return { items: [] };
        const items = yield* inbox.records(shell.projectId).pipe(Effect.mapError(fromStore));
        return { items: items.map((item) => shown(item, who.threadId)) };
      }
      const bound = (raw: string | undefined, end: boolean) => {
        if (raw === undefined) return Effect.undefined;
        const iso = historyBound(raw, end);
        return iso === null
          ? Effect.fail(fail("invalid_request", `"${raw}" is not an ISO date or date-time.`))
          : Effect.succeed(iso);
      };
      const historyWanted = input.since !== undefined || input.until !== undefined;
      const items = historyWanted
        ? yield* inbox
            .history({
              since: yield* bound(input.since, false),
              until: yield* bound(input.until, true),
            })
            .pipe(Effect.mapError(fromStore))
        : yield* inbox.list.pipe(Effect.mapError(fromStore));
      return {
        items: items.filter(
          (item) => mine(item, who.threadId) && (input.openOnly !== true || item.status === "open"),
        ),
      };
    }),
  ),
});
