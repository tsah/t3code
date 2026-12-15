/**
 * Fork-only: the thread that launched another (`t3_thread_launch`) gets one message when that
 * thread is done for now (a run ended with nothing more on its way) or asks the user something.
 * See docs/user/launched-thread-reports.md. `notifyParent: false` at launch opts out.
 */
import {
  CommandId,
  MessageId,
  type MilestoneEvent,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ForkChildBatch from "./ForkChildBatch.ts";
import * as ForkThreadLinks from "./ForkThreadLinks.ts";

/** Long enough for a queued message to start its run, so a busy child is not reported idle. */
const SETTLE_DELAY = Duration.seconds(8);
const LAST_MESSAGE_LIMIT = 1_500;

export class ForkParentNotify extends Context.Service<
  ForkParentNotify,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** The parent of `childThreadId` hears nothing from it. */
    readonly optOut: (childThreadId: ThreadId) => Effect.Effect<void>;
    /** Reacts to one milestone; `start` runs it for each. */
    readonly handle: (event: MilestoneEvent) => Effect.Effect<void>;
  }
>()("t3/fork/ForkParentNotify") {}

type Shell = OrchestrationV2ThreadShell;

/** Whether the child is done for now after the run `runId`: nothing more is on its way. */
const isIdleAfter = (shell: Shell, runId: string): boolean =>
  shell.deletedAt === null &&
  shell.latestRunId === runId &&
  shell.activeRunId === null &&
  shell.pendingRuntimeRequest === null &&
  (shell.runningSubagentCount ?? 0) === 0 &&
  !backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []);

const shorten = (text: string): string =>
  text.length <= LAST_MESSAGE_LIMIT ? text : `${text.slice(0, LAST_MESSAGE_LIMIT).trimEnd()}…`;

/** The message the parent gets. The first line is what agents match: `[T3 child idle] …`. */
const parentMessageText = (input: {
  readonly child: Pick<Shell, "id" | "title">;
  readonly state: string;
  readonly lastMessage: string | null;
}): string => {
  const lines = [`[T3 child idle] ${input.child.title} (${input.child.id}) · ${input.state}`];
  if (input.lastMessage !== null && input.lastMessage.trim() !== "") {
    lines.push("", "Its last message:", "", shorten(input.lastMessage.trim()));
  }
  lines.push(
    "",
    "(Sent by T3 Code because you launched this thread. Read it with t3_thread_read if you need more.)",
  );
  return lines.join("\n");
};

const stateOf = (event: MilestoneEvent): string | null => {
  switch (event.type) {
    case "thread.run_settled":
      return event.outcome;
    case "thread.needs_input":
      return event.kind === "approval" ? "waiting on the user (approval)" : "waiting on the user";
    default:
      return null;
  }
};

