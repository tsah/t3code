import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type ForkInboxEntry,
  type ForkInboxItem,
  ThreadId,
} from "@t3tools/contracts";

import { inboxImageTarget } from "./inboxMedia.ts";
import { pushMessage } from "./ForkInboxNotifier.ts";
import {
  answerMessageText,
  applyUpdate,
  cardFromPost,
  cardSubjects,
  sortEntries,
  topicThread,
  discussionWentIdle,
  historyBound,
  historyRow,
  inQuietHours,
  InboxInputError,
  isExpired,
  repostOnto,
  repostRule,
} from "./inboxLogic.ts";

const at = "2026-12-08T10:00:00.000Z";
const worker = ThreadId.make("thread:worker");

const card = (overrides: Partial<ForkInboxItem> = {}): ForkInboxItem => ({
  ...cardFromPost({
    id: "ibx_1",
    post: {
      kind: "decision",
      blocking: "nothing",
      title: "Merge PR 42?",
      options: [
        { id: "merge", label: "Merge", style: "primary" },
        { id: "reject", label: "Reject", style: "danger", requiresComment: true },
      ],
      recommendation: "merge",
    },
    sourceThreadId: worker,
    answerToThreadId: worker,
    now: at,
  }),
  ...overrides,
});

describe("cardFromPost", () => {
  it("fills defaults and keeps the options in order", () => {
    const item = card();
    expect(item.status).toBe("open");
    expect(item.options.map((option) => [option.id, option.style, option.requiresComment])).toEqual(
      [
        ["merge", "primary", false],
        ["reject", "danger", true],
      ],
    );
    expect(item.body).toBe("");
    expect(item.links).toEqual([]);
    expect(item.resolution).toBeNull();
  });

  it("gives an action item its two answers and refuses others", () => {
    const todo = { where: "  Cloud console  " };
    const at = {
      id: "ibx_1",
      sourceThreadId: null,
      answerToThreadId: null,
      now: "2026-12-15T00:00:00.000Z",
    };
    const made = cardFromPost({
      ...at,
      post: { kind: "decision", blocking: "stopped", title: "Turn it on", todo },
    });
    expect(made.options.map((option) => option.id)).toEqual(["done", "cannot"]);
    expect(made.todo).toEqual({ where: "Cloud console", watching: null });
    expect(() => cardFromPost({ ...at, post: { kind: "info", title: "x", todo } })).toThrow(
      "kind decision",
    );
  });

  it("refuses a recommendation that is no option, repeated ids, and a login without its url", () => {
    const post = (extra: object) => () =>
      cardFromPost({
        id: "x",
        post: { kind: "decision", blocking: "nothing", title: "T", ...extra },
        sourceThreadId: null,
        answerToThreadId: null,
        now: at,
      });
    expect(post({ recommendation: "nope" })).toThrow(InboxInputError);
    expect(
      post({
        options: [
          { id: "a", label: "A" },
          { id: "a", label: "B" },
        ],
      }),
    ).toThrow(/repeated/);
    expect(post({ kind: "login" })).toThrow(/login/);
    expect(post({ expiresAt: "soon" })).toThrow(/ISO/);
  });
});

describe("applyUpdate", () => {
  it("drops a recommendation whose option was removed", () => {
    const next = applyUpdate(
      card(),
      { id: "ibx_1", options: [{ id: "reject", label: "Reject" }] },
      at,
    );
    expect(next.recommendation).toBeNull();
    expect(next.title).toBe("Merge PR 42?");
  });

  it("removes subjects, which later updates do not bring back from the card's links", () => {
    const links = [{ label: "PR", url: "https://github.com/o/r/pull/1" }];
    const linked = applyUpdate(card(), { id: "ibx_1", links, subjects: ["ticket:abc-1"] }, at);
    expect(linked.subjects).toEqual(["pr:o/r#1", "ticket:ABC-1"]);
    const removed = applyUpdate(
      linked,
      { id: "ibx_1", removeSubjects: ["https://github.com/O/R/pull/1"] },
      at,
    );
    expect(removed.subjects).toEqual(["ticket:ABC-1"]);
    expect(applyUpdate(removed, { id: "ibx_1", body: "Rebased." }, at).subjects).toEqual([
      "ticket:ABC-1",
    ]);
  });
});

