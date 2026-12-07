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
  { messageId: "message-2", text: "Hello world again.\n\nSecond paragraph" },
];

vi.mock(import("../../state/entities"), () => ({
  useTimelineVisibleTurnItems: (() =>
    REPLIES.map((reply) => ({
      item: { type: "assistant_message", streaming: false, ...reply },
    }))) as never,
}));
// Plain paragraphs keep the test off the markdown pipeline; offsets still come from the DOM.
vi.mock(import("../../components/ChatMarkdown"), () => ({
  default: (({ text }: { text: string }) => (
    <div>
      {text.split("\n\n").map((paragraph) => (
        <p key={paragraph}>{paragraph}</p>
      ))}
    </div>
  )) as never,
}));

const threadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};

describe("AnnotateMode", () => {
  it("turns a keyboard selection and note into a citation in the composer", async () => {
    const composer = { insertTextAtEnd: vi.fn(() => true), submit: vi.fn(), focusAtEnd: vi.fn() };
    const composerRef = { current: composer } as unknown as ComposerHandleRef;
    openAnnotateMode(scopedThreadKey(threadRef));
    await using _screen = await render(
      <AnnotateModeHost threadRef={threadRef} composerRef={composerRef} />,
    );
    const dialog = page.getByRole("dialog", { name: "Annotate replies" });
    await expect.element(dialog).toHaveFocus();
    await expect.element(page.getByText("Hello world again.")).toBeVisible();

    await userEvent.keyboard("wv$a");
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
      {
        version: 1,
        ...threadRef,
        messageId: MessageId.make("message-2"),
        text: "world again.",
        start: 6,
        end: 18,
        prefix: "Hello ",
        suffix: " Second paragraph",
        comment: "nice",
      },
    ]);
    await expect.element(dialog).not.toBeInTheDocument();
  });
});
