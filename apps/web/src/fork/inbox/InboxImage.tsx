import { Atom } from "effect/reactivity";
import { useAtomValue } from "@effect/atom-react";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { ForkInboxEntry } from "@t3tools/contracts";
import { createContext, type ReactNode } from "react";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentQueryDataAtom } from "../../state/query";
import { forkInboxImage } from "./inboxState";

const noImage = Atom.make<string | null>(null);
export const InboxImageContext = createContext<ForkInboxEntry | null>(null);

export function isInboxImage(entry: ForkInboxEntry, fetchUrl: string) {
  const target = new URL(fetchUrl);
  if (target.origin !== "https://raw.githubusercontent.com") return false;
  const repository = target.pathname.split("/").slice(1, 3).join("/").toLowerCase();
  return entry.item.links.some(
    ({ url }) =>
      URL.parse(url)?.origin === "https://github.com" &&
      sourceControlClients.parseChangeRequestUrl(url)?.link.repository.toLowerCase() === repository,
  );
}

export function InboxImage({
  entry,
  url,
  children,
}: {
  entry: ForkInboxEntry;
  url: string;
  children: (src: string) => ReactNode;
}) {
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const image = useAtomValue(
    environmentId === null
      ? noImage
      : environmentQueryDataAtom(
          forkInboxImage({
            environmentId,
            input: { environmentId: entry.environmentId, id: entry.item.id, url },
          }),
        ),
  );
  // Without the server's copy, the browser loads it: a public image needs no sign-in.
  return children(image ?? url);
}
