import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import {
  collectAssistantCitations,
  findAssistantCitationText,
} from "@t3tools/shared/assistantCitations";
import { describe, expect, it } from "vite-plus/test";
import {
  adjacentAnnotation,
  annotationsComposerText,
  applyMotion,
  clampCursor,
  createAnnotation,
  motionText,
  repliesInView,
  selectionRange,
  type Annotation,
  type Motion,
} from "./annotate.logic";

const TEXT = "Hello world, foo_bar.\nSecond line here\n\nlast";
const threadRef = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};
const first = MessageId.make("message-1");
const second = MessageId.make("message-2");

function annotation(input: {
  messageId: MessageId;
  text: string;
  start: number;
  end: number;
  note: string;
}): Annotation {
  const created = createAnnotation({ id: `${input.messageId}:${input.start}`, ...input });
  if (created._tag !== "ok") throw new Error(created._tag);
  return created.annotation;
}

describe("applyMotion", () => {
  it.each<[string, number, Motion, number]>([
    ["l stays on the line", 20, "right", 20],
    ["h stops at line start", 22, "left", 22],
    ["j keeps the column", 3, "down", 25],
    ["j clamps to a shorter line", 20, "down", 37],
    ["j skips an empty line", 30, "down", 43],
    ["k skips an empty line", 41, "up", 23],
    ["k keeps the column", 25, "up", 3],
    ["w skips to the next word", 0, "wordForward", 6],
    ["w stops at punctuation", 6, "wordForward", 11],
    ["w crosses lines", 20, "wordForward", 22],
    ["w treats underscores as word characters", 13, "wordForward", 20],
    ["e goes to the word end", 6, "wordEnd", 10],
    ["e from a word end goes to the next word end", 10, "wordEnd", 11],
    ["e crosses lines", 20, "wordEnd", 27],
    ["b goes to the word start", 9, "wordBackward", 6],
    ["b crosses lines", 22, "wordBackward", 20],
    ["$ goes to the last character", 24, "lineEnd", 37],
    ["0 goes to the line start", 30, "lineStart", 22],
    ["G goes to the last line", 4, "bottom", 40],
    ["g goes to the top", 30, "top", 0],
  ])("%s", (_name, from, motion, to) => {
    expect(applyMotion(TEXT, from, motion)).toBe(to);
  });
});

// Rendered markdown reads with whitespace-only lines: block breaks and source newlines between elements.
const RENDERED = "\nDone\n\n\nI added it  \n \n  - item";

describe("applyMotion over rendered markdown", () => {
  it.each<[string, number, Motion, number]>([
    ["starts on the first visible character", 0, "top", 1],
    ["j skips whitespace-only lines", 2, "down", 9],
    ["j keeps the column on the next visible line", 12, "down", 27],
    ["j lands past leading blanks", 8, "down", 25],
    ["k skips back over whitespace-only lines", 9, "up", 2],
    ["$ stops at the last visible character", 8, "lineEnd", 17],
    ["0 skips leading blanks", 27, "lineStart", 25],
    ["G goes to the last visible line", 1, "bottom", 25],
  ])("%s", (_name, from, motion, to) => {
    expect(applyMotion(RENDERED, from, motion)).toBe(to);
  });

  it("never rests on a whitespace-only line", () => {
    for (let pos = 0; pos < RENDERED.length; pos += 1) {
      const cursor = clampCursor(RENDERED, pos);
      const line = RENDERED.slice(RENDERED.lastIndexOf("\n", cursor - 1) + 1).split("\n")[0]!;
      expect(line.trim()).not.toBe("");
    }
  });
});

describe("selectionRange", () => {
  it("includes the cursor character in either direction", () => {
    expect(selectionRange(TEXT, 6, 10, "char")).toEqual({ start: 6, end: 11 });
    expect(selectionRange(TEXT, 10, 6, "char")).toEqual({ start: 6, end: 11 });
  });

  it("takes whole lines without the trailing break", () => {
    expect(selectionRange(TEXT, 3, 25, "line")).toEqual({ start: 0, end: 38 });
  });
});

