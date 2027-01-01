// Run with `just test-frontend` (bun test).
import { expect, test } from 'bun:test';
import { splitTimelineItems, timelineLayout } from './src/ui/timelineLayout';
import type { StepView as Step, TaskView as Task, Workspace } from './src/generated/protocol';
import { emptySpec, matchesTaskFilter } from './src/lib/tasks';
import {
  BREAK_PX,
  BREAK_THRESHOLD,
  DEFAULT_WIDTH,
  MIN_RUN_PX,
  adjacentDay,
  clipToDay,
  continuesAfter,
  continuesBefore,
  dayIndex,
  dayLabel,
  dayStart,
  hasTimeline,
  isLive,
  indexDays,
  nearestDay,
  nextDay,
  onDay,
  onTimeline,
  spanDays,
  labelExtent,
  maxBreaks,
  segmentName,
  spansBreak,
  taskDays,
  taskSegments,
  ticks,
  timeScale,
} from './src/lib/taskTimeline';

function step(change: Partial<Step>): Step {
  return {
    kind: 'implement',
    stage: null,
    agent: emptySpec().implementer!,
    pane_id: null,
    launched: true,
    started_at: 0,
    ended_at: null,
    report_id: null,
    report_preview: null,
    head: null,
    changes_from: null,
    changes_base: null,
    restarted: false,
    reminded: false,
    dismissed: false,
    adopted: false,
    models: [],
    chat: null,
    usage: null,
    attempts: [],
    waits: [],
    ...change,
  };
}

function task(change: Partial<Task> = {}): Task {
  const spec = emptySpec();
  return {
    id: 1,
    title: 'Add a timeline',
    detail_version: 'initial',
    report_step: null,
    repo: '/r',
    repo_name: null,
    readiness: null,
    queued: null,
    queue_position: null,
    limit_wait: null,
    epic: null,
    owner: null,
    released_workspace: null,
    requested_base: 'main',
    plan: null,
    implementer: spec.implementer!,
    planner_implements: false,
    stages: spec.stages,
    accepted: false,
    outcome: { type: 'pull_request', merge: 'manual' },
    planner_questions: spec.planner_questions,
    implementer_questions: spec.implementer_questions,
    reviewer_questions: spec.reviewer_questions,
    interface: 'tui',
    permissions: 'auto',
    created_at: 0,
    finished_at: null,
    blocked: null,
    phase: 'running',
    steps: [],
    workspace: 1,
    planner_pane: null,
    implementer_pane: null,
    pr: null,
    merge_requested_at: null,
    merge_duration: null,
    marked_ready: null,
    attention: null,
    waits: [],
    usage: null,
    check_rounds: [],
    request: null,
    dependencies: [],
    cancel_reason: null,
    ...change,
  };
}

const usage = (input: number, cost: number | null = null) => ({
  input_tokens: input,
  output_tokens: 0,
  cached_tokens: 0,
  cache_write_tokens: 0,
  reasoning_tokens: 0,
  requests: 1,
  tool_calls: 1,
  duration_ms: 0,
  cost_usd: cost,
});

test('a merged task: setup, attempts, waits, checks, and the merge queue', () => {
  const merged = task({
    phase: 'done',
    finished_at: 1000,
    steps: [
      step({
        started_at: 20,
        ended_at: 200,
        usage: usage(300, 3),
        attempts: [{ agent: null, started_at: 10, ended_at: 15, pane_id: null, usage: usage(100, 1), model_window: null }],
      }),
      step({
        kind: 'review',
        stage: 0,
        started_at: 200,
        ended_at: 400,
        waits: [{ since: 250, until: 300, reason: 'blocked' }],
      }),
    ],
    check_rounds: [
      { after: 2, head: null, started_at: 400, ended_at: 500, state: 'passed', done: 1, total: 1, failed: [] },
    ],
    merge_requested_at: 600,
    merge_duration: 300,
  });
  const segments = taskSegments(merged, 5000);
  expect(segments.map((s) => [s.role, s.start, s.end, s.faded])).toEqual([
    ['setup', 0, 10, false],
    ['implement', 10, 15, true],
    ['implement', 20, 200, false],
    ['review', 200, 400, false],
    ['waiting', 250, 300, false],
    ['ci', 400, 500, false],
    ['merge', 600, 900, false],
  ]);
  // The current attempt's usage leaves out the restarted one's.
  expect(segments[2].usage?.input_tokens).toBe(200);
  expect(segments[2].usage?.cost_usd).toBe(2);
  expect(segmentName(segments[1])).toBe('Implement · restarted attempt 1');
  expect(segmentName(segments[3])).toBe('Review 1');
  expect(segmentName(segments[4])).toBe('Waiting on you');
});

test('a running task extends to now; drafts have no segments', () => {
  const running = task({ steps: [step({ started_at: 10, waits: [{ since: 50, until: null, reason: 'question' }] })] });
  const segments = taskSegments(running, 100);
  expect(segments.filter((s) => s.open).map((s) => [s.role, s.end])).toEqual([
    ['implement', 100],
    ['waiting', 100],
  ]);
  expect(taskSegments(task({ phase: 'draft' }), 100)).toEqual([]);
  expect(taskSegments(task({ phase: 'setup' }), 100).map((s) => [s.role, s.end])).toEqual([['setup', 100]]);
});

