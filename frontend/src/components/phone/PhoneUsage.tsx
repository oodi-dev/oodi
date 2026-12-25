import { useAgentLimits } from '../../hooks/useAgentLimits';
import { formatCost, formatTokens, modelSlots } from '../../lib/agentUsage';
import { useStore } from '../../state/store';
import { EmptyState } from '../../ui/EmptyState';
import { ListRow } from '../../ui/ListRow';
import { MetadataItem, MetadataList } from '../../ui/MetadataList';
import { LineKey, RunningTotalChart } from '../../ui/RunningTotalChart';
import { Heading, Text } from '../../ui/Text';
import { AgentLimitsPanel } from '../AgentLimitsPanel';
import { useNow } from '../tasks/TasksView';
import { modelStroke, tokensOf, usageByModel, usageLines } from '../usageModels';
import { usePhoneBar } from './PhoneBar';
import { PhonePage, PhoneSection } from './PhonePage';

const HOURS = 24;

/** Plan limits, and what the agents used in a day. Filters and panes are on a computer. */
export function PhoneUsage() {
  const limits = useAgentLimits();
  const panes = Object.values(useStore((s) => s.agentTelemetry));
  const now = useNow(30_000);
  const models = usageByModel(panes, now, HOURS * 60, 15);
  // Some only made requests.
  const used = models.filter(({ usage }) => tokensOf(usage) > 0 || !!usage.cost_usd);
  const slots = modelSlots(panes);
  const sum = (of: (usage: (typeof models)[number]['usage']) => number) =>
    models.reduce((total, { usage }) => total + of(usage), 0);
  const costs = models.some(({ usage }) => usage.cost_usd !== null);
  const totals = [
    ['Tokens', formatTokens(sum(tokensOf))],
    ['Requests', formatTokens(sum((usage) => usage.requests))],
    costs && [
      'Reported cost',
      formatCost(
        sum((usage) => usage.cost_usd ?? 0),
        2,
      ),
    ],
  ].flatMap((item) => (item ? [item] : []));
  return (
    <PhonePage place={{ title: 'Usage and limits' }} bar={usePhoneBar()}>
      <div className="@container px-1">
        <AgentLimitsPanel agents={limits} now={now} />
      </div>
      {models.length > 0 ? (
        <>
          <section aria-label="Last 24 hours" className="flex flex-col gap-3 px-1">
            <Heading level={3}>Last 24 hours</Heading>
            <MetadataList dense aria-label="Totals">
              {totals.map(([label, value]) => (
                <MetadataItem key={label} label={label} data-usage-total={label}>
                  {value}
                </MetadataItem>
              ))}
            </MetadataList>
            <RunningTotalChart
              title="Tokens"
              data-agent-chart="Tokens"
              timestamps={models[0].running.map((bucket) => bucket.timestamp)}
              lines={usageLines(models, slots, tokensOf)}
              format={formatTokens}
            />
          </section>
          <PhoneSection title="By model">
            {used.map((model) => (
              <ListRow
                key={model.key}
                align="start"
                media={<LineKey stroke={modelStroke(model, slots)} />}
                title={
                  <Text mono={model.model !== null} className="wrap-anywhere">
                    {model.model ?? `Unattributed (${model.agent})`}
                  </Text>
                }
                description={[
                  `${formatTokens(tokensOf(model.usage))} tokens`,
                  model.usage.cost_usd !== null && formatCost(model.usage.cost_usd, 2),
                ]
                  .filter(Boolean)
                  .join(' · ')}
                data-usage-model={model.model ?? 'unattributed'}
              />
            ))}
          </PhoneSection>
        </>
      ) : (
        <EmptyState compact title="No usage in the last 24 hours" />
      )}
    </PhonePage>
  );
}