describe("table rows", () => {
  // Rendered table text: one cell per line, header row then a body row.
  const TABLE = "Intro\nName\nSize\nfoo\n12\nOutro";
  const rows = motionText(TABLE, [10, 19]);

  it("keeps offsets and turns only the breaks inside a row into tabs", () => {
    expect(rows).toBe("Intro\nName\tSize\nfoo\t12\nOutro");
  });

  it("0 and $ go to the ends of the row", () => {
    expect(applyMotion(rows, 13, "lineStart")).toBe(6);
    expect(applyMotion(rows, 6, "lineEnd")).toBe(14);
  });

  it("j moves a row down", () => {
    expect(applyMotion(rows, 6, "down")).toBe(16);
  });

  it("V takes the whole row", () => {
    expect(selectionRange(rows, 17, 17, "line")).toEqual({ start: 16, end: 22 });
  });
});

describe("annotations to citations", () => {
  const reply = "Use **bold** text.\nThen   a second   paragraph about caching.";

  it("quotes the selection with offsets and context in normalized whitespace", () => {
    const start = reply.indexOf("second");
    const end = reply.indexOf(" about");
    const created = annotation({ messageId: first, text: reply, start, end, note: " why? " });
    const [match] = collectAssistantCitations(
      annotationsComposerText(threadRef, [created], [first]),
    );
    const normalized = reply.replace(/\s+/g, " ");
    expect(match?.citation).toEqual({
      version: 1,
      ...threadRef,
      messageId: first,
      text: "second   paragraph",
      start: normalized.indexOf("second"),
      end: normalized.indexOf(" about"),
      prefix: normalized.slice(0, normalized.indexOf("second")).slice(-32),
      suffix: " about caching.",
      comment: "why?",
    });
    expect(findAssistantCitationText(reply, match!.citation)).toEqual({
      start: match!.citation.start,
      end: match!.citation.end,
    });
  });

  it("orders citations by reply then position, and leaves an empty note as a pure quote", () => {
    const later = annotation({ messageId: second, text: reply, start: 0, end: 3, note: "" });
    const earlyEnd = annotation({ messageId: first, text: reply, start: 13, end: 17, note: "b" });
    const earlyStart = annotation({ messageId: first, text: reply, start: 0, end: 3, note: "a" });
    const citations = collectAssistantCitations(
      annotationsComposerText(threadRef, [later, earlyEnd, earlyStart], [first, second]),
    ).map(({ citation }) => [citation.messageId, citation.text, citation.comment]);
    expect(citations).toEqual([
      [first, "Use", "a"],
      [first, "text", "b"],
      [second, "Use", undefined],
    ]);
  });

  it("rejects whitespace-only selections", () => {
    expect(
      createAnnotation({ id: "x", messageId: first, text: "a   b", start: 1, end: 4, note: "" }),
    ).toEqual({ _tag: "empty" });
  });

  it("steps between annotations in the reply and wraps", () => {
    const a = annotation({ messageId: first, text: reply, start: 0, end: 3, note: "" });
    const b = annotation({ messageId: first, text: reply, start: 13, end: 17, note: "" });
    const other = annotation({ messageId: second, text: reply, start: 5, end: 8, note: "" });
    const all = [b, other, a];
    expect(adjacentAnnotation(all, first, 0, 1)).toBe(b);
    expect(adjacentAnnotation(all, first, 13, 1)).toBe(a);
    expect(adjacentAnnotation(all, first, 13, -1)).toBe(a);
    expect(adjacentAnnotation(all, first, 0, -1)).toBe(b);
  });
});

describe("repliesInView", () => {
  const ids = (rows: ReadonlyArray<{ readonly messageId: string }>) =>
    rows.map((row) => row.messageId);
  const rows = [
    { messageId: "three", top: 700, bottom: 1400, left: 0, right: 600 },
    { messageId: "one", top: -500, bottom: 10, left: 0, right: 600 },
    { messageId: "two", top: 100, bottom: 700, left: 0, right: 600 },
  ];

  it("lists the replies on screen top first, skipping slivers", () => {
    expect(ids(repliesInView(rows, 0, 800))).toEqual(["two", "three"]);
    expect(ids(repliesInView(rows, 0, 2000, 5))).toEqual(["one", "two", "three"]);
  });

  it("finds nothing when no reply is on screen", () => {
    expect(repliesInView(rows, 2000, 2800)).toEqual([]);
    expect(repliesInView([], 0, 800)).toEqual([]);
  });
});