test('a task that waited for its dependencies: then setup from when they were met', () => {
  const t = task({
    created_at: 0,
    blocked: { after: [12, 14], until: 500 },
    // Its links may have changed or gone since: the record names what it waited for.
    dependencies: [],
    steps: [step({ started_at: 520, ended_at: 600 })],
    phase: 'done',
    finished_at: 600,
  });
  const segments = taskSegments(t, 1000);
  expect(segments.map((s) => [s.role, s.start, s.end, s.open])).toEqual([
    ['blocked', 0, 500, false],
    ['setup', 500, 520, false],
    ['implement', 520, 600, false],
  ]);
  expect(segments[0].after).toEqual([12, 14]);
  expect(segmentName(segments[0])).toBe('Waiting on tasks');
  // Never blocked: setup from the start.
  const never = task({ created_at: 0, dependencies: [{ task: 12, on_cancel: 'cancel' }], steps: [step({ started_at: 20 })] });
  expect(taskSegments(never, 100).map((s) => [s.role, s.start, s.end])).toEqual([
    ['setup', 0, 20],
    ['implement', 20, 100],
  ]);
});

test('a blocked task is live, and its wait grows with the clock', () => {
  const blocked = task({
    created_at: 100,
    phase: 'blocked',
    dependencies: [{ task: 3, on_cancel: 'cancel' }],
    blocked: { after: [3], until: null },
  });
  expect(hasTimeline(blocked)).toBe(true);
  expect(isLive(blocked)).toBe(true);
  expect(taskSegments(blocked, 400).map((s) => [s.role, s.start, s.end, s.open])).toEqual([['blocked', 100, 400, true]]);
  expect(taskSegments(blocked, 900)[0].end).toBe(900);
  expect(taskDays(taskSegments(blocked, 400)).openFrom).toBe(100);
  expect(taskSegments(blocked, 400)[0].after).toEqual([3]);
  // Canceled while blocked: the wait ends then, and setup never ran.
  const canceled = { ...blocked, phase: 'canceled', finished_at: 500 } as Task;
  expect(isLive(canceled)).toBe(false);
  expect(taskSegments(canceled, 900).map((s) => [s.role, s.start, s.end, s.open])).toEqual([
    ['blocked', 100, 500, false],
  ]);
  // Canceled in setup, never blocked: setup until then.
  const inSetup = task({ created_at: 100, phase: 'canceled', finished_at: 500 });
  expect(taskSegments(inSetup, 900).map((s) => [s.role, s.start, s.end])).toEqual([['setup', 100, 500]]);
  expect(hasTimeline(task({ phase: 'draft' }))).toBe(false);
  expect(isLive(task({ phase: 'draft' }))).toBe(false);
});

test('a long block is idle in active time, with a break of its own, while setup stays drawn', () => {
  const hour = 3600;
  const t = task({
    created_at: 0,
    blocked: { after: [3], until: 10 * hour },
    steps: [step({ started_at: 10 * hour + 60, ended_at: 11 * hour })],
    phase: 'done',
    finished_at: 11 * hour,
  });
  const scale = timeScale(taskSegments(t, 12 * hour), 'active');
  // Cut at the block's end: the minute of setup after it isn't in the break.
  expect(scale.breaks.map((b) => [b.start, b.end])).toEqual([[0, 10 * hour]]);
  expect(scale.x(10 * hour + 60) - scale.x(10 * hour)).toBeCloseTo((60 / 3600) * (1 - BREAK_PX / DEFAULT_WIDTH));
});

test('a round of checks left open ends where the next step starts', () => {
  const t = task({
    steps: [step({ started_at: 0, ended_at: 10 }), step({ kind: 'fix_checks', started_at: 50 })],
    check_rounds: [
      { after: 1, head: null, started_at: 10, ended_at: null, state: 'failed', done: 1, total: 1, failed: [] },
    ],
  });
  const ci = taskSegments(t, 100).find((s) => s.role === 'ci');
  expect([ci?.start, ci?.end]).toEqual([10, 50]);
  expect(taskSegments(t, 100).find((s) => s.step?.kind === 'fix_checks')?.role).toBe('fix');
});

test('active time collapses idle spans over the threshold into breaks', () => {
  const night = 12 * 3600;
  const t = task({
    phase: 'done',
    finished_at: night + 400,
    steps: [step({ started_at: 0, ended_at: 100 }), step({ kind: 'review', stage: 0, started_at: night, ended_at: night + 100 })],
    merge_requested_at: night + 100,
    merge_duration: 300,
  });
  const segments = taskSegments(t, night + 1000);
  const wall = timeScale(segments, 'wall');
  expect(wall.breaks).toEqual([]);
  expect(wall.x(night)).toBeCloseTo(night / (night + 400));
  const active = timeScale(segments, 'active');
  // The night; the merge queue's 5 minutes don't pass the threshold.
  expect(active.breaks.map((b) => [b.start, b.end])).toEqual([[100, night]]);
  expect(night + 400 - (night + 100)).toBe(BREAK_THRESHOLD);
  expect(active.x(0)).toBe(0);
  expect(active.x(night + 400)).toBeCloseTo(1);
  // The first step takes its share of the 500 s kept, less the break's width.
  expect(active.x(100)).toBeCloseTo((100 / 500) * (1 - BREAK_PX / DEFAULT_WIDTH));
  expect(active.x(night) - active.x(100)).toBeLessThan(0.05);
  // Monotonic through the break.
  expect(active.x(night / 2)).toBeGreaterThan(active.x(100));
  expect(active.x(night / 2)).toBeLessThan(active.x(night));
  expect(ticks(active).length).toBeGreaterThanOrEqual(1);
});

test('wall-clock ticks mark day boundaries', () => {
  const start = new Date(2026, 11, 5, 20).getTime() / 1000;
  const scale = timeScale(
    taskSegments(task({ created_at: start, steps: [step({ started_at: start + 60 })] }), start + 8 * 3600),
    'wall',
  );
  const days = ticks(scale).filter((t) => t.day);
  expect(days.map((t) => t.time)).toEqual([new Date(2026, 11, 6).getTime() / 1000]);
});

