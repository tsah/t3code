import { createRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { CardDetail } from "./InboxPage";
import { entry } from "../../../test/inboxFixtures";

it.each(["info", "report", "login"] as const)(
  "comments on a threadless %s without replacing its acknowledgment",
  async (kind) => {
    const send = vi.fn(),
      dismiss = vi.fn(),
      noop = () => {};
    const card = entry("Update", {
      kind: kind === "login" ? "login" : "info",
      category: kind,
      options: [],
      body:
        kind === "report"
          ? [
              "Requests go through the cache.",
              "",
              "```mermaid",
              "flowchart LR",
              "Browser --> Cache --> Server",
              "```",
              "",
              "```ts",
              "const ttlSeconds = 60;",
              "```",
            ].join("\n")
          : "",
      login: kind === "login" ? { url: "https://example.org/", code: "EXAMPLE" } : null,
    });
    const ref = createRef<HTMLTextAreaElement>();
    function Card() {
      const [comment, setComment] = useState("");
      return (
        <div tabIndex={-1}>
          <CardDetail
            entry={card}
            selectedOptionId={null}
            comment={comment}
            error={null}
            busy={false}
            commentRef={ref}
            onPick={noop}
            onComment={setComment}
            onSend={send}
            onSkip={noop}
            onDismiss={dismiss}
            onOpenThread={null}
            onAnnotate={null}
            recorded={false}
            onRecord={noop}
            snoozedUntil={null}
            snoozeMenuOpen={false}
            onSnooze={noop}
            onSnoozeChoice={noop}
            dismissMenu={null}
            dismissNote=""
            onDismissReason={noop}
            onDismissNote={noop}
            onDismissFinish={noop}
            onDismissCancel={noop}
          />
        </div>
      );
    }
    await using screen = await render(<Card />);
    if (kind === "login")
      await expect.element(screen.getByRole("link", { name: /approval page/ })).toBeVisible();
    if (kind === "report") {
      const diagram = screen.getByRole("button", { name: "Expand diagram" });
      await expect.element(diagram).toBeVisible();
      await expect.element(screen.getByText("Cache", { exact: true })).toBeVisible();
      await expect.element(screen.getByText(/ttlSeconds/).first()).toBeVisible();
      await screen.getByRole("button", { name: "Show code", exact: true }).click();
      await expect
        .element(screen.getByRole("button", { name: "Show diagram", exact: true }))
        .toBeVisible();
      await screen.getByRole("button", { name: "Show diagram", exact: true }).click();
      await expect.element(diagram).toBeVisible();
      expect(send).not.toHaveBeenCalled();
      expect(dismiss).not.toHaveBeenCalled();
    }
    const box = screen.getByRole("textbox");
    await box.click();
    await userEvent.keyboard(
      "Why?{Control>}{Enter}{/Control}{Shift>}{Meta>}{Enter}{/Meta}{/Shift}{Escape}",
    );
    expect(send.mock.calls).toEqual([[true], [false]]);
    await expect.element(box).not.toHaveFocus();
    await screen
      .getByRole("button", {
        name: kind === "login" ? /Dismiss/ : kind === "report" ? /Read/ : /Got it/,
      })
      .click();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(2);
  },
);
