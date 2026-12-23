import { expect, test } from 'bun:test';
import {
  choosePreset,
  editForm,
  isUnfinished,
  reopenForm,
  repoRules,
  startForm,
  submittedForm,
  taskPreset,
  taskRules,
  type TaskPreset,
} from './src/lib/keptForm';
import { emptySpec } from './src/lib/tasks';
import type { Dependency, TaskSpec } from './src/generated/protocol';

interface Workspace {
  repo: string;
  title: string;
}
const repo = repoRules<Workspace>();
const blank = (at: string) => startForm<Workspace, string>({ repo: at, title: '' }, at || null);
const titled = (at: string, title = 'Mine') => editForm(blank(at), (v) => ({ ...v, title }), repo);

test('an untouched form takes each opening’s defaults', () => {
  expect(reopenForm(blank('/a'), blank('/b'), '/b', repo)).toEqual(blank('/b'));
  // Edited back to its defaults, it's untouched too.
  const undone = editForm(titled('/a'), (v) => ({ ...v, title: '' }), repo);
  expect(isUnfinished(undone, repo)).toBe(false);
  expect(reopenForm(undone, blank('/b'), '/b', repo)).toEqual(blank('/b'));
});

test('an untouched form stays while its submission is pending or failed', () => {
  const form = blank('/a');
  expect(reopenForm(form, blank('/a'), '/a', repo, true)).toEqual(form);
  const asked = reopenForm(form, blank('/b'), '/b', repo, true);
  expect(asked.values).toEqual(form.values);
  expect(asked.pending).toBe('/b');
});

test('an unfinished form keeps its values, and asks only about a new, different preset', () => {
  const form = titled('/a');
  const reopen = (preset: string | null, from = form) => reopenForm(from, blank(preset ?? ''), preset, repo);
  // No preset, the one it opened with, or an opening for another form.
  expect(reopen(null)).toEqual(form);
  expect(reopen('/a')).toEqual(form);
  const asked = reopen('/b');
  expect(asked.pending).toBe('/b');
  expect(asked.values).toEqual({ repo: '/a', title: 'Mine' });
  // Dismissed undecided, the next opening asks for itself.
  expect(reopen(null, asked).pending).toBe(null);
  // One changed by hand to what's asked for has nothing to ask.
  const moved = editForm(form, (v) => ({ ...v, repo: '/b' }), repo);
  expect(reopen('/b', moved)).toEqual({ ...moved, source: '/b', decided: '/b' });
});

test('either choice keeps the rest, and is remembered', () => {
  const asked = reopenForm(titled('/a'), blank('/b'), '/b', repo);
  const kept = choosePreset(asked, false, repo);
  expect(kept.values).toEqual({ repo: '/a', title: 'Mine' });
  expect(reopenForm(kept, blank('/b'), '/b', repo).pending).toBe(null);
  expect(reopenForm(kept, blank('/c'), '/c', repo).pending).toBe('/c');
  const used = choosePreset(asked, true, repo);
  expect(used.values).toEqual({ repo: '/b', title: 'Mine' });
  expect(isUnfinished(used, repo)).toBe(true);
  // Typing the asked-for repository decides too; anything else doesn't.
  expect(editForm(asked, (v) => ({ ...v, title: 'More' }), repo).pending).toBe('/b');
  expect(editForm(asked, (v) => ({ ...v, repo: '/b' }), repo).pending).toBe(null);
});

test('success clears what was submitted, not newer edits', () => {
  const form = titled('/a');
  expect(submittedForm(form, form.values, blank(''), repo)).toEqual(blank(''));
  const newer = editForm(form, (v) => ({ ...v, title: 'Next' }), repo);
  expect(submittedForm(newer, form.values, blank(''), repo)).toBe(newer);
});

interface Task {
  spec: TaskSpec;
  dependencies: Dependency[];
  epic: number | null;
}
const rules = taskRules<Task>();
const task = (change: Partial<TaskSpec> = {}, rest: Partial<Task> = {}): Task => ({
  spec: { ...emptySpec(), ...change },
  dependencies: [],
  epic: null,
  ...rest,
});
const report = (id: number, epic: number | null = null): TaskPreset => ({
  epic,
  fromReport: { id, repo: `/r${id}`, base: 'main' },
});

test('a task’s preset is an epic or a report', () => {
  expect(taskPreset({})).toBe(null);
  expect(taskPreset({ epic: null })).toBe(null);
  expect(taskPreset({ epic: 3 })).toEqual({ epic: 3 });
  expect(taskPreset(report(7))).toEqual(report(7));
  expect(rules.conflicts(task({}, { epic: 3 }), { epic: 3 })).toBe(false);
  expect(rules.conflicts(task(), { epic: 3 })).toBe(true);
});

test('an epic changes only the epic', () => {
  const from = task({ title: 'T', repo: '/x' }, { epic: 1, dependencies: [{ task: 9, on_cancel: 'unblock' }] });
  expect(rules.apply(from, { epic: 3 }, { epic: 1 })).toEqual({ ...from, epic: 3 });
});

test('a report replaces the last report’s place and dependency, and keeps the others', () => {
  const from = rules.apply(
    task({ title: 'T' }, { dependencies: [{ task: 9, on_cancel: 'unblock' }] }),
    report(7, 1),
    null,
  );
  expect(from.spec).toMatchObject({ title: 'T', repo: '/r7', base: 'main' });
  expect(from.epic).toBe(1);
  expect(rules.conflicts(from, report(7, 1))).toBe(false);
  expect(rules.conflicts(from, report(8, 1))).toBe(true);
  const next = rules.apply(from, report(8), report(7, 1));
  expect(next.dependencies).toEqual([
    { task: 9, on_cancel: 'unblock' },
    { task: 8, on_cancel: 'cancel' },
  ]);
  expect(next.epic).toBe(null);
});

test('keeping one report’s task still lets another replace its dependency', () => {
  const start = startForm(rules.apply(task(), report(7), null), report(7));
  const named = editForm(start, (v) => ({ ...v, spec: { ...v.spec, title: 'T' } }), rules);
  const reopen = (from: typeof named, id: number) => reopenForm(from, start, report(id), rules);
  const kept = choosePreset(reopen(named, 8), false, rules);
  expect(reopen(kept, 8).pending).toBe(null);
  const moved = choosePreset(reopen(kept, 9), true, rules);
  expect(moved.values.dependencies).toEqual([{ task: 9, on_cancel: 'cancel' }]);
});

test('an emptied base branch leaves a task untouched', () => {
  const form = startForm<Task, TaskPreset>(task(), null);
  const base = (value: string) => editForm(form, (v) => ({ ...v, spec: { ...v.spec, base: value } }), rules);
  expect(isUnfinished(base(''), rules)).toBe(false);
  expect(isUnfinished(base('dev'), rules)).toBe(true);
});