test('filters by number, title, repository, and branch', () => {
  const t = task({ id: 12 });
  const workspace = { repo_name: 'oodi', branch: '50-task-timeline' } as Workspace;
  expect(matchesTaskFilter(t, workspace, '')).toBe(true);
  expect(matchesTaskFilter(t, workspace, 'T12')).toBe(true);
  expect(matchesTaskFilter(t, workspace, 't12')).toBe(true);
  expect(matchesTaskFilter(t, workspace, '#12')).toBe(false);
  const regression = task({ title: 'Fix the regression from #510' });
  expect(matchesTaskFilter(regression, workspace, '#510')).toBe(true);
  expect(matchesTaskFilter(t, workspace, '12')).toBe(true);
  expect(matchesTaskFilter(t, workspace, '1')).toBe(false);
  expect(matchesTaskFilter(t, workspace, 'timeline oodi')).toBe(true);
  expect(matchesTaskFilter(t, workspace, '50-task')).toBe(true);
  expect(matchesTaskFilter(t, workspace, 'login')).toBe(false);
});

test('filters by epic', () => {
  const t = task({ id: 12, epic: 3 });
  expect(matchesTaskFilter(t, null, 'E3')).toBe(true);
  expect(matchesTaskFilter(t, null, 'e3 timeline')).toBe(true);
  expect(matchesTaskFilter(t, null, 'E4')).toBe(false);
  expect(matchesTaskFilter(task({ id: 12 }), null, 'E3')).toBe(false);
});

test('a long merge queue keeps a break of its own', () => {
  const t = task({
    phase: 'done',
    finished_at: 20_000,
    steps: [step({ started_at: 0, ended_at: 100 })],
    merge_requested_at: 10_000,
    merge_duration: 10_000,
  });
  const scale = timeScale(taskSegments(t, 30_000), 'active');
  expect(scale.breaks.map((b) => [b.start, b.end])).toEqual([
    [100, 10_000],
    [10_000, 20_000],
  ]);
  expect(scale.x(20_000) - scale.x(10_000)).toBeCloseTo(BREAK_PX / DEFAULT_WIDTH);
});

test('a merged task keeps its request; one saved before that ends its queue when it finished', () => {
  const steps = [step({ started_at: 0, ended_at: 100 })];
  const kept = task({ phase: 'merged', steps, merge_requested_at: 200, merge_duration: 50 });
  expect(taskSegments(kept, 1000).filter((s) => s.role === 'merge').map((s) => [s.start, s.end])).toEqual([[200, 250]]);
  const saved = task({ phase: 'done', finished_at: 400, steps, merge_requested_at: null, merge_duration: 50 });
  expect(taskSegments(saved, 1000).filter((s) => s.role === 'merge').map((s) => [s.start, s.end])).toEqual([[350, 400]]);
  // Never before the work it follows.
  const long = task({ phase: 'done', finished_at: 400, steps, merge_requested_at: null, merge_duration: 1000 });
  expect(taskSegments(long, 1000).filter((s) => s.role === 'merge').map((s) => [s.start, s.end])).toEqual([[100, 400]]);
});

test("a task's wait doesn't collapse another task's work, and a long setup collapses", () => {
  const hour = 3600;
  const waiting = task({
    id: 1,
    steps: [step({ started_at: 0, ended_at: 2 * hour, waits: [{ since: 100, until: 2 * hour - 100, reason: 'question' }] })],
  });
  const working = task({ id: 2, created_at: 0, steps: [step({ started_at: 50, ended_at: 2 * hour })] });
  const scale = timeScale([...taskSegments(waiting, 3 * hour), ...taskSegments(working, 3 * hour)], 'active');
  expect(scale.breaks).toEqual([]);
  // A draft started a day after it was created.
  const late = task({ created_at: 0, steps: [step({ started_at: 24 * hour, ended_at: 24 * hour + 600 })] });
  const lateScale = timeScale(taskSegments(late, 25 * hour), 'active');
  expect(lateScale.breaks.map((b) => [b.start, b.end])).toEqual([[0, 24 * hour]]);
});

test('ticks: active time ends at the end; short spans get their start; many days are thinned', () => {
  const plain = timeScale(taskSegments(task({ steps: [step({ started_at: 0, ended_at: 600 })] }), 600), 'active');
  expect(ticks(plain).map((t) => t.at)).toEqual([0, 1]);
  const start = new Date(2026, 11, 5, 12, 0, 10).getTime() / 1000;
  const short = timeScale(taskSegments(task({ created_at: start, steps: [step({ started_at: start + 5 })] }), start + 30), 'wall');
  expect(ticks(short).length).toBeGreaterThanOrEqual(1);
  const month = timeScale(
    taskSegments(task({ created_at: start, steps: [step({ started_at: start + 60 })] }), start + 90 * 86400),
    'wall',
  );
  const days = ticks(month).filter((t) => t.day);
  expect(days.length).toBeLessThanOrEqual(6);
  expect(days[days.length - 1].time).toBeGreaterThan(start + 60 * 86400);
});

test("a restarted step's attempt without telemetry has no usage, and an open round stops at the next step's first attempt", () => {
  const restarted = task({
    steps: [
      step({ started_at: 0, ended_at: 10 }),
      step({
        kind: 'fix_checks',
        started_at: 80,
        usage: usage(100),
        attempts: [{ agent: null, started_at: 40, ended_at: 70, pane_id: null, usage: usage(100), model_window: null }],
      }),
    ],
    check_rounds: [
      { after: 1, head: null, started_at: 10, ended_at: null, state: 'failed', done: 1, total: 1, failed: [] },
    ],
  });
  const segments = taskSegments(restarted, 100);
  expect(segments.find((s) => s.step?.kind === 'fix_checks' && !s.faded)?.usage).toBeNull();
  const ci = segments.find((s) => s.role === 'ci');
  expect([ci?.start, ci?.end]).toEqual([10, 40]);
});

