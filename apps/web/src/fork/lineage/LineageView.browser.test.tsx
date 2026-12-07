import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { Dialog } from "../../components/ui/dialog";
import { makeThreadFixture } from "../../test-fixtures";
import { LineageTreePanel } from "./LineageView";

const ENV = EnvironmentId.make("environment-test");

it("walks the tree with vim keys and opens the focused thread on Enter", async () => {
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
  ];
  const onOpenThread = vi.fn();
  await using screen = await render(
    <Dialog open>
      <LineageTreePanel
        environmentId={ENV}
        threads={threads}
        links={[
          {
            childThreadId: id("launched"),
            parentThreadId: id("child"),
            kind: "launched",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ]}
        initialFocusId={id("child")}
        onOpenThread={onOpenThread}
      />
    </Dialog>,
  );

  const item = (name: string) => screen.getByRole("treeitem", { name: new RegExp(name) });
  await expect.element(item("Subagent thread")).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("tree")).toHaveFocus();

  await userEvent.keyboard("j");
  await expect.element(item("Launched thread")).toHaveAttribute("aria-selected", "true");

  await userEvent.keyboard("hhh");
  await expect.element(item("Root thread")).toHaveAttribute("aria-selected", "true");

  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(item("Subagent thread")).not.toBeInTheDocument();

  await userEvent.keyboard("l{ArrowDown}{Enter}");
  expect(onOpenThread).toHaveBeenCalledWith("child");
});
