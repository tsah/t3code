/**
 * Fork-only: `t3 inbox` — post and follow Inbox cards from scripts, through the running server's
 * `t3_inbox_*` tools. Inside an agent's shell, `T3CODE_THREAD_ID` names the thread the card is
 * for, and answers go there unless `--answer-to` says otherwise.
 */
import { ForkInboxItem, forkInboxCategoryOf, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag } from "effect/cli";

import { historyBound, historyRow } from "../fork/inbox/inboxLogic.ts";
import { projectLocationFlags } from "./config.ts";
import {
  jsonFlag,
  printJson,
  reportThreadErrors,
  ThreadUsageError,
  withThreadTools,
} from "./thread.ts";

const ItemResult = Schema.Struct({ item: ForkInboxItem });
const PostResult = Schema.Struct({
  item: ForkInboxItem,
  suppressed: Schema.optional(Schema.Boolean),
});

/** `t3 inbox wait` ended without an answer; the exit code says how. */
export class InboxWaitEndedError extends Schema.TaggedError<InboxWaitEndedError>()(
  "InboxWaitEndedError",
  { id: Schema.String, status: Schema.String, exitCode: Schema.Int },
) {
  override readonly [Runtime.errorReported] = false;
  override get [Runtime.errorExitCode]() {
    return this.exitCode;
  }
  override get message(): string {
    return this.status === "timeout"
      ? `Inbox card ${this.id} is still open.`
      : `Inbox card ${this.id} ended ${this.status}.`;
  }
}

const isWaitEnded = Schema.is(InboxWaitEndedError);

const usage = (detail: string) => new ThreadUsageError({ detail });

const idArgument = Argument.String("id").pipe(Argument.withDescription("Inbox card id."));

const optionalString = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.optional);

const callerThread = (): ThreadId | undefined => {
  const raw = process.env.T3CODE_THREAD_ID?.trim();
  return raw ? ThreadId.make(raw) : undefined;
};

const readBody = (value: Option.Option<string>) =>
  Option.isNone(value)
    ? Effect.void
    : value.value === "-"
      ? Stdio.Stdio.pipe(
          Effect.flatMap((stdio) => stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)),
        )
      : Effect.succeed(value.value);

/** `id:label[:primary|danger][:comment]` */
const parseOption = (raw: string) => {
  const [id, label, ...rest] = raw.split(":");
  if (!id?.trim() || !label?.trim()) {
    return Effect.fail(usage(`--option '${raw}' is not id:label[:primary|danger][:comment].`));
  }
  const style = rest.find((part) => part === "primary" || part === "danger" || part === "default");
  return Effect.succeed({
    id: id.trim(),
    label: label.trim(),
    ...(style === undefined ? {} : { style }),
    ...(rest.includes("comment") ? { requiresComment: true } : {}),
  });
};

/** `label=url` */
const parseLink = (raw: string) => {
  const at = raw.indexOf("=");
  if (at <= 0 || at === raw.length - 1) {
    return Effect.fail(usage(`--link '${raw}' is not label=url.`));
  }
  return Effect.succeed({ label: raw.slice(0, at).trim(), url: raw.slice(at + 1).trim() });
};

const expiryFrom = (seconds: Option.Option<number>, nowMs: number) =>
  Option.isNone(seconds)
    ? undefined
    : DateTime.formatIso(DateTime.makeUnsafe(nowMs + seconds.value * 1000));

const loginFrom = (url: Option.Option<string>, code: Option.Option<string>) => {
  if (Option.isNone(url)) {
    return Option.isSome(code)
      ? Effect.fail(usage("--login-code needs --login-url."))
      : Effect.void;
  }
  return Effect.succeed({ url: url.value, code: Option.getOrNull(code) });
};

const riskLevel = (name: string, description: string) =>
  Flag.Literals(name, ["LOW", "MEDIUM", "HIGH"]).pipe(
    Flag.withDescription(description),
    Flag.optional,
  );

/** The fields a merge or design card is built from instead of a free title. */
const structuredFlags = {
  area: optionalString(
    "area",
    "Merge and design cards: the epic or area in plain words. The title becomes '<area>: <task>'. No PR or ticket numbers; use --link.",
  ),
  task: optionalString("task", "Merge and design cards: the change in plain words."),
  riskChange: riskLevel(
    "risk-change",
    "Risk of the code change. Merge cards need all three risk flags.",
  ),
  riskDesign: riskLevel("risk-design", "Risk that the design is wrong."),
  designAccepted: Flag.Literals("design-accepted", ["yes", "no"]).pipe(
    Flag.withDescription("Whether the user already agreed to the design."),
    Flag.optional,
  ),
};

