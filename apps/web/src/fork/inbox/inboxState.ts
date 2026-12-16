import { WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../../connection/runtime";

/**
 * Fork-only. The Inbox, as this computer's server gathers it from itself and its linked
 * environments. Cards are not pushed to clients, so the list rereads every few seconds while
 * something reads it (the page, or the sidebar count).
 */
export const forkInboxList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fork-inbox:list",
  tag: WS_METHODS.forkInboxList,
  staleTimeMs: 0,
  refreshIntervalMs: 10_000,
});

export const forkInboxAnswer = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork-inbox:answer",
  tag: WS_METHODS.forkInboxAnswer,
});

export const forkInboxPushConfig = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fork-inbox:push-config",
  tag: WS_METHODS.forkInboxPushConfig,
  staleTimeMs: 0,
});

export const forkInboxPushSubscribe = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork-inbox:push-subscribe",
  tag: WS_METHODS.forkInboxPushSubscribe,
});

export const forkInboxPushUnsubscribe = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork-inbox:push-unsubscribe",
  tag: WS_METHODS.forkInboxPushUnsubscribe,
});

export const forkInboxPushSettings = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork-inbox:push-settings",
  tag: WS_METHODS.forkInboxPushSettings,
});

export const forkInboxPresence = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork-inbox:presence",
  tag: WS_METHODS.forkInboxPresence,
});

export const forkInboxImage = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fork-inbox:image",
  tag: WS_METHODS.forkInboxImage,
  staleTimeMs: 60_000,
});