describe("isExpired", () => {
  it("is true only for an open card past its time", () => {
    const expiring = card({ expiresAt: "2026-12-08T10:05:00.000Z" });
    expect(isExpired(expiring, Date.parse("2026-12-08T10:04:59.000Z"))).toBe(false);
    expect(isExpired(expiring, Date.parse("2026-12-08T10:05:00.000Z"))).toBe(true);
    expect(isExpired({ ...expiring, status: "answered" }, Date.parse("2027-01-01T00:00:00Z"))).toBe(
      false,
    );
  });
});

describe("what waits on a card", () => {
  const post = (extra: object) =>
    cardFromPost({
      id: "x",
      post: { kind: "decision", title: "T", ...extra },
      sourceThreadId: null,
      answerToThreadId: null,
      now: at,
    });

  it("must be stated on a decision, and must agree with holdsUp", () => {
    expect(() => post({})).toThrow(/must say what waits/);
    expect(() => post({ blocking: "holds-up" })).toThrow(/needs holdsUp/);
    expect(() => post({ blocking: "nothing", holdsUp: ["release"] })).toThrow(/contradicts/);
    expect(post({ holdsUp: ["release"] }).blocking).toBe("holds-up");
    expect(post({ blocking: "stopped" }).blocking).toBe("stopped");
    expect(post({ kind: "info" }).blocking).toBeNull();
  });

  it("follows an update of what is held up", () => {
    const held = post({ holdsUp: ["release"] });
    expect(applyUpdate(held, { id: "x", holdsUp: [] }, at).blocking).toBe("nothing");
    expect(applyUpdate(held, { id: "x", blocking: "nothing" }, at).holdsUp).toEqual([]);
    const stopped = post({ blocking: "stopped" });
    expect(applyUpdate(stopped, { id: "x", holdsUp: ["release"] }, at).blocking).toBe("stopped");
  });
});

describe("topicThread", () => {
  it("is the topmost launcher below the manager", () => {
    const [boss, lead, hand] = ["boss", "lead", "hand"].map((id) => ThreadId.make(id)) as [
      ThreadId,
      ThreadId,
      ThreadId,
    ];
    const parents = new Map([
      [hand, lead],
      [lead, boss],
    ]);
    const from = (sourceThreadId: ThreadId) => card({ sourceThreadId });
    expect(topicThread(from(hand), parents, boss)).toBe(lead);
    expect(topicThread(from(lead), parents, boss)).toBe(lead);
    expect(topicThread(from(boss), parents, boss)).toBeNull();
    expect(topicThread(from(hand), parents, null)).toBe(boss);
    expect(
      topicThread(
        from(hand),
        new Map([
          [hand, lead],
          [lead, hand],
        ]),
        null,
      ),
    ).not.toBeNull();
  });
});

describe("sortEntries", () => {
  const entry = (
    id: string,
    overrides: Partial<ForkInboxItem>,
    topic: string | null = null,
  ): ForkInboxEntry => ({
    environmentId: EnvironmentId.make("env"),
    environmentLabel: "albatross",
    item: card({ id, ...overrides }),
    topic: topic === null ? null : { key: topic, label: topic },
    held: null,
  });
  const hour = (h: number) => `2026-12-08T${String(h).padStart(2, "0")}:00:00.000Z`;
  const order = (entries: ReadonlyArray<ForkInboxEntry>) =>
    sortEntries(entries, Date.parse(hour(20))).map((e) => e.item.id);

  it("goes by what waits before category, then age, then closed newest first", () => {
    expect(
      order([
        entry("merge", { category: "merge", createdAt: hour(12) }),
        entry("info", { kind: "info", blocking: null, createdAt: hour(1) }),
        entry("closed-old", { status: "answered", updatedAt: hour(9) }),
        entry("older-post-holding-up", { blocking: null, holdsUp: ["release"] }),
        entry("decision", { createdAt: hour(9) }),
        entry("same-age-design", { category: "design", createdAt: hour(9) }),
        entry("stopped", { blocking: "stopped", createdAt: hour(13) }),
        entry("closed-new", { status: "skipped", updatedAt: hour(12) }),
        entry("alert", { kind: "info", category: "alert" }),
        entry("login", { kind: "login" }),
        entry("report", { kind: "info", category: "report" }),
      ]),
    ).toEqual([
      "report",
      "login",
      "alert",
      "stopped",
      "older-post-holding-up",
      "decision",
      "same-age-design",
      "merge",
      "info",
      "closed-new",
      "closed-old",
    ]);
  });

  it("keeps a topic together within a group, the longest waiting topic first", () => {
    expect(
      order([
        entry("chat-new", { createdAt: hour(8) }, "chat"),
        entry("lineage-new", { createdAt: hour(9) }, "lineage"),
        entry("lineage-old", { createdAt: hour(5) }, "lineage"),
        entry("alone", { createdAt: hour(7) }),
        entry("chat-snoozed", { createdAt: hour(1), snoozedUntil: hour(23) }, "chat"),
        entry("chat-stopped", { createdAt: hour(10), blocking: "stopped" }, "chat"),
      ]),
    ).toEqual(["chat-stopped", "lineage-old", "lineage-new", "alone", "chat-snoozed", "chat-new"]);
  });
});