const structuredArgs = (flags: {
  readonly area: Option.Option<string>;
  readonly task: Option.Option<string>;
  readonly riskChange: Option.Option<"LOW" | "MEDIUM" | "HIGH">;
  readonly riskDesign: Option.Option<"LOW" | "MEDIUM" | "HIGH">;
  readonly designAccepted: Option.Option<"yes" | "no">;
}) => {
  const given = [flags.riskChange, flags.riskDesign, flags.designAccepted].filter(Option.isSome);
  if (given.length !== 0 && given.length !== 3) {
    return Effect.fail(usage("--risk-change, --risk-design and --design-accepted go together."));
  }
  return Effect.succeed({
    ...Option.match(flags.area, { onNone: () => ({}), onSome: (area) => ({ area }) }),
    ...Option.match(flags.task, { onNone: () => ({}), onSome: (task) => ({ task }) }),
    ...(Option.isSome(flags.riskChange) &&
    Option.isSome(flags.riskDesign) &&
    Option.isSome(flags.designAccepted)
      ? {
          risk: {
            change: flags.riskChange.value,
            design: flags.riskDesign.value,
            designAccepted: flags.designAccepted.value === "yes",
          },
        }
      : {}),
  });
};

const printItem = (item: ForkInboxItem, json: boolean) =>
  json
    ? printJson(item)
    : Console.log(
        item.status === "open"
          ? item.id
          : [
              `${item.id} ${item.status}`,
              item.resolution?.optionLabel
                ? `option: ${item.resolution.optionId} (${item.resolution.optionLabel})`
                : null,
              item.resolution?.comment ? `comment: ${item.resolution.comment}` : null,
            ]
              .filter((line) => line !== null)
              .join("\n"),
      );

