import { describe, expect, it, vi } from "vite-plus/test";
import { deferStopToUnclaimedEscape } from "./escapeStop";

/** Window capture runs the shortcut handler, as `useChatShortcuts` does; `claim` is the composer's own key handling. */
function pressInComposer(
  init: KeyboardEventInit,
  claim?: (event: KeyboardEvent) => void,
): {
  stop: ReturnType<typeof vi.fn>;
  deferred: boolean[];
  event: KeyboardEvent;
  [Symbol.dispose]: () => void;
} {
  const editor = document.createElement("div");
  document.body.append(editor);
  const stop = vi.fn();
  const deferred: boolean[] = [];
  const onCapture = (event: KeyboardEvent) =>
    void deferred.push(deferStopToUnclaimedEscape(event, stop));
  const onEditorKey = (event: KeyboardEvent) => claim?.(event);
  window.addEventListener("keydown", onCapture, true);
  editor.addEventListener("keydown", onEditorKey);
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  editor.dispatchEvent(event);
  return {
    stop,
    deferred,
    event,
    [Symbol.dispose]: () => {
      window.removeEventListener("keydown", onCapture, true);
      editor.remove();
    },
  };
}

describe("deferStopToUnclaimedEscape", () => {
  it("stops on an Escape nothing else claimed", () => {
    using press = pressInComposer({ key: "Escape" });
    const { stop, deferred, event } = press;
    expect(deferred).toEqual([true]);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("lets the caller stop immediately when upstream already waited for bubbling", () => {
    const stop = vi.fn();
    const editor = document.createElement("div");
    document.body.append(editor);
    const onBubble = (event: KeyboardEvent) => {
      if (!deferStopToUnclaimedEscape(event, stop)) stop();
    };
    window.addEventListener("keydown", onBubble, { once: true });
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    editor.remove();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("yields to a menu or held send that prevents the Escape", () => {
    using press = pressInComposer({ key: "Escape" }, (event) => event.preventDefault());
    const { stop } = press;
    expect(stop).not.toHaveBeenCalled();
  });

  it("yields to a handler that stops propagation, and does not fire on the next Escape", () => {
    using press = pressInComposer({ key: "Escape" }, (event) => event.stopPropagation());
    const { stop } = press;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(stop).not.toHaveBeenCalled();
  });

  it("ignores IME composition and key repeat", () => {
    using composing = pressInComposer({ key: "Escape", isComposing: true });
    using repeated = pressInComposer({ key: "Escape", repeat: true });
    expect(composing.stop).not.toHaveBeenCalled();
    expect(repeated.stop).not.toHaveBeenCalled();
  });

  it("leaves other keys to the caller", () => {
    using press = pressInComposer({ key: "x", ctrlKey: true });
    const { stop, deferred } = press;
    expect(deferred).toEqual([false]);
    expect(stop).not.toHaveBeenCalled();
  });
});
