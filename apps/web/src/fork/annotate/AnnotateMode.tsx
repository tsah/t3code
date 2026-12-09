import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  ASSISTANT_CITATION_MAX_COMMENT_LENGTH,
  type EnvironmentId,
  type MessageId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { isMacPlatform } from "@t3tools/shared/keybindingMatching";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ChatMarkdown from "~/components/ChatMarkdown";
import { Button } from "~/components/ui/button";
import { Kbd } from "~/components/ui/kbd";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import type { ComposerHandleRef } from "~/composerHandleContext";
import { cn, randomUUID } from "~/lib/utils";
import { useTimelineVisibleTurnItems } from "~/state/entities";
import {
  adjacentAnnotation,
  annotationAt,
  annotationsComposerText,
  applyMotion,
  clampCursor,
  createAnnotation,
  orderAnnotations,
  repliesInView,
  selectionRange,
  type Annotation,
  type Motion,
  type VisualMode,
} from "./annotate.logic";
import {
  assistantRowsOnScreen,
  clearAnnotateHighlights,
  offsetAtPoint,
  offsetForCaret,
  offsetsForRange,
  paintAnnotateHighlights,
  rangeForOffsets,
  readAnnotateText,
  scrollRangeIntoView,
} from "./annotateDom";
import {
  closeAnnotateMode,
  discardAnnotations,
  updateAnnotations,
  useAnnotateModeOpen,
  useAnnotations,
} from "./annotateStore";
import { ReplyPicker } from "./ReplyPicker";
import "./annotate.css";

const MOTION_KEYS: Readonly<Record<string, Motion>> = {
  h: "left",
  ArrowLeft: "left",
  l: "right",
  ArrowRight: "right",
  k: "up",
  ArrowUp: "up",
  j: "down",
  ArrowDown: "down",
  w: "wordForward",
  b: "wordBackward",
  e: "wordEnd",
  "0": "lineStart",
  Home: "lineStart",
  "^": "firstNonBlank",
  $: "lineEnd",
  End: "lineEnd",
  g: "top",
  G: "bottom",
};

/** How far a paging key scrolls, in views: PageDown/Up a whole one, ctrl+d/u half of one. */
function pageKeyFraction(event: React.KeyboardEvent): number | null {
  if (event.altKey || event.metaKey || event.shiftKey) return null;
  if (!event.ctrlKey && event.key === "PageDown") return 1;
  if (!event.ctrlKey && event.key === "PageUp") return -1;
  if (event.ctrlKey && event.key === "d") return 0.5;
  if (event.ctrlKey && event.key === "u") return -0.5;
  return null;
}

export interface AnnotateReply {
  readonly messageId: MessageId;
  readonly text: string;
}

interface NoteDraft {
  /** The annotation being edited, or the range a new one covers. */
  readonly target:
    | { readonly _tag: "edit"; readonly id: string }
    | { readonly _tag: "new"; readonly start: number; readonly end: number };
  readonly quote: string;
  readonly value: string;
}

export function AnnotateModeHost(props: {
  readonly threadRef: ScopedThreadRef;
  readonly composerRef: ComposerHandleRef;
}) {
  const threadKey = scopedThreadKey(props.threadRef);
  const open = useAnnotateModeOpen(threadKey);
  if (!open) return null;
  return (
    <AnnotateOpen
      threadKey={threadKey}
      threadRef={props.threadRef}
      composerRef={props.composerRef}
    />
  );
}

/**
 * Opens on the reply on screen. With several on screen, first numbers them so a key picks one;
 * with none, opens on the last reply.
 */
function AnnotateOpen(props: {
  readonly threadKey: string;
  readonly threadRef: ScopedThreadRef;
  readonly composerRef: ComposerHandleRef;
}) {
  const [onScreen] = useState(() =>
    repliesInView(assistantRowsOnScreen(document), 0, window.innerHeight),
  );
  const [picked, setPicked] = useState<string | null | undefined>(() =>
    onScreen.length > 1 ? undefined : (onScreen[0]?.messageId ?? null),
  );
  if (picked === undefined) {
    return <ReplyPicker replies={onScreen} onPick={setPicked} onCancel={closeAnnotateMode} />;
  }
  return <ThreadAnnotateMode {...props} initialMessageId={picked} />;
}

