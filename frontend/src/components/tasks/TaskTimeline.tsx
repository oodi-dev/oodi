import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { TaskView as Task } from '../../generated/protocol';
import {
  taskRef,
  taskRefs,
  agentLabel,
  checksSummary,
  waitsForChecks,
  formatDuration,
  formatStepUsage,
  stepLabel,
  taskStatus,
} from '../../lib/tasks';
import { useStore } from '../../state/store';
import { Button, IconButton } from '../../ui/Button';
import { InfoTip } from '../../ui/InfoTip';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { Text } from '../../ui/Text';
import { TimelineAxis, TimelineHeader, TimelineLegend, TimelineTrack, useTimelineWidth } from '../../ui/Timeline';
import { useMediaQuery } from '../../ui/useMediaQuery';
import { EpicBadge } from './References';
import {
  ROLES,
  ROLE_LABELS,
  DEFAULT_WIDTH,
  adjacentDay,
  clipToDay,
  continuesAfter,
  continuesBefore,
  dayIndex,
  dayLabel,
  dayStart,
  formatMoment,
  indexDays,
  isLive,
  nearestDay,
  onDay,
  spansBreak,
  segmentName,
  taskSegments,
  ticks,
  timeScale,
  waitReason,
  type Segment,
  type SegmentRole,
  type Tick,
  type TimeMode,
  type TimeScale,
} from '../../lib/taskTimeline';

const MODE_KEY = 'oodi.tasks.timeline-mode';

/** The time mode, remembered per browser tab and per place (`all` or `task`). */
export function useTimeMode(place: 'all' | 'task', fallback: TimeMode) {
  const key = `${MODE_KEY}.${place}`;
  const [mode, setMode] = useState<TimeMode>(() => {
    try {
      const stored = sessionStorage.getItem(key);
      return stored === 'active' || stored === 'wall' ? stored : fallback;
    } catch {
      return fallback;
    }
  });
  const set = (next: TimeMode) => {
    setMode(next);
    try {
      sessionStorage.setItem(key, next);
    } catch {
      // Storage may be unavailable; the mode still applies here.
    }
  };
  return [mode, set] as const;
}

/** The time in Unix seconds, every 5 s while `live`. */
function useLiveNow(live: boolean, now: number) {
  const [tick, setTick] = useState(now);
  useEffect(() => {
    if (!live) return;
    setTick(Date.now() / 1000);
    const timer = window.setInterval(() => setTick(Date.now() / 1000), 5_000);
    return () => window.clearInterval(timer);
  }, [live]);
  return live ? Math.max(tick, now) : now;
}

const TIMELINE_TIP =
  'Dots show each step’s role. A dimmer bar marks a restarted attempt. A single line marks a wait. Yellow means the task needs you. Active time collapses long idle spans into break marks. Wall clock shows elapsed time and day boundaries.';

/** `action` is the `data-page-action` of the page key that switches it. */
export function ModeSwitch({
  mode,
  onChange,
  action,
}: {
  mode: TimeMode;
  onChange: (mode: TimeMode) => void;
  action?: string;
}) {
  return (
    <SegmentedControl
      label="Time scale"
      hideLabel
      size="sm"
      options={[
        { value: 'active', label: 'Active time' },
        { value: 'wall', label: 'Wall clock' },
      ]}
      value={mode}
      onChange={onChange}
      data-page-action={action}
    />
  );
}

function TaskLegend({ roles, restarted }: { roles: Set<SegmentRole>; restarted: boolean }) {
  const items = ROLES.filter((role) => roles.has(role)).map((role) => ({
    role,
    label: role === 'blocked' ? 'Waiting on tasks or limits' : ROLE_LABELS[role],
    faded: false,
  }));
  if (restarted) items.push({ role: 'implement', label: 'Restarted', faded: true });
  return (
    <TimelineLegend items={items}>
      <InfoTip label="About the timeline">{TIMELINE_TIP}</InfoTip>
    </TimelineLegend>
  );
}