/** Tasks over `days` days, a few a day, each an hour's work with idle gaps between them. */
function manyDays(days: number) {
  const start = new Date(2026, 11, 1, 9).getTime() / 1000;
  const tasks: Task[] = [];
  for (let d = 0; d < days; d++) {
    for (let i = 0; i < 4; i++) {
      const at = start + d * 86400 + i * 2 * 3600;
      tasks.push(
        task({
          id: tasks.length + 1,
          created_at: at,
          phase: 'done',
          finished_at: at + 3600,
          steps: [step({ started_at: at, ended_at: at + 1800 }), step({ kind: 'review', stage: 0, started_at: at + 1800, ended_at: at + 3600 })],
        }),
      );
    }
  }
  return tasks;
}

test('breaks are limited by width, and each run of work keeps a minimum width', () => {
  const tasks = manyDays(4);
  const segments = tasks.flatMap((t) => taskSegments(t, 0));
  for (const width of [320, 351, 1000]) {
    const scale = timeScale(segments, 'active', width);
    expect(scale.breaks.length).toBeLessThanOrEqual(maxBreaks(width));
    expect(maxBreaks(351)).toBeLessThanOrEqual(8);
    // The longest gaps, the nights, are kept first.
    expect(scale.breaks.filter((b) => b.end - b.start > 12 * 3600).length).toBe(3);
    // Every task's work is at least MIN_RUN_PX wide where it ran in its own run.
    const runs = [scale.start, ...scale.breaks.flatMap((b) => [b.start, b.end]), scale.end];
    for (let i = 0; i < runs.length; i += 2) {
      if (runs[i + 1] > runs[i]) expect((scale.x(runs[i + 1]) - scale.x(runs[i])) * width).toBeGreaterThanOrEqual(MIN_RUN_PX - 0.01);
    }
    // Breaks never fall on work.
    for (const b of scale.breaks) {
      for (const s of segments.filter((s) => s.role !== 'setup')) expect(s.end <= b.start || s.start >= b.end).toBe(true);
    }
    // Monotonic, from 0 to 1.
    expect(scale.x(scale.start)).toBe(0);
    expect(scale.x(scale.end)).toBeCloseTo(1);
    const times = segments.flatMap((s) => [s.start, s.end]).sort((a, b) => a - b);
    times.slice(1).forEach((t, i) => expect(scale.x(t)).toBeGreaterThanOrEqual(scale.x(times[i])));
  }
});

test("a short gap in a long run isn't collapsed: it takes less room than a break", () => {
  const t = task({
    phase: 'done',
    finished_at: 10 * 3600,
    steps: [step({ started_at: 0, ended_at: 5 * 3600 }), step({ kind: 'review', stage: 0, started_at: 5 * 3600 + 400, ended_at: 10 * 3600 })],
  });
  expect(timeScale(taskSegments(t, 0), 'active', 351).breaks).toEqual([]);
});

test('a break shows on rows whose task ran across it', () => {
  const tasks = manyDays(2);
  const scale = timeScale(
    tasks.flatMap((t) => taskSegments(t, 0)),
    'active',
    351,
  );
  const night = scale.breaks.find((b) => b.end - b.start > 12 * 3600)!;
  expect(tasks.filter((t) => spansBreak(taskSegments(t, 0), night))).toEqual([]);
  const long = task({ created_at: night.start - 60, phase: 'done', finished_at: night.end + 60, steps: [step({ started_at: night.start - 60, ended_at: night.end + 60 })] });
  expect(spansBreak(taskSegments(long, 0), night)).toBe(true);
});

test("tick labels don't overlap, and carry the date only where the day changes", () => {
  const segments = manyDays(4).flatMap((t) => taskSegments(t, 0));
  for (const mode of ['active', 'wall'] as const) {
    for (const width of [320, 351, 800]) {
      const marks = ticks(timeScale(segments, mode, width), width);
      expect(marks.length).toBeGreaterThanOrEqual(2);
      const extents = marks.map((m) => labelExtent(m.at, m.label, width)).sort((a, b) => a[0] - b[0]);
      extents.slice(1).forEach((e, i) => expect(e[0]).toBeGreaterThanOrEqual(extents[i][1]));
      if (mode === 'active') {
        const days = marks.map((m) => new Date(m.time * 1000).toDateString());
        marks.forEach((m, i) => expect(m.label.includes(' ') && /[A-Za-z]{3}/.test(m.label)).toBe(i === 0 || days[i] !== days[i - 1]));
      }
    }
  }
});