const postCommand = Command.make("post", {
  ...projectLocationFlags,
  kind: Flag.Literals("kind", ["decision", "question", "login", "info"]).pipe(
    Flag.withDescription("What the user does: pick an option, answer, sign in, or just read."),
  ),
  category: Flag.Literals("category", [
    "report",
    "login",
    "merge",
    "alert",
    "design",
    "decision",
    "info",
  ]).pipe(
    Flag.withDescription(
      "Sets how it notifies and, with --blocking, its place. report is a status report to read first: it sorts above everything, and a repost under its --dedupe-key replaces it and pushes again. report, login, merge and alert push at once; design and decision push in a batch at most every 30 minutes; info never pushes. Default: from the kind (login, info, else decision).",
    ),
    Flag.optional,
  ),
  title: optionalString("title", "One line. Every category but merge and design."),
  ...structuredFlags,
  body: optionalString(
    "body",
    "Markdown body, or - for stdin. Prefer fenced mermaid diagrams or short language-tagged code examples where useful.",
  ),
  option: Flag.String("option").pipe(
    Flag.withDescription(
      "An answer button: id:label[:primary|danger][:comment] (comment = the user must say why). Repeat, up to 9.",
    ),
    Flag.atLeast(0),
  ),
  recommend: optionalString("recommend", "The option id you recommend."),
  link: Flag.String("link").pipe(
    Flag.withDescription("label=url, shown on the card. Repeat for more."),
    Flag.atLeast(0),
  ),
  loginUrl: optionalString("login-url", "For a login card: the page where the user approves."),
  loginCode: optionalString("login-code", "For a login card: the code the page asks for."),
  todo: Flag.Boolean("todo").pipe(
    Flag.withDescription(
      "An action item: work only the user can do. Needs --kind decision and no --option; the user answers Done or Can't do it.",
    ),
    Flag.withDefault(false),
  ),
  where: optionalString("where", "With --todo: the page, place or command to do it at."),
  watching: optionalString("watching", "With --todo: what you check to see it done."),
  answerTo: optionalString(
    "answer-to",
    "Thread that gets the answer as the user's message; 'none' to only record it. Default: $T3CODE_THREAD_ID.",
  ),
  dedupeKey: optionalString("dedupe-key", "An open card with this key is updated instead."),
  supersedes: optionalString("supersedes", "A card id this one replaces."),
  holdsUp: Flag.String("holds-up").pipe(
    Flag.withDescription("What waits on this card. Repeat for more."),
    Flag.atLeast(0),
  ),
  blocking: Flag.Literals("blocking", ["stopped", "holds-up", "nothing"]).pipe(
    Flag.withDescription(
      "What waits for the answer: stopped (the poster cannot go on), holds-up (the work in --holds-up) or nothing. Merge, design and decision cards need this or --holds-up. It sets the card's place in the Inbox.",
    ),
    Flag.optional,
  ),
  aboutThread: Flag.String("about-thread").pipe(
    Flag.withDescription(
      "A thread this card is about (e.g. the worker you post for). Settling, archiving or deleting it closes the card. Repeat for more.",
    ),
    Flag.atLeast(0),
  ),
  subject: Flag.String("subject").pipe(
    Flag.withDescription(
      "What the card is about, besides --about-thread, PR and Linear links: pr:owner/repo#12, ticket:ABC-12, or your own. An open card of the same category with a shared subject is updated instead. Repeat for more.",
    ),
    Flag.atLeast(0),
  ),
  subjectVersion: optionalString(
    "subject-version",
    "The subject's version, such as a PR head commit. A card the user closed on an older version does not block this one.",
  ),
  expiresIn: Flag.Int("expires-in").pipe(
    Flag.withDescription("Seconds until the card expires by itself."),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Post a card to the user's Inbox. Prints its id (or the card, with --json). If the user closed a card of the same category and subject in the last 7 days, nothing is posted: prints that card's id, says so on stderr, and exits 0 (--json adds \"suppressed\": true). After a comment with no option picked, the card can be posted again: at once if the reply was asked for on a card, else once the thread has been quiet for an hour.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const options = yield* Effect.forEach(flags.option, parseOption);
      const links = yield* Effect.forEach(flags.link, parseLink);
      const login = yield* loginFrom(flags.loginUrl, flags.loginCode);
      if (!flags.todo && (Option.isSome(flags.where) || Option.isSome(flags.watching))) {
        return yield* usage("--where and --watching go with --todo.");
      }
      const body = yield* readBody(flags.body);
      const structured = yield* structuredArgs(flags);
      const nowMs = yield* Clock.currentTimeMillis;
      const thread = callerThread();
      const answerTo = Option.match(flags.answerTo, {
        onNone: () => undefined,
        onSome: (value) => (value === "none" ? null : ThreadId.make(value)),
      });
      const args = {
        kind: flags.kind,
        ...Option.match(flags.category, {
          onNone: () => ({}),
          onSome: (category) => ({ category }),
        }),
        ...Option.match(flags.title, { onNone: () => ({}), onSome: (title) => ({ title }) }),
        ...structured,
        ...(body === undefined ? {} : { body }),
        ...(options.length === 0 ? {} : { options }),
        ...Option.match(flags.recommend, {
          onNone: () => ({}),
          onSome: (id) => ({ recommendation: id }),
        }),
        ...(links.length === 0 ? {} : { links }),
        ...(login === undefined ? {} : { login }),
        ...(flags.todo
          ? {
              todo: {
                ...Option.match(flags.where, {
                  onNone: () => ({}),
                  onSome: (where) => ({ where }),
                }),
                ...Option.match(flags.watching, {
                  onNone: () => ({}),
                  onSome: (watching) => ({ watching }),
                }),
              },
            }
          : {}),
        // With no thread to answer, the answer is only recorded for `t3 inbox wait`.
        answerTo: answerTo === undefined ? (thread ?? null) : answerTo,
        ...Option.match(flags.dedupeKey, { onNone: () => ({}), onSome: (k) => ({ dedupeKey: k }) }),
        ...Option.match(flags.supersedes, {
          onNone: () => ({}),
          onSome: (id) => ({ supersedes: id }),
        }),
        ...(flags.holdsUp.length === 0 ? {} : { holdsUp: flags.holdsUp }),
        ...Option.match(flags.blocking, {
          onNone: () => ({}),
          onSome: (blocking) => ({ blocking }),
        }),
        ...(flags.aboutThread.length === 0 ? {} : { aboutThreads: flags.aboutThread }),
        ...(flags.subject.length === 0 ? {} : { subjects: flags.subject }),
        ...Option.match(flags.subjectVersion, {
          onNone: () => ({}),
          onSome: (subjectVersion) => ({ subjectVersion }),
        }),
        ...(Option.isNone(flags.expiresIn)
          ? {}
          : { expiresAt: expiryFrom(flags.expiresIn, nowMs) }),
        ...(thread === undefined ? {} : { postedFrom: thread }),
      };
      yield* withThreadTools({ ...flags, clientLabel: "t3 inbox cli" }, (tools) =>
        tools
          .call("t3_inbox_post", args, PostResult)
          .pipe(
            Effect.flatMap(({ item, suppressed }) =>
              suppressed === true
                ? Console.error(
                    `suppressed: ${item.id} closed ${item.resolution?.resolvedAt ?? "recently"} by the user (same subject)`,
                  ).pipe(
                    Effect.andThen(
                      flags.json ? printJson({ ...item, suppressed: true }) : Console.log(item.id),
                    ),
                  )
                : printItem(item, flags.json),
            ),
          ),
      );
    }).pipe(reportThreadErrors),
  ),
);

