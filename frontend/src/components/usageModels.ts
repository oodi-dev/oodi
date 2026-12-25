import type { AgentTelemetry, AgentUsage } from '../generated/protocol';
import { cumulativeUsage, groupByModel, MODEL_COLORS, usageTimeline } from '../lib/agentUsage';
import type { ChartLine } from '../ui/RunningTotalChart';

export const tokensOf = (usage: AgentUsage) => usage.input_tokens + usage.output_tokens;

/** What each model used in the range, the most first. */
export const usageByModel = (panes: AgentTelemetry[], now: number, minutes: number, step: number) =>
  groupByModel(panes)
    .map((group) => {
      const running = cumulativeUsage(usageTimeline(group.series, now, minutes, step));
      return { ...group, running, usage: running[running.length - 1].usage };
    })
    .filter(({ usage }) => tokensOf(usage) + usage.requests + usage.tool_calls + (usage.cost_usd ?? 0) > 0)
    .sort((a, b) => tokensOf(b.usage) - tokensOf(a.usage));
export type ModelUsage = ReturnType<typeof usageByModel>[number];

/** How a chart draws a model. `slots` are of all usage, so a filter doesn't repaint it. */
export function modelStroke({ key, model }: Pick<ModelUsage, 'key' | 'model'>, slots: Map<string, number>) {
  const slot = slots.get(key);
  return model === null ? 'dotted' : slot === undefined ? 'dashed' : MODEL_COLORS[slot];
}

export function usageLines(
  models: ModelUsage[],
  slots: Map<string, number>,
  metric: (usage: AgentUsage) => number,
): ChartLine[] {
  const lines: ChartLine[] = [];
  const sum = (into: number[] | null, values: number[]) => (into ? into.map((value, i) => value + values[i]) : values);
  let other: number[] | null = null;
  let unattributed: number[] | null = null;
  for (const model of models) {
    const values = model.running.map((bucket) => metric(bucket.usage));
    if (values[values.length - 1] === 0) continue;
    const stroke = modelStroke(model, slots);
    if (model.model === null) unattributed = sum(unattributed, values);
    else if (stroke === 'dashed') other = sum(other, values);
    else lines.push({ label: model.model, stroke, values });
  }
  if (other) lines.push({ label: 'Other', stroke: 'dashed', values: other });
  if (unattributed) lines.push({ label: 'Unattributed', stroke: 'dotted', values: unattributed });
  if (lines.length < 2) return lines;
  const all = lines.reduce<number[] | null>((into, line) => sum(into, line.values), null);
  // Drawn first, so a model holding most of the usage stays visible above it.
  return [{ label: 'Total', stroke: 'total', values: all ?? [] }, ...lines];
}