/** Runs `f` with the local time zone set to `tz`. */
function inZone(tz: string, f: () => void) {
  const saved = process.env.TZ;
  process.env.TZ = tz;
  try {
    f();
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m, d, h, min).getTime() / 1000;

test('days are local calendar days, 23 or 25 hours long across DST changes', () => {
  inZone('America/New_York', () => {
    // Spring forward on Mar 8, 2026; fall back on Nov 1, 2026.
    const spring = local(2026, 2, 8);
    expect(nextDay(spring) - spring).toBe(23 * 3600);
    const fall = local(2026, 10, 1);
    expect(nextDay(fall) - fall).toBe(25 * 3600);
    expect(dayStart(local(2026, 10, 1, 23, 30))).toBe(fall);
    expect(dayStart(nextDay(fall))).toBe(nextDay(fall));
    expect(spanDays(local(2026, 10, 1, 22), local(2026, 10, 3, 1))).toEqual([fall, nextDay(fall), nextDay(nextDay(fall))]);
    // Ending exactly at midnight stays in its day; an instant at midnight is in the day it starts.
    expect(spanDays(local(2026, 10, 1, 22), nextDay(fall))).toEqual([fall]);
    expect(spanDays(nextDay(fall), nextDay(fall))).toEqual([nextDay(fall)]);
  });
  inZone('Europe/Berlin', () => {
    const day = local(2026, 9, 25);
    expect(nextDay(day) - day).toBe(25 * 3600);
  });
  // Where clocks skip midnight, the day starts at 1:00, and paging still lands on day starts.
  inZone('America/Santiago', () => {
    const before = local(2026, 8, 5);
    const skipped = nextDay(before);
    expect(new Date(skipped * 1000).getHours()).toBe(1);
    expect(dayStart(local(2026, 8, 6, 12))).toBe(skipped);
    expect(nextDay(skipped) - skipped).toBe(23 * 3600);
    expect(spanDays(before + 3600, nextDay(skipped) + 3600)).toEqual([before, skipped, nextDay(skipped)]);
  });
});

test('a task across midnight is on both days, clipped to each, and marked where it continues', () => {
  inZone('Europe/Berlin', () => {
    // Over the night clocks go back, Oct 25, 2026.
    const start = local(2026, 9, 24, 22);
    const end = local(2026, 9, 25, 4);
    const t = task({
      created_at: start,
      phase: 'done',
      finished_at: end,
      steps: [step({ started_at: start, ended_at: end })],
    });
    const segments = taskSegments(t, end);
    const first = local(2026, 9, 24);
    const second = nextDay(first);
    const index = dayIndex([segments]);
    expect(indexDays(index, end + 86400 * 5)).toEqual([first, second]);
    expect(onDay(index.tasks[0], first, end)).toBe(true);
    expect(onDay(index.tasks[0], second, end)).toBe(true);
    expect(onDay(index.tasks[0], nextDay(second), end)).toBe(false);

    const before = clipToDay(segments, first).find((s) => s.step)!;
    expect(before.start).toBe(start);
    expect(before.end).toBe(second);
    expect(continuesBefore(before)).toBe(false);
    expect(continuesAfter(before)).toBe(true);
    expect(before.whole).toEqual({ start, end });
    const after = clipToDay(segments, second).find((s) => s.step)!;
    expect(after.start).toBe(second);
    expect(after.end).toBe(end);
    expect(continuesBefore(after)).toBe(true);
    expect(continuesAfter(after)).toBe(false);
    // Five hours to 4:00: the clock went back an hour at 3:00.
    expect(after.end - after.start).toBe(5 * 3600);
    // The axis fits the day's part.
    const scale = timeScale(clipToDay(segments, second), 'wall');
    expect(scale.start).toBe(second);
    expect(scale.end).toBe(end);
    // Within a day, nothing is cut.
    expect(clipToDay(segments, first).every((s) => s.start >= first && s.end <= second)).toBe(true);
    expect(clipToDay(segments, nextDay(second))).toEqual([]);
  });
});

test("a running task's days follow the clock, and drafts are on no day", () => {
  inZone('America/New_York', () => {
    const start = local(2026, 11, 1, 20);
    const running = task({ id: 2, created_at: start, steps: [step({ started_at: start })] });
    // Indexed once, an hour in.
    const index = dayIndex([taskSegments(running, start + 3600), taskSegments(task({ phase: 'draft' }), start)]);
    expect(index.tasks[1]).toEqual({ days: new Set(), openFrom: null });
    expect(index.openFrom).toBe(start);
    const later = local(2026, 11, 3, 9);
    expect(indexDays(index, later)).toEqual([local(2026, 11, 1), local(2026, 11, 2), local(2026, 11, 3)]);
    expect(onDay(index.tasks[0], local(2026, 11, 3), later)).toBe(true);
    expect(onDay(index.tasks[0], local(2026, 11, 3), start + 3600)).toBe(false);
  });
});

test('the timeline lists open drafts, but no finished task that never ran', () => {
  expect(onTimeline(task({ phase: 'draft', workspace: null }))).toBe(true);
  const canceled = { phase: 'canceled', finished_at: 100, workspace: null } as const;
  expect(onTimeline(task({ ...canceled, cancel_reason: 'Canceled with epic E42' }))).toBe(false);
  // Canceled while blocked, queued or running.
  expect(onTimeline(task({ ...canceled, blocked: { after: [2], until: null } }))).toBe(true);
  expect(onTimeline(task({ ...canceled, waits: [{ reason: 'task_limit', since: 10, until: 100 }] }))).toBe(true);
  expect(onTimeline(task({ ...canceled, steps: [step({ started_at: 10, ended_at: 100 })] }))).toBe(true);
});

test('paging skips days without tasks and stops at either end', () => {
  const days = manyDays(3)
    .filter((_, i) => i < 4 || i >= 8)
    .map((t) => taskSegments(t, 0));
  const all = indexDays(dayIndex(days), 0);
  const [d1, d3] = [dayStart(local(2026, 11, 1, 9)), dayStart(local(2026, 11, 3, 9))];
  expect(all).toEqual([d1, d3]);
  expect(adjacentDay(all, d3, -1)).toBe(d1);
  expect(adjacentDay(all, d1, -1)).toBe(null);
  expect(adjacentDay(all, d1, 1)).toBe(d3);
  expect(adjacentDay(all, d3, 1)).toBe(null);
  // A day the filter emptied gives way to the nearest, the earlier on a tie.
  expect(nearestDay(all, d1)).toBe(d1);
  expect(nearestDay(all, nextDay(d1))).toBe(d1);
  expect(nearestDay(all, nextDay(d3))).toBe(d3);
  expect(nearestDay([], d1)).toBe(null);
});

test('day labels', () => {
  const now = local(2026, 11, 6, 15);
  expect(dayLabel(local(2026, 11, 6), now)).toBe('Today');
  expect(dayLabel(local(2026, 11, 5), now)).toBe('Yesterday');
  const older = dayLabel(local(2026, 11, 3), now);
  expect(older).toMatch(/Thu/);
  expect(older).not.toMatch(/2026/);
  expect(dayLabel(local(2025, 11, 3), now)).toMatch(/2025/);
});

test('with no work at all, active time is linear rather than all breaks', () => {
  // Stuck in setup for 20 minutes.
  const setup = task({ phase: 'setup', created_at: 0 });
  const scale = timeScale(taskSegments(setup, 1200), 'active', 351);
  expect(scale.breaks).toEqual([]);
  expect(scale.x(scale.end)).toBe(1);
  expect(scale.x(600)).toBeCloseTo(0.5);
  // A step waited on for its whole length.
  const waited = task({
    steps: [step({ started_at: 0, ended_at: 3600, waits: [{ since: 0, until: 3600, reason: 'question' }] })],
  });
  const waitScale = timeScale(taskSegments(waited, 3600), 'active', 351);
  expect(waitScale.breaks).toEqual([]);
  expect(waitScale.x(waitScale.end)).toBe(1);
});

test('tick labels stay inside the track', () => {
  const start = new Date(2026, 11, 1, 0, 25).getTime() / 1000;
  const spans = [6 * 3600, 40 * 3600, 79 * 3600, 3 * 86400];
  for (const span of spans) {
    const t = task({ created_at: start, phase: 'done', finished_at: start + span, steps: [step({ started_at: start, ended_at: start + span })] });
    for (const mode of ['active', 'wall'] as const) {
      for (const width of [320, 351, 800]) {
        for (const m of ticks(timeScale(taskSegments(t, 0), mode, width), width)) {
          const [a, b] = labelExtent(m.at, m.label, width);
          expect(a).toBeGreaterThanOrEqual(0);
          expect(b).toBeLessThanOrEqual(width + 1e-9);
        }
      }
    }
  }
});

test('a wall-clock span crossing one midnight keeps round times on a phone', () => {
  const start = new Date(2026, 11, 1, 0, 25).getTime() / 1000;
  const t = task({ created_at: start, phase: 'done', finished_at: start + 40 * 3600, steps: [step({ started_at: start, ended_at: start + 40 * 3600 })] });
  const marks = ticks(timeScale(taskSegments(t, 0), 'wall', 351), 351);
  expect(marks.filter((m) => m.day).length).toBe(1);
  expect(marks.filter((m) => !m.day).length).toBeGreaterThanOrEqual(1);
});

test('a span of more than 4,000 days keeps its newest days, finished or running', () => {
  inZone('UTC', () => {
    const start = Date.UTC(2015, 0, 1) / 1000;
    const end = Date.UTC(2026, 11, 6, 12) / 1000;
    const last = Date.UTC(2026, 11, 6) / 1000;
    const done = task({ created_at: start, phase: 'done', finished_at: end, steps: [step({ started_at: start, ended_at: end })] });
    const finished = indexDays(dayIndex([taskSegments(done, end)]), end);
    expect(finished.length).toBeGreaterThan(4000);
    expect(finished[finished.length - 1]).toBe(last);
    const running = task({ created_at: start, steps: [step({ started_at: start })] });
    const index = dayIndex([taskSegments(running, start + 60)]);
    const days = indexDays(index, end);
    expect(days[days.length - 1]).toBe(last);
    // Any time in the day gives the same days.
    expect(indexDays(index, last)).toEqual(days);
  });
});

test('grid collisions keep every button in order and near its tick, even at the edges', () => {
  for (const cols of [1, 10, 100, 333]) {
    const items = [0, 0, 0.001, 0.51, 0.51, 0.51, 0.51, 0.51, 0.99, 1, 1].map((start) => ({ start, end: start }));
    const { bars } = timelineLayout(items, cols);
    expect(bars.map((b) => b.item)).toEqual(items);
    bars.forEach(({ left, right, lane, item }, i) => {
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(cols);
      expect(right - left).toBe(1);
      expect(Math.abs(left - item.start * cols)).toBeLessThanOrEqual(3);
      if (i) {
        expect(left).toBeGreaterThanOrEqual(bars[i - 1].left);
        if (lane === bars[i - 1].lane) expect(left).toBeGreaterThan(bars[i - 1].right);
      }
    });
  }
});

test('adjacent spans leave a gap without accumulating drift', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ start: i / 20, end: (i + 1) / 20 }));
  const { bars, lanes } = timelineLayout(items.reverse(), 100);
  expect(lanes).toBe(1);
  bars.forEach(({ left, right }, i) => {
    expect(left).toBe(i * 5);
    expect(right).toBe(i === 19 ? 100 : i * 5 + 4);
  });
});

