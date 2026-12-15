import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  annotationsAnswerText,
  answerBlocker,
  asksDismissReason,
  dismissMenuKey,
  canAnnotate,
  entryKey,
  inboxTitle,
  inboxThread,
  isSnoozed,
  snoozeUntil,
  focusedRow,
  isAnswerable,
  keyAction,
  nextOpenAfter,
  settledOrder,
  splitByOrder,
  stepFrom,
  waitingCount,
  withQuestions,
} from "./inboxView";

import { item, entry } from "../../../test/inboxFixtures";
describe("focus", () => {
  const row = (key: string, open = true) => ({ key, open });
  const rows = [row("a", false), row("b"), row("c"), row("d", false)];

  it("distinguishes successive merge notices with the same title and generic PR labels", () => {
    const notice = (number: number) =>
      entry(String(number), {
        kind: "info",
        title: "Merged: same title",
        links: [{ label: "PR", url: `https://github.com/acme/app/pull/${number}` }],
      });
    const first = notice(6191);
    const next = notice(6198);
    expect(inboxTitle(first.item)).toBe("acme/app#6191 · Merged: same title");
    expect(inboxTitle(next.item)).toBe("acme/app#6198 · Merged: same title");
    expect(inboxTitle({ ...first.item, links: [...first.item.links, ...next.item.links] })).toBe(
      first.item.title,
    );
  });

  it("keeps the asked-for row, else the first open one", () => {
    expect(focusedRow(rows, "c")?.key).toBe("c");
    expect(focusedRow(rows, "gone")?.key).toBe("b");
    expect(focusedRow(rows, null)?.key).toBe("b");
    expect(focusedRow([], null)).toBeNull();
  });

  it("steps and clamps at the ends", () => {
    expect(stepFrom(rows, "b", 1)).toBe("c");
    expect(stepFrom(rows, "d", 1)).toBe("d");
    expect(stepFrom(rows, "a", -1)).toBe("a");
  });

  it("after a row closes, moves to the next open one, wrapping round", () => {
    expect(nextOpenAfter(rows, "b")).toBe("c");
    expect(nextOpenAfter(rows, "c")).toBe("b");
    expect(nextOpenAfter([row("x")], "x")).toBeNull();
  });

  it("holds new arrivals back until asked for, or until everything shown is done", () => {
    const order = settledOrder([], [row("b"), row("c")]);
    const arrived = [row("urgent"), row("c"), row("b")];
    expect(settledOrder(order, arrived)).toBe(order);
    const split = splitByOrder(order, arrived);
    expect(split.settled.map(({ key }) => key)).toEqual(["b", "c"]);
    expect(split.fresh.map(({ key }) => key)).toEqual(["urgent"]);
    expect(settledOrder(order, [row("urgent")])).toEqual(["urgent"]);
  });

  it("puts thread questions after urgent cards and before decisions", () => {
    const card = (category: "merge" | "decision") => ({
      ...row(category),
      entry: entry(category, { category }),
    });
    expect(
      withQuestions([card("merge"), card("decision")], [row("question")]).map(({ key }) => key),
    ).toEqual(["merge", "question", "decision"]);
  });
});

describe("answers", () => {
  it("needs an option or a comment, and a comment for an option that asks for one", () => {
    const card = item("a");
    const [merge, reject] = card.options;
    expect(answerBlocker(card, null, "")).toBe("pick");
    expect(answerBlocker(card, null, "just this")).toBeNull();
    expect(answerBlocker(card, merge ?? null, "")).toBeNull();
    expect(answerBlocker(card, reject ?? null, "  ")).toBe("comment");
    expect(answerBlocker(card, reject ?? null, "red tests")).toBeNull();
    expect(answerBlocker({ ...card, status: "answered" }, merge ?? null, "")).toBe("closed");
  });

  it("accepts standalone comments on every open kind and follows the actual reply destination", () => {
    for (const kind of ["info", "login", "question", "decision"] as const) {
      const current = entry("a", { kind, options: [] });
      expect(answerBlocker(current.item, null, "Explain")).toBeNull();
      expect(answerBlocker(current.item, null, "  ")).toBe("pick");
      expect(inboxThread(current)).toBeNull();
    }
    const deliveredTo = {
      environmentId: EnvironmentId.make("puffin"),
      threadId: ThreadId.make("fallback"),
    };
    expect(
      inboxThread(
        entry("a", {
          status: "answered",
          sourceThreadId: ThreadId.make("old"),
          resolution: {
            deliveredTo,
            optionId: null,
            optionLabel: null,
            by: "user",
            comment: "Explain",
            resolvedAt: "2026-12-11T00:00:00Z",
            delivery: "sent",
            replyIn: "thread",
            closedBy: "user",
            dismissReason: null,
            dismissNote: null,
          },
        }),
      ),
    ).toEqual(deliveredTo);
  });

  it("takes answers only on open decisions and questions", () => {
    expect(isAnswerable(item("a"))).toBe(true);
    expect(isAnswerable(item("a", { kind: "question" }))).toBe(true);
    expect(isAnswerable(item("a", { kind: "login" }))).toBe(false);
    expect(isAnswerable(item("a", { kind: "info" }))).toBe(false);
    expect(isAnswerable(item("a", { status: "expired" }))).toBe(false);
  });

  it("counts open cards other than info for the sidebar", () => {
    expect(
      waitingCount(
        [entry("a"), entry("b", { kind: "info" }), entry("c", { status: "answered" })],
        Date.parse("2026-12-09T12:00:00.000Z"),
      ),
    ).toBe(1);
    expect(entryKey(entry("a"))).toBe("env:a");
  });
});

