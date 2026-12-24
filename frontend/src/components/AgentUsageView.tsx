import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '../ui/Button';
import { LineKey, RunningTotalChart, type ChartLine } from '../ui/RunningTotalChart';
import { Code } from '../ui/Code';
import { EmptyState } from '../ui/EmptyState';
import { ScrollArea } from '../ui/ScrollArea';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Table, TableBody, TableCell, TableHeader, TableHead, TableRow } from '../ui/Table';
import { Heading, Text } from '../ui/Text';
import type { AgentTelemetry, AgentUsage, UsageBucket } from '../generated/protocol';
import {
  cumulativeUsage,
  formatCost,
  formatTokens,
  groupByModel,
  MODEL_COLORS,
  modelSlots,
  paneModelNames,
  USAGE_HISTORY_SECONDS,
  usageTimeline,
  usageTotal,
} from '../lib/agentUsage';
import { useAgentLimits } from '../hooks/useAgentLimits';
import { usePageKeys, usePageKeysHost } from '../hooks/usePageKeys';
import { controlStep, focusSection, sectionStep, tabbables, type PageKeyTable } from '../lib/pageKeys';
import { useStore } from '../state/store';
import { AgentLimitsPanel } from './AgentLimitsPanel';

const timeLabel = (seconds: number) =>
  new Date(seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const share = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });

const RANGES = [
  { value: '15', label: '15 min', step: 1 },
  { value: '60', label: '1 hour', step: 1 },
  { value: '480', label: '8 hours', step: 5 },
  { value: '1440', label: '24 hours', step: 5 },
];

const tokensOf = (usage: AgentUsage) => usage.input_tokens + usage.output_tokens;

const TOKEN_TYPES: { value: string; label: string; metric: (usage: AgentUsage) => number }[] = [
  { value: 'total', label: 'Total', metric: tokensOf },
  { value: 'input', label: 'Input', metric: (usage) => usage.input_tokens },
  { value: 'output', label: 'Output', metric: (usage) => usage.output_tokens },
  { value: 'cached', label: 'Cached', metric: (usage) => usage.cached_tokens },
];

function UsageChart({
  title,
  timestamps,
  lines,
  money,
}: {
  title: string;
  timestamps: number[];
  lines: ChartLine[];
  money?: boolean;
}) {
  return (
    <RunningTotalChart
      data-agent-chart={title}
      title={title}
      timestamps={timestamps}
      lines={lines}
      format={money ? formatCost : formatTokens}
      minimum={money ? 0.001 : 1}
      // Short enough for the left margin, with costs in full in the key.
      formatAxis={money ? (value, max) => formatCost(value, max >= 1000 ? 0 : max >= 1 ? 2 : 4) : undefined}
    />
  );
}

/** A model filter's name: the model, else what reported it without one. */
const modelName = (group: { agent: string; model: string | null }) => group.model ?? `Unattributed (${group.agent})`;

/** The next of `values` after `current`, where null (all) comes first and follows the last. */
function cycle(values: string[], current: string | null): string | null {
  const index = current === null ? -1 : values.indexOf(current);
  return values[index + 1] ?? null;
}

/** Where the keyboard is on the page. */
interface UsageFocus {
  /** Whether a control on the page has focus, rather than the view. */
  inPage: boolean;
  /** Whether Tab from it leaves the page. */
  last: boolean;
  /** Whether the page has any control. */
  controls: boolean;
}

interface UsageCtx extends UsageFocus {
  hasUsage: boolean;
  agent: string | null;
  model: string | null;
  range: number;
  tokenType: string;
  /** What a control picks, rather than the key's next or previous. */
  agentTo?: string | null;
  modelTo?: string | null;
  rangeTo?: number;
  tokenTo?: string;
}

const NO_FOCUS: UsageFocus = { inPage: false, last: false, controls: false };

