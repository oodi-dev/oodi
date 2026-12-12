import { expect, test } from 'bun:test';
import type { ClientConfig } from './src/generated/protocol';
import { keyRows, recordedKey, takenNote } from './src/lib/keyEditor';

const config = {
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
  ],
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
  expect(rows.filter((r) => r.group === 'panes').map((r) => r.action)).toEqual(['clock-mode', 'new-task', 'zoom-pane']);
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
  expect(recordedKey({ ctrlKey: true, altKey: false, key: 't' })).toBe('C-t');
  expect(recordedKey({ ctrlKey: true, altKey: true, key: 'T' })).toBe('C-M-T');
  expect(recordedKey({ ctrlKey: false, altKey: false, key: 'E' })).toBe('E');
  // A chord sharing its base key with an Agents default leaves the default.
  const rows = keyRows(config, { keys: {}, agentsKeys: { 'new-task': recordedKey({ ctrlKey: true, altKey: false, key: 't' }) } });
  expect(find(rows, 'agents', 'new-task')).toMatchObject({ key: 'C-t', unbound: false });
  expect(find(rows, 'shared', 'agents-tasks')).toMatchObject({ key: 't', unbound: false, taken: [] });
});
