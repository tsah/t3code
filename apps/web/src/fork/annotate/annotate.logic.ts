import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
  type MessageId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  createAssistantTextSelector,
  type AssistantTextSelector,
} from "@t3tools/shared/assistantCitations";
import { formatAssistantCitationForComposer } from "~/composer-logic";

/**
 * Offsets are raw UTF-16 offsets into a reply's rendered text, as `readAssistantText` reads it,
 * so a saved annotation becomes the same citation a mouse selection of that text would.
 */
export interface Annotation {
  readonly id: string;
  readonly messageId: MessageId;
  readonly start: number;
  readonly end: number;
  readonly selector: AssistantTextSelector;
  readonly note: string;
}

export type Motion =
  | "left"
  | "right"
  | "up"
  | "down"
  | "wordForward"
  | "wordBackward"
  | "wordEnd"
  | "lineStart"
  | "firstNonBlank"
  | "lineEnd"
  | "top"
  | "bottom";

export type VisualMode = "char" | "line";

function lineStart(text: string, pos: number): number {
  return text.lastIndexOf("\n", pos - 1) + 1;
}

function lineEnd(text: string, pos: number): number {
  const end = text.indexOf("\n", pos);
  return end === -1 ? text.length : end;
}

function isBlank(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}

/** The line's first and last visible characters, or null for a line of only whitespace. */
function visibleSpan(text: string, start: number): { first: number; last: number } | null {
  const end = lineEnd(text, start);
  let first = start;
  while (first < end && isBlank(text[first])) first += 1;
  if (first === end) return null;
  let last = end - 1;
  while (last > first && isBlank(text[last])) last -= 1;
  return { first, last };
}

/** The nearest line with visible text in `direction`, starting from the line at `start`. */
function visibleLine(text: string, start: number, direction: 1 | -1): number | null {
  for (let line = start; ;) {
    if (visibleSpan(text, line) !== null) return line;
    if (direction === 1) {
      const end = lineEnd(text, line);
      if (end >= text.length) return null;
      line = end + 1;
    } else {
      if (line === 0) return null;
      line = lineStart(text, line - 1);
    }
  }
}

/**
 * Normal-mode cursor: on a visible character of a line with visible text. Rendered markdown
 * reads as text with whitespace-only lines (block breaks, source newlines between elements);
 * no DOM range draws there, so the cursor never rests on them or on leading/trailing blanks.
 */
export function clampCursor(text: string, pos: number): number {
  if (text.length === 0) return 0;
  const bounded = Math.max(0, Math.min(pos, text.length - 1));
  const start = lineStart(text, bounded);
  const line = visibleLine(text, start, 1) ?? visibleLine(text, start, -1);
  if (line === null) return bounded;
  const span = visibleSpan(text, line)!;
  if (line !== start) return span.first;
  return Math.min(Math.max(bounded, span.first), span.last);
}

function charClass(char: string | undefined): 0 | 1 | 2 {
  if (isBlank(char)) return 0;
  return /[\p{L}\p{N}_]/u.test(char!) ? 1 : 2;
}

/** Moves to the next visible line in `direction`, keeping the column where it can. */
function verticalMove(text: string, cursor: number, direction: 1 | -1): number {
  const start = lineStart(text, cursor);
  let target: number | null;
  if (direction === 1) {
    const end = lineEnd(text, cursor);
    target = end >= text.length ? null : visibleLine(text, end + 1, 1);
  } else {
    target = start === 0 ? null : visibleLine(text, lineStart(text, start - 1), -1);
  }
  if (target === null) return cursor;
  const span = visibleSpan(text, target)!;
  return Math.min(Math.max(target + (cursor - start), span.first), span.last);
}

export function applyMotion(text: string, pos: number, motion: Motion): number {
  const cursor = clampCursor(text, pos);
  const start = lineStart(text, cursor);
  const span = visibleSpan(text, start) ?? { first: cursor, last: cursor };
  switch (motion) {
    case "left":
      return Math.max(span.first, cursor - 1);
    case "right":
      return Math.min(span.last, cursor + 1);
    case "up":
      return verticalMove(text, cursor, -1);
    case "down":
      return verticalMove(text, cursor, 1);
    case "wordForward": {
      let index = cursor;
      const cls = charClass(text[index]);
      if (cls !== 0) while (index < text.length && charClass(text[index]) === cls) index += 1;
      while (index < text.length && charClass(text[index]) === 0) index += 1;
      return index >= text.length ? cursor : clampCursor(text, index);
    }
    case "wordEnd": {
      let index = cursor + 1;
      while (index < text.length && charClass(text[index]) === 0) index += 1;
      if (index >= text.length) return cursor;
      const cls = charClass(text[index]);
      while (index + 1 < text.length && charClass(text[index + 1]) === cls) index += 1;
      return clampCursor(text, index);
    }
    case "wordBackward": {
      let index = cursor - 1;
      while (index > 0 && charClass(text[index]) === 0) index -= 1;
      const cls = charClass(text[index]);
      while (index > 0 && charClass(text[index - 1]) === cls) index -= 1;
      return clampCursor(text, Math.max(0, index));
    }
    case "lineStart":
    case "firstNonBlank":
      return span.first;
    case "lineEnd":
      return span.last;
    case "top":
      return clampCursor(text, 0);
    case "bottom": {
      const last = visibleLine(text, lineStart(text, text.length - 1), -1);
      return last === null ? cursor : visibleSpan(text, last)!.first;
    }
  }
}

