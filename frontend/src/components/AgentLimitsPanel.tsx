import { InfoTip } from '../ui/InfoTip';
import { ProgressBar } from '../ui/ProgressBar';
import { Heading, Text } from '../ui/Text';
import type { AgentLimits, LimitSeverity } from '../generated/protocol';
import { formatLimitPercent, formatLimitReset, limitsAreStale } from '../lib/agentUsage';
import { roundedPercent } from '../lib/progress';
import { Spinner } from '../ui/Spinner';
import { AGENTS } from './AgentIcon';

const LIMITS_TIP = 'For the accounts logged in on this server, including use outside oodi.';

const VARIANTS: Record<LimitSeverity, 'accent' | 'warning' | 'error'> = {
  normal: 'accent',
  warning: 'warning',
  critical: 'error',
};

export function AgentLimitsPanel({ agents, now }: { agents: AgentLimits[] | null; now: number }) {
  if (agents === null)
    return (
      <div data-agent-limits-loading className="flex gap-2 items-center">
        <Heading level={3}>Plan limits</Heading>
        <Spinner size="sm" label="Reading plan limits" />
      </div>
    );
  if (agents.length === 0) return null;
  return (
    <div data-agent-limits className="flex flex-col gap-3 w-full">
      <div className="flex gap-1 items-center">
        <Heading level={3}>Plan limits</Heading>
        <InfoTip label="About plan limits">{LIMITS_TIP}</InfoTip>
      </div>
      <div className="grid grid-cols-1 gap-6 @xl:grid-cols-2">
        {agents.map((agent) => {
          const Logo = AGENTS.get(agent.cli)?.logo;
          return (
            <div key={agent.agent} data-agent-limit-agent={agent.agent} className="flex flex-col gap-3 min-w-0">
              <div className="flex gap-2 items-center flex-wrap">
                <div className="flex gap-2 items-center min-w-0">
                  {Logo && <Logo data-agent-limit-logo aria-hidden className="size-4 shrink-0" />}
                  <Text weight="semibold">{agent.agent}</Text>
                </div>
                {agent.plan && (
                  <Text variant="supporting" mono className="wrap-anywhere">
                    {agent.plan}
                  </Text>
                )}
                {limitsAreStale(agent.updated_at, now) && (
                  <Text variant="supporting" data-agent-limit-stale>
                    Last read{' '}
                    {new Date(agent.updated_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </Text>
                )}
              </div>
              {agent.limits.map((limit) => (
                <div
                  key={limit.label}
                  data-agent-limit={limit.label}
                  data-severity={limit.severity}
                  className="flex flex-col gap-1"
                >
                  <ProgressBar
                    label={limit.label}
                    value={limit.percent}
                    variant={VARIANTS[limit.severity]}
                    formatValue={formatLimitPercent}
                    aria-valuetext={`${roundedPercent(limit.percent, 2)} used`}
                  />
                  {limit.resets_at !== null && (
                    <Text variant="supporting">{formatLimitReset(limit.resets_at, now)}</Text>
                  )}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
