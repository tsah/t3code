import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { registerCommands } from "../../shortcuts/dispatcher";

/** Fork-only: `inbox.open` opens the Inbox, and on the Inbox goes back to where the user was. */
export function InboxShortcutHost() {
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the shortcut with the app keydown dispatcher while mounted
  useEffect(
    () =>
      registerCommands({
        "inbox.open": (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (router.state.location.pathname === "/inbox") router.history.back();
          else void router.navigate({ to: "/inbox" });
        },
      }),
    [router],
  );
  return null;
}