describe("answerMessageText", () => {
  it("starts with the line the automerge skill matches, then the comment and the card id", () => {
    const item = card();
    const reject = item.options[1] ?? null;
    expect(
      answerMessageText({ item, action: "answer", option: reject, comment: "  Tests are red.  " }),
    ).toBe(
      "[T3 Inbox] Merge PR 42?: Reject\n\nTests are red.\n\n(Inbox card ibx_1 · option: reject)",
    );
    expect(answerMessageText({ item, action: "skip", option: null, comment: null })).toBe(
      "[T3 Inbox] Merge PR 42?: skipped\n\n(Inbox card ibx_1)",
    );
  });
});

describe("answerMessageText for a thread that did not post the card", () => {
  it("adds the card's area, task, risk, text, options and links before the card id", () => {
    const item = {
      ...cardFromPost({
        id: "ibx_2",
        post: {
          kind: "decision",
          category: "merge",
          blocking: "nothing",
          area: "Run Simulation",
          task: "Record checks for line-sequential files",
          risk: { change: "LOW", design: "MEDIUM", designAccepted: false },
          body: "Adds checks.\n\nTests pass.",
          options: [
            { id: "merge", label: "Merge" },
            { id: "reject", label: "Reject" },
          ],
          recommendation: "merge",
          links: [{ label: "PR", url: "https://example.test/pr/7" }],
        },
        sourceThreadId: ThreadId.make("thread:manager"),
        answerToThreadId: worker,
        now: at,
      }),
    };
    expect(
      answerMessageText({ item, action: "answer", option: null, comment: "What is it?" }),
    ).toBe(
      [
        "[T3 Inbox] Run Simulation: Record checks for line-sequential files: comment",
        "",
        "What is it?",
        "",
        "The card, posted by thread thread:manager for you:",
        "Area: Run Simulation",
        "Task: Record checks for line-sequential files",
        "Risk: change LOW, design MEDIUM, design not accepted yet",
        "> Adds checks.",
        ">",
        "> Tests pass.",
        "Options: Merge (recommended), Reject",
        "Link: PR https://example.test/pr/7",
        "",
        "(Inbox card ibx_2)",
      ].join("\n"),
    );
  });
});

describe("repostOnto", () => {
  it("does not let a card supersede itself", () => {
    const existing = card({ supersedes: "ibx_0" });
    const fresh = card({ id: "ibx_new", supersedes: existing.id, title: "Again" });
    const merged = repostOnto(existing, fresh, at);
    expect([merged.id, merged.title, merged.supersedes]).toEqual(["ibx_1", "Again", "ibx_0"]);
    expect(repostOnto(existing, { ...fresh, supersedes: "ibx_9" }, at).supersedes).toBe("ibx_9");
  });

  it("replaces a report with a new card, so it is announced again", () => {
    const report = { kind: "info" as const, category: "report" as const, options: [] };
    const existing = card({ ...report, dedupeKey: "morning-sm" });
    const fresh = card({ ...report, id: "ibx_new", dedupeKey: "morning-sm", title: "Today" });
    const merged = repostOnto(existing, fresh, at);
    expect([merged.id, merged.title, merged.supersedes]).toEqual(["ibx_new", "Today", "ibx_1"]);
  });
});

describe("inQuietHours", () => {
  const quiet = { enabled: true, start: "22:00", end: "07:30" };
  it("spans midnight, and is off when disabled or malformed", () => {
    expect(inQuietHours(quiet, 23 * 60)).toBe(true);
    expect(inQuietHours(quiet, 3 * 60)).toBe(true);
    expect(inQuietHours(quiet, 7 * 60 + 30)).toBe(false);
    expect(inQuietHours(quiet, 12 * 60)).toBe(false);
    expect(inQuietHours({ ...quiet, enabled: false }, 23 * 60)).toBe(false);
    expect(inQuietHours({ ...quiet, start: "25:00" }, 23 * 60)).toBe(false);
    expect(inQuietHours({ enabled: true, start: "09:00", end: "17:00" }, 12 * 60)).toBe(true);
  });
});

