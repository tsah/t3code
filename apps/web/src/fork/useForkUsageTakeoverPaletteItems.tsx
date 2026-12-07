/* oxlint-disable t3code/no-untranslated-copy -- Fork-only UI: kept out of upstream's i18n catalogs so the fork rebases cheaply. */
/** Fork-only: the open thread's usage-limit takeover override, as command palette rows. */
import {
  type EnvironmentId,
  type ForkUsageTakeoverThreadMode,
  forkUsageTakeoverEnabledFor,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { ArrowRightLeftIcon } from "lucide-react";

import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "../components/CommandPalette.logic";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

const MODES: ReadonlyArray<{ readonly mode: ForkUsageTakeoverThreadMode; readonly title: string }> =
  [
    { mode: "inherit", title: "Follow the global setting" },
    { mode: "on", title: "On for this thread" },
    { mode: "off", title: "Off for this thread" },
  ];

// No thread on screen reads nothing rather than an environment's settings.
const takeoverStateAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) =>
    environmentId === null
      ? null
      : {
          settings: get(serverEnvironment.settingsValueAtom(environmentId)),
          canWrite: get(serverEnvironment.updateSettings.permissionAtom(environmentId)),
        },
  ),
);

export function useForkUsageTakeoverPaletteItems(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<CommandPaletteSubmenuItem> {
  const environmentId = threadRef?.environmentId ?? null;
  const state = useAtomValue(takeoverStateAtom(environmentId));
  const save = useAtomCommand(serverEnvironment.updateSettings, "Set usage-limit takeover");
  const settings = state?.settings;
  if (threadRef === null || environmentId === null || !settings || state?.canWrite !== true)
    return [];

  const takeover = settings.forkUsageTakeover;
  const current = takeover?.threads?.[threadRef.threadId] ?? "inherit";
  const enabled = forkUsageTakeoverEnabledFor(takeover, threadRef.threadId);
  const value = "fork:usage-takeover";
  return [
    {
      kind: "submenu",
      value,
      searchTerms: ["usage limit", "takeover", "fallback", "provider", "switch"],
      title: "Usage-limit takeover",
      description: enabled ? "On for this thread" : "Off for this thread",
      icon: <ArrowRightLeftIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <ArrowRightLeftIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value,
          label: "Usage-limit takeover",
          items: MODES.map(({ mode, title }): CommandPaletteActionItem => ({
            kind: "action",
            value: `${value}:${mode}`,
            searchTerms: [],
            title,
            icon: null,
            checked: current === mode,
            run: async () => {
              await save({
                environmentId,
                input: {
                  patch: { forkUsageTakeover: { threads: { [threadRef.threadId]: mode } } },
                },
              });
            },
          })),
        },
      ],
    },
  ];
}