function layoutColumns(spans: number[][], cols = 100) {
  return timelineLayout(spans.map(([start, end]) => ({ start: start / cols, end: end / cols })), cols);
}

test('sub-column CI and merge overlap fits after the review', () => {
  const { lanes, bars } = layoutColumns([[60.25, 64.94], [64.94, 64.98], [64.979, 64.98]], 300);
  expect(lanes).toBe(1);
  expect(bars[2].left).toBeGreaterThan(bars[1].right);
});

test('reuse the first free lane without clipping simultaneous work', () => {
  const nested = layoutColumns([[0, 50], [10, 30], [20, 25], [40, 45]]);
  expect(nested.lanes).toBe(3);
  expect(nested.bars.map(bar => bar.lane)).toEqual([0, 1, 2, 1]);
  expect(nested.bars.map(bar => bar.right)).toEqual([50, 30, 25, 45]);
  const staggered = layoutColumns([[0, 20], [10, 30], [22, 25], [40, 45]]);
  expect(staggered.lanes).toBe(2);
  expect(staggered.bars.map(bar => bar.lane)).toEqual([0, 1, 0, 0]);
});

test('short followers take free space on the right before trimming a longer step', () => {
  const { lanes, bars } = layoutColumns([[132.91, 137.35], [137.35, 137.38], [137.379, 137.38]], 300);
  expect(lanes).toBe(1);
  expect(bars.map(({ left, right }) => [left, right])).toEqual([[133, 136], [137, 138], [139, 140]]);
});

