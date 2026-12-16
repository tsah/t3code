import * as NodeBuffer from "node:buffer";
import type { ForkInboxItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { SourceControlDrivers } from "../../sourceControl/builtInDrivers.ts";
import { sourceControlDefinitions } from "../../sourceControl/sourceControlDefinitions.ts";

// Match the PR renderer's raw/blob normalization. A repository hint alone does not
// constrain GitHub raw reads, so check the destination against the card's PR links.
export function inboxImageTarget(item: Pick<ForkInboxItem, "body" | "links">, url: string) {
  const original = URL.parse(url);
  if (
    !original ||
    original.username ||
    original.password ||
    original.port ||
    original.search ||
    original.hash ||
    !item.body.includes("](" + url + ")")
  )
    return null;
  const media = sourceControlDefinitions.mediaUrl(url);
  if (!media || media.definition.kind !== "github") return null;
  const target = new URL(media.fetchUrl);
  const match = /^\/([\w.-]+\/[\w.-]+)\/[^/]+\/.+\.(png|jpe?g|gif|webp)$/i.exec(target.pathname);
  const repository = match?.[1];
  if (
    !repository ||
    target.origin !== "https://raw.githubusercontent.com" ||
    /%2f|%5c/i.test(target.pathname)
  )
    return null;
  const linked = item.links.some(
    (link) =>
      URL.parse(link.url)?.origin === "https://github.com" &&
      sourceControlDefinitions.parseChangeRequestUrl(link.url)?.link.repository.toLowerCase() ===
        repository.toLowerCase(),
  );
  return linked ? { repository, url: media.fetchUrl } : null;
}

export const readInboxImage = Effect.fn("ForkInbox.readImage")(
  function* (item: ForkInboxItem, url: string) {
    const target = inboxImageTarget(item, url);
    if (!target) return null;
    const drivers = yield* Effect.serviceOption(SourceControlDrivers);
    if (drivers._tag === "None") return null;
    const media = sourceControlDefinitions.mediaUrl(target.url);
    if (!media) return null;
    const fetchMedia = (yield* drivers.value.get(media.definition.kind))?.fetchMedia;
    if (!fetchMedia) return null;
    const response = yield* fetchMedia({ ...target, headers: {} });
    if (response?.status !== 200) return null;
    const type = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (!type || !/^image\/(png|jpeg|gif|webp)$/.test(type)) return null;
    let length = 0;
    const chunks = yield* response.stream.pipe(
      Stream.takeUntil((chunk) => (length += chunk.byteLength) > 4 * 1024 * 1024),
      Stream.runCollect,
    );
    if (!length || length > 4 * 1024 * 1024) return null;
    return `data:${type};base64,${NodeBuffer.Buffer.concat(Array.from(chunks)).toString("base64")}`;
  },
  Effect.scoped,
  Effect.timeout("12 seconds"),
  Effect.orElseSucceed(() => null),
);
