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

/** Normal-mode cursor: on a character of its line, never past the last one. */
export function clampCursor(text: string, pos: number): number {
  if (text.length === 0) return 0;
  const bounded = Math.max(0, Math.min(pos, text.length - 1));
  const start = lineStart(text, bounded);
  return Math.min(bounded, Math.max(start, lineEnd(text, bounded) - 1));
}

function charClass(char: string | undefined): 0 | 1 | 2 {
  if (char === undefined || /\s/.test(char)) return 0;
  return /[\p{L}\p{N}_]/u.test(char) ? 1 : 2;
}

function lastColumn(text: string, start: number): number {
  return Math.max(start, lineEnd(text, start) - 1);
}

export function applyMotion(text: string, pos: number, motion: Motion): number {
  const cursor = clampCursor(text, pos);
  const start = lineStart(text, cursor);
  const end = lineEnd(text, cursor);
  switch (motion) {
    case "left":
      return Math.max(start, cursor - 1);
    case "right":
      return Math.min(lastColumn(text, start), cursor + 1);
    case "up": {
      if (start === 0) return cursor;
      const previous = lineStart(text, start - 1);
      return Math.min(previous + (cursor - start), lastColumn(text, previous));
    }
    case "down": {
      if (end >= text.length - 1) return cursor;
      const next = end + 1;
      return clampCursor(text, Math.min(next + (cursor - start), lastColumn(text, next)));
    }
    case "wordForward": {
      let index = cursor;
      const cls = charClass(text[index]);
      if (cls !== 0) while (index < text.length && charClass(text[index]) === cls) index += 1;
      while (index < text.length && charClass(text[index]) === 0) index += 1;
      return index >= text.length ? cursor : clampCursor(text, index);
    }
    case "wordBackward": {
      let index = cursor - 1;
      while (index > 0 && charClass(text[index]) === 0) index -= 1;
      const cls = charClass(text[index]);
      while (index > 0 && charClass(text[index - 1]) === cls) index -= 1;
      return clampCursor(text, Math.max(0, index));
    }
    case "lineStart":
      return start;
    case "firstNonBlank": {
      let index = start;
      while (index < end - 1 && /\s/.test(text[index]!)) index += 1;
      return index;
    }
    case "lineEnd":
      return lastColumn(text, start);
    case "top":
      return 0;
    case "bottom":
      return clampCursor(text, lineStart(text, Math.max(0, text.length - 1)));
  }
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
