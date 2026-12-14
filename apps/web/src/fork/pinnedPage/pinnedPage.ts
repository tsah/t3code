/**
 * Fork-only: one page reopened with `pinnedPage.open` in the open thread's browser; a tab already
 * showing it is focused instead of opening another. A pin or unpin on this device wins over the
 * thread environment's `forkPinnedPageUrl` setting, which keeps private hosts out of the code.
 */
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { openUrlInPreview, type OpenPreviewMutation } from "../../browser/openFileInPreview";
import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import {
  previewNavStatus,
  readThreadPreviewState,
  setActivePreviewTab,
} from "../../previewStateStore";
import { rightPanelHostRef, useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";

export const PINNED_PAGE_STORAGE_KEY = "t3code:fork:pinned-page-url";

/** This device's choice: null when none, "" when it unpinned, else the pinned URL. */
export const PinnedPageUrl = Schema.NullOr(Schema.String);

/** `null` unpins, which also hides the environment's default on this device. */
export const setPinnedPageUrl = (url: string | null): void =>
  writeLocalStorageValue(PINNED_PAGE_STORAGE_KEY, url ?? "", null, PinnedPageUrl);

/** The page to show: this device's choice, else the environment's default. */
export function resolvePinnedPageUrl(
  local: string | null,
  environmentDefault: string | undefined,
): string | null {
  if (local !== null) return local === "" ? null : local;
  return environmentDefault === undefined || environmentDefault === "" ? null : environmentDefault;
}

const environmentPinnedPageUrl = (environmentId: EnvironmentId | null): string | undefined =>
  environmentId === null
    ? undefined
    : (appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.forkPinnedPageUrl ??
      undefined);

export const readPinnedPageUrl = (environmentId: EnvironmentId | null): string | null =>
  resolvePinnedPageUrl(
    readLocalStorageValue(PINNED_PAGE_STORAGE_KEY, null, PinnedPageUrl),
    environmentPinnedPageUrl(environmentId),
  );

/** Whether a tab at `tabUrl` shows the pinned page: same origin, at or below its path. */
export function showsPinnedPage(tabUrl: string, pinnedUrl: string): boolean {
  if (!URL.canParse(tabUrl) || !URL.canParse(pinnedUrl)) return false;
  const tab = new URL(tabUrl);
  const pinned = new URL(pinnedUrl);
  if (tab.origin !== pinned.origin) return false;
  const path = pinned.pathname.replace(/\/+$/, "");
  return tab.pathname === path || tab.pathname.startsWith(`${path}/`);
}

const tabUrl = (ref: ScopedThreadRef, tabId: string): string | null => {
  const state = readThreadPreviewState(ref);
  const status = previewNavStatus(
    state.sessions[tabId] ?? null,
    state.desktopByTabId[tabId] ?? null,
  );
  return status._tag === "Idle" ? null : status.url;
};

/** The URL of the browser tab showing in this thread's panel, for pinning. */
export function activeBrowserUrl(threadRef: ScopedThreadRef): string | null {
  const ref = rightPanelHostRef(threadRef);
  const tabId = readThreadPreviewState(ref).activeTabId;
  return tabId === null ? null : tabUrl(ref, tabId);
}

/** Focuses a tab already showing the pinned page, or opens it in a new tab. */
export async function openPinnedPage<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly url: string;
  readonly openPreview: OpenPreviewMutation<E>;
}) {
  const ref = rightPanelHostRef(input.threadRef);
  const state = readThreadPreviewState(ref);
  const existing = Object.keys(state.sessions).find((tabId) => {
    if (state.closingTabIds.has(tabId)) return false;
    const url = tabUrl(ref, tabId);
    return url !== null && showsPinnedPage(url, input.url);
  });
  if (existing !== undefined) {
    setActivePreviewTab(ref, existing);
    useRightPanelStore.getState().openBrowser(ref, existing);
    return "focused" as const;
  }
  return openUrlInPreview({
    threadRef: input.threadRef,
    url: input.url,
    openPreview: input.openPreview,
  });
}
