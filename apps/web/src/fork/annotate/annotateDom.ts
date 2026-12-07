import { readAssistantText } from "~/lib/assistantTextSelection";

import { motionText, type ReplyOnScreen } from "./annotate.logic";

export type AnnotateTextStream = ReturnType<typeof readAssistantText>;

/**
 * The reply's text as annotation mode reads it: `text` is the real text (quotes come from it),
 * `motion` the same text with each table row on one line, for cursor moves and line selection.
 */
export function readAnnotateText(root: HTMLElement): AnnotateTextStream & { motion: string } {
  const stream = readAssistantText(root);
  const rowBreaks: number[] = [];
  let previousRow: Element | null = null;
  let previousEnd = -1;
  for (const chunk of stream.chunks) {
    const element = chunk.node instanceof Element ? chunk.node : chunk.node.parentElement;
    const row = element?.closest("tr") ?? null;
    // A break the reader put between two cells of the same row.
    if (row !== null && row === previousRow && chunk.start === previousEnd + 1) {
      rowBreaks.push(previousEnd);
    }
    previousRow = row;
    previousEnd = chunk.end;
  }
  return { ...stream, motion: motionText(stream.text, rowBreaks) };
}

/** The assistant replies the timeline has rendered, with where each sits on screen. */
export function assistantRowsOnScreen(doc: Document): ReadonlyArray<ReplyOnScreen> {
  const rows: ReplyOnScreen[] = [];
  for (const element of doc.querySelectorAll<HTMLElement>(
    '[data-message-role="assistant"][data-message-id]',
  )) {
    const rect = element.getBoundingClientRect();
    rows.push({
      messageId: element.dataset.messageId!,
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
    });
  }
  return rows;
}

const HIGHLIGHTS = {
  annotation: "t3-annotate-note",
  activeAnnotation: "t3-annotate-note-active",
  selection: "t3-annotate-selection",
  cursor: "t3-annotate-cursor",
} as const;

export type AnnotateHighlightName = keyof typeof HIGHLIGHTS;

/** A DOM range over raw stream offsets, or null when they cover no rendered text. */
export function rangeForOffsets(
  root: HTMLElement,
  stream: AnnotateTextStream,
  start: number,
  end: number,
): Range | null {
  const first = stream.chunks.find((chunk) => chunk.end > start);
  const last = stream.chunks.findLast((chunk) => chunk.start < end);
  if (first === undefined || last === undefined || first.start >= end) return null;
  const range = root.ownerDocument.createRange();
  if (first.node.nodeType === Node.TEXT_NODE) {
    range.setStart(first.node, Math.max(0, start - first.start));
  } else range.setStartBefore(first.node);
  if (last.node.nodeType === Node.TEXT_NODE) {
    range.setEnd(last.node, Math.min(last.end - last.start, end - last.start));
  } else range.setEndAfter(last.node);
  return range.collapsed ? null : range;
}

/** Stream offsets a DOM range covers, as a mouse selection inside the reply. */
export function offsetsForRange(
  stream: AnnotateTextStream,
  range: Range,
): { start: number; end: number } | null {
  let start: number | null = null;
  let end = 0;
  for (const chunk of stream.chunks) {
    if (!range.intersectsNode(chunk.node)) continue;
    const from = range.startContainer === chunk.node ? range.startOffset : 0;
    const to = range.endContainer === chunk.node ? range.endOffset : chunk.end - chunk.start;
    if (from >= to) continue;
    start ??= chunk.start + from;
    end = chunk.start + to;
  }
  return start === null ? null : { start, end };
}

/** The stream offset of a caret in a text node, as a click leaves it. */
export function offsetForCaret(stream: AnnotateTextStream, node: Node, offset: number) {
  const chunk = stream.chunks.find((candidate) => candidate.node === node);
  return chunk === undefined ? null : chunk.start + offset;
}

function highlightRegistry(): HighlightRegistry | null {
  return typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights : null;
}

export function paintAnnotateHighlights(
  ranges: Partial<Record<AnnotateHighlightName, ReadonlyArray<Range>>>,
): void {
  const registry = highlightRegistry();
  if (!registry) return;
  let priority = 0;
  for (const [key, name] of Object.entries(HIGHLIGHTS)) {
    const highlight = new Highlight(...(ranges[key as AnnotateHighlightName] ?? []));
    highlight.priority = priority;
    priority += 1;
    registry.set(name, highlight);
  }
}

export function clearAnnotateHighlights(): void {
  const registry = highlightRegistry();
  if (!registry) return;
  for (const name of Object.values(HIGHLIGHTS)) registry.delete(name);
}

/** Scrolls the least distance that shows the range inside the scroller, with some margin. */
export function scrollRangeIntoView(scroller: HTMLElement, range: Range): void {
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;
  const bounds = scroller.getBoundingClientRect();
  const margin = Math.min(64, bounds.height / 4);
  if (rect.top < bounds.top + margin) scroller.scrollTop -= bounds.top + margin - rect.top;
  else if (rect.bottom > bounds.bottom - margin) {
    scroller.scrollTop += rect.bottom - (bounds.bottom - margin);
  }
}

/** The stream offset of the text at a point on screen, searching a little up then down. */
export function offsetAtPoint(stream: AnnotateTextStream, x: number, y: number): number | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  for (const dy of [0, -8, 8, -16, 16, -32, 32]) {
    let node: Node | null = null;
    let offset = 0;
    if (doc.caretPositionFromPoint) {
      const position = doc.caretPositionFromPoint(x, y + dy);
      node = position?.offsetNode ?? null;
      offset = position?.offset ?? 0;
    } else {
      const range = doc.caretRangeFromPoint(x, y + dy);
      node = range?.startContainer ?? null;
      offset = range?.startOffset ?? 0;
    }
    const found = node === null ? null : offsetForCaret(stream, node, offset);
    if (found !== null) return found;
  }
  return null;
}
