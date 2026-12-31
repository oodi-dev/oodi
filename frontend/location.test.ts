import { describe, expect, test } from 'bun:test';
import { createLadder, type LadderState } from './src/lib/ladder';
import { fitSession, parentRoute, windowLinks } from './src/lib/location';
import { labelWidth, type DotLabel } from './src/ui/dotText';
import { fitsAsWell, ring, type WindowLabel } from './src/ui/dotWindows';
import type { EpicView, Layout, SessionSnapshot, TaskView, Workspace } from './src/generated/protocol';

const epic = (id: number, title: string) => ({ id, title, state: 'open', closed_at: null }) as unknown as EpicView;
const task = (id: number, title: string, epicId: number | null, phase = 'running') =>
  ({
    id,
    title,
    epic: epicId,
    workspace: null,
    phase,
    attention: null,
    readiness: null,
    steps: [],
    check_rounds: [],
  }) as unknown as TaskView;
const workspace = (id: number, title: string, owner: Workspace['owner'], window: string | null) =>
  ({ id, title, owner, session_id: 's-oodi', window_id: window, phase: 'active', created_at: id }) as unknown as Workspace;
const leaf = (pane_id: string): Layout => ({ type: 'leaf', pane_id });
const win = (id: string, name: string, panes: string[]) => ({
  id,
  name,
  panes: panes.map((p) => ({ id: p, title: p === 'p-264' ? 'claude' : null, cwd: null })),
  active_pane: 0,
  layout: panes.length === 1 ? leaf(panes[0]) : { type: 'v_split', id: 's', ratio: 0.5, left: leaf(panes[0]), right: leaf(panes[1]) },
});
const session = (id: string, name: string, windows: ReturnType<typeof win>[]) =>
  ({ id, name, windows, active_window: 0, owner: null }) as unknown as SessionSnapshot;

const state: LadderState = {
  epics: [epic(38, 'Revamp UI navigation')],
  tasks: [task(264, 'Unified navigation frame', 38), task(265, 'Location bar', 38), task(12, 'Loose', null, 'draft')],
  workspaces: [
    workspace(280, 'planner', { epic: 38 }, 'w-planner'),
    workspace(281, 'frame', { task: 264 }, 'w-264'),
    workspace(282, 'loose', { task: 12 }, 'w-12'),
    workspace(283, '', null, 'w-solo'),
    { ...workspace(284, 'old', { task: 265 }, 'w-scratch'), phase: 'cleaned_up' },
  ],
  allSessions: [
    session('s-oodi', 'oodi', [
      win('w-planner', 'epic-38-planner', ['p-plan']),
      win('w-264', 'task-264', ['p-264', 'p-264b']),
      win('w-12', 'task-12', ['p-12']),
      win('w-solo', 'solo', ['p-solo']),
      win('w-scratch', 'scratch', ['p-scratch']),
    ]),
    session('s-api', 'acme-api', [win('w-dev', 'dev', ['p-dev0', 'p-dev1']), win('w-logs', 'logs', ['p-logs'])]),
  ],
  agentPanes: new Set(['p-264']),
};
const ladder = createLadder(state);

describe('window links', () => {
  test('all owners in order, with page routes and full titles', () => {
    expect(windowLinks(ladder, 'w-264')).toEqual([
      { label: 'E38', title: 'Revamp UI navigation', route: '/epics/38' },
      { label: 'T264', title: 'Unified navigation frame', route: '/tasks/264' },
      { label: 'W281', title: 'frame', route: '/workspaces/281' },
    ]);
    expect(ladder.step({ kind: 'workspace', id: 281 })?.route).toBe('/s/oodi/w/task-264');
  });

  test('planner, task without an epic, standalone, cleaned up, and plain', () => {
    const labels = (id: string) => windowLinks(ladder, id).map((link) => link.label);
    expect(labels('w-planner')).toEqual(['E38', 'W280']);
    expect(labels('w-12')).toEqual(['T12', 'W282']);
    expect(windowLinks(ladder, 'w-solo')).toEqual([
      { label: 'W283', title: 'oodi:solo', route: '/workspaces/283' },
    ]);
    expect(labels('w-scratch')).toEqual([]);
    expect(labels('w-dev')).toEqual([]);
    expect(labels('gone')).toEqual([]);
  });
});

