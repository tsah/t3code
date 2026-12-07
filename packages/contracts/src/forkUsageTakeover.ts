import * as Schema from "effect/Schema";

import { ProviderInstanceId } from "./providerInstance.ts";

/**
 * Fork-only: what a thread does when a run stops on a usage limit. `inherit` follows
 * `ForkUsageTakeoverSettings.enabled`; it is stored rather than deleted because a settings patch
 * merges and cannot remove a key.
 */
export const ForkUsageTakeoverThreadMode = Schema.Literals(["on", "off", "inherit"]);
export type ForkUsageTakeoverThreadMode = typeof ForkUsageTakeoverThreadMode.Type;

/**
 * Fork-only: when a run stops on a usage limit, its thread switches in place to the next provider
 * instance in `chain` and continues the work. Every field is optional so the same shape is the settings patch,
 * and an absent field is its default: off, and an empty chain (every enabled instance, in the
 * order the server lists them, starting after the limited one).
 */
export const ForkUsageTakeoverSettings = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  chain: Schema.optionalKey(Schema.Array(ProviderInstanceId)),
  /** Per-thread overrides, by thread id. */
  threads: Schema.optionalKey(Schema.Record(Schema.String, ForkUsageTakeoverThreadMode)),
});
export type ForkUsageTakeoverSettings = typeof ForkUsageTakeoverSettings.Type;

/** Whether a usage-limit stop on `threadId` switches it to another instance. */
export function forkUsageTakeoverEnabledFor(
  settings: ForkUsageTakeoverSettings | undefined,
  threadId: string,
): boolean {
  const mode = settings?.threads?.[threadId] ?? "inherit";
  return mode === "inherit" ? settings?.enabled === true : mode === "on";
}