/**
 * The text motions run over: the reply text with the breaks between cells of one table row
 * turned into tabs, so a row reads as one line. Same length, so offsets carry over.
 */
export function motionText(text: string, rowBreaks: ReadonlyArray<number>): string {
  if (rowBreaks.length === 0) return text;
  const chars = text.split("");
  for (const index of rowBreaks) if (chars[index] === "\n") chars[index] = "\t";
  return chars.join("");
}

/** Visual selections are inclusive of the cursor; line mode takes whole lines without their break. */
export function selectionRange(
  text: string,
  anchor: number,
  cursor: number,
  mode: VisualMode,
): { start: number; end: number } {
  const low = Math.min(anchor, cursor);
  const high = Math.max(anchor, cursor);
  if (mode === "line") return { start: lineStart(text, low), end: lineEnd(text, high) };
  return { start: low, end: Math.min(text.length, high + 1) };
}

export type NewAnnotation =
  | { readonly _tag: "ok"; readonly annotation: Annotation }
  | { readonly _tag: "empty" }
  | { readonly _tag: "tooLong" };

export function createAnnotation(input: {
  readonly id: string;
  readonly messageId: MessageId;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly note: string;
}): NewAnnotation {
  const selector = createAssistantTextSelector(input.text, input.start, input.end);
  if (selector === null) return { _tag: "empty" };
  if (selector.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) return { _tag: "tooLong" };
  return {
    _tag: "ok",
    annotation: {
      id: input.id,
      messageId: input.messageId,
      start: input.start,
      end: input.end,
      selector,
      note: input.note,
    },
  };
}

export function annotationAt(
  annotations: ReadonlyArray<Annotation>,
  messageId: MessageId,
  pos: number,
): Annotation | null {
  let found: Annotation | null = null;
  for (const annotation of annotations) {
    if (annotation.messageId !== messageId || pos < annotation.start || pos >= annotation.end) {
      continue;
    }
    // The innermost wins when annotations overlap.
    if (found === null || annotation.end - annotation.start < found.end - found.start) {
      found = annotation;
    }
  }
  return found;
}

/** The next (or previous) annotation start in the reply, wrapping around. */
export function adjacentAnnotation(
  annotations: ReadonlyArray<Annotation>,
  messageId: MessageId,
  pos: number,
  direction: 1 | -1,
): Annotation | null {
  const inReply = annotations
    .filter((annotation) => annotation.messageId === messageId)
    .toSorted((a, b) => a.start - b.start || a.end - b.end);
  if (inReply.length === 0) return null;
  if (direction === 1) return inReply.find((annotation) => annotation.start > pos) ?? inReply[0]!;
  return inReply.findLast((annotation) => annotation.start < pos) ?? inReply.at(-1)!;
}

/** Thread order first, then position in the reply; replies no longer loaded go last. */
export function orderAnnotations(
  annotations: ReadonlyArray<Annotation>,
  replyOrder: ReadonlyArray<MessageId>,
): Annotation[] {
  const rank = (messageId: MessageId) => {
    const index = replyOrder.indexOf(messageId);
    return index === -1 ? replyOrder.length : index;
  };
  return annotations.toSorted(
    (a, b) => rank(a.messageId) - rank(b.messageId) || a.start - b.start || a.end - b.end,
  );
}

function annotationCitation(threadRef: ScopedThreadRef, annotation: Annotation): AssistantCitation {
  return {
    version: 1,
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    messageId: annotation.messageId,
    ...annotation.selector,
  };
}

/** The composer text for the annotations: one assistant citation per annotation, its note as the comment. */
export function annotationsComposerText(
  threadRef: ScopedThreadRef,
  annotations: ReadonlyArray<Annotation>,
  replyOrder: ReadonlyArray<MessageId>,
): string {
  return orderAnnotations(annotations, replyOrder)
    .map((annotation) =>
      formatAssistantCitationForComposer(
        annotationCitation(threadRef, annotation),
        annotation.note,
      ),
    )
    .join("");
}

/** Where a reply sits on screen, as `assistantRowsOnScreen` reads it. */
export interface ReplyOnScreen {
  readonly messageId: string;
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** The replies showing at least `minShown` pixels between `viewTop` and `viewBottom`, top first. */
export function repliesInView(
  rows: ReadonlyArray<ReplyOnScreen>,
  viewTop: number,
  viewBottom: number,
  minShown = 24,
): ReadonlyArray<ReplyOnScreen> {
  const seen = new Set<string>();
  return rows
    .filter((row) => Math.min(row.bottom, viewBottom) - Math.max(row.top, viewTop) >= minShown)
    .toSorted((a, b) => a.top - b.top)
    .filter((row) => !seen.has(row.messageId) && seen.add(row.messageId));
}
