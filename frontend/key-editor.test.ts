import { expect, test } from 'bun:test';
import type { ClientConfig } from './src/generated/protocol';
import { keyRows, recordedKey, takenNote } from './src/lib/keyEditor';

const config = {
  prefix: 'C-a',
  binds: [],
  popups: [],
  shared_actions: ['agents', 'agents-tasks', 'command-palette'],
  agents_actions: ['new-epic', 'new-task'],
  default_binds: [
    { key: 'a', action: 'agents' },
    { key: ':', action: 'command-palette' },
    { key: 't', action: 'clock-mode' },
    { key: 'T', action: 'new-task' },
    { key: 'z', action: 'zoom-pane' },
    { key: 'ArrowLeft', action: 'navigate-left' },
  ],
  alias_binds: [{ key: 'h', action: 'navigate-left' }],
  agents_default_binds: [
    { key: 't', action: 'agents-tasks' },
    { key: 'E', action: 'new-epic' },
    { key: 'T', action: 'new-task' },
  ],
} as unknown as ClientConfig;

const find = (rows: ReturnType<typeof keyRows>, group: string, action: string) =>
  rows.find((row) => row.group === group && row.action === action)!;

test('groups rows by view, page actions under shared with their Agents default', () => {
  const rows = keyRows(config, { keys: {}, agentsKeys: {} });
  expect(rows.filter((r) => r.group === 'panes').map((r) => r.action)).toEqual([
    'clock-mode',
    'navigate-left',
    'new-task',
    'zoom-pane',
  ]);
  expect(rows.filter((r) => r.group === 'agents').map((r) => r.action)).toEqual(['new-epic', 'new-task']);
  expect(find(rows, 'shared', 'agents-tasks')).toMatchObject({ key: 't', unbound: false, taken: [] });
  expect(find(rows, 'agents', 'new-task').key).toBe('T');
});

test('a set key displaces a default and says so', () => {
  const draft = { keys: { 'agents-tasks': 'z' }, agentsKeys: { 'new-task': 'E' } };
  const rows = keyRows(config, draft);
  const zoom = find(rows, 'panes', 'zoom-pane');
  expect(zoom).toMatchObject({ unbound: true, key: 'z' });
  expect(takenNote(zoom, config)).toBe('z runs Tasks page instead');
  const epic = find(rows, 'agents', 'new-epic');
  expect(takenNote(epic, config)).toBe('E runs New task instead');
  // Panes keeps its own new-task key.
  expect(find(rows, 'panes', 'new-task')).toMatchObject({ key: 'T', unbound: false });
});

test('a shared action displaced in one view names the view and keeps its key', () => {
  const rows = keyRows(config, { keys: {}, agentsKeys: { 'new-task': ':' } });
  const palette = find(rows, 'shared', 'command-palette');
  expect(palette).toMatchObject({ key: ':', unbound: false });
  expect(takenNote(palette, config)).toBe('In Agents, : runs New task instead');
});

test('a recorded chord keeps its modifiers and case', () => {
  expect(recordedKey({ ctrlKey: true, altKey: false, metaKey: false, key: 't' })).toBe('C-t');
  expect(recordedKey({ ctrlKey: true, altKey: true, metaKey: false, key: 'T' })).toBe('C-M-T');
  expect(recordedKey({ ctrlKey: false, altKey: false, metaKey: false, key: 'E' })).toBe('E');
  // Cmd chords never run a bind.
  expect(recordedKey({ ctrlKey: false, altKey: false, metaKey: true, key: 't' })).toBeNull();
  // A chord sharing its base key with an Agents default leaves the default.
  const rows = keyRows(config, {
    keys: {},
    agentsKeys: { 'new-task': recordedKey({ ctrlKey: true, altKey: false, metaKey: false, key: 't' })! },
  });
  expect(find(rows, 'agents', 'new-task')).toMatchObject({ key: 'C-t', unbound: false });
  expect(find(rows, 'shared', 'agents-tasks')).toMatchObject({ key: 't', unbound: false, taken: [] });
});

test('an alias keeps an action whose key was taken, beside the note', () => {
  expect(find(keyRows(config, { keys: {}, agentsKeys: {} }), 'panes', 'navigate-left').key).toBe('ArrowLeft');
  const rows = keyRows(config, { keys: { 'zoom-pane': 'ArrowLeft' }, agentsKeys: {} });
  const left = find(rows, 'panes', 'navigate-left');
  expect(left).toMatchObject({ key: 'h', unbound: false });
  expect(takenNote(left, config)).toBe('ArrowLeft runs Zoom pane instead');
  // An alias never takes a key another bind has.
  const taken = keyRows(config, { keys: { 'zoom-pane': 'ArrowLeft', 'clock-mode': 'h' }, agentsKeys: {} });
  expect(find(taken, 'panes', 'navigate-left')).toMatchObject({ key: 'ArrowLeft', unbound: true });
});

test("a key that is the prefix says it can't follow it", () => {
  const rows = keyRows(config, { keys: {}, agentsKeys: { 'new-task': 'C-a' } });
  const task = find(rows, 'agents', 'new-task');
  expect(takenNote(task, config, 'C-a')).toBe("C-a is the prefix, so it can't follow it");
  expect(takenNote(task, config, 'C-b')).toBe('');
});