const getCommand = Command.make("get", {
  ...projectLocationFlags,
  id: idArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Print a card's status and the user's answer."),
  Command.withHandler((flags) =>
    withThreadTools({ ...flags, clientLabel: "t3 inbox cli" }, (tools) =>
      tools
        .call("t3_inbox_get", { id: flags.id }, ItemResult)
        .pipe(
          Effect.flatMap(({ item }) =>
            flags.json
              ? printJson(item)
              : Console.log(`${item.id} ${item.status}`).pipe(
                  Effect.andThen(item.status === "open" ? Effect.void : printItem(item, false)),
                ),
          ),
        ),
    ).pipe(reportThreadErrors),
  ),
);

const ListResult = Schema.Struct({ items: Schema.Array(ForkInboxItem) });

/** The card posted from, answers to, or is about `threadId`. */
const involves = (item: ForkInboxItem, threadId: string) =>
  item.sourceThreadId === threadId ||
  item.answerToThreadId === threadId ||
  item.aboutThreadIds.includes(ThreadId.make(threadId));

const listCommand = Command.make("list", {
  ...projectLocationFlags,
  open: Flag.Boolean("open").pipe(
    Flag.withDescription("Only open cards (snoozed ones included)."),
    Flag.withDefault(false),
  ),
  thread: optionalString(
    "thread",
    "Only cards posted from, answering to, or about this thread id.",
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "List every card on this machine: open ones and those closed in the last day.",
  ),
  Command.withHandler((flags) =>
    withThreadTools({ ...flags, clientLabel: "t3 inbox cli" }, (tools) =>
      tools.call("t3_inbox_list", { openOnly: flags.open }, ListResult).pipe(
        Effect.map(({ items }) =>
          Option.match(flags.thread, {
            onNone: () => items,
            onSome: (threadId) => items.filter((item) => involves(item, threadId)),
          }),
        ),
        Effect.flatMap((items) =>
          flags.json
            ? printJson(items)
            : Effect.forEach(
                items,
                (item) => Console.log(`${item.id}\t${item.status}\t${item.title}`),
                { discard: true },
              ),
        ),
      ),
    ).pipe(reportThreadErrors),
  ),
);

const historyDate = (flag: string, value: Option.Option<string>, end: boolean) => {
  if (Option.isNone(value)) return Effect.succeed({});
  const iso = historyBound(value.value, end);
  return iso === null
    ? Effect.fail(usage(`--${flag} '${value.value}' is not a date (2026-12-01) or ISO date-time.`))
    : Effect.succeed({ [flag]: iso });
};

const historyCommand = Command.make("history", {
  ...projectLocationFlags,
  since: optionalString("since", "Cards created from this date or ISO date-time on."),
  until: optionalString(
    "until",
    "Cards created before this ISO date-time, or up to the end of this date.",
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Every card on this machine, any status, oldest first: createdAt, status, closedBy, category, title. --json adds answeredAfterSeconds, matchedRecommendation and closedBy to each card.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const window = {
        ...(yield* historyDate("since", flags.since, false)),
        ...(yield* historyDate("until", flags.until, true)),
      };
      // Without a bound the tool lists only the last day; from the start covers everything.
      const args = Object.keys(window).length === 0 ? { since: "1970-01-01" } : window;
      yield* withThreadTools({ ...flags, clientLabel: "t3 inbox cli" }, (tools) =>
        tools.call("t3_inbox_list", args, ListResult).pipe(
          Effect.map(({ items }) => items.map(historyRow)),
          Effect.flatMap((rows) =>
            flags.json
              ? printJson(rows)
              : Effect.forEach(
                  rows,
                  (row) =>
                    Console.log(
                      [
                        row.createdAt,
                        row.status,
                        row.closedBy ?? "-",
                        forkInboxCategoryOf(row),
                        row.title,
                      ].join("\t"),
                    ),
                  { discard: true },
                ),
          ),
        ),
      );
    }).pipe(reportThreadErrors),
  ),
);

const decisionsCommand = Command.make("decisions", {
  ...projectLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "The last 50 answers the user kept on record, newest first: answeredAt, title, answer, comment.",
  ),
  Command.withHandler((flags) =>
    withThreadTools({ ...flags, clientLabel: "t3 inbox cli" }, (tools) =>
      tools
        .call("t3_inbox_list", { decisions: true }, ListResult)
        .pipe(
          Effect.flatMap(({ items }) =>
            flags.json
              ? printJson(items)
              : Effect.forEach(
                  items,
                  ({ title, resolution }) =>
                    Console.log(
                      [
                        resolution?.resolvedAt ?? "-",
                        title,
                        resolution?.optionLabel ?? "-",
                        resolution?.comment?.replaceAll(/\s+/g, " ") ?? "",
                      ].join("\t"),
                    ),
                  { discard: true },
                ),
          ),
        ),
    ).pipe(reportThreadErrors),
  ),
);

/** Exit codes of `t3 inbox wait`, by how the card ended. */
const WAIT_EXIT_CODES: Record<string, number> = {
  answered: 0,
  resolved: 0,
  skipped: 3,
  dismissed: 3,
  expired: 4,
  superseded: 4,
  timeout: 5,
};

const waitCommand = Command.make("wait", {
  ...projectLocationFlags,
  id: idArgument,
  timeout: Flag.Int("timeout").pipe(
    Flag.withDescription(
      "Give up after this many seconds (exit 5). Default: wait until it closes.",
    ),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Wait until the card closes. Exit 0: answered or resolved (prints the answer). 3: skipped or dismissed. 4: expired or superseded. 5: --timeout passed.",
  ),
  Command.withHandler((flags) =>
    withThreadTools({ ...flags, clientLabel: "t3 inbox cli" }, (tools) =>
      Effect.gen(function* () {
        const startMs = yield* Clock.currentTimeMillis;
        const deadline = Option.map(flags.timeout, (seconds) => startMs + seconds * 1000);
        while (true) {
          const { item } = yield* tools.call("t3_inbox_get", { id: flags.id }, ItemResult);
          if (item.status !== "open") {
            const code = WAIT_EXIT_CODES[item.status] ?? 4;
            if (code === 0) return yield* printItem(item, flags.json);
            if (flags.json) yield* printJson(item);
            return yield* new InboxWaitEndedError({
              id: item.id,
              status: item.status,
              exitCode: code,
            });
          }
          if (Option.isSome(deadline) && (yield* Clock.currentTimeMillis) >= deadline.value) {
            return yield* new InboxWaitEndedError({ id: item.id, status: "timeout", exitCode: 5 });
          }
          yield* Effect.sleep(Duration.seconds(3));
        }
      }),
    ).pipe(
      Effect.tapError((error) => (isWaitEnded(error) ? Console.error(error.message) : Effect.void)),
      reportThreadErrors,
    ),
  ),
);

const closeCommand = (name: "resolve" | "expire") =>
  Command.make(name, {
    ...projectLocationFlags,
    id: idArgument,
    note: optionalString("note", "Why, shown on the card."),
    json: jsonFlag,
  }).pipe(
    Command.withDescription(
      name === "resolve"
        ? "Close an open card that no longer needs the user (the login went through)."
        : "Close an open card whose time ran out (the login code lapsed).",
    ),
    Command.withHandler((flags) =>
      withThreadTools({ ...flags, clientLabel: "t3 inbox cli" }, (tools) =>
        tools
          .call(
            "t3_inbox_resolve",
            {
              id: flags.id,
              outcome: name === "resolve" ? "resolved" : "expired",
              ...Option.match(flags.note, { onNone: () => ({}), onSome: (note) => ({ note }) }),
            },
            ItemResult,
          )
          .pipe(Effect.flatMap(({ item }) => printItem(item, flags.json))),
      ).pipe(reportThreadErrors),
    ),
  );

const updateCommand = Command.make("update", {
  ...projectLocationFlags,
  id: idArgument,
  title: optionalString("title", "New title (not for merge and design cards)."),
  ...structuredFlags,
  body: optionalString(
    "body",
    "New Markdown body, or - for stdin. Prefer fenced mermaid diagrams or short language-tagged code examples where useful.",
  ),
  category: Flag.Literals("category", [
    "report",
    "login",
    "merge",
    "alert",
    "design",
    "decision",
    "info",
  ]).pipe(Flag.withDescription("New category."), Flag.optional),
  loginUrl: optionalString("login-url", "New approval page."),
  loginCode: optionalString("login-code", "New code."),
  clearLogin: Flag.Boolean("clear-login").pipe(
    Flag.withDescription("Remove the approval page and code."),
    Flag.withDefault(false),
  ),
  option: Flag.String("option").pipe(
    Flag.withDescription(
      "Replace the buttons: id:label[:primary|danger][:comment]. Repeat for more.",
    ),
    Flag.atLeast(0),
  ),
  noOptions: Flag.Boolean("no-options").pipe(
    Flag.withDescription("Remove all buttons."),
    Flag.withDefault(false),
  ),
  expiresIn: Flag.Int("expires-in").pipe(
    Flag.withDescription("Seconds from now until it expires."),
    Flag.optional,
  ),
  removeSubject: Flag.String("remove-subject").pipe(
    Flag.withDescription("Take a subject off the card, such as pr:owner/repo#12. Repeat for more."),
    Flag.atLeast(0),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Change an open card, such as a login card's new code."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const body = yield* readBody(flags.body);
      const structured = yield* structuredArgs(flags);
      const nowMs = yield* Clock.currentTimeMillis;
      if (flags.clearLogin && (Option.isSome(flags.loginUrl) || Option.isSome(flags.loginCode))) {
        return yield* usage("--clear-login cannot go with --login-url or --login-code.");
      }
      if (flags.noOptions && flags.option.length > 0) {
        return yield* usage("--no-options cannot go with --option.");
      }
      const options = flags.noOptions
        ? []
        : flags.option.length > 0
          ? yield* Effect.forEach(flags.option, parseOption)
          : undefined;
      yield* withThreadTools({ ...flags, clientLabel: "t3 inbox cli" }, (tools) =>
        Effect.gen(function* () {
          // A new code alone keeps the card's approval page.
          const url =
            Option.isNone(flags.loginUrl) && Option.isSome(flags.loginCode)
              ? Option.fromNullishOr(
                  (yield* tools.call("t3_inbox_get", { id: flags.id }, ItemResult)).item.login?.url,
                )
              : flags.loginUrl;
          const login = yield* loginFrom(url, flags.loginCode);
          const args = {
            id: flags.id,
            ...Option.match(flags.title, { onNone: () => ({}), onSome: (title) => ({ title }) }),
            ...structured,
            ...Option.match(flags.category, {
              onNone: () => ({}),
              onSome: (category) => ({ category }),
            }),
            ...(body === undefined ? {} : { body }),
            ...(login === undefined ? {} : { login }),
            ...(flags.clearLogin ? { login: null } : {}),
            ...(options === undefined ? {} : { options }),
            ...(flags.removeSubject.length === 0 ? {} : { removeSubjects: flags.removeSubject }),
            ...(Option.isNone(flags.expiresIn)
              ? {}
              : { expiresAt: expiryFrom(flags.expiresIn, nowMs) }),
          };
          const { item } = yield* tools.call("t3_inbox_update", args, ItemResult);
          yield* printItem(item, flags.json);
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

export const inboxCommand = Command.make("inbox").pipe(
  Command.withDescription("Post and follow cards in the user's T3 Inbox (fork-only)."),
  Command.withSubcommands([
    postCommand,
    getCommand,
    listCommand,
    historyCommand,
    decisionsCommand,
    waitCommand,
    updateCommand,
    closeCommand("resolve"),
    closeCommand("expire"),
  ]),
);