describe("pushMessage", () => {
  it("names a lone card, and bundles several into a count", () => {
    const login = { kind: "login" as const, category: null, title: "AWS prod read" };
    const merge = { kind: "decision" as const, category: "merge" as const, title: "Merge PR 42?" };
    expect(pushMessage([login], [login])).toMatchObject({
      title: "Login request",
      body: "AWS prod read",
    });
    expect(pushMessage([merge], [merge]).title).toBe("Merge waiting");
    const report = { kind: "info" as const, category: "report" as const, title: "Morning" };
    expect(pushMessage([report], [report]).title).toBe("Report");
    expect(pushMessage([login, merge], [merge])).toMatchObject({
      title: "2 cards waiting",
      body: "Merge PR 42?",
    });
    const many = Array.from({ length: 5 }, (_, index) => ({
      kind: "decision" as const,
      category: null,
      title: `c${index}`,
    }));
    expect(pushMessage(many, many).body).toBe("c0 · c1 · c2 and 2 more");
  });
});

describe("merge and design cards", () => {
  const risk = { change: "LOW", design: "MEDIUM", designAccepted: true } as const;
  const post = (extra: object) =>
    cardFromPost({
      id: "ibx_m",
      post: { kind: "decision", category: "merge", blocking: "nothing", ...extra },
      sourceThreadId: worker,
      answerToThreadId: worker,
      now: at,
    });

  it("builds the title from area and task and keeps the risk", () => {
    const item = post({ area: "Admin LLM error logs", task: "Show the failing prompt", risk });
    expect(item.title).toBe("Admin LLM error logs: Show the failing prompt");
    expect([item.area, item.task, item.risk]).toEqual([
      "Admin LLM error logs",
      "Show the failing prompt",
      risk,
    ]);
  });

  it("refuses a free title, a missing area or task, a merge without risk, and bare numbers", () => {
    const refused = (extra: object) => expect(() => post(extra)).toThrow(InboxInputError);
    refused({ title: "Merge it?", area: "Logs", task: "Fix", risk });
    refused({ area: "Logs", risk });
    refused({ area: "Logs", task: "Fix" });
    refused({ area: "Logs", task: "Fix #5917", risk });
    refused({ area: "Logs", task: "Land PR 5917", risk });
    refused({ area: "TWE-1234 cleanup", task: "Fix", risk });
    // Standards are not tickets, and a design card needs no risk.
    expect(post({ area: "Hashing", task: "Move to SHA-256", risk }).title).toBe(
      "Hashing: Move to SHA-256",
    );
    expect(
      cardFromPost({
        id: "ibx_d",
        post: {
          kind: "decision",
          category: "design",
          blocking: "nothing",
          area: "Inbox",
          task: "Card layout",
        },
        sourceThreadId: worker,
        answerToThreadId: worker,
        now: at,
      }).risk,
    ).toBeNull();
  });

  it("keeps other cards on a free title and refuses the structured fields there", () => {
    expect(card().area).toBeNull();
    expect(() => post({ category: "alert", title: "kiwi is down", area: "x" })).toThrow(
      InboxInputError,
    );
    expect(() =>
      cardFromPost({
        id: "x",
        post: { kind: "decision" },
        sourceThreadId: worker,
        answerToThreadId: worker,
        now: at,
      }),
    ).toThrow(InboxInputError);
  });

  it("re-titles on update, and leaves an older merge card's title alone", () => {
    const item = post({ area: "Logs", task: "Fix", risk });
    expect(applyUpdate(item, { id: item.id, task: "Fix the retry" }, at).title).toBe(
      "Logs: Fix the retry",
    );
    expect(() => applyUpdate(item, { id: item.id, title: "New" }, at)).toThrow(InboxInputError);
    const older = card({ category: "merge" });
    expect(applyUpdate(older, { id: older.id, body: "more" }, at).title).toBe("Merge PR 42?");
    const rewritten = applyUpdate(older, { id: older.id, area: "Logs", task: "Fix", risk }, at);
    expect([rewritten.title, rewritten.risk]).toEqual(["Logs: Fix", risk]);
    // Leaving merge drops the structure but keeps the title.
    const moved = applyUpdate(item, { id: item.id, category: "decision" }, at);
    expect([moved.title, moved.area, moved.risk]).toEqual(["Logs: Fix", null, null]);
  });
});