export function AgentUsageView() {
  const telemetry = useStore((s) => s.agentTelemetry);
  const sessions = useStore((s) => s.allSessions);
  const limits = useAgentLimits();
  const host = usePageKeysHost();
  const rootRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now() / 1000);
  const [minutes, setMinutes] = useState('480');
  const [selected, setSelected] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [tokenType, setTokenType] = useState('total');
  const [focus, setFocus] = useState<UsageFocus>(NO_FOCUS);
  // The control last focused on the page, and its place among them, for when it goes away.
  const lastFocus = useRef<{ el: HTMLElement; index: number } | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 5000);
    return () => clearInterval(timer);
  }, []);
  /** Reads where focus is, keeping it on the page when what had it changed under it. */
  const syncFocus = useCallback(() => {
    const root = rootRef.current;
    const panel = root?.parentElement;
    if (!root || !panel) return;
    let active = document.activeElement as HTMLElement | null;
    // A key changed a segmented control with focus: its checked segment takes it, as arrows do.
    if (active && root.contains(active) && active.matches('[role="radio"]:not([aria-checked="true"])')) {
      const checked = active
        .closest('[role="radiogroup"]')
        ?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
      if (checked) {
        checked.focus();
        active = checked;
      }
    }
    const controls = tabbables(root);
    // Clicking a cell can focus a ScrollArea that fits. Give Tab and Down the section as their starting point.
    if (active && active !== root && root.contains(active) && !controls.includes(active)) {
      root.focus({ preventScroll: true });
      active = root;
    }
    // A focused control that went away (a cleared filter, a row) sends no blur: the one now in its place takes focus.
    const gone = lastFocus.current;
    if (gone && !gone.el.isConnected && (!active || active === document.body)) {
      lastFocus.current = null;
      const next = controls[Math.min(gone.index, controls.length - 1)];
      if (next) {
        next.focus();
        active = next;
      } else host?.focusView();
    }
    const inPage = !!active && active !== root && root.contains(active);
    if (inPage && active) lastFocus.current = { el: active, index: controls.indexOf(active) };
    else if (active && active !== document.body) lastFocus.current = null;
    const next: UsageFocus = {
      inPage,
      last: inPage && !!active && sectionStep(panel, active, false) === 'page',
      controls: controls.length > 0,
    };
    setFocus((was) =>
      was.inPage === next.inPage && was.last === next.last && was.controls === next.controls ? was : next,
    );
  }, [host]);
  useEffect(() => {
    const blurred = (e: FocusEvent) => {
      syncFocus();
      const target = e.target as HTMLElement;
      // Focus given up to nothing (a click on the background), as the control is still there once the
      // event is over; a removal fires this too, but by then the commit's layout effect moved focus on.
      queueMicrotask(() => {
        const active = document.activeElement;
        if (lastFocus.current?.el === target && target.isConnected && (!active || active === document.body))
          lastFocus.current = null;
      });
    };
    document.addEventListener('focusin', syncFocus);
    document.addEventListener('focusout', blurred);
    return () => {
      document.removeEventListener('focusin', syncFocus);
      document.removeEventListener('focusout', blurred);
    };
  }, [syncFocus]);
  // After every render, as one may remove or change the focused control.
  useLayoutEffect(syncFocus);
  const labels = useMemo(
    () =>
      new Map(
        sessions.flatMap((session) =>
          session.windows.flatMap((window) =>
            window.panes.map(
              (pane, i) => [pane.id, `${session.name} / ${window.name} / ${pane.title || `pane ${i + 1}`}`] as const,
            ),
          ),
        ),
      ),
    [sessions],
  );
  const panes = useMemo(
    () =>
      Object.values(telemetry).filter((pane) =>
        pane.models.some((model) =>
          model.buckets.some((bucket) => bucket.timestamp + 60 > now - USAGE_HISTORY_SECONDS),
        ),
      ),
    [telemetry, now],
  );
  const open = panes.filter((pane) => labels.has(pane.pane_id));
  const closed = panes.filter((pane) => !labels.has(pane.pane_id));
  const rangeIndex = Math.max(
    0,
    RANGES.findIndex((item) => item.value === minutes),
  );
  const range = RANGES[rangeIndex];
  const selectedPane = open.find((pane) => pane.pane_id === selected);
  const timeline = (series: { buckets: UsageBucket[] }[]) =>
    usageTimeline(series, now, Number(range.value), range.step);
  const panesUsage = (items: AgentTelemetry[]) => usageTotal(timeline(items.flatMap((pane) => pane.models)));
  const shown = selectedPane ? [selectedPane] : panes;
  const agentTotal = panesUsage(shown);
  const closedUsage = panesUsage(closed);
  // From all usage, so filtering or changing the range doesn't repaint a model.
  const slots = modelSlots(Object.values(telemetry));
  // The agent filter's models in the range, which the model filter picks from.
  const models = groupByModel(shown)
    .map((group) => {
      const running = cumulativeUsage(timeline(group.series));
      return { ...group, running, usage: running[running.length - 1].usage };
    })
    .filter(({ usage }) => tokensOf(usage) + usage.requests + usage.tool_calls + (usage.cost_usd ?? 0) > 0)
    .sort((a, b) => tokensOf(b.usage) - tokensOf(a.usage));
  // A model the agent filter or range no longer has filters nothing.
  const selectedModel = models.find((group) => group.key === model);
  const shownModels = selectedModel ? [selectedModel] : models;
  const total = selectedModel ? selectedModel.usage : agentTotal;
  const timestamps = timeline([]).map((bucket) => bucket.timestamp);
  const linesFor = (metric: (usage: AgentUsage) => number): ChartLine[] => {
    const lines: ChartLine[] = [];
    const sum = (into: number[] | null, values: number[]) =>
      into ? into.map((value, i) => value + values[i]) : values;
    let other: number[] | null = null;
    let unattributed: number[] | null = null;
    for (const model of shownModels) {
      const values = model.running.map((bucket) => metric(bucket.usage));
      if (values[values.length - 1] === 0) continue;
      const slot = slots.get(model.key);
      if (model.model === null) unattributed = sum(unattributed, values);
      else if (slot === undefined) other = sum(other, values);
      else lines.push({ label: model.model, stroke: MODEL_COLORS[slot], values });
    }
    if (other) lines.push({ label: 'Other', stroke: 'dashed', values: other });
    if (unattributed) lines.push({ label: 'Unattributed', stroke: 'dotted', values: unattributed });
    if (lines.length < 2) return lines;
    const all = lines.reduce<number[] | null>((into, line) => sum(into, line.values), null);
    // Drawn first, so a model holding most of the usage stays visible above it.
    return [{ label: 'Total', stroke: 'total', values: all ?? [] }, ...lines];
  };
  const tokenMetric = TOKEN_TYPES.find((type) => type.value === tokenType) ?? TOKEN_TYPES[0];

  // The page's panel, which holds its one section.
  const panel = () => rootRef.current?.parentElement ?? null;
  const tab = (back: boolean) => (_ctx: UsageCtx, e: KeyboardEvent<HTMLElement> | null) => {
    const root = panel();
    const from = (e?.target as Element | undefined) ?? document.activeElement;
    if (!root || !from) return false;
    const to = sectionStep(root, from, back);
    if (to === null) {
      if (e?.nativeEvent.isTrusted !== false) return false;
      // A tapped hint's Tab moves no focus by itself.
      const control = controlStep(root, from, back);
      if (!control) return false;
      control.focus();
      return;
    }
    if (to === 'page') host?.cyclePage(back ? -1 : 1);
    else focusSection(to);
  };
  const ctx: UsageCtx = {
    ...focus,
    hasUsage: panes.length > 0,
    agent: selectedPane?.pane_id ?? null,
    model: selectedModel?.key ?? null,
    range: rangeIndex,
    tokenType,
  };
  const table: PageKeyTable<UsageCtx> = [
    {
      action: 'next-section',
      keys: ['tab'],
      label: (ctx) => (ctx.last ? 'next page' : 'next control'),
      when: (ctx) => ctx.inPage,
      run: tab(false),
    },
    {
      action: 'previous-section',
      keys: ['shift+tab'],
      label: 'previous control',
      hidden: true,
      when: (ctx) => ctx.inPage,
      run: tab(true),
    },
    {
      action: 'usage-controls',
      keys: ['down'],
      label: 'controls',
      when: (ctx) => !ctx.inPage && ctx.controls,
      run: () => {
        const first = rootRef.current && tabbables(rootRef.current)[0];
        if (!first) return false;
        first.focus();
      },
    },
    {
      action: 'usage-model',
      keys: ['m'],
      label: (ctx) => (ctx.model === null ? 'filter by model' : 'next model'),
      when: (ctx) => ctx.hasUsage && models.length > 0,
      run: (ctx) =>
        setModel(
          ctx.modelTo !== undefined
            ? ctx.modelTo
            : cycle(
                models.map((group) => group.key),
                ctx.model,
              ),
        ),
    },
    {
      action: 'usage-agent',
      keys: ['a'],
      label: (ctx) => (ctx.agent === null ? 'filter by agent' : 'next agent'),
      when: (ctx) => ctx.hasUsage && open.length > 0,
      run: (ctx) =>
        setSelected(
          ctx.agentTo !== undefined
            ? ctx.agentTo
            : cycle(
                open.map((pane) => pane.pane_id),
                ctx.agent,
              ),
        ),
    },
    {
      action: 'usage-range-shorter',
      keys: ['['],
      label: 'shorter',
      when: (ctx) => ctx.hasUsage && ctx.range > 0,
      run: (ctx) => setMinutes(RANGES[ctx.range - 1].value),
    },
    {
      action: 'usage-range-longer',
      keys: [']'],
      label: 'longer',
      when: (ctx) => ctx.hasUsage && ctx.range < RANGES.length - 1,
      run: (ctx) => setMinutes(RANGES[ctx.range + 1].value),
    },
    {
      // The range's segments pick one; its keys are the two above.
      action: 'usage-range',
      keys: ['[', ']'],
      label: 'time range',
      hidden: true,
      when: (ctx) => ctx.hasUsage && ctx.rangeTo !== undefined,
      run: (ctx) => setMinutes(RANGES[ctx.rangeTo ?? ctx.range].value),
    },
    {
      action: 'usage-token-type',
      keys: ['t'],
      label: 'token type',
      when: (ctx) => ctx.hasUsage,
      run: (ctx) => {
        const index = TOKEN_TYPES.findIndex((type) => type.value === ctx.tokenType);
        setTokenType(ctx.tokenTo ?? TOKEN_TYPES[(index + 1) % TOKEN_TYPES.length].value);
      },
    },
    {
      action: 'usage-show-all',
      keys: ['esc'],
      label: 'show all',
      when: (ctx) => ctx.agent !== null || ctx.model !== null,
      run: () => {
        setSelected(null);
        setModel(null);
      },
    },
    {
      action: 'usage-leave',
      keys: ['esc'],
      label: 'leave controls',
      when: (ctx) => ctx.inPage && ctx.agent === null && ctx.model === null,
      run: () => host?.focusView(),
    },
  ];
  const { run } = usePageKeys(table, ctx, { register: true });

  const controls = panes.length > 0 && (
    <div className="flex flex-wrap items-center gap-3 pointer-coarse:gap-y-4">
      <div className="flex min-w-0 grow basis-64 flex-col gap-1 wrap-anywhere max-md:basis-full">
        <Heading level={2}>
          {selectedPane ? labels.get(selectedPane.pane_id) : 'All agents'}
          {selectedModel && ` · ${modelName(selectedModel)}`}
        </Heading>
        <Text color="secondary">
          Running total over {range.label} · {panes.length} {panes.length === 1 ? 'pane' : 'panes'}
        </Text>
      </div>
      {selectedPane && (
        <Button variant="ghost" data-page-action="usage-agent" onClick={() => run('usage-agent', { agentTo: null })}>
          All agents
        </Button>
      )}
      {selectedModel && (
        <Button variant="ghost" data-page-action="usage-model" onClick={() => run('usage-model', { modelTo: null })}>
          All models
        </Button>
      )}
      <SegmentedControl
        label="Token type"
        value={tokenType}
        onChange={(value) => run('usage-token-type', { tokenTo: value })}
        size="sm"
        data-page-action="usage-token-type"
        hideLabel
        className="w-fit max-w-full"
        options={TOKEN_TYPES}
      />
      <SegmentedControl
        label="Usage time range"
        value={minutes}
        onChange={(value) => run('usage-range', { rangeTo: RANGES.findIndex((item) => item.value === value) })}
        size="sm"
        data-page-action="usage-range"
        hideLabel
        className="w-fit max-w-full"
        options={RANGES}
      />
    </div>
  );
  const body =
    panes.length === 0 ? (
      <div className="flex flex-1 flex-col items-center justify-center gap-3">
        <EmptyState
          compact
          title="No usage received yet"
          description={
            <Text color="primary">
              To track usage in a pane, run <Code>oodi claude</Code>, <Code>oodi codex</Code>, <Code>oodi agy</Code>,{' '}
              <Code>oodi grok</Code>, <Code>oodi opencode</Code>, or <Code>oodi copilot</Code>.
            </Text>
          }
        />
        <Text color="secondary">Usage history covers the last 24 hours and clears when the server restarts.</Text>
      </div>
    ) : (
      <>
        <div className="grid grid-cols-1 gap-4 @xs:grid-cols-2 @3xl:grid-cols-4">
          {[
            ['Tokens', formatTokens(total.input_tokens + total.output_tokens)],
            ['Cached input', formatTokens(total.cached_tokens)],
            ['Completed requests', formatTokens(total.requests)],
            ['Reported cost', formatCost(total.cost_usd)],
          ].map(([label, value]) => (
            <div key={label} className="flex flex-col gap-1">
              <Text color="secondary">{label}</Text>
              <Heading level={3} mono data-usage-total={label}>
                {value}
              </Heading>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-6 @2xl:grid-cols-2">
          <UsageChart title="Tokens" timestamps={timestamps} lines={linesFor(tokenMetric.metric)} />
          <UsageChart title="Completed requests" timestamps={timestamps} lines={linesFor((usage) => usage.requests)} />
          <UsageChart title="Tool calls" timestamps={timestamps} lines={linesFor((usage) => usage.tool_calls)} />
          {total.cost_usd !== null && (
            <UsageChart
              title="Reported cost"
              timestamps={timestamps}
              money
              lines={linesFor((usage) => usage.cost_usd ?? 0)}
            />
          )}
        </div>
        <Text variant="supporting">
          Input includes cached tokens. Reasoning is included in output. Costs appear only when an agent reports them;
          mixed totals may be partial.
        </Text>
        <div className="flex flex-col gap-3">
          <Heading level={3}>By model</Heading>
          <ScrollArea axis="x" label="Usage by model">
            <Table divided aria-label="Agent usage by model">
              <TableHeader>
                <TableRow>
                  {['Model', 'Tokens', 'Share', 'Cached input', 'Requests', 'Tool calls', 'Reported cost'].map(
                    (label) => (
                      <TableHead key={label}>{label}</TableHead>
                    ),
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {models.map((model) => {
                  const slot = slots.get(model.key);
                  const tokens = tokensOf(model.usage);
                  const allTokens = tokensOf(agentTotal);
                  return (
                    <TableRow key={model.key} data-usage-model={model.model ?? 'unattributed'}>
                      <TableCell>
                        <div className="flex gap-2 items-center">
                          <LineKey
                            stroke={
                              model.model === null ? 'dotted' : slot === undefined ? 'dashed' : MODEL_COLORS[slot]
                            }
                          />
                          <div className="flex flex-col gap-1 items-start min-w-0">
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-pressed={model.key === selectedModel?.key}
                              data-page-action="usage-model"
                              onClick={() =>
                                run('usage-model', { modelTo: model.key === selectedModel?.key ? null : model.key })
                              }
                            >
                              <Text variant="inherit" mono={model.model !== null}>
                                {model.model ?? 'Unattributed'}
                              </Text>
                            </Button>
                            <Text variant="supporting">{model.agent}</Text>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>{formatTokens(tokens)}</TableCell>
                      <TableCell>{tokens > 0 ? share.format(tokens / allTokens) : '–'}</TableCell>
                      <TableCell>{formatTokens(model.usage.cached_tokens)}</TableCell>
                      <TableCell>{formatTokens(model.usage.requests)}</TableCell>
                      <TableCell>{formatTokens(model.usage.tool_calls)}</TableCell>
                      <TableCell>{formatCost(model.usage.cost_usd)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </ScrollArea>
          <Text variant="supporting">
            Unattributed is usage reported without a model, such as Claude Code's tool calls.
          </Text>
        </div>
        <div className="flex flex-col gap-3">
          <Heading level={3}>By pane</Heading>
          <ScrollArea axis="x" label="Usage by pane">
            <Table divided aria-label="Agent usage by pane">
              <TableHeader>
                <TableRow>
                  {['Agent / pane', 'Tokens', 'Requests', 'Tool calls', 'Reported cost', 'Last received'].map(
                    (label) => (
                      <TableHead key={label}>{label}</TableHead>
                    ),
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {open.map((pane) => {
                  const usage = panesUsage([pane]);
                  return (
                    <TableRow key={pane.pane_id}>
                      <TableCell>
                        <div className="flex flex-col items-start gap-1">
                          <Button
                            variant="ghost"
                            aria-pressed={pane.pane_id === selectedPane?.pane_id}
                            data-page-action="usage-agent"
                            onClick={() => run('usage-agent', { agentTo: pane.pane_id })}
                          >
                            {labels.get(pane.pane_id) ?? pane.pane_id}
                          </Button>
                          {paneModelNames(pane).map(({ agent, models: names }) => (
                            <Text key={agent} variant="supporting" mono>
                              {agent}
                              {names.length > 0 ? ` · ${names.join(', ')}` : ''}
                            </Text>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell>{formatTokens(usage.input_tokens + usage.output_tokens)}</TableCell>
                      <TableCell>{formatTokens(usage.requests)}</TableCell>
                      <TableCell>{formatTokens(usage.tool_calls)}</TableCell>
                      <TableCell>{formatCost(usage.cost_usd)}</TableCell>
                      <TableCell>{timeLabel(pane.updated_at)}</TableCell>
                    </TableRow>
                  );
                })}
                {closed.length > 0 && (
                  <TableRow data-usage-closed>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <Text>Closed panes</Text>
                        <Text variant="supporting">
                          {closed.length} {closed.length === 1 ? 'pane' : 'panes'}
                        </Text>
                      </div>
                    </TableCell>
                    <TableCell>{formatTokens(closedUsage.input_tokens + closedUsage.output_tokens)}</TableCell>
                    <TableCell>{formatTokens(closedUsage.requests)}</TableCell>
                    <TableCell>{formatTokens(closedUsage.tool_calls)}</TableCell>
                    <TableCell>{formatCost(closedUsage.cost_usd)}</TableCell>
                    <TableCell>{timeLabel(Math.max(...closed.map((pane) => pane.updated_at)))}</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </ScrollArea>
        </div>
        <Text variant="supporting">
          History covers 24 hours, including closed panes. Upgrades keep it; restarting the server clears it.
        </Text>
      </>
    );
  return (
    <div
      ref={rootRef}
      data-agent-usage={panes.length > 0 || undefined}
      tabIndex={-1}
      data-page-section="usage"
      data-page-section-tabs
      className="@container absolute inset-y-0 -inset-x-4 flex flex-col gap-6 overflow-auto px-4"
    >
      {controls}
      <AgentLimitsPanel agents={limits} now={now} />
      {body}
    </div>
  );
}