test('continuations only reserve space inside their own bars', () => {
  for (const cols of [5, 100, 300]) {
    const items = [
      { start: 0, end: 1, before: true, after: true },
      { start: 0, end: 0 },
      { start: 1, end: 1 },
    ];
    const { bars } = timelineLayout(items, cols);
    expect(bars[0].left).toBe(0);
    expect(bars[1].before).toBe(2);
    expect(bars[1].after).toBe(2);
    expect(bars[2].left).toBe(cols - 1);
    for (const bar of bars) {
      expect(bar.right - bar.left - bar.before - bar.after).toBeGreaterThanOrEqual(1);
      expect(Math.abs(bar.left - bar.item.start * cols)).toBeLessThanOrEqual(3);
    }
  }
});

test('a short continuation at midnight keeps the earlier steps in order', () => {
  const items = [0.98, 0.99, 0.991, 0.992, 0.999].map((start, i) => ({
    start, end: i === 4 ? 1 : start, after: i === 4,
  }));
  const { bars } = timelineLayout(items, 100);
  bars.forEach(({ item, left, right, after }, i) => {
    if (i) expect(left).toBeGreaterThanOrEqual(bars[i - 1].left);
    expect(Math.abs(left - item.start * 100)).toBeLessThanOrEqual(3);
    expect(right - left - after).toBeGreaterThanOrEqual(1);
    expect(right).toBeLessThanOrEqual(100);
  });
});

test('a final short step shares the lane when its start rounds to the track edge', () => {
  for (const boundary of [99.9, 100]) {
    const { lanes, bars } = layoutColumns([[0, boundary], [boundary, 100]]);
    expect(lanes).toBe(1);
    expect(bars.map(bar => [bar.left, bar.right])).toEqual([[0, 98], [99, 100]]);
  }
});

test('leave room for short neighbors without collapsing a longer step', () => {
  const tail = layoutColumns([[0, 99.9], [99.9, 99.95], [99.95, 100]]);
  expect(tail.lanes).toBe(1);
  expect(tail.bars.map(bar => [bar.left, bar.right])).toEqual([[0, 96], [97, 98], [99, 100]]);
  const middle = layoutColumns([[0, 40], [40, 40], [40, 40], [40, 100]]);
  expect(middle.lanes).toBe(1);
  expect(middle.bars.map(bar => bar.left)).toEqual([0, 38, 40, 42]);
  const crowded = layoutColumns([[0, 96], [96, 99.9], [99.9, 99.95], [99.95, 100]]);
  expect(crowded.bars[1].right - crowded.bars[1].left).toBeGreaterThanOrEqual(2);
});

test('a wait for a slot is drawn as one for other tasks, with setup after it', () => {
  const roles = (t: Task) => taskSegments(t, 100).map((s) => [s.role, s.start, s.end, s.open]);
  const waited = (since: number, until: number | null) => ({ since, until, reason: 'task_limit' as const });
  const queued = task({ phase: 'setup', queued: { since: 10, recovery: null } });
  expect(roles(queued)).toEqual([['blocked', 10, 100, true]]);
  expect(segmentName(taskSegments(queued, 100)[0])).toBe('Waiting for a task slot');
  const setUp = task({ phase: 'setup', waits: [waited(10, 40)] });
  expect(roles(setUp)).toEqual([['setup', 40, 100, true], ['blocked', 10, 40, false]]);
  // Canceled in line, it never set up; canceled later, it did.
  const canceled = { phase: 'canceled', finished_at: 60 } as const;
  const inLine = { ...canceled, workspace: null };
  expect(roles(task({ ...inLine, waits: [waited(10, 60)] }))).toEqual([['blocked', 10, 60, false]]);
  // Also held for the user until then.
  const held = { since: 20, until: 60, reason: 'missing' as const };
  expect(roles(task({ ...inLine, waits: [held] }))).toEqual([['waiting', 20, 60, false]]);
  expect(roles(task({ ...canceled, waits: [waited(10, 40)] }))).toEqual([
    ['setup', 40, 60, false],
    ['blocked', 10, 40, false],
  ]);
  // One before a fix leaves setup as it was.
  const fixes = task({
    steps: [step({ started_at: 5, ended_at: 20 }), step({ kind: 'fix_checks', started_at: 50 })],
    waits: [waited(30, 50)],
  });
  expect(roles(fixes)[0]).toEqual(['setup', 0, 5, false]);
  expect(roles(fixes).at(-1)).toEqual(['blocked', 30, 50, false]);
});

test('usage limits interrupt work like questions but share the neutral wait legend', () => {
  const wait = { since: 100, until: 7100, reason: 'usage_limit' as const };
  for (const inStep of [true, false]) {
    const segments = taskSegments(task({
      steps: [step({ started_at: 0, ended_at: 7200, waits: inStep ? [wait] : [] })],
      waits: inStep ? [] : [wait],
    }), 7200);
    const limit = segments.find(s => s.wait)!;
    expect(limit.role).toBe('blocked');
    expect(segmentName(limit)).toBe('Waiting on a usage limit');
    expect(timeScale(segments, 'active').breaks.map(b => [b.start, b.end])).toEqual([[100, 7100]]);
    expect(timeScale(segments, 'wall').breaks).toEqual([]);
  }
});

const work = { role: 'implement', label: 'Implement step', description: 'whole step', start: 0.1, end: 0.9,
  before: true, after: true, faded: true, step: 2, onClick: () => {} } as const;
