import type { useGT } from "gt-react";
import { HighlighterIcon } from "lucide-react";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "~/components/CommandPalette.logic";
import { openAnnotateMode } from "./annotateStore";

export function annotatePaletteItem(
  threadKey: string,
  gt: ReturnType<typeof useGT>,
): CommandPaletteActionItem {
  return {
    kind: "action",
    value: "annotate-replies",
    title: gt`Annotate replies`,
    searchTerms: ["annotate", "quote", "cite", "comment", "review", "reply", "vim"],
    icon: <HighlighterIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "thread.annotate",
    run: async () => {
      openAnnotateMode(threadKey);
    },
  };
}