describe("keyAction", () => {
  it("pages through the card without treating Ctrl+D as dismiss", () => {
    expect(keyAction({ key: "PageUp" })).toEqual({ type: "scrollPage", step: -1 });
    expect(keyAction({ key: "PageDown" })).toEqual({ type: "scrollPage", step: 1 });
    expect(keyAction({ key: "u", ctrlKey: true })).toEqual({ type: "scrollPage", step: -0.5 });
    expect(keyAction({ key: "d", ctrlKey: true })).toEqual({ type: "scrollPage", step: 0.5 });
    expect(keyAction({ key: "d" })).toEqual({ type: "dismiss" });
    expect(keyAction({ key: "d", metaKey: true })).toBeNull();
    expect(keyAction({ key: "d", ctrlKey: true, altKey: true })).toBeNull();
    expect(keyAction({ key: "PageDown", shiftKey: true })).toBeNull();
  });

  it("scrolls with j/k, moves between cards with h/l, and ignores modified keys", () => {
    expect(keyAction({ key: "j" })).toEqual({ type: "scroll", step: 1 });
    expect(keyAction({ key: "ArrowUp" })).toEqual({ type: "scroll", step: -1 });
    expect(keyAction({ key: " ", shiftKey: true })).toEqual({
      type: "scrollPage",
      step: -1,
    });
    expect(keyAction({ key: "l" })).toEqual({ type: "move", step: 1 });
    expect(keyAction({ key: "ArrowLeft" })).toEqual({ type: "move", step: -1 });
    expect(keyAction({ key: "3" })).toEqual({ type: "pick", index: 2 });
    expect(keyAction({ key: "0" })).toBeNull();
    expect(keyAction({ key: "Enter" })).toEqual({
      type: "send",
      openThread: true,
    });
    expect(keyAction({ key: "Enter", shiftKey: true })).toEqual({
      type: "send",
      openThread: false,
    });
    expect(keyAction({ key: "a" })).toEqual({ type: "annotate" });
    expect(keyAction({ key: "s" })).toEqual({ type: "skip" });
    expect(keyAction({ key: "g" })).toEqual({ type: "openLogin" });
    expect(keyAction({ key: "b" })).toEqual({ type: "toggleList" });
    expect(keyAction({ key: "j", metaKey: true })).toBeNull();
  });
});

describe("annotations", () => {
  it("can annotate an open card that answers to a thread", () => {
    const thread = ThreadId.make("thread-1");
    expect(canAnnotate(item("a", { answerToThreadId: thread }))).toBe(true);
    expect(canAnnotate(item("b", { answerToThreadId: null }))).toBe(false);
    expect(canAnnotate(item("c", { answerToThreadId: thread, status: "answered" }))).toBe(false);
  });

  it("quotes each passage in text order with its note below", () => {
    expect(
      annotationsAnswerText([
        { start: 20, note: "", selector: { text: "second" } },
        { start: 0, note: " why this? ", selector: { text: "first line\n\nnext line" } },
      ]),
    ).toBe("> first line\n>\n> next line\n\nwhy this?\n\n> second");
  });
});

describe("snooze", () => {
  it("hides a card until its time, and counts it again after", () => {
    const now = Date.parse("2026-12-09T12:00:00.000Z");
    const later = item("a", { snoozedUntil: "2026-12-09T15:00:00.000Z" });
    expect(isSnoozed(later, now)).toBe(true);
    expect(isSnoozed(later, Date.parse("2026-12-09T15:00:00.000Z"))).toBe(false);
    expect(isSnoozed(item("b"), now)).toBe(false);
    expect(waitingCount([entry("a", { snoozedUntil: later.snoozedUntil }), entry("b")], now)).toBe(
      1,
    );
  });

  it("ends a snooze in 3 hours, tomorrow at 9:00, or on Monday at 9:00", () => {
    // A Wednesday, local time.
    const now = new Date(2026, 11, 9, 14, 30).getTime();
    expect(snoozeUntil("later", now).getTime()).toBe(now + 3 * 60 * 60 * 1000);
    expect(snoozeUntil("tomorrow", now)).toEqual(new Date(2026, 11, 10, 9, 0));
    expect(snoozeUntil("nextWeek", now)).toEqual(new Date(2026, 11, 14, 9, 0));
    // On a Monday, next week is the Monday after.
    expect(snoozeUntil("nextWeek", new Date(2026, 11, 14, 8, 0).getTime())).toEqual(
      new Date(2026, 11, 21, 9, 0),
    );
  });
});

describe("dismiss reasons", () => {
  it("picks a reason with 1-4, dismisses without one on Esc, and closes the menu on d", () => {
    expect(dismissMenuKey("1")).toEqual({ type: "reason", reason: "handled" });
    expect(dismissMenuKey("2")).toEqual({ type: "reason", reason: "stale" });
    expect(dismissMenuKey("3")).toEqual({ type: "reason", reason: "not-relevant" });
    expect(dismissMenuKey("4")).toEqual({ type: "reason", reason: "wrong-context" });
    expect(dismissMenuKey("5")).toBeNull();
    expect(dismissMenuKey("Enter")).toEqual({ type: "noReason" });
    expect(dismissMenuKey("Escape")).toEqual({ type: "noReason" });
    expect(dismissMenuKey("d")).toEqual({ type: "cancel" });
    expect(dismissMenuKey("j")).toBeNull();
  });

  it("asks why on open cards other than info", () => {
    expect(asksDismissReason(item("a"))).toBe(true);
    expect(asksDismissReason(item("b", { kind: "login" }))).toBe(true);
    expect(asksDismissReason(item("c", { kind: "info" }))).toBe(false);
    expect(asksDismissReason(item("d", { status: "dismissed" }))).toBe(false);
  });
});