/** The segment's details, for its tooltip. */
function SegmentDetails({ segment, now }: { segment: Segment; now: number }) {
  const lines: ReactNode[] = [];
  const { step, wait, round } = segment;
  const task = useStore((s) => s.tasks.find((t) => t.id === segment.task));
  const kind = ROLE_LABELS[segment.role];
  if (wait) {
    if (wait.reason !== 'task_limit') lines.push(waitReason(wait));
  } else if (step) lines.push(step.stage != null ? `${kind} · stage ${step.stage + 1}` : kind);
  // A step's models are its current attempt's.
  if (step && !wait) lines.push(agentLabel(step.agent, segment.faded ? [] : step.models, true));
  const { start, end } = segment.whole ?? segment;
  lines.push(
    `${formatMoment(start, now)} – ${segment.open ? 'now' : formatMoment(end, now)} · ${formatDuration(end - start)}`,
  );
  if (step && !wait) lines.push(formatStepUsage(segment.usage));
  if (round) lines.push(checksSummary(round, !task || waitsForChecks(task)));
  if (segment.after?.length) lines.push(`After ${taskRefs(segment.after)}`);
  const summary = step && !wait && !segment.faded ? step.report_preview : null;
  return (
    <span className="flex flex-col gap-0.5">
      <Text variant="inherit" weight="semibold">
        {segmentName(segment)}
      </Text>
      {lines.map((line, i) => (
        <Text key={i} variant="inherit" tabular>
          {line}
        </Text>
      ))}
      {summary && (
        <Text variant="inherit" lines={2}>
          {summary}
        </Text>
      )}
    </span>
  );
}

/** The segment's accessible name; its tooltip, the description, has the rest. */
function segmentLabel(segment: Segment): string {
  const continues = [
    continuesBefore(segment) && 'continues from the previous day',
    continuesAfter(segment) && 'continues into the next day',
  ]
    .filter(Boolean)
    .map((part) => `, ${part}`)
    .join('');
  if (segment.wait && segment.wait.reason !== 'task_limit')
    return `${segmentName(segment)}, ${waitReason(segment.wait)}${continues}`;
  // Not just "Fix checks", the name of the action that starts that step.
  if (segment.step)
    return `${stepLabel(segment.step, segment.role === 'research' || segment.role === 'revise')} step${segment.attempt ? `, restarted attempt ${segment.attempt}` : ''}${continues}`;
  return segmentName(segment) + continues;
}

/** When it ran, as the tooltip says until it first shows. */
function segmentTime(segment: Segment, now: number): string {
  const { start, end } = segment.whole ?? segment;
  return `${formatDuration(end - start)}, from ${formatMoment(start, now)} to ${segment.open ? 'now' : formatMoment(end, now)}`;
}

function TaskTrack({
  task,
  segments,
  scale,
  width,
  gridlines,
  now,
  onSegment,
}: {
  task: Task;
  segments: Segment[];
  scale: TimeScale;
  width: number;
  gridlines: Tick[];
  now: number;
  onSegment?: (segment: Segment) => void;
}) {
  return (
    <TimelineTrack
      label={`Task ${taskRef(task.id)} timeline`}
      id={task.id}
      width={width}
      gridlines={gridlines}
      breaks={scale.breaks.filter((b) => spansBreak(segments, b))}
      items={segments.map((segment) => ({
        role: segment.role,
        start: scale.x(segment.start),
        end: scale.x(segment.end),
        label: segmentLabel(segment),
        description: segmentTime(segment, now),
        details: <SegmentDetails segment={segment} now={now} />,
        faded: segment.faded,
        before: continuesBefore(segment),
        after: continuesAfter(segment),
        step: segment.stepIndex ?? undefined,
        onClick: onSegment && (() => onSegment(segment)),
      }))}
    />
  );
}

const rolesOf = (segments: Segment[]) => new Set(segments.map((s) => s.role));