const pause = (start: number, end: number) => ({ role: 'waiting' as const, start, end, label: 'Wait', description: '' });

test('short waits share the lane and preserve both step targets and only outer arrows', () => {
  const items = splitTimelineItems([work, pause(0.5, 0.5001)]);
  const { bars, lanes } = timelineLayout(items, 100);
  expect(lanes).toBe(1);
  const [first, wait, last] = bars;
  expect(first.item).toEqual({ ...work, end: 0.5, after: false });
  expect(last.item).toEqual({ ...work, start: 0.5001, before: false, label: 'Implement step, part 2' });
  expect(wait.right - wait.left).toBe(1);
  expect(first.right).toBeLessThan(wait.left);
  expect(wait.right).toBeLessThan(last.left);
  expect(work.end).toBe(0.9);
});

test('cut steps and checks at either edge, through overlapping waits and across complete coverage', () => {
  for (const role of ['implement', 'ci'] as const) {
    const parts = (...waits: ReturnType<typeof pause>[]) =>
      splitTimelineItems([{ ...work, role }, ...waits]).filter(item => item.role === role)
        .map(item => [item.start, item.end, item.before, item.after]);
    expect(parts(pause(0, 0.2))).toEqual([[0.2, 0.9, false, true]]);
    expect(parts(pause(0.8, 1))).toEqual([[0.1, 0.8, true, false]]);
    expect(parts(pause(0.4, 1), pause(0, 0.4))).toEqual([[0.1, 0.1, false, false]]);
    expect(parts(pause(0.9, 1), pause(0, 0.1))).toEqual([[0.1, 0.9, true, true]]);
    expect(parts(pause(0.7, 0.8), pause(0.3, 0.6), pause(0.2, 0.4))).toEqual([
      [0.1, 0.2, true, false], [0.6, 0.7, false, false], [0.8, 0.9, false, true],
    ]);
  }
  const limit = { ...pause(0.4, 0.6), role: 'blocked' as const };
  expect(splitTimelineItems([work, limit]).filter(item => item.role === work.role)).toHaveLength(2);
});

function inlineBars(items: Parameters<typeof splitTimelineItems>[0]) {
  const { bars, lanes } = timelineLayout(splitTimelineItems(items), 200);
  expect(lanes).toBe(1);
  bars.forEach(({ left, right, before, after }, i) => {
    expect(right - left - before - after).toBeGreaterThanOrEqual(1);
    if (i) expect(left).toBeGreaterThan(bars[i - 1].right);
    expect(right).toBeLessThanOrEqual(200);
  });
  return bars;
}

test('a same-second wait precedes the work that starts or resumes at that tick', () => {
  const step = { ...work, before: false, after: false };
  expect(inlineBars([step, pause(0.5, 0.5)]).map(b => b.item.role)).toEqual(['implement', 'waiting', 'implement']);
  expect(inlineBars([step, pause(0.1, 0.1)]).map(b => b.item.role)).toEqual(['waiting', 'implement']);
});

test('setup retries and merge queue interruptions stay inline', () => {
  for (const role of ['setup', 'merge'] as const) {
    expect(inlineBars([{ ...work, role }, pause(0.2, 0.8)]).map(b => b.item.role)).toEqual([role, 'waiting', role]);
  }
});

test('a wait makes room for covered steps and instant or stopped rounds at their own ticks', () => {
  for (const end of [0.3, 0.6]) {
    const bars = inlineBars([pause(0.1, 0.9), { role: 'ci', label: 'CI', description: 'Checks', start: 0.3, end }]);
    expect(bars.map(b => b.item.role)).toEqual(['waiting', 'ci', 'waiting']);
    expect(bars[1].left).toBe(60);
    expect(bars[1].right).toBe(61);
    expect(bars[2].item.label).toBe('Wait, part 2');
  }
  const bars = inlineBars([{ ...work, end: 0.2 }, { ...work, start: 0.2, end: 0.3 }, pause(0.1, 0.5)]);
  expect(bars.filter(b => b.item.role === 'implement').map(b => b.left)).toEqual([20, 40]);
});

test('a short wait next to midnight leaves room for both continuation arrows', () => {
  for (const wait of [pause(0.004, 0.006), pause(0.994, 0.996), pause(0.001, 0.001), pause(0.999, 0.999)]) {
    const bars = inlineBars([{ ...work, start: 0, end: 1 }, wait]);
    expect(bars.map(b => [b.before, b.after])).toEqual([[2, 0], [0, 0], [0, 2]]);
  }
});

test('a short wait stays inline just after setup or just before the merge queue', () => {
  const step = { ...work, before: false, after: false };
  const early = inlineBars([
    { ...step, role: 'setup', start: 0, end: 0.0001 },
    { ...step, start: 0.0001, end: 1 },
    pause(0.001, 0.0011),
  ]);
  expect(early.map(b => b.item.role)).toEqual(['setup', 'implement', 'waiting', 'implement']);
  for (const wait of [pause(0.9989, 0.999), pause(0.98, 0.9805)]) {
    const late = inlineBars([
      { ...step, start: 0, end: 0.9999 },
      wait,
      { ...step, role: 'merge', start: 0.9999, end: 1 },
    ]);
    expect(late.map(b => b.item.role)).toEqual(['implement', 'waiting', 'implement', 'merge']);
  }
});

test('a continuing wait stays inline around an instant round near either day boundary', () => {
  const wait = { ...pause(0, 1), before: true, after: true };
  for (const start of [0.001, 0.999]) {
    const bars = inlineBars([wait, { role: 'ci', label: 'CI', description: 'Checks', start, end: start }]);
    expect(bars.map(b => b.item.role)).toEqual(['waiting', 'ci', 'waiting']);
    expect(bars.map(b => [b.before, b.after])).toEqual([[2, 0], [0, 0], [0, 2]]);
  }
});