/** The child's newest assistant message; the server-side shell leaves `latestVisibleMessage` empty. */
const lastAssistantText = Effect.fn("ForkParentNotify.lastAssistantText")(
  function* (
    threads: ThreadManagementService.ThreadManagementService["Service"],
    threadId: ThreadId,
  ) {
    const page = yield* threads.getTimelinePage(threadId, {
      beforePosition: Number.POSITIVE_INFINITY,
      limit: 20,
      view: "messages",
    });
    let newest: { readonly position: number; readonly messageId: MessageId } | null = null;
    for (const row of page.items) {
      if (row.sourceThreadId !== threadId || row.item.type !== "assistant_message") continue;
      if (newest === null || row.position > newest.position) {
        newest = { position: row.position, messageId: row.item.messageId };
      }
    }
    if (newest === null) return null;
    const records = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageIds: [newest.messageId],
    });
    return records.messages.find((message) => message.id === newest.messageId)?.text ?? null;
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("fork.parent-notify.last-message-failed", cause).pipe(Effect.as(null)),
  ),
);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_parent_notify_off (
      child_thread_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    )
  `.pipe(Effect.orDie);

  const optOut: ForkParentNotify["Service"]["optOut"] = (childThreadId) =>
    DateTime.now.pipe(
      Effect.flatMap(
        (now) => sql`
          INSERT INTO fork_parent_notify_off (child_thread_id, created_at)
          VALUES (${childThreadId}, ${DateTime.formatIso(now)})
          ON CONFLICT (child_thread_id) DO NOTHING
        `,
      ),
      Effect.asVoid,
      Effect.catchCause((cause) => Effect.logWarning("fork.parent-notify.opt-out-failed", cause)),
    );

  const optedOut = (childThreadId: ThreadId) =>
    sql<{ readonly one: number }>`
      SELECT 1 AS one FROM fork_parent_notify_off WHERE child_thread_id = ${childThreadId}
    `.pipe(Effect.map((rows) => rows.length > 0));

  const notify = Effect.fn("ForkParentNotify.notify")(function* (event: MilestoneEvent) {
    const state = stateOf(event);
    const childThreadId = event.threadId;
    if (state === null || childThreadId === null || event.isSubagentChild) return;
    const links = yield* Effect.serviceOption(ForkThreadLinks.ForkThreadLinks);
    const threads = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
    if (links._tag === "None" || threads._tag === "None") {
      return yield* Effect.logWarning("fork.parent-notify.services-missing");
    }
    const parent = (yield* links.value.parentsOf([childThreadId])).get(childThreadId);
    if (parent === undefined || parent.kind !== "launched") return;
    if (yield* optedOut(childThreadId)) return;

    if (event.type === "thread.run_settled") yield* Effect.sleep(SETTLE_DELAY);
    const child = yield* threads.value.getThreadShell(childThreadId);
    if (child === null || child.delegatedFrom !== undefined || child.workflowRun !== undefined) {
      return;
    }
    if (event.type === "thread.run_settled" && !isIdleAfter(child, event.runId)) return;
    const parentShell = yield* threads.value.getThreadShell(parent.threadId);
    if (parentShell === null || parentShell.deletedAt !== null || parentShell.archivedAt !== null) {
      return;
    }

    const lastMessage = yield* lastAssistantText(threads.value, childThreadId);

    // Ids come from the milestone, so a repeat replays instead of sending twice.
    const id = `fork-parent-notify:${event.id}`;
    const text = parentMessageText({ child, state, lastMessage });
    const [heading = "", ...rest] = text.split("\n");
    yield* ForkChildBatch.enqueueOr(
      {
        id,
        parentThreadId: parent.threadId,
        childThreadId,
        childTitle: child.title,
        heading,
        body: rest.join("\n"),
        urgent:
          event.type === "thread.needs_input" ||
          (event.type === "thread.run_settled" && event.outcome === "failed"),
      },
      threads.value.sendToThread({
        projectId: parentShell.projectId,
        commandId: CommandId.make(id),
        threadId: parent.threadId,
        messageId: MessageId.make(id),
        senderThreadId: childThreadId,
        text,
        attachments: [],
        mode: "auto",
        createdBy: "agent",
        creationSource: "server",
      }),
    );
  });

  const handle: ForkParentNotify["Service"]["handle"] = (event) =>
    notify(event).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("fork.parent-notify.failed", { milestone: event.id, cause }),
      ),
    );

  const start: ForkParentNotify["Service"]["start"] = Effect.fn("ForkParentNotify.start")(
    function* () {
      const hub = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);
      if (hub._tag === "None") {
        return yield* Effect.logWarning("fork.parent-notify.no-milestone-hub");
      }
      const scope = yield* Effect.scope;
      const milestones = yield* hub.value.subscribe({
        types: ["thread.run_settled", "thread.needs_input"],
      });
      yield* forkParked(
        Stream.runForEach(milestones, (event) =>
          handle(event).pipe(
            // The settle delay must not hold up the next milestone.
            Effect.forkIn(scope),
            Effect.asVoid,
          ),
        ),
      );
    },
  );

  return ForkParentNotify.of({ start, optOut, handle });
});

export const layer = Layer.effect(ForkParentNotify, make);

/** Starts the reactor; `layer` is provided with the runtime dependencies, so launches can opt out. */
export const layerReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* (yield* ForkParentNotify).start();
  }),
);

/** Best effort, like the launch link it rides along with. */
export const optOutIfAvailable = (childThreadId: ThreadId) =>
  Effect.serviceOption(ForkParentNotify).pipe(
    Effect.flatMap((service) =>
      service._tag === "Some" ? service.value.optOut(childThreadId) : Effect.void,
    ),
  );
