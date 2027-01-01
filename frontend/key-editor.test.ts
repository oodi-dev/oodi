import { expect, test } from 'bun:test';
import type { ClientConfig } from './src/generated/protocol';
import { keyRows, recordedKey, takenNote } from './src/lib/keyEditor';

const config = {
  prefix: 'C-a',
  binds: [],
  popups: [],
  shared_actions: ['toggle-page', 'page-epics', 'command-palette'],
  page_actions: ['new-epic', 'new-task'],
  default_binds: [
    { key: 'a', action: 'toggle-page' },
    { key: ':', action: 'command-palette' },
    { key: 't', action: 'clock-mode' },
    { key: 'T', action: 'new-task' },
    { key: 'z', action: 'zoom-pane' },
    { key: 'ArrowLeft', action: 'navigate-left' },
  ],
  alias_binds: [{ key: 'h', action: 'navigate-left' }],
  page_default_binds: [
    { key: 't', action: 'page-epics' },
    { key: 'E', action: 'new-epic' },
    { key: 'T', action: 'new-task' },
  ],
} as unknown as ClientConfig;

const find = (rows: ReturnType<typeof keyRows>, group: string, action: string) =>
  rows.find((row) => row.group === group && row.action === action)!;

test('groups rows by view, page actions under shared with their page default', () => {
  const rows = keyRows(config, { keys: {}, pageKeys: {} });
  expect(rows.filter((r) => r.group === 'windows').map((r) => r.action)).toEqual([
    'clock-mode',
    'navigate-left',
    'new-task',
    'zoom-pane',
  ]);
  expect(rows.filter((r) => r.group === 'pages').map((r) => r.action)).toEqual(['new-epic', 'new-task']);
  expect(find(rows, 'shared', 'page-epics')).toMatchObject({ key: 't', unbound: false, taken: [] });
  expect(find(rows, 'pages', 'new-task').key).toBe('T');
});

test('a set key displaces a default and says so', () => {
  const draft = { keys: { 'page-epics': 'z' }, pageKeys: { 'new-task': 'E' } };
  const rows = keyRows(config, draft);
  const zoom = find(rows, 'windows', 'zoom-pane');
  expect(zoom).toMatchObject({ unbound: true, key: 'z' });
  expect(takenNote(zoom, config)).toBe('z runs Epics page instead');
  const epic = find(rows, 'pages', 'new-epic');
  expect(takenNote(epic, config)).toBe('E runs New task instead');
  // Windows keep their own new-task key.
  expect(find(rows, 'windows', 'new-task')).toMatchObject({ key: 'T', unbound: false });
});

test('a shared action displaced in one view names the view and keeps its key', () => {
  const rows = keyRows(config, { keys: {}, pageKeys: { 'new-task': ':' } });
  const palette = find(rows, 'shared', 'command-palette');
  expect(palette).toMatchObject({ key: ':', unbound: false });
  expect(takenNote(palette, config)).toBe('On pages, : runs New task instead');
});

test('two set actions on one key: the alphabetically first wins in both views', () => {
  const shared = { ...config, shared_actions: [...config.shared_actions, 'choose-tree', 'page-usage'] } as ClientConfig;
  const rows = keyRows(shared, { keys: { 'page-usage': 'y', 'choose-tree': 'y' }, pageKeys: {} });
  expect(find(rows, 'shared', 'choose-tree')).toMatchObject({ key: 'y', unbound: false });
  const usage = find(rows, 'shared', 'page-usage');
  expect(usage).toMatchObject({ key: 'y', unbound: true });
  expect(takenNote(usage, shared)).toBe('In windows, y runs Choose tree instead. On pages, y runs Choose tree instead');
});

test('a recorded chord keeps its modifiers and case', () => {
  expect(recordedKey({ ctrlKey: true, altKey: false, metaKey: false, key: 't' })).toBe('C-t');
  expect(recordedKey({ ctrlKey: true, altKey: true, metaKey: false, key: 'T' })).toBe('C-M-T');
  expect(recordedKey({ ctrlKey: false, altKey: false, metaKey: false, key: 'E' })).toBe('E');
  // Cmd chords never run a bind.
  expect(recordedKey({ ctrlKey: false, altKey: false, metaKey: true, key: 't' })).toBeNull();
  // A chord sharing its base key with a page default leaves the default.
  const rows = keyRows(config, {
    keys: {},
    pageKeys: { 'new-task': recordedKey({ ctrlKey: true, altKey: false, metaKey: false, key: 't' })! },
  });
  expect(find(rows, 'pages', 'new-task')).toMatchObject({ key: 'C-t', unbound: false });
  expect(find(rows, 'shared', 'page-epics')).toMatchObject({ key: 't', unbound: false, taken: [] });
});

test('an alias keeps an action whose key was taken, beside the note', () => {
  expect(find(keyRows(config, { keys: {}, pageKeys: {} }), 'windows', 'navigate-left').key).toBe('ArrowLeft');
  const rows = keyRows(config, { keys: { 'zoom-pane': 'ArrowLeft' }, pageKeys: {} });
  const left = find(rows, 'windows', 'navigate-left');
  expect(left).toMatchObject({ key: 'h', unbound: false });
  expect(takenNote(left, config)).toBe('ArrowLeft runs Zoom pane instead');
  // An alias never takes a key another bind has.
  const taken = keyRows(config, { keys: { 'zoom-pane': 'ArrowLeft', 'clock-mode': 'h' }, pageKeys: {} });
  expect(find(taken, 'windows', 'navigate-left')).toMatchObject({ key: 'ArrowLeft', unbound: true });
});

test("a key that is the prefix says it can't follow it", () => {
  const rows = keyRows(config, { keys: {}, pageKeys: { 'new-task': 'C-a' } });
  const task = find(rows, 'pages', 'new-task');
  expect(takenNote(task, config, 'C-a')).toBe("C-a is the prefix, so it can't follow it");
  expect(takenNote(task, config, 'C-b')).toBe('');
});

test('a page action without a default can be bound independently', () => {
  const pages = { ...config, page_actions: [...config.page_actions, 'recent-windows'] };
  const row = (pageKeys: Record<string, string>) =>
    find(keyRows(pages, { keys: {}, pageKeys }), 'pages', 'recent-windows');
  expect(row({})).toMatchObject({ key: '', unbound: true });
  expect(row({ 'recent-windows': 'F2' })).toMatchObject({ key: 'F2', unbound: false });
});
