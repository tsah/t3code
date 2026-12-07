/* oxlint-disable t3code/no-untranslated-copy -- Fork-only UI: kept out of upstream's i18n catalogs so the fork rebases cheaply. */
/**
 * Fork-only: settings for usage-limit takeover. A run that stops on a usage limit switches its
 * thread, in place, to the next ready, unlimited instance in this order.
 */
import type {
  EnvironmentId,
  ForkUsageTakeoverSettings as TakeoverSettings,
  ProviderInstanceId,
  ServerSettings,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

const EMPTY_PROVIDERS: ReadonlyArray<never> = [];

export function ForkUsageTakeoverSettings() {
  const { target } = useSettingsScope();
  return target === null ? null : (
    <TakeoverSettingsSection environmentId={target.environmentId} settings={target.settings} />
  );
}

function TakeoverSettingsSection({
  environmentId,
  settings,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: ServerSettings;
}) {
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_PROVIDERS;
  const save = useAtomCommand(serverEnvironment.updateSettings, "Save takeover settings");

  const current = settings.forkUsageTakeover;
  const chain = current?.chain ?? [];
  const labelOf = (instanceId: ProviderInstanceId) =>
    providers.find((provider) => provider.instanceId === instanceId)?.displayName ?? instanceId;
  const update = (patch: TakeoverSettings) =>
    void save({ environmentId, input: { patch: { forkUsageTakeover: patch } } });
  const setChain = (next: ReadonlyArray<ProviderInstanceId>) => update({ chain: [...next] });
  const move = (index: number, by: -1 | 1) => {
    const next = [...chain];
    const [entry] = next.splice(index, 1);
    if (entry === undefined) return;
    next.splice(index + by, 0, entry);
    setChain(next);
  };
  const unused = providers.filter(
    (provider) => provider.enabled && !chain.includes(provider.instanceId),
  );

  return (
    <SettingsSection id="fork-usage-takeover" title="Usage-limit takeover">
      <SettingsRow
        title="Switch provider on usage limits"
        description="When a run stops on a usage limit, the thread switches to the next provider instance and carries on, like a manual model switch. Turn it on or off per thread from the command palette."
        control={
          <Switch
            checked={current?.enabled === true}
            onCheckedChange={(checked) => update({ enabled: Boolean(checked) })}
            aria-label="Switch provider on usage limits"
          />
        }
      />
      <SettingsRow
        title="Fallback order"
        description={
          chain.length === 0
            ? "Every enabled instance, in the order listed under Providers, starting after the limited one. Add instances to set your own order."
            : "Tried from the entry after the limited instance, wrapping around. Instances that are signed out, limited, or already tried since your last message are skipped."
        }
      >
        <div className="flex flex-col gap-1.5 pb-3.5">
          {chain.map((instanceId, index) => (
            <div key={instanceId} className="flex items-center gap-1.5 text-sm">
              <span className="w-5 text-right text-muted-foreground tabular-nums">
                {index + 1}.
              </span>
              <span className="min-w-0 flex-1 truncate">{labelOf(instanceId)}</span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Move ${labelOf(instanceId)} up`}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Move ${labelOf(instanceId)} down`}
                disabled={index === chain.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDownIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove ${labelOf(instanceId)}`}
                onClick={() => setChain(chain.filter((entry) => entry !== instanceId))}
              >
                <XIcon />
              </Button>
            </div>
          ))}
          {unused.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {unused.map((provider) => (
                <Button
                  key={provider.instanceId}
                  size="xs"
                  variant="outline"
                  onClick={() => setChain([...chain, provider.instanceId])}
                >
                  <PlusIcon />
                  {provider.displayName ?? provider.instanceId}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