describe('up a level', () => {
  test('a window opens its task, planner epic or standalone workspace page', () => {
    expect(parentRoute(ladder, null, 'p-264')).toBe('/tasks/264');
    expect(parentRoute(ladder, null, 'p-264b')).toBe('/tasks/264');
    expect(parentRoute(ladder, null, 'p-plan')).toBe('/epics/38');
    expect(parentRoute(ladder, null, 'p-solo')).toBe('/workspaces/283');
    expect(parentRoute(ladder, null, 'p-scratch')).toBeNull();
    expect(parentRoute(ladder, null, 'p-dev1')).toBeNull();
    expect(parentRoute(ladder, null, null)).toBeNull();
  });

  test('a detail opens its owner or its own list, a page root stays put', () => {
    expect(parentRoute(ladder, { page: 'workspaces', taskId: null, workspaceId: 281 }, null)).toBe('/tasks/264');
    expect(parentRoute(ladder, { page: 'tasks', taskId: 264 }, null)).toBe('/epics/38');
    expect(parentRoute(ladder, { page: 'epics', taskId: null, epicId: 38 }, null)).toBe('/epics');
    expect(parentRoute(ladder, { page: 'needs-you', taskId: 12 }, null)).toBe('/needs-you');
    expect(parentRoute(ladder, { page: 'tasks', taskId: null }, 'p-264')).toBeNull();
    expect(parentRoute(ladder, { page: 'usage', taskId: null }, null)).toBeNull();
  });
});