/** One task's row in its details, on its own time scale; a click on a segment goes to it in the steps. */
export function TaskTimelineRow({
  task,
  now: baseNow,
  onSegment,
  mode,
  onModeChange: setMode,
  action,
}: {
  task: Task;
  now: number;
  onSegment?: (segment: Segment) => void;
  /** From `useTimeMode('task', 'wall')`. */
  mode: TimeMode;
  onModeChange: (mode: TimeMode) => void;
  /** The time scale's page key table action. */
  action?: string;
}) {
  const now = useLiveNow(isLive(task), baseNow);
  const segments = useMemo(() => taskSegments(task, now), [task, now]);
  const [axisRef, width] = useTimelineWidth(DEFAULT_WIDTH);
  if (!segments.length) return null;
  const scale = timeScale(segments, mode, width);
  const marks = ticks(scale, width);
  return (
    <div className="flex flex-col gap-1" data-task-timeline={task.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text variant="label">Timeline</Text>
        <ModeSwitch mode={mode} onChange={setMode} action={action} />
      </div>
      <TimelineAxis marks={marks} ref={axisRef} />
      <TaskTrack
        width={width}
        task={task}
        segments={segments}
        scale={scale}
        gridlines={marks.filter((m) => m.day)}
        now={now}
        onSegment={onSegment}
      />
      <TaskLegend roles={rolesOf(segments)} restarted={segments.some((s) => s.faded)} />
    </div>
  );
}

/** Narrow windows stack each row: its title above a full-width track. */
const NARROW_TIMELINE_QUERY = '(max-width: 639px)';

/** Pages the timeline by day from the keyboard. */
export interface TimelineKeys {
  page: (direction: -1 | 1) => void;
  /** Goes to the latest day. */
  latest: () => void;
}

/** Where the timeline can go: days before and after the shown one, and whether it shows the latest. */
export interface TimelineNav {
  previous: boolean;
  next: boolean;
  latest: boolean;
}

/**
 * The tasks of one calendar day, in local time, as rows on one time axis,
 * newest first; a click on a row opens its task. It opens on the latest day
 * with tasks and pages to the days before and after that have any.
 * `tasks` are those `onTimeline`.
 */
export function TaskTimeline({
  tasks,
  now: baseNow,
  onSelect,
  keys,
  onNav,
  mode,
  onModeChange: setMode,
}: {
  tasks: Task[];
  now: number;
  onSelect: (id: number) => void;
  keys?: Ref<TimelineKeys>;
  /** Told where the timeline can go, on each change. */
  onNav?: (nav: TimelineNav) => void;
  /** From `useTimeMode('all', 'active')`. */
  mode: TimeMode;
  onModeChange: (mode: TimeMode) => void;
}) {
  const now = useLiveNow(tasks.some(isLive), baseNow);
  // The day asked for; null follows the latest.
  const [wanted, setWanted] = useState<number | null>(null);
  const stacked = useMediaQuery(NARROW_TIMELINE_QUERY);
  const [axisRef, width] = useTimelineWidth(DEFAULT_WIDTH);
  const sorted = useMemo(() => [...tasks].sort((a, b) => b.created_at - a.created_at || b.id - a.id), [tasks]);
  // Which days each task is on, once per change of the tasks: running segments are kept by where they start.
  const index = useMemo(() => {
    const at = Date.now() / 1000;
    return dayIndex(sorted.map((task) => taskSegments(task, at)));
  }, [sorted]);
  // Running segments add days only as the clock reaches them.
  const today = dayStart(now);
  const days = useMemo(() => indexDays(index, today), [index, today]);
  const latest = days.length ? days[days.length - 1] : null;
  const day = (wanted != null ? nearestDay(days, wanted) : null) ?? latest;
  const root = useRef<HTMLDivElement>(null);
  // The direction paged while focus was in the timeline, so it stays there if its control goes.
  const refocus = useRef<-1 | 1 | null>(null);
  const goTo = (next: number | null, direction: -1 | 1) => {
    if (next == null) return;
    if (root.current?.contains(document.activeElement)) refocus.current = direction;
    setWanted(next === latest ? null : next);
  };
  useLayoutEffect(() => {
    const direction = refocus.current;
    refocus.current = null;
    const el = root.current;
    if (direction == null || !el || el.contains(document.activeElement)) return;
    const button = (label: string) =>
      el.querySelector<HTMLElement>(`button[aria-label="${label}"]:not([disabled]):not([aria-disabled="true"])`);
    const [ahead, behind] = direction < 0 ? ['Previous day', 'Next day'] : ['Next day', 'Previous day'];
    (button(ahead) ?? button(behind) ?? el.querySelector<HTMLElement>('[data-timeline-day-label]'))?.focus();
  }, [day]);
  const previous = day != null ? adjacentDay(days, day, -1) : null;
  const next = day != null ? adjacentDay(days, day, 1) : null;
  useImperativeHandle(keys, () => ({
    page: (direction) => goTo(direction < 0 ? previous : next, direction),
    latest: () => goTo(latest, 1),
  }));
  const hasPrevious = previous != null;
  const hasNext = next != null;
  const atLatest = day === latest;
  useEffect(() => {
    onNav?.({ previous: hasPrevious, next: hasNext, latest: atLatest });
  }, [onNav, hasPrevious, hasNext, atLatest]);
  const rows = useMemo(
    () =>
      sorted.flatMap((task, i) => {
        const timed = index.tasks[i].days.size > 0 || index.tasks[i].openFrom != null;
        // Open drafts have no time: they're listed with the latest day.
        if (!timed) return day === latest ? [{ task, segments: [] as Segment[] }] : [];
        if (day == null || !onDay(index.tasks[i], day, now)) return [];
        const segments = clipToDay(taskSegments(task, now), day);
        return segments.length ? [{ task, segments }] : [];
      }),
    [sorted, index, day, latest, now],
  );
  const all = rows.flatMap((r) => r.segments);
  const scale = timeScale(all, mode, width);
  const marks = ticks(scale, width);
  return (
    <div ref={root} className="contents">
      <div className="flex min-h-0 flex-col gap-2" data-task-timeline-all>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {day != null && (
            <div className="flex items-center gap-1" data-timeline-day={day}>
              <IconButton
                label="Previous day"
                shortcut="left"
                data-page-action="timeline-previous-day"
                icon={<ChevronLeft />}
                size="sm"
                disabled={previous == null}
                onClick={() => goTo(previous, -1)}
              />
              <Text
                variant="label"
                className="btm-focus-ring min-w-24 text-center"
                tabIndex={-1}
                data-timeline-day-label
              >
                {dayLabel(day, now)}
              </Text>
              <IconButton
                label="Next day"
                shortcut="right"
                data-page-action="timeline-next-day"
                icon={<ChevronRight />}
                size="sm"
                disabled={next == null}
                onClick={() => goTo(next, 1)}
              />
              {day !== latest && (
                <Button variant="ghost" size="sm" data-page-action="timeline-latest" onClick={() => goTo(latest, 1)}>
                  Latest
                </Button>
              )}
            </div>
          )}
          <ModeSwitch mode={mode} onChange={setMode} action="timeline-scale" />
          <TaskLegend roles={rolesOf(all)} restarted={all.some((s) => s.faded)} />
        </div>
        <div className="relative min-h-0 scroll-pt-6 overflow-x-hidden overflow-y-auto" data-timeline-scroller>
          <div
            className={`grid items-center gap-x-3 ${stacked ? 'grid-cols-1 gap-y-0.5' : 'grid-cols-[--spacing(56)_1fr] gap-y-1'}`}
          >
            {!stacked && <TimelineHeader />}
            <TimelineHeader>
              {/* Drafts alone have no time to show. */}
              {all.length > 0 && <TimelineAxis marks={marks} ref={axisRef} />}
            </TimelineHeader>
            {rows.map(({ task, segments }) => (
              // Contents: the label and track are grid cells, and clicks on either bubble here.
              <div
                key={task.id}
                className="contents"
                data-timeline-row={task.id}
                data-page-action="task-open"
                onClick={() => onSelect(task.id)}
              >
                {/* As high as its badge takes taps, so they don't reach the tracks around it. */}
                <div
                  className={clsx(
                    'flex min-w-0 items-center gap-1.5 self-stretch pointer-coarse:min-h-11',
                    stacked ? 'pt-1.5 pointer-coarse:pt-0' : 'py-0.5',
                  )}
                >
                  <button
                    type="button"
                    className="btm-focus-ring px-1 min-w-0 flex-1 cursor-pointer self-stretch text-start"
                    data-timeline-row-button
                    aria-label={`${taskRef(task.id)} ${task.title}: ${taskStatus(task)}`}
                  >
                    <Text variant="supporting" lines={1}>
                      <Text variant="inherit" tabular>
                        {taskRef(task.id)}
                      </Text>{' '}
                      {task.title}
                    </Text>
                  </button>
                  {task.epic != null && <EpicBadge epic={task.epic} />}
                </div>
                {segments.length ? (
                  <TaskTrack width={width} task={task} segments={segments} scale={scale} gridlines={marks} now={now} />
                ) : (
                  <Text variant="supporting">{taskStatus(task)}</Text>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
