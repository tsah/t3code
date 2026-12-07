/**
 * Fork-only: the pure half of usage-limit takeover. Which instance takes over a limited thread,
 * on which model, which instances this chain of takeovers already used, and the message that
 * continues the work.
 */
import {
  isProviderAvailable,
  MessageId,
  type ModelSelection,
  type OrchestrationV2Run,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { createModelSelection, resolveSelectableModel } from "@t3tools/shared/model";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";

/**
 * The instances to try after `current`, in order. An explicit chain is read from the entry after
 * `current` and wraps to its start; an empty chain means every instance the server lists, in that
 * order. `current` itself is never a candidate.
 */
export function takeoverOrder(input: {
  readonly chain: ReadonlyArray<ProviderInstanceId>;
  readonly providers: ReadonlyArray<Pick<ServerProvider, "instanceId">>;
  readonly current: ProviderInstanceId;
}): ReadonlyArray<ProviderInstanceId> {
  const base = [
    ...new Set(
      input.chain.length > 0 ? input.chain : input.providers.map((entry) => entry.instanceId),
    ),
  ];
  const index = base.indexOf(input.current);
  const rotated = index === -1 ? base : [...base.slice(index + 1), ...base.slice(0, index)];
  return rotated.filter((id) => id !== input.current);
}

/** The same model when the instance offers it, else the instance's default, as prompt links do. */
function takeoverModelSelection(
  provider: Pick<ServerProvider, "instanceId" | "driver" | "models">,
  current: ModelSelection,
  currentDriver: ProviderDriverKind | null,
): ModelSelection | null {
  const same = resolveSelectableModel(provider.driver, current.model, provider.models);
  if (same !== null) {
    // Options are driver-specific; they carry over only to the same driver's same model.
    const keepOptions = currentDriver === provider.driver && same === current.model;
    return createModelSelection(provider.instanceId, same, keepOptions ? current.options : null);
  }
  const fallback = (provider.models.find((model) => model.isDefault) ?? provider.models[0])?.slug;
  return fallback === undefined ? null : createModelSelection(provider.instanceId, fallback);
}

export type TakeoverSkipReason =
  | "unknown"
  | "disabled"
  | "unauthenticated"
  | "not_ready"
  | "no_model"
  | "usage_limited"
  | "already_tried";

export interface TakeoverTarget {
  readonly provider: ServerProvider;
  readonly modelSelection: ModelSelection;
}

export interface TakeoverPick {
  readonly target: TakeoverTarget | null;
  readonly skipped: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly reason: TakeoverSkipReason;
  }>;
}

/** The first instance in order that is enabled, signed in, ready, and not itself out of usage. */
export function pickTakeoverTarget(input: {
  readonly chain: ReadonlyArray<ProviderInstanceId>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly current: ModelSelection;
  /** Instances this run of takeovers already used, the limited one included: no loops. */
  readonly tried: ReadonlySet<ProviderInstanceId>;
  /** Project overrides can turn an instance off for one project. */
  readonly enabledForProject: (instanceId: ProviderInstanceId) => boolean;
  readonly now: number;
}): TakeoverPick {
  const currentDriver =
    input.providers.find((entry) => entry.instanceId === input.current.instanceId)?.driver ?? null;
  const skipped: Array<TakeoverPick["skipped"][number]> = [];
  for (const instanceId of takeoverOrder({ ...input, current: input.current.instanceId })) {
    const provider = input.providers.find((entry) => entry.instanceId === instanceId);
    const reason = ((): TakeoverSkipReason | null => {
      if (input.tried.has(instanceId)) return "already_tried";
      if (provider === undefined) return "unknown";
      if (!provider.enabled || !input.enabledForProject(instanceId)) return "disabled";
      if (provider.auth.status === "unauthenticated") return "unauthenticated";
      if (
        !provider.installed ||
        !isProviderAvailable(provider) ||
        (provider.status !== "ready" && provider.status !== "warning")
      )
        return "not_ready";
      return null;
    })();
    if (reason !== null || provider === undefined) {
      skipped.push({ instanceId, reason: reason ?? "unknown" });
      continue;
    }
    const modelSelection = takeoverModelSelection(provider, input.current, currentDriver);
    if (modelSelection === null) {
      skipped.push({ instanceId, reason: "no_model" });
      continue;
    }
    if (exhaustedUsageWindow(provider, input.now, modelSelection.model) !== undefined) {
      skipped.push({ instanceId, reason: "usage_limited" });
      continue;
    }
    return { target: { provider, modelSelection }, skipped };
  }
  return { target: null, skipped };
}

/** The continuation message a takeover of `limitedRunId` sends; one per limited run. */
export const continuationMessageId = (threadId: ThreadId, limitedRunId: string) =>
  MessageId.make(`${continuationPrefix(threadId)}${limitedRunId}`);

const continuationPrefix = (threadId: ThreadId) => `fork-takeover:${threadId}:`;

/** The limited run a takeover continuation continued, or null for any other message. */
export function continuedRunId(threadId: ThreadId, messageId: string): string | null {
  const prefix = continuationPrefix(threadId);
  return messageId.startsWith(prefix) ? messageId.slice(prefix.length) : null;
}

/**
 * The instances this chain of takeovers already used: the limited run's, and, while that run was
 * itself a takeover's continuation, the run it continued. A message someone sends starts a new
 * chain, so it is where the walk stops.
 */
export function chainInstances(
  threadId: ThreadId,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "providerInstanceId" | "userMessageId">>,
  limited: Pick<OrchestrationV2Run, "id" | "providerInstanceId" | "userMessageId">,
): ReadonlySet<ProviderInstanceId> {
  const tried = new Set<ProviderInstanceId>();
  const seen = new Set<string>();
  let cursor: typeof limited | undefined = limited;
  while (cursor !== undefined && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    tried.add(cursor.providerInstanceId);
    const previous = continuedRunId(threadId, cursor.userMessageId);
    cursor = previous === null ? undefined : runs.find((run) => run.id === previous);
  }
  return tried;
}

/** What the new provider is asked to do. Its sender marks it as T3 Code's, not the user's. */
export function continuationText(input: {
  readonly threadId: ThreadId;
  readonly fromLabel: string;
  readonly toLabel: string;
}): string {
  return [
    `Automatic usage-limit takeover: the previous provider, ${input.fromLabel}, hit its usage limit, so this thread now runs on ${input.toLabel}.`,
    "Continue the work from where it stopped.",
    `If you need more context than you were handed, read earlier messages with t3_thread_read on thread ${input.threadId}.`,
    "Check `git status` and `git diff` before redoing anything, and if the last step was cut off midway, verify it before going on.",
  ].join(" ");
}
