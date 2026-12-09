/** Fork-only: the sidebar's Inbox button, with the number of cards waiting on the user. */
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { InboxIcon } from "lucide-react";

import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../../components/ui/sidebar";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentQueryDataAtom } from "../../state/query";
import { useInboxClock } from "./inboxClock";
import { forkInboxList } from "./inboxState";
import { waitingCount } from "./inboxView";

function WaitingBadge({ environmentId }: { environmentId: EnvironmentId }) {
  const list = useAtomValue(environmentQueryDataAtom(forkInboxList({ environmentId, input: {} })));
  const nowMs = useInboxClock();
  const count = list === null ? 0 : waitingCount(list.entries, nowMs);
  if (count === 0) return null;
  return (
    <span className="pointer-events-none absolute -top-0.5 -right-0.5 flex min-w-4 items-center justify-center rounded-full bg-warning px-1 font-medium text-3xs text-warning-foreground leading-4">
      {count > 9 ? "9+" : count}
    </span>
  );
}

export function InboxSidebarItem({ onNavigate }: { onNavigate: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const label = gt`Inbox`;
  return (
    <SidebarMenuItem className="relative shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            onClick={() => {
              onNavigate();
              void navigate({ to: "/inbox" });
            }}
            size="icon"
          >
            <InboxIcon />
          </SidebarMenuButton>
        }
        label={label}
      />
      {environmentId === null ? null : <WaitingBadge environmentId={environmentId} />}
    </SidebarMenuItem>
  );
}
