/**
 * Fork-only: the pure half of usage-limit takeover. Which instance takes over a limited thread,
 * on which model, and the handover message the new thread starts with.
 */
import {
  isProviderAvailable,
  type ModelSelection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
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

export interface HandoverMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface HandoverInput {
  readonly oldThreadTitle: string;
  /** A Markdown link to the old thread. */
  readonly oldThreadLink: string;
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly failureMessage: string | null;
  readonly resetAt: string | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  /** Oldest first. */
  readonly messages: ReadonlyArray<HandoverMessage>;
  readonly changedFiles: ReadonlyArray<string>;
}

export const HANDOVER_LIMITS = {
  total: 24_000,
  goal: 4_000,
  lastAssistant: 10_000,
  recentMessage: 1_500,
  recentCount: 8,
  files: 60,
} as const;

const clip = (text: string, max: number) => {
  const trimmed = text.trim();
  return trimmed.length <= max
    ? trimmed
    : `${trimmed.slice(0, max).trimEnd()}\n[… ${trimmed.length - max} more characters]`;
};

/**
 * The new thread's first message. Built from the thread's own records, so it costs no model
 * call; it stays under `HANDOVER_LIMITS.total` by dropping the oldest recent messages first.
 */
export function buildHandoverReport(input: HandoverInput): string {
  const messages = input.messages.filter((message) => message.text.trim().length > 0);
  const goalIndex = messages.findIndex((message) => message.role === "user");
  const lastAssistantIndex = messages.findLastIndex((message) => message.role === "assistant");
  const workspace =
    input.worktreePath !== null
      ? `Worktree \`${input.worktreePath}\`${input.branch ? ` on branch \`${input.branch}\`` : ""}.`
      : `The project's root checkout${input.branch ? ` on branch \`${input.branch}\`` : ""}.`;
  const stopped = [
    `${input.fromLabel} stopped on a usage limit`,
    input.resetAt ? ` (resets ${input.resetAt})` : "",
    input.failureMessage ? `: ${clip(input.failureMessage, 300)}` : ".",
  ].join("");

  const head = [
    `You are taking over work from ${input.oldThreadLink}, which stopped on a usage limit. You run on ${input.toLabel}.`,
    "",
    `- Stopped: ${stopped}`,
    `- Workspace: ${workspace} The previous agent's changes are already in it.`,
  ];
  const goal =
    goalIndex === -1
      ? []
      : ["", "## Original goal", "", clip(messages[goalIndex]!.text, HANDOVER_LIMITS.goal)];
  const lastAssistant =
    lastAssistantIndex === -1
      ? []
      : [
          "",
          "## Last assistant message",
          "",
          clip(messages[lastAssistantIndex]!.text, HANDOVER_LIMITS.lastAssistant),
        ];
  const files =
    input.changedFiles.length === 0
      ? []
      : [
          "",
          "## Files changed in that thread",
          "",
          ...input.changedFiles.slice(0, HANDOVER_LIMITS.files).map((path) => `- \`${path}\``),
          ...(input.changedFiles.length > HANDOVER_LIMITS.files
            ? [`- … and ${input.changedFiles.length - HANDOVER_LIMITS.files} more`]
            : []),
        ];
  const tail = [
    "",
    "## Continue",
    "",
    "Continue the work from where it stopped. Check `git status` and `git diff` first, do not redo finished steps, and if the last message was in the middle of a step, verify that step before going on.",
  ];

  const recent = messages
    .map((message, index) => ({ message, index }))
    .filter(({ index }) => index !== goalIndex && index !== lastAssistantIndex)
    .slice(-HANDOVER_LIMITS.recentCount)
    .map(({ message }) =>
      [
        "",
        `### ${message.role === "user" ? "User" : "Assistant"}`,
        "",
        clip(message.text, HANDOVER_LIMITS.recentMessage),
      ].join("\n"),
    );
  const fixed = [...head, ...goal, ...lastAssistant, ...files, ...tail].join("\n");
  const recentHeading = "\n\n## Recent conversation, oldest first";
  while (
    recent.length > 0 &&
    fixed.length + recentHeading.length + recent.join("\n").length > HANDOVER_LIMITS.total
  )
    recent.shift();
  const recentSection =
    recent.length === 0 ? [] : ["", "## Recent conversation, oldest first", ...recent];
  return [...head, ...goal, ...recentSection, ...lastAssistant, ...files, ...tail]
    .join("\n")
    .slice(0, HANDOVER_LIMITS.total);
}