/** Annotation mode over a thread's replies; the result goes into the thread's composer. */
function ThreadAnnotateMode({
  threadKey,
  threadRef,
  composerRef,
  initialMessageId,
}: {
  readonly threadKey: string;
  readonly threadRef: ScopedThreadRef;
  readonly composerRef: ComposerHandleRef;
  /** The reply to open on; the last one when null or gone. */
  readonly initialMessageId: string | null;
}) {
  const gt = useGT();
  const turnItems = useTimelineVisibleTurnItems(threadRef);
  const seen = new Set<string>();
  const replies: AnnotateReply[] = [];
  for (const { item } of turnItems) {
    if (item.type !== "assistant_message" || item.text.trim().length === 0) continue;
    if (seen.has(item.messageId)) continue;
    seen.add(item.messageId);
    replies.push({ messageId: item.messageId, text: item.text });
  }

  const finish = (annotations: ReadonlyArray<Annotation>, send: boolean): boolean => {
    const composer = composerRef.current;
    const text = annotationsComposerText(
      threadRef,
      annotations,
      replies.map((reply) => reply.messageId),
    );
    if (!composer?.insertTextAtEnd(text, { ensureLeadingBoundary: true })) {
      toastManager.add({
        type: "warning",
        title: gt`The composer is not ready`,
        description: gt`Your annotations are kept. Try again after the connection or pending input is resolved.`,
      });
      return false;
    }
    discardAnnotations(threadKey);
    closeAnnotateMode();
    if (send) composer.submit();
    else composer.focusAtEnd();
    return true;
  };

  return (
    <AnnotateSurface
      draftKey={threadKey}
      replies={replies}
      initialMessageId={initialMessageId}
      threadRef={threadRef}
      title={gt`Annotate`}
      emptyText={gt`This thread has no assistant replies to annotate yet.`}
      onClose={() => {
        closeAnnotateMode();
        composerRef.current?.focusAtEnd();
      }}
      onFinish={finish}
      secondaryLabel={gt`Add to composer`}
      secondaryHint={gt`to composer`}
    />
  );
}

/**
 * The full-screen annotation surface over one or more markdown texts. Drafts live in the annotate
 * store under `draftKey`; `onFinish` takes them and returns false to keep the surface open.
 */
