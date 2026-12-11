// oxlint-disable t3code/no-mock-soup-in-tests -- Fork test written before upstream banned mocks; move to Story when it next changes.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import { isMacPlatform } from "@t3tools/shared/keybindingMatching";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import type { ComposerHandleRef } from "~/composerHandleContext";
import { render } from "../../../test/render";
import { AnnotateModeHost } from "./AnnotateMode";
import { openAnnotateMode } from "./annotateStore";

const REPLIES = [
  { messageId: "message-1", text: "An earlier reply." },
  {
    messageId: "message-2",
    text: "## Done\n\nHello world again.\n\n- first item\n- second item\n\n```ts\nconst x = 1;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nSecond paragraph",
  },
];

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useTimelineVisibleTurnItems: (() =>
    REPLIES.map((reply) => ({
      item: { type: "assistant_message", streaming: false, ...reply },
    }))) as never,
}));
function highlightText(name: string): string {
  const ranges = [...(CSS.highlights.get(name) ?? [])];
  return ranges.map((range) => range.toString()).join("");
}
const cursorText = () => highlightText("t3-annotate-cursor");
const selectionText = () => highlightText("t3-annotate-selection");

const threadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};

describe("AnnotateMode", () => {
  it("moves a drawn cursor over rendered markdown and cites the selection with a note", async () => {
    const composer = { insertTextAtEnd: vi.fn(() => true), submit: vi.fn(), focusAtEnd: vi.fn() };
    const composerRef = { current: composer } as unknown as ComposerHandleRef;
    openAnnotateMode(scopedThreadKey(threadRef));
    await using _screen = await render(
      <AnnotateModeHost threadRef={threadRef} composerRef={composerRef} />,
    );
    const dialog = page.getByRole("dialog", { name: "Annotate replies" });
    await expect.element(dialog).toHaveFocus();
    await expect.element(page.getByText("Hello world again.")).toBeVisible();
    await expect.poll(cursorText).toBe("D");
    await userEvent.keyboard("j");
    await expect.poll(cursorText).toBe("H");

    await userEvent.keyboard("v$");
    await expect.poll(selectionText).toBe("Hello world again.");
    await userEvent.keyboard("a");
    const note = page.getByRole("textbox", { name: "Note" });
    await expect.element(note).toHaveFocus();
    await userEvent.keyboard("nice{Enter}");
    await expect.element(page.getByText("nice", { exact: true })).toBeInTheDocument();

    const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.keyboard(`{${mod}>}{Shift>}{Enter}{/Shift}{/${mod}}`);
    expect(composer.submit).not.toHaveBeenCalled();
    expect(composer.insertTextAtEnd).toHaveBeenCalledTimes(1);
    const [text] = composer.insertTextAtEnd.mock.calls[0] as unknown as [string];
    expect(collectAssistantCitations(text).map(({ citation }) => citation)).toEqual([
      expect.objectContaining({
        version: 1,
        ...threadRef,
        messageId: MessageId.make("message-2"),
        text: "Hello world again.",
        start: 5,
        end: 23,
        prefix: "Done ",
        comment: "nice",
      }),
    ]);
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("selects a whole table row with V and edits a note with c", async () => {
    const composer = { insertTextAtEnd: vi.fn(() => true), submit: vi.fn(), focusAtEnd: vi.fn() };
    const composerRef = { current: composer } as unknown as ComposerHandleRef;
    openAnnotateMode(scopedThreadKey(threadRef));
    await using _screen = await render(
      <AnnotateModeHost threadRef={threadRef} composerRef={composerRef} />,
    );
    await expect.poll(cursorText).toBe("D");
    await userEvent.keyboard("Gk");
    await expect.poll(cursorText).toBe("1");
    await userEvent.keyboard("$");
    await expect.poll(cursorText).toBe("2");
    await userEvent.keyboard("V");
    await expect.poll(selectionText).toMatch(/^1\s*2$/);
    await userEvent.keyboard("a");
    await userEvent.keyboard("row{Enter}");
    await expect.element(page.getByText("row", { exact: true })).toBeInTheDocument();

    await userEvent.keyboard("0c");
    const note = page.getByRole("textbox", { name: "Note" });
    await expect.element(note).toHaveValue("row");
    await userEvent.keyboard("!{Enter}");
    await expect.element(page.getByText("row!", { exact: true })).toBeInTheDocument();
  });
});
