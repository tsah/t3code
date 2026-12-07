/* oxlint-disable t3code/no-untranslated-copy -- Fork-only UI: kept out of upstream's i18n catalogs so the fork rebases cheaply. */
/** Fork-only: palette rows and notices for the desktop app's local self-update. */
import type { DesktopUpdateState } from "@t3tools/contracts";
import { DownloadIcon, RefreshCwIcon } from "lucide-react";
import { useEffect } from "react";

import {
  type CommandPaletteActionItem,
  ITEM_ICON_CLASS,
} from "../../components/CommandPalette.logic";
import { installLocalUpdate } from "../../components/sidebar/SidebarUpdatePill";
import { toastManager } from "../../components/ui/toast";
import { stackedThreadToast } from "../../components/ui/toastHelpers";
import { useDesktopUpdateState } from "../../state/desktopUpdate";

function updateLabel(state: DesktopUpdateState): string {
  const version = state.downloadedVersion ?? state.availableVersion ?? "";
  const subject = state.releaseNotes[0]?.items[0];
  return subject === undefined ? version : `${version} ${subject}`;
}

function toastCheckResult(state: DesktopUpdateState) {
  const toast = (() => {
    switch (state.status) {
      case "up-to-date":
      case "idle":
        return { type: "success" as const, title: "The fork app is up to date" };
      case "available":
        return { type: "info" as const, title: `Fork update available: ${updateLabel(state)}` };
      case "downloading":
        return { type: "info" as const, title: `Building fork update ${updateLabel(state)}` };
      case "downloaded":
        return { type: "success" as const, title: `Fork update ready: ${updateLabel(state)}` };
      default:
        return {
          type: "error" as const,
          title: "Fork update check",
          description: state.message ?? "Updates are not available in this build.",
        };
    }
  })();
  toastManager.add(stackedThreadToast(toast));
}

export function useForkSelfUpdatePaletteItems(): ReadonlyArray<CommandPaletteActionItem> {
  const state = useDesktopUpdateState();
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (!bridge || !state?.enabled) return [];

  const items: CommandPaletteActionItem[] = [
    {
      kind: "action",
      value: "action:fork-check-updates",
      searchTerms: ["update", "fork", "build", "upgrade", "version"],
      title: "Check for fork updates",
      icon: <RefreshCwIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const result = await bridge.checkForUpdate();
        toastCheckResult(result.state);
      },
    },
  ];
  if (state.status === "downloaded" && state.downloadedVersion !== null) {
    const version = state.downloadedVersion;
    items.unshift({
      kind: "action",
      value: "action:fork-install-update",
      searchTerms: ["update", "fork", "restart", "install", "upgrade"],
      title: `Restart to install fork update (${updateLabel(state)})`,
      icon: <DownloadIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await installLocalUpdate(bridge, undefined, version);
      },
    });
  }
  return items;
}

/** Toasts once when a background fork build finishes or fails. */
export function ForkSelfUpdateNotices() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the desktop updater's state stream for build transitions
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    let previous: DesktopUpdateState["status"] | null = null;
    return bridge.onUpdateState((state) => {
      const wasBuilding = previous === "downloading";
      previous = state.status;
      if (!wasBuilding) return;
      if (state.status === "downloaded") {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: `Fork update ready: ${updateLabel(state)}`,
            description: "Restart from the update button or the command palette to install it.",
          }),
        );
      } else if (state.status === "error") {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Fork update build failed",
            description: state.message ?? "See ~/dev/t3code-fork-home/selfupdate.log",
          }),
        );
      }
    });
  }, []);
  return null;
}