describe('the ends of the bar', () => {
  const links = [['E44', 'T562', 'W572'], [], ['W9']];
  const windows: WindowLabel[] = ['dev', 'logs', 'web'].map((name, i) => ({ text: `${i} · ${name}`, number: 1 }));
  const width = (labels: string[]) => labels.reduce((sum, text) => sum + labelWidth({ text }), 0);
  const fit = (cols: number, active = 0, change: Partial<Parameters<typeof fitSession>[1]> = {}) =>
    fitSession(cols, { session: { text: 'acme-api' }, system: false, prefix: 'ctrl+a', windows, links, active, ...change });

  test('the windows and the prefix hint stay where they are in every window', () => {
    for (const cols of [160, 200, 320, 480]) {
      const [first, ...others] = [0, 1, 2].map((active) => fit(cols, active));
      for (const { left, right, prefix, prefixText } of others)
        expect([left, right, prefix, prefixText]).toEqual([first.left, first.right, first.prefix, first.prefixText]);
    }
    expect([0, 1, 2].map((active) => fit(480, active).links)).toEqual(links);
  });

  test('nothing overlaps, and links go before the current window gets no room', () => {
    for (let cols = 100; cols < 500; cols++) {
      const { session, links: shown, left, right, prefix, prefixText } = fit(cols);
      expect(left).toBeGreaterThanOrEqual(labelWidth(session));
      expect(right).toBeLessThan(prefix);
      expect(prefix + labelWidth({ text: prefixText }) + width(shown)).toBeLessThan(cols);
      expect(left).toBeLessThan(cols >> 1);
      expect(right).toBeGreaterThan(cols >> 1);
    }
    const counts = [260, 200, 160, 130, 100].map((cols) => fit(cols).links);
    expect(counts[0]).toEqual(links[0]);
    for (const shown of counts) expect([links[0], ['T562', 'W572'], ['T562'], []]).toContainEqual(shown);
  });

  test('the prefix shows as a word only where that costs no window anything', () => {
    const wider = labelWidth({ text: '[prefix]' }) - labelWidth({ text: '^a' });
    const long: WindowLabel[] = ['a-window-with-a-long-name', 'b', 'another-long-name', 'logs'].map((name, i) => ({
      text: `${i} · ${name}`,
      number: 1,
    }));
    const sets = [windows, windows.slice(0, 1), long.slice(0, 2), long, long.slice(0, 1)];
    for (const labels of sets) {
      const all = labels.map((_, i) => links[i] ?? []);
      const texts = new Set<string>();
      for (let cols = 100; cols < 700; cols++) {
        const fits = labels.map((_, active) => fit(cols, active, { windows: labels, links: all }));
        const [{ left, right, prefixText }] = fits;
        texts.add(prefixText);
        expect(new Set(fits.map((at) => at.prefixText)).size).toBe(1);
        const seen = (right: number, active: number, focus: number | null) => {
          const items = ring(labels, active, { left, right, middle: cols >> 1 }, focus);
          return [items.length, items.find(({ slot }) => !slot)!.label.text];
        };
        // The key would leave them more room.
        if (prefixText === '[prefix]')
          for (const active of labels.keys())
            for (const focus of [null, ...labels.keys()])
              expect(seen(right, active, focus)).toEqual(seen(right + wider, active, focus));
      }
      expect([...texts].sort()).toEqual(['[prefix]', '^a']);
    }
  });

  test('comparing two rooms agrees with every focus, and takes no longer per window in a large session', () => {
    const make = (count: number, name: (i: number) => string): WindowLabel[] =>
      Array.from({ length: count }, (_, i) => ({ text: `${i} · ${name(i)}`, number: String(i).length }));
    const sets = [
      make(12, (i) => `task-${500 + i}`),
      make(6, (i) => 'long-name-'.repeat(1 + (i % 3))),
      make(5, (i) => 'i'.repeat(i + 1)),
      make(4, (i) => (i % 2 ? 'größe-日本語' : 'dev')).map((label, i) => ({ ...label, marks: i ? ['zoom', 'done'] : [] })),
    ];
    const own = (items: ReturnType<typeof ring>) => [items.length, items.find(({ slot }) => !slot)!.label.text];
    const answers = new Set<boolean>();
    for (const labels of sets)
      for (let left = 20; left <= 140; left += 8)
        for (let right = 40; right <= 200; right += 4) {
          const room = { left: -left, right, middle: 0 };
          const less = { ...room, right: right - 20 };
          const agree = labels.every((_, selected) =>
            [null, ...labels.keys()].every(
              (focus) => `${own(ring(labels, selected, room, focus))}` === `${own(ring(labels, selected, less, focus))}`,
            ),
          );
          expect(fitsAsWell(labels, room, less)).toBe(agree);
          answers.add(agree);
        }
    expect(answers.size).toBe(2);

    /** How often it reads a name. */
    const reads = (count: number) => {
      let reads = 0;
      const labels = make(count, (i) => `task-${500 + (i % 100)}`).map(({ text, number }) => ({
        number,
        get text() {
          reads++;
          return text;
        },
      }));
      const alone = ring(labels, 0, { left: -62, right: 131, middle: 0 });
      expect(alone.length).toBe(1);
      expect(fitsAsWell(labels, { left: -62, right: 131, middle: 0 }, { left: -62, right: 111, middle: 0 })).toBeTrue();
      return reads;
    };
    expect(reads(80)).toBeLessThan(6 * reads(20));
  });

  test('the prefix stays a key rather than fold a link, cut the current name or hide a neighbor', () => {
    const text = (cols: number, change: Parameters<typeof fit>[2]) =>
      [0, 1, 2].slice(0, change!.windows!.length).map((active) => fit(cols, active, change).prefixText);
    const one = windows.slice(0, 1);
    // From here on all three links show with the key, and 20 dots later with the word.
    const linked = { windows: one, links: links.slice(0, 1) };
    const first = [...Array(500).keys()].find((cols) => cols >= 100 && fit(cols, 0, linked).links.length === 3)!;
    expect(fit(first, 0, linked).prefixText).toBe('^a');
    expect(fit(first + 40, 0, linked)).toMatchObject({ prefixText: '[prefix]', links: links[0] });

    const name = [{ text: '0 · a-window-with-quite-a-long-name', number: 1 }];
    const needs = labelWidth(name[0]);
    // The right half holds the name, the gap, the key and the inset.
    const whole = needs + 2 * (2 + labelWidth({ text: '^a' }) + 1);
    const plain = { session: { text: 'a' }, links: [[]] };
    expect(text(whole, { ...plain, windows: name })).toEqual(['^a']);
    expect(text(whole + 40, { ...plain, windows: name })).toEqual(['[prefix]']);

    const count = (cols: number) => {
      const { left, right } = fit(cols, 0, { ...plain, links: [], windows });
      return ring(windows, 0, { left, right, middle: cols >> 1 }).length;
    };
    const both = [...Array(500).keys()].find((cols) => cols >= 100 && count(cols) === 3)!;
    expect(text(both, { ...plain, links: [], windows })).toEqual(['^a', '^a', '^a']);
    expect(text(both + 60, { ...plain, links: [], windows })).toEqual(['[prefix]', '[prefix]', '[prefix]']);
    // A key as wide as the word gains nothing.
    expect(fit(both, 0, { ...plain, links: [], windows, prefix: 'ctrl+pagedown' }).prefixText).toBe('[prefix]');
  });

  test('the links of one window leave those of another alone', () => {
    const mixed = [['E44', 'T562', 'W572'], ['W573'], ['T563', 'W574'], []];
    const shown = (cols: number) => mixed.map((_, active) => fit(cols, active, { links: mixed }).links);
    expect(shown(200)).toEqual([['T562', 'W572'], ['W573'], ['T563', 'W574'], []]);
    expect(shown(169)).toEqual([['T562'], ['W573'], ['T563'], []]);
    // The room kept is that of the widest that shows.
    for (const cols of [169, 200]) {
      const { prefix, prefixText } = fit(cols, 3, { links: mixed });
      const widest = Math.max(...shown(cols).map(width));
      expect(prefix + labelWidth({ text: prefixText }) + widest).toBe(cols - 1);
    }
  });

  test('the session, the system marker and the links leave the current window its number, marks and focus ring', () => {
    const states: WindowLabel[] = [
      { text: '0 · planner', number: 1, marks: ['zoom', 'done'] },
      { text: '1 · logs', number: 1 },
      { text: '10 · tests', number: 2, marks: ['zoom', 'attention'] },
    ];
    const names: DotLabel[] = ['a', 'E5678', 'customer-dashboard'].map((text) => ({ text, marks: ['down'] }));
    for (let cols = 160; cols < 260; cols++)
      for (const session of names)
        for (const system of [true, false])
          for (const [active, label] of states.entries()) {
            const at = fit(cols, active, { session, system, windows: states });
            const end = 1 + labelWidth(at.session) + (at.system ? labelWidth({ text: 'system' }) : 0);
            expect(end).toBeLessThan(at.left);
            for (const focus of [null, 0, 1, 2]) {
              const items = ring(states, active, { left: at.left, right: at.right, middle: cols >> 1 }, focus);
              const own = items.find(({ slot }) => !slot)!;
              expect(own.label.text.slice(0, label.number)).toBe(label.text.slice(0, label.number));
              expect(own.label.marks).toEqual(label.marks);
              if (focus !== null) expect(items.map(({ index }) => index)).toContain(focus);
              items.slice(1).forEach((item, i) => expect(item.x).toBeGreaterThan(items[i].x + items[i].width));
              expect(items[0].x).toBeGreaterThanOrEqual(at.left);
              // Its focus ring keeps clear of the parts at the ends.
              expect(own.x - 1).toBeGreaterThanOrEqual(end);
              expect(items.at(-1)!.x + items.at(-1)!.width).toBeLessThanOrEqual(at.right);
              expect(own.x + own.width + 1).toBeLessThanOrEqual(at.prefix);
            }
          }
    const narrow = fit(169, 0, { session: names[1], system: true, windows: states.slice(0, 1) });
    expect(narrow.system).toBeTrue();
    expect(narrow.session.text).toMatch(/^E.*…$/);
  });

  test('a long session name is cut, with its marks', () => {
    const session = { text: 'customer-onboarding-dashboard', marks: ['box', 'down'] as const };
    const cut = fit(200, 0, { session }).session;
    expect(cut.text).toMatch(/^cust.*…$/);
    expect(cut.marks).toEqual(session.marks);
    expect(fit(480, 0, { session: { text: 'acme-api' } }).session.text).toBe('acme-api');
    expect(fit(320, 0, { system: true }).left).toBeGreaterThan(fit(320).left);
  });
});