export function AnnotateSurface({
  draftKey: threadKey,
  replies,
  initialMessageId,
  threadRef,
  environmentId,
  title,
  emptyText,
  onClose,
  onFinish,
  sendLabel,
  sendHint,
  secondaryLabel,
  secondaryHint,
}: {
  readonly draftKey: string;
  readonly replies: ReadonlyArray<AnnotateReply>;
  /** The reply to open on; the last one when null or gone. */
  readonly initialMessageId: string | null;
  readonly threadRef?: ScopedThreadRef | undefined;
  /** For links in the text when there is no thread. */
  readonly environmentId?: EnvironmentId | undefined;
  readonly title: string;
  readonly emptyText: string;
  readonly onClose: () => void;
  /**
   * `primary` is false for mod+Shift+Enter and the secondary button. Returns false to keep the
   * surface open.
   */
  readonly onFinish: (annotations: ReadonlyArray<Annotation>, primary: boolean) => boolean;
  /** The send button and its key hint; "Send" when not given. */
  readonly sendLabel?: string | undefined;
  readonly sendHint?: string | undefined;
  readonly secondaryLabel: string;
  readonly secondaryHint: string;
}) {
  const gt = useGT();
  const annotations = useAnnotations(threadKey);
  const [replyIndex, setReplyIndex] = useState<number | null>(null);
  const [cursor, setCursor] = useState(0);
  const [visual, setVisual] = useState<{ mode: VisualMode; anchor: number } | null>(null);
  const [note, setNote] = useState<NoteDraft | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [source, setSource] = useState<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const releasingFocusRef = useRef(false);

  const replyOrder = replies.map((reply) => reply.messageId);
  const openedOnIndex =
    initialMessageId === null ? -1 : replyOrder.indexOf(initialMessageId as MessageId);
  const startIndex = openedOnIndex === -1 ? replies.length - 1 : openedOnIndex;
  const currentIndex =
    replies.length === 0 ? -1 : Math.min(replyIndex ?? startIndex, replies.length - 1);
  const reply = currentIndex === -1 ? null : replies[currentIndex]!;
  const replyMessageId = reply?.messageId ?? null;
  const ordered = orderAnnotations(annotations, replyOrder);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the modal surface and keeps focus inside it while it is open, like a dialog focus trap
  useEffect(() => {
    const root = rootRef.current;
    root?.focus({ preventScroll: true });
    const keepFocus = (event: FocusEvent) => {
      const target = event.target;
      if (releasingFocusRef.current || !root || !(target instanceof Element)) return;
      if (root.contains(target)) return;
      // Another layer opened above, such as the command palette or a menu.
      if (target.closest('[role="dialog"], [role="alertdialog"], [data-slot$="-popup"]')) return;
      root.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", keepFocus);
    return () => {
      document.removeEventListener("focusin", keepFocus);
      clearAnnotateHighlights();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paints cursor, selection and annotations with the CSS highlight registry, again whenever markdown swaps its text nodes (code highlighting loads later)
  useEffect(() => {
    const scroller = source?.closest<HTMLElement>("[data-annotate-scroller]");
    if (!source || !scroller || replyMessageId === null) {
      clearAnnotateHighlights();
      return;
    }
    const paint = () => {
      const stream = readAnnotateText(source);
      const position = clampCursor(stream.motion, cursor);
      const rangeOf = (start: number, end: number) => {
        const range = rangeForOffsets(source, stream, start, end);
        return range ? [range] : [];
      };
      const inReply = annotations.filter((annotation) => annotation.messageId === replyMessageId);
      const active = annotationAt(inReply, replyMessageId, position);
      const selected = visual
        ? selectionRange(stream.motion, visual.anchor, position, visual.mode)
        : null;
      const cursorRanges = rangeOf(position, position + 1);
      paintAnnotateHighlights({
        annotation: inReply
          .filter((annotation) => annotation !== active)
          .flatMap((annotation) => rangeOf(annotation.start, annotation.end)),
        activeAnnotation: active ? rangeOf(active.start, active.end) : [],
        selection: selected ? rangeOf(selected.start, selected.end) : [],
        cursor: cursorRanges,
      });
      return cursorRanges[0];
    };
    const cursorRange = paint();
    if (cursorRange) scrollRangeIntoView(scroller, cursorRange);
    const observer = new MutationObserver(paint);
    observer.observe(source, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [annotations, cursor, replyMessageId, source, visual]);

  const readText = () => (source ? readAnnotateText(source).motion : "");

  /**
   * Scrolls by `fraction` of the view (negative is up) and keeps the cursor at the same place on
   * screen, as vim's ctrl-d and ctrl-f do; at either end the cursor moves the rest of the way.
   */
  const movePage = (fraction: number) => {
    const scroller = scrollerRef.current;
    if (!source || !scroller) return;
    const before = readAnnotateText(source);
    const position = clampCursor(before.motion, cursor);
    const cursorRect = rangeForOffsets(
      source,
      before,
      position,
      position + 1,
    )?.getBoundingClientRect();
    const bounds = scroller.getBoundingClientRect();
    const delta = Math.round(bounds.height * fraction);
    const scrolledFrom = scroller.scrollTop;
    scroller.scrollTop += delta;
    const leftover = delta - (scroller.scrollTop - scrolledFrom);
    const sourceRect = source.getBoundingClientRect();
    const x = cursorRect ? cursorRect.left + 1 : sourceRect.left + 1;
    const y = (cursorRect ? cursorRect.top + cursorRect.height / 2 : bounds.top + 16) + leftover;
    const stream = readAnnotateText(source);
    const target =
      y > sourceRect.bottom
        ? applyMotion(stream.motion, position, "bottom")
        : y < sourceRect.top
          ? applyMotion(stream.motion, position, "top")
          : offsetAtPoint(stream, x, Math.min(Math.max(y, bounds.top + 4), bounds.bottom - 4));
    if (target !== null) setCursor(clampCursor(stream.motion, target));
  };
  const focusSurface = () => rootRef.current?.focus({ preventScroll: true });

  const showReply = (index: number, position = 0) => {
    setReplyIndex(index);
    setCursor(position);
    setVisual(null);
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  };

  const close = () => {
    releasingFocusRef.current = true;
    onClose();
  };

  const finish = (send: boolean) => {
    if (annotations.length === 0) {
      toastManager.add({ type: "info", title: gt`Nothing to send yet` });
      return;
    }
    releasingFocusRef.current = true;
    if (!onFinish(annotations, send)) {
      releasingFocusRef.current = false;
      focusSurface();
    }
  };

  const editNote = (annotation: Annotation) =>
    setNote({
      target: { _tag: "edit", id: annotation.id },
      quote: annotation.selector.text,
      value: annotation.note,
    });

  /** Annotates the selection; with no selection, edits the note under the cursor. */
  const openNote = (underCursor: Annotation | null) => {
    if (!visual) {
      if (underCursor) editNote(underCursor);
      return;
    }
    if (!source) return;
    const { text, motion } = readAnnotateText(source);
    const range = selectionRange(motion, visual.anchor, clampCursor(motion, cursor), visual.mode);
    if (text.slice(range.start, range.end).trim().length === 0) return;
    setNote({
      target: { _tag: "new", ...range },
      quote: text.slice(range.start, range.end),
      value: "",
    });
  };

  const saveNote = (value: string) => {
    if (!note || replyMessageId === null) return;
    const { target } = note;
    if (target._tag === "edit") {
      updateAnnotations(threadKey, (current) =>
        current.map((annotation) =>
          annotation.id === target.id ? { ...annotation, note: value } : annotation,
        ),
      );
    } else {
      const created = createAnnotation({
        id: randomUUID(),
        messageId: replyMessageId,
        text: source ? readAnnotateText(source).text : "",
        start: target.start,
        end: target.end,
        note: value,
      });
      if (created._tag === "tooLong") {
        toastManager.add({ type: "warning", title: gt`Selection is too long to cite` });
        return;
      }
      if (created._tag === "ok") {
        updateAnnotations(threadKey, (current) => [...current, created.annotation]);
        setCursor(target.start);
      }
      setVisual(null);
    }
    setNote(null);
    focusSurface();
  };

  const cancelNote = () => {
    setNote(null);
    focusSurface();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (note || event.nativeEvent.isComposing || target.closest("textarea, input")) return;
    // A focused header button keeps its own activation keys.
    if (target !== event.currentTarget && (event.key === "Enter" || event.key === " ")) return;
    const mod = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
    const consume = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === "Enter" && mod) {
      consume();
      finish(!event.shiftKey);
      return;
    }
    const page = pageKeyFraction(event);
    if (page !== null) {
      consume();
      movePage(page);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (confirmDiscard) {
      consume();
      setConfirmDiscard(false);
      if (event.key === "D") discardAnnotations(threadKey);
      return;
    }
    const motion = MOTION_KEYS[event.key];
    if (motion !== undefined) {
      consume();
      setCursor(applyMotion(readText(), cursor, motion));
      return;
    }
    const text = readText();
    const position = clampCursor(text, cursor);
    const underCursor =
      replyMessageId === null ? null : annotationAt(annotations, replyMessageId, position);
    switch (event.key) {
      case "Escape":
        consume();
        if (visual) setVisual(null);
        else close();
        return;
      case "v":
      case "V": {
        consume();
        const mode: VisualMode = event.key === "v" ? "char" : "line";
        setVisual(visual?.mode === mode ? null : { mode, anchor: visual?.anchor ?? position });
        return;
      }
      case "a":
      case "Enter":
        consume();
        openNote(underCursor);
        return;
      case "c":
        consume();
        if (underCursor) editNote(underCursor);
        return;
      case "d":
        consume();
        if (underCursor) {
          updateAnnotations(threadKey, (current) =>
            current.filter((annotation) => annotation.id !== underCursor.id),
          );
        }
        return;
      case "n":
      case "N": {
        consume();
        if (replyMessageId === null) return;
        const next = adjacentAnnotation(
          annotations,
          replyMessageId,
          position,
          event.key === "n" ? 1 : -1,
        );
        if (next) setCursor(next.start);
        return;
      }
      case "[":
      case "]": {
        consume();
        const next = currentIndex + (event.key === "]" ? 1 : -1);
        if (next >= 0 && next < replies.length) showReply(next);
        return;
      }
      case "D":
        consume();
        if (annotations.length > 0) setConfirmDiscard(true);
        return;
    }
  };

  const onMouseUp = () => {
    const selection = window.getSelection();
    if (!source || !selection || selection.rangeCount !== 1) return;
    const stream = readAnnotateText(source);
    if (selection.isCollapsed) {
      const offset = selection.anchorNode
        ? offsetForCaret(stream, selection.anchorNode, selection.anchorOffset)
        : null;
      if (offset !== null) {
        setCursor(clampCursor(stream.motion, offset));
        setVisual(null);
      }
      return;
    }
    const offsets = offsetsForRange(stream, selection.getRangeAt(0));
    if (!offsets) return;
    setVisual({ mode: "char", anchor: offsets.start });
    setCursor(Math.max(offsets.start, offsets.end - 1));
    selection.removeAllRanges();
    focusSurface();
  };

  const jumpTo = (annotation: Annotation) => {
    const index = replyOrder.indexOf(annotation.messageId);
    if (index === -1) return;
    if (index !== currentIndex) showReply(index, annotation.start);
    else {
      setCursor(annotation.start);
      setVisual(null);
    }
    focusSurface();
  };

  const modeLabel =
    visual?.mode === "char"
      ? gt({ context: "vim mode" })`Visual`
      : visual?.mode === "line"
        ? gt({ context: "vim mode" })`Visual line`
        : gt({ context: "vim mode" })`Normal`;
  const activeId =
    replyMessageId === null
      ? null
      : (annotationAt(annotations, replyMessageId, cursor)?.id ?? null);
  const hints: ReadonlyArray<readonly [string, string]> = [
    ["h j k l", gt`move`],
    ["w b e", gt`word`],
    ["0 $", gt`line start/end`],
    ["g G", gt`top/bottom`],
    ["^D ^U", gt`half page`],
    ["v V", gt`select`],
    ["a", gt`annotate`],
    ["n N", gt`next/previous note`],
    ["c d", gt`edit/delete note`],
    ["[ ]", gt`previous/next reply`],
    [isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+Enter", sendHint ?? gt`send`],
    [isMacPlatform(navigator.platform) ? "⌘⇧↵" : "Ctrl+Shift+Enter", secondaryHint],
    ["Esc", gt`close`],
  ];

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={gt`Annotate replies`}
      tabIndex={-1}
      data-annotate-mode="true"
      className="fixed inset-0 z-50 flex flex-col bg-background text-foreground outline-none"
      onKeyDown={onKeyDown}
    >
      <header className="flex items-center gap-3 border-b px-4 py-2 text-sm">
        <span className="font-medium">{title}</span>
        {reply && replies.length > 1 ? (
          <span className="text-muted-foreground">
            {gt`Reply ${{ current: currentIndex + 1 }} of ${{ total: replies.length }}`}
          </span>
        ) : null}
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs uppercase">
          {modeLabel}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <Button
            size="xs"
            variant="ghost"
            disabled={annotations.length === 0}
            onClick={() => setConfirmDiscard(true)}
          >
            {gt`Discard`}
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={annotations.length === 0}
            onClick={() => finish(false)}
          >
            {secondaryLabel}
          </Button>
          <Button size="xs" disabled={annotations.length === 0} onClick={() => finish(true)}>
            {sendLabel ?? gt`Send`}
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={gt`Close`} onClick={close}>
            <XIcon />
          </Button>
        </div>
      </header>
      {confirmDiscard ? (
        <div
          role="alert"
          className="flex items-center gap-3 border-b bg-destructive/8 px-4 py-2 text-sm"
        >
          <span>
            {gt`Discard all ${{ count: annotations.length }} annotations? Press D again to confirm.`}
          </span>
          <Button
            size="xs"
            variant="destructive"
            onClick={() => {
              discardAnnotations(threadKey);
              setConfirmDiscard(false);
              focusSurface();
            }}
          >
            {gt`Discard`}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setConfirmDiscard(false);
              focusSurface();
            }}
          >
            {gt`Keep`}
          </Button>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            ref={scrollerRef}
            data-annotate-scroller="true"
            className="min-h-0 flex-1 overflow-y-auto px-6 py-6 scrollbar-gutter-both"
          >
            {reply ? (
              <div
                key={reply.messageId}
                ref={setSource}
                data-annotate-source={reply.messageId}
                className="mx-auto w-full max-w-(--chat-content-max-width)"
                onMouseUp={onMouseUp}
              >
                <ChatMarkdown
                  key={reply.messageId}
                  text={reply.text}
                  cwd={undefined}
                  threadRef={threadRef}
                  environmentId={environmentId}
                  renderInsights
                  previewMarkdownFences
                  lineBreaks={shouldPreserveAssistantLineBreaks(reply.text)}
                />
              </div>
            ) : (
              <p className="mx-auto w-full max-w-(--chat-content-max-width) text-muted-foreground text-sm">
                {emptyText}
              </p>
            )}
          </div>
          {note ? (
            <NoteEditor
              key={note.target._tag === "edit" ? note.target.id : "new"}
              draft={note}
              onSave={saveNote}
              onCancel={cancelNote}
            />
          ) : null}
        </div>
        <aside
          aria-label={gt`Annotations`}
          className="hidden w-72 shrink-0 flex-col overflow-y-auto border-l md:flex"
        >
          <div className="px-3 py-2 font-medium text-muted-foreground text-xs">
            {gt`Annotations (${{ count: annotations.length }})`}
          </div>
          {ordered.map((annotation) => (
            <button
              key={annotation.id}
              type="button"
              className={cn(
                "flex flex-col gap-1 border-t px-3 py-2 text-left text-xs hover:bg-accent",
                annotation.id === activeId && "bg-accent",
              )}
              onClick={() => jumpTo(annotation)}
            >
              {replies.length > 1 ? (
                <span className="text-muted-foreground">
                  {gt`Reply ${{ number: replyOrder.indexOf(annotation.messageId) + 1 }}`}
                </span>
              ) : null}
              <span className="line-clamp-2 border-l-2 border-primary/60 pl-2 italic">
                {annotation.selector.text}
              </span>
              {annotation.note ? (
                <span className="line-clamp-3 whitespace-pre-wrap">{annotation.note}</span>
              ) : (
                <span className="text-muted-foreground">{gt`Quote only`}</span>
              )}
            </button>
          ))}
        </aside>
      </div>
      <footer className="flex flex-wrap gap-x-3 gap-y-1 border-t px-4 py-1.5 text-muted-foreground text-xs">
        {hints.map(([keys, label]) => (
          <span key={keys} className="flex items-center gap-1">
            <Kbd>{keys}</Kbd>
            {label}
          </span>
        ))}
      </footer>
    </div>,
    document.body,
  );
}

function NoteEditor({
  draft,
  onSave,
  onCancel,
}: {
  readonly draft: NoteDraft;
  readonly onSave: (value: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [value, setValue] = useState(draft.value);
  return (
    <div className="flex flex-col gap-2 border-t bg-muted/40 px-6 py-3">
      <p className="line-clamp-2 border-l-2 border-primary/60 pl-2 text-muted-foreground text-xs italic">
        {draft.quote}
      </p>
      <Textarea
        autoFocus
        rows={2}
        size="sm"
        aria-label={gt`Note`}
        placeholder={gt`Add a note (optional). Enter saves, Shift+Enter adds a line, Esc cancels.`}
        maxLength={ASSISTANT_CITATION_MAX_COMMENT_LENGTH}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        // Editing a note continues it: the caret starts at the end.
        onFocus={(event) => {
          const end = event.currentTarget.value.length;
          event.currentTarget.setSelectionRange(end, end);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            onSave(value);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      />
    </div>
  );
}
