import { useGT } from "gt-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Kbd } from "~/components/ui/kbd";

import type { ReplyOnScreen } from "./annotate.logic";

const KEYS = "123456789";

/** Numbers the replies on screen; a digit picks one, Enter the bottom one, Esc cancels. */
export function ReplyPicker(props: {
  readonly replies: ReadonlyArray<ReplyOnScreen>;
  readonly onPick: (messageId: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const rootRef = useRef<HTMLDivElement>(null);
  const replies = props.replies.slice(0, KEYS.length);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes keyboard focus while the picker is up, like a dialog
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const index = KEYS.indexOf(event.key);
    const choice =
      event.key === "Enter" ? replies.at(-1) : index === -1 ? undefined : replies[index];
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    } else if (choice !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      props.onPick(choice.messageId);
    }
  };

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={gt`Pick a reply to annotate`}
      tabIndex={-1}
      data-annotate-picker="true"
      className="fixed inset-0 z-50 bg-background/30 outline-none"
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        event.preventDefault();
        props.onCancel();
      }}
    >
      {replies.map((reply, index) => (
        <div
          key={reply.messageId}
          className="pointer-events-none fixed rounded-lg border-2 border-primary/60 bg-primary/5"
          style={{
            top: Math.max(reply.top, 0),
            left: reply.left - 8,
            width: reply.right - reply.left + 16,
            height: Math.min(reply.bottom, window.innerHeight) - Math.max(reply.top, 0),
          }}
        >
          <span className="absolute left-1/2 top-2 -translate-x-1/2 rounded-md bg-primary px-2.5 py-1 font-mono text-lg font-semibold text-primary-foreground shadow-lg">
            {KEYS[index]}
          </span>
        </div>
      ))}
      <div className="fixed bottom-6 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-lg">
        <span>{gt`Annotate which reply?`}</span>
        <Kbd>1</Kbd>
        <span className="text-muted-foreground">–</span>
        <Kbd>{KEYS[replies.length - 1]}</Kbd>
        <span className="text-muted-foreground">{gt`pick`}</span>
        <Kbd>Enter</Kbd>
        <span className="text-muted-foreground">{gt`bottom one`}</span>
        <Kbd>Esc</Kbd>
        <span className="text-muted-foreground">{gt`cancel`}</span>
      </div>
    </div>,
    document.body,
  );
}
