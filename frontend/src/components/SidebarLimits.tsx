import { Box, CalendarDays, Gauge, Timer, Bot } from 'lucide-react';
import { NavDivider, NavStatusLink } from '../ui/SideNav';
import type { AgentLimit, AgentLimits, LimitSeverity } from '../generated/protocol';
import { useAgentLimits } from '../hooks/useAgentLimits';
import { formatLimitPercent, formatLimitReset, limitsAreStale } from '../lib/agentUsage';
import { roundedPercent } from '../lib/progress';
import { COLS, RAIL_COLS } from '../ui/dots';
import { MeterIcon, MeterPlot, MeterRow } from '../ui/MeterRow';
import { TOUCH_QUERY } from '../lib/touch';
import { cn } from '../ui/cn';
import { Text } from '../ui/Text';
import { Tooltip } from '../ui/Tooltip';
import { useMediaQuery } from '../ui/useMediaQuery';
import { AGENTS } from './AgentIcon';

const icons = { session: Timer, weekly: CalendarDays, model: Box, other: Gauge };
const color = { normal: 'secondary', warning: 'warning', critical: 'error' } as const;
const rank: Record<LimitSeverity, number> = { normal: 0, warning: 1, critical: 2 };
const used = (limit: AgentLimit) => limit.percent > 0;
const reading = (limit: AgentLimit) => (used(limit) ? formatLimitPercent(limit.percent) : 'Unused');

function Details({ agent }: { agent: AgentLimits }) {
  const now = Date.now() / 1000;
  return (
    <span className="flex flex-col gap-1">
      <Text variant="inherit" weight="semibold">
        {agent.agent} {agent.plan}
      </Text>
      {agent.limits.map((limit, i) => {
        const Icon = icons[limit.type] ?? Gauge;
        return (
          <span key={i} className="flex gap-1">
            <Icon aria-hidden className="mt-0.5 size-3 shrink-0" />
            <span>
              {limit.label} · {reading(limit)}
              {limit.resets_at !== null && <span className="block">{formatLimitReset(limit.resets_at, now)}</span>}
            </span>
          </span>
        );
      })}
      {limitsAreStale(agent.updated_at, now, 'sidebar') && (
        <span>
          Last read {new Date(agent.updated_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </span>
      )}
    </span>
  );
}

type Props = { rail: boolean; compact: boolean; pinned: boolean; tooltips: boolean; onOpen: () => void };

export function SidebarLimits({ rail, compact, pinned, tooltips, onOpen }: Props) {
  const limits = useAgentLimits('sidebar');
  const touch = useMediaQuery(TOUCH_QUERY);
  const rows = limits?.map((agent) => ({ agent, shown: agent.limits.filter(used) })).filter((row) => row.shown.length);
  if (!rows?.length) return null;
  const group = (
    <div
      role="group"
      aria-label="Plan limits"
      className={cn(
        'flex',
        compact ? 'justify-between' : 'flex-col gap-1.5',
        pinned && !compact && 'btm-nav-limits overflow-y-auto pt-1.5',
        // Leave room for corner signs inside the scroll clip.
        pinned && !compact && !rail && '-mt-1.5',
      )}
    >
      {rows.map(({ agent, shown }) => {
        const Agent = AGENTS.get(agent.cli)?.icon ?? Bot;
        const worst = shown.reduce((a, b) => (rank[b.severity] > rank[a.severity] ? b : a));
        const highest = shown.reduce((a, b) => (b.percent > a.percent ? b : a));
        const alert = color[worst.severity];
        const label = agent.limits
          .map(
            (limit) =>
              `${limit.label} ${reading(limit)}${used(limit) && limit.severity !== 'normal' ? ' ' + limit.severity : ''}`,
          )
          .join(', ');
        return (
          <Tooltip key={agent.cli} side="right" content={tooltips && !touch && <Details agent={agent} />}>
            <NavStatusLink
              to="/usage"
              onClick={onOpen}
              aria-label={`${agent.agent}, ${label}`}
              className={cn(
                rail
                  ? 'w-8 flex-col justify-center gap-0.75 py-0.5'
                  : compact
                    ? 'min-h-5.25 gap-1.5 pointer-coarse:min-w-11'
                    : 'gap-2',
              )}
            >
              <MeterIcon icon={Agent} alert={alert === 'secondary' ? undefined : alert} corner />
              {compact ? (
                <Text variant="compact" mono color={color[highest.severity]}>
                  {roundedPercent(highest.percent)}
                </Text>
              ) : (
                <div className={cn('flex flex-col', rail ? 'gap-0.75' : 'flex-1')}>
                  {shown.map((limit, i) => {
                    const Icon = icons[limit.type] ?? Gauge;
                    // Keep a partial reading one step away from either endpoint.
                    const step = rail ? 0.5 / RAIL_COLS : 1 / COLS;
                    const fraction = limit.percent >= 100 ? 1 : Math.min(1 - step, Math.max(step, limit.percent / 100));
                    return rail ? (
                      <MeterPlot key={i} name="limit" fraction={fraction} collapsed live />
                    ) : (
                      <MeterRow
                        key={i}
                        value={
                          <Text
                            variant="compact"
                            mono
                            color={color[limit.severity]}
                            className="flex flex-1 items-center justify-between"
                          >
                            <Icon aria-hidden className="size-3" />
                            {roundedPercent(limit.percent)}
                          </Text>
                        }
                      >
                        <MeterPlot name="limit" fraction={fraction} live />
                      </MeterRow>
                    );
                  })}
                </div>
              )}
            </NavStatusLink>
          </Tooltip>
        );
      })}
    </div>
  );
  return (
    <>
      {group}
      <NavDivider />
    </>
  );
}