describe("answerMessageText with a reply place", () => {
  it("tells the agent where the user will read the reply", () => {
    const item = card();
    const text = (replyIn: "thread" | "card" | null) =>
      answerMessageText({ item, action: "answer", option: null, comment: "Why?", replyIn });
    expect(text("thread")).toContain(
      "Why?\n\nThe user will read your answer in this thread. Answer here; post no new card.",
    );
    expect(text("card")).toContain(
      "The user is not following this thread. Do what the comment asks (rework, dig, fix), then post the result on a new card (same dedupeKey).",
    );
    expect(text("card")).toContain("subjectVersion reply-ibx_1");
    const stopExemption =
      "If the comment only asks to stop or suppress notices, apply it silently: no new card and no reply about it.";
    expect(text("thread")).toContain(stopExemption);
    expect(text("card")).toContain(stopExemption);
    expect(text(null)).not.toContain(stopExemption);
    expect(text(null)).toBe("[T3 Inbox] Merge PR 42?: comment\n\nWhy?\n\n(Inbox card ibx_1)");
  });
});

describe("history", () => {
  it("reads a bare date as the start of that day, or as an end bound, its whole day", () => {
    expect(historyBound("2026-12-01", false)).toBe("2026-12-01T00:00:00.000Z");
    expect(historyBound("2026-12-07", true)).toBe("2026-12-08T00:00:00.000Z");
    expect(historyBound("2026-12-07T15:30:00Z", true)).toBe("2026-12-07T15:30:00.000Z");
    expect(historyBound("last week", false)).toBeNull();
  });

  const closed = (optionId: string | null, overrides: Partial<ForkInboxItem> = {}) =>
    card({
      status: optionId === null ? "dismissed" : "answered",
      resolution: {
        optionId,
        optionLabel: optionId,
        comment: null,
        by: "user",
        resolvedAt: "2026-12-08T10:01:30.000Z",
        delivery: "none",
        replyIn: null,
        closedBy: null,
        dismissReason: null,
        dismissNote: null,
      },
      ...overrides,
    });

  it("computes the time to answer, whether the pick matched the recommendation, and who closed it", () => {
    expect(historyRow(closed("merge"))).toMatchObject({
      answeredAfterSeconds: 90,
      matchedRecommendation: true,
      closedBy: "user",
    });
    expect(historyRow(closed("reject")).matchedRecommendation).toBe(false);
    expect(historyRow(closed(null)).matchedRecommendation).toBeNull();
    expect(historyRow(closed("merge", { recommendation: null })).matchedRecommendation).toBeNull();
    expect(historyRow(card())).toMatchObject({
      answeredAfterSeconds: null,
      matchedRecommendation: null,
      closedBy: null,
    });
  });

  it("infers who closed a card from before closedBy was recorded", () => {
    const old = closed(null);
    const as = (status: ForkInboxItem["status"], by: "user" | "poster" | "server", comment = "") =>
      historyRow({
        ...old,
        status,
        resolution: { ...old.resolution!, by, comment: comment === "" ? null : comment },
      }).closedBy;
    expect(as("dismissed", "user")).toBe("user");
    expect(as("dismissed", "user", "Thread settled")).toBe("about-thread");
    expect(as("resolved", "poster")).toBe("poster");
    expect(as("superseded", "poster")).toBe("superseded");
    expect(as("expired", "server")).toBe("expired");
  });
});

