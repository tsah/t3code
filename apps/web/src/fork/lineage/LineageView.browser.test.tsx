import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { Dialog } from "../../components/ui/dialog";
import { makeThreadFixture } from "../../test-fixtures";
import { lineageKey } from "./lineageTree";
import { LineageTreePanel } from "./LineageView";

const ENV = EnvironmentId.make("environment-test");
const PUFFIN = EnvironmentId.make("puffin-env");

it("walks the tree across hosts, opens on Enter, and moves a thread with m then p", async () => {
  const id = (value: string) => ThreadId.make(value);
  const threads = [
    makeThreadFixture({ id: id("root"), title: "Root thread" }),
    makeThreadFixture({
      id: id("child"),
      title: "Subagent thread",
      lineage: {
        rootThreadId: id("root"),
        parentThreadId: id("root"),
        relationshipToParent: "subagent",
      },
    }),
    makeThreadFixture({ id: id("launched"), title: "Launched thread" }),
    makeThreadFixture({ id: id("loose"), title: "Loose thread" }),
    makeThreadFixture({
      id: id("remote"),
      environmentId: PUFFIN,
      title: "Remote thread",
      delegatedFrom: { environmentId: ENV, threadId: id("root"), title: "Root thread" },
    }),
  ];
  const onOpenThread = vi.fn();
  const onReparent = vi.fn(() => Promise.resolve({ ok: true as const }));
  await using screen = await render(
    <Dialog open>
      <LineageTreePanel
        threads={threads}
        links={
          new Map([
            [
              ENV,
              [
                {
                  childThreadId: id("launched"),
                  parentThreadId: id("child"),
                  kind: "launched" as const,
                  createdAt: "2026-01-01T00:00:00.000Z",
                },
              ],
            ],
          ])
        }
        hostLabels={
          new Map([
            [ENV, "albatross"],
            [PUFFIN, "puffin"],
          ])
        }
        initialFocusKey={lineageKey(ENV, id("child"))}
        onOpenThread={onOpenThread}
        onReparent={onReparent}
      />
    </Dialog>,
  );

  const item = (name: string) => screen.getByRole("treeitem", { name: new RegExp(name) });
  await expect.element(item("Subagent thread")).toHaveAttribute("aria-selected", "true");
  // The view opens typing into the filter; Tab moves to the tree keys.
  await expect
    .element(screen.getByRole("textbox", { name: "Filter threads by title or host" }))
    .toHaveFocus();
  // Arrows move and fold the tree while typing.
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(item("Launched thread")).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(item("Subagent thread")).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Tab}");
  await expect.element(screen.getByRole("tree")).toHaveFocus();
  // Threads come from two hosts, so each row names its own; delegation crosses hosts.
  await expect.element(item("Remote thread").getByText("puffin")).toBeInTheDocument();
  await expect.element(item("Remote thread")).toHaveAttribute("aria-level", "2");

  await userEvent.keyboard("j");
  await expect.element(item("Launched thread")).toHaveAttribute("aria-selected", "true");

  await userEvent.keyboard("hhh");
  await expect.element(item("Root thread")).toHaveAttribute("aria-selected", "true");

  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(item("Subagent thread")).not.toBeInTheDocument();

  await userEvent.keyboard("l{ArrowDown}{Enter}");
  expect(onOpenThread).toHaveBeenCalledWith({ environmentId: ENV, threadId: "child" });

  // Pick up the loose thread, go to the root and attach it there.
  await userEvent.keyboard("kk");
  await expect.element(item("Loose thread")).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("m");
  await expect.element(item("Loose thread")).toHaveAttribute("data-moving", "true");
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      "Moving “Loose thread”: go to its new parent and press p or Enter, or press - to make it top level. Esc cancels.",
    );
  await userEvent.keyboard("jp");
  expect(onReparent).toHaveBeenCalledWith({
    environmentId: ENV,
    childThreadId: "loose",
    parentThreadId: "root",
  });
  await expect.element(item("Loose thread")).toHaveAttribute("aria-level", "2");
  await expect.element(item("Loose thread").getByText("attached")).toBeInTheDocument();
  await expect.element(item("Loose thread")).toHaveAttribute("aria-selected", "true");
  expect(onOpenThread).toHaveBeenCalledTimes(1);

  // A subagent keeps its upstream parent, and the view says why.
  await userEvent.keyboard("k");
  await expect.element(item("Subagent thread")).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("m");
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      "“Subagent thread” is a subagent, fork or delegated thread. That parent decides what stopping a thread stops, so it cannot change here.",
    );
  expect(onReparent).toHaveBeenCalledTimes(1);
});

it("folds settled threads into one row and keeps the current thread folded", async () => {
  const id = (value: string) => ThreadId.make(value);
  const child = (value: string) =>
    makeThreadFixture({
      id: id(value),
      title: `Settled ${value}`,
      settledOverride: "settled",
      lineage: {
        rootThreadId: id("root"),
        parentThreadId: id("root"),
        relationshipToParent: "fork",
      },
    });
  await using screen = await render(
    <Dialog open>
      <LineageTreePanel
        threads={[
          makeThreadFixture({ id: id("root"), title: "Root thread" }),
          child("a"),
          child("b"),
        ]}
        links={new Map()}
        hostLabels={new Map([[ENV, "albatross"]])}
        initialFocusKey={lineageKey(ENV, id("root"))}
        onOpenThread={vi.fn()}
        onReparent={vi.fn(() => Promise.resolve({ ok: true as const }))}
      />
    </Dialog>,
  );
  const item = (name: string) => screen.getByRole("treeitem", { name: new RegExp(name) });
  await expect.element(item("Root thread")).toHaveAttribute("aria-expanded", "false");
  await expect
    .element(screen.getByRole("textbox", { name: "Filter threads by title or host" }))
    .toHaveFocus();
  await userEvent.keyboard("{Tab}l{ArrowDown}");
  await expect.element(item("2 settled")).toHaveAttribute("aria-selected", "true");
  await expect.element(item("Settled a")).not.toBeInTheDocument();
  await userEvent.keyboard("{Enter}");
  await expect.element(item("Settled a")).toHaveAttribute("aria-level", "3");
});

it("counts threads that need you in the header", async () => {
  const id = (value: string) => ThreadId.make(value);
  await using screen = await render(
    <Dialog open>
      <LineageTreePanel
        threads={[
          makeThreadFixture({ id: id("asks"), title: "Asks thread", hasPendingApprovals: true }),
          makeThreadFixture({ id: id("quiet"), title: "Quiet thread" }),
        ]}
        links={new Map()}
        hostLabels={new Map([[ENV, "albatross"]])}
        initialFocusKey={null}
        onOpenThread={vi.fn()}
        onReparent={vi.fn(() => Promise.resolve({ ok: true as const }))}
      />
    </Dialog>,
  );
  await expect.element(screen.getByText("1 needs you")).toBeVisible();
});