describe("cardSubjects", () => {
  const subjects = (input: Partial<Parameters<typeof cardSubjects>[0]>) =>
    cardSubjects({ aboutThreadIds: [], links: [], area: null, task: null, explicit: [], ...input });

  it("reads threads, GitHub PRs and Linear issues", () => {
    expect(
      subjects({
        aboutThreadIds: ["t1", "t1"],
        links: [
          { url: "https://github.com/Acme/App/pull/12" },
          { url: "https://github.com/acme/app/pull/12/files#diff-1" },
          { url: "https://www.github.com/acme/other/pull/3?w=1" },
          { url: "https://github.com/acme/app/issues/9" },
          { url: "https://linear.app/acme/issue/twe-123/fix-the-thing" },
        ],
      }),
    ).toEqual(["thread:t1", "pr:acme/app#12", "pr:acme/other#3", "ticket:TWE-123"]);
  });

  it("reads ticket keys in area and task, skipping standards", () => {
    expect(subjects({ area: "Billing", task: "Finish ABC-7 with SHA-256 and UTF-8" })).toEqual([
      "ticket:ABC-7",
    ]);
  });

  it("normalizes explicit subjects", () => {
    expect(
      subjects({
        explicit: [
          " pr:Acme/App#12 ",
          "https://github.com/ACME/app/pull/12",
          "ticket:twe-5",
          "https://linear.app/acme/issue/TWE-5",
          "release 1.2",
        ],
      }),
    ).toEqual(["pr:acme/app#12", "ticket:TWE-5", "release 1.2"]);
  });

  it("a post and an update fill subjects; a repost keeps the old ones", () => {
    const fromPost = cardFromPost({
      id: "ibx_2",
      post: {
        kind: "info",
        title: "FYI",
        aboutThreads: [worker],
        subjects: ["ticket:abc-1"],
        subjectVersion: "v2",
      },
      sourceThreadId: null,
      answerToThreadId: null,
      now: at,
    });
    expect(fromPost.subjects).toEqual([`thread:${worker}`, "ticket:ABC-1"]);
    expect(fromPost.subjectVersion).toBe("v2");
    const updated = applyUpdate(
      fromPost,
      { id: fromPost.id, links: [{ label: "PR", url: "https://github.com/a/b/pull/1" }] },
      at,
    );
    expect(updated.subjects).toEqual([`thread:${worker}`, "ticket:ABC-1", "pr:a/b#1"]);
    const reposted = repostOnto(
      updated,
      { ...fromPost, subjects: ["x"], subjectVersion: null },
      at,
    );
    expect(reposted.subjects).toEqual([`thread:${worker}`, "ticket:ABC-1", "pr:a/b#1", "x"]);
    expect(reposted.subjectVersion).toBe("v2");
  });
});

describe("a question the user only commented on", () => {
  const commented = (comment: string) =>
    repostRule({
      status: "answered",
      resolution: { optionId: null, comment, replyIn: "card" },
    } as ForkInboxItem);

  it.each([
    "this should not have been a card",
    "Don't post these again",
    "please stop sending me notices",
    "no more cards about this",
  ])("%s asks to stop", (comment) => expect(commented(comment)).toBe("blocked"));

  it.each([
    "help me review. show me what I need to see",
    "> Stop posting cards?\n\nWhy?",
    "Do not merge; repost when it is ready",
    "I don't understand this card",
    "Don't ask me again until CI is green",
  ])("%s does not ask to stop", (comment) => expect(commented(comment)).toBe("allowed"));

  it("needs an hour without a run after the user's last word", () => {
    const hour = 3_600_000;
    const idle = (runs: Array<[number, number | null]>, now: number, lastWord = 0) =>
      discussionWentIdle({
        lastWordMs: lastWord * hour,
        nowMs: now * hour,
        runs: runs.map(([from, to]) => ({
          fromMs: from * hour,
          toMs: to === null ? null : to * hour,
        })),
      });
    expect(idle([[0, null]], 5)).toBe(false);
    expect(
      idle(
        [
          [0, 0.5],
          [1.4, null],
        ],
        5,
      ),
    ).toBe(false);
    // Woken after a quiet hour, then again by something else: the talk was already over.
    expect(
      idle(
        [
          [0, 0.5],
          [2, 2.1],
          [2.2, null],
        ],
        2.3,
      ),
    ).toBe(true);
    // The user spoke again after that quiet hour.
    expect(
      idle(
        [
          [0, 0.5],
          [2, 2.1],
          [2.2, null],
        ],
        2.3,
        2,
      ),
    ).toBe(false);
  });
});

it("limits authenticated Inbox images to the stored card and its GitHub PR repositories", () => {
  const url = "https://github.com/acme/private/raw/main/screen.png";
  const link = { label: "PR", url: "https://github.com/Acme/Private/pull/42" };
  const card = { body: "![proof](" + url + ")", links: [link] };
  expect(inboxImageTarget(card, url)).toEqual({
    repository: "acme/private",
    url: "https://raw.githubusercontent.com/acme/private/main/screen.png",
  });
  expect(inboxImageTarget({ ...card, body: "" }, url)).toBeNull();
  expect(inboxImageTarget({ ...card, links: [] }, url)).toBeNull();
  for (const other of [
    url.replace("private", "other"),
    url.replace("github.com", "github.com.example.com"),
    url.replace(".png", ".svg"),
    url + "?token=example",
  ]) {
    expect(inboxImageTarget({ ...card, body: "![proof](" + other + ")" }, other)).toBeNull();
  }
});
