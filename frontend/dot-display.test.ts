import { describe, expect, test } from 'bun:test';
import { iconArt, markArt, textArt, type DotMark } from './src/ui/dotFont';
import { cutLabel, labelWidth } from './src/ui/dotText';
import { ring, rollFrame, stepRoll, stepsTo, type Roll, type WindowLabel, type WindowRoom } from './src/ui/dotWindows';

const room: WindowRoom = { left: 53, right: 363, middle: 208 };
const label = (name: string, i: number): WindowLabel => ({ text: `${i} · ${name}`, number: String(i).length });
const labels = (...names: string[]) => names.map(label);
const some = (count: number) => labels(...['dev', 'logs', 'web', 'api', 'docs', 'tests', 'db', 'ci'].slice(0, count));
const shown = (list: WindowLabel[], selected: number, at = room, focus: number | null = null) =>
  ring(list, selected, at, focus).map(({ index }) => index);

describe('the dot font', () => {
  const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));

  test('has every printable ASCII character, each different', () => {
    const seen = new Map<string, string>();
    for (const char of ascii) {
      const art = textArt(char);
      expect(art, char).not.toBeNull();
      const key = JSON.stringify(art);
      expect(seen.get(key), char).toBeUndefined();
      seen.set(key, char);
      expect(art!.dots.length > 0).toBe(char !== ' ');
      for (const [x, y] of art!.dots) expect(x < 5 && x < art!.width && y < 9, char).toBeTrue();
    }
    for (const char of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789')
      expect(Math.max(...textArt(char)!.dots.map(([, y]) => y)), char).toBe(6);
  });

  test('ends brackets level with the underscore', () => {
    const rows = (char: string) => textArt(char)!.dots.map(([, y]) => y);
    for (const char of '[](){}') {
      expect(Math.min(...rows(char)), char).toBe(0);
      expect(Math.max(...rows(char)), char).toBe(Math.max(...rows('_')));
    }
  });

  test('leaves other characters to the regular font', () => {
    expect(textArt('日本')).toBeNull();
    expect(textArt('café')).toBeNull();
    expect(textArt('constructor')).not.toBeNull();
    expect(textArt('dev')!.width).toBe(4 + 1 + 4 + 1 + 5);
  });

  test('keeps icons on a 9 by 9 grid, and marks apart', () => {
    for (const icon of ['plus', 'list', 'timeline'] as const) {
      const { dots, width } = iconArt(icon);
      expect(width).toBe(9);
      expect(Math.max(...dots.map(([, y]) => y))).toBeLessThan(9);
    }
    const marks: DotMark[] = ['zoom', 'box', 'down', 'up'];
    expect(new Set(marks.map((mark) => JSON.stringify(markArt(mark)))).size).toBe(marks.length);
  });
});

describe('the ring of windows', () => {
  test('puts up to two neighbors on each side, around the ends of the list', () => {
    expect(shown(some(0), 0)).toEqual([]);
    expect(shown(some(1), 0)).toEqual([0]);
    expect(shown(some(3), 0)).toEqual([2, 0, 1]);
    expect(shown(some(3), 2)).toEqual([1, 2, 0]);
    expect(shown(some(5), 0)).toEqual([3, 4, 0, 1, 2]);
    expect(shown(some(8), 7)).toEqual([5, 6, 7, 0, 1]);
  });

  test('puts the one straight across on the side its number suggests', () => {
    expect(shown(some(2), 0)).toEqual([0, 1]);
    expect(shown(some(2), 1)).toEqual([0, 1]);
    expect(shown(some(4), 0)).toEqual([3, 0, 1, 2]);
    expect(shown(some(4), 1)).toEqual([0, 1, 2, 3]);
    expect(shown(some(4), 2)).toEqual([0, 1, 2, 3]);
    expect(shown(some(4), 3)).toEqual([1, 2, 3, 0]);
  });

  test('centers the selected window, and nothing overlaps', () => {
    for (let count = 1; count <= 8; count++) {
      for (let selected = 0; selected < count; selected++) {
        const items = ring(some(count), selected, room);
        const own = items.find(({ slot }) => !slot)!;
        expect(own.index).toBe(selected);
        expect(Math.abs(own.x + own.width / 2 - room.middle)).toBeLessThan(1);
        expect(items[0].x).toBeGreaterThanOrEqual(room.left);
        expect(items.at(-1)!.x + items.at(-1)!.width).toBeLessThanOrEqual(room.right);
        items.slice(1).forEach((item, i) => expect(item.x).toBe(items[i].x + items[i].width + 1));
      }
    }
  });

  test('cuts neighbors that have no room, keeping their number and marks', () => {
    const long = labels(...Array.from({ length: 5 }, (_, i) => `a-window-with-quite-a-long-name-${i}`));
    long[1].marks = ['zoom'];
    const items = ring(long, 0, { left: 10, right: 710, middle: 360 });
    expect(items.map(({ index }) => index)).toEqual([3, 4, 0, 1, 2]);
    expect(items[2].label.text).toBe(long[0].text);
    for (const { index, label, width } of items.filter(({ slot }) => slot)) {
      expect(label.text).toMatch(new RegExp(`^${index} · a.*…$`));
      expect(label.marks).toEqual(long[index].marks);
      expect(width).toBe(labelWidth(label));
    }
  });

  test('drops neighbors on narrow bars before it cuts the selected name', () => {
    const list = labels('developer-console', 'logs-of-the-server', 'website', 'interface', 'documents');
    const counts: number[] = [];
    let cut = false;
    for (let half = 200; half > 20; half -= 4) {
      const items = ring(list, 0, { left: 200 - half, right: 200 + half, middle: 200 });
      counts.push(items.length);
      const own = items.find(({ slot }) => !slot)!;
      cut ||= own.label.text !== list[0].text;
      expect(cut).toBe(own.label.text !== list[0].text);
      if (cut) expect(items).toHaveLength(1);
      expect(own.label.text.startsWith('0')).toBeTrue();
      expect(own.width).toBeLessThanOrEqual(2 * half);
    }
    expect([...new Set(counts)]).toEqual([5, 3, 1]);
    expect(cut).toBeTrue();
  });

  test('shows a window out of view while it has the focus', () => {
    expect(shown(some(8), 0, room, 1)).toEqual([6, 7, 0, 1, 2]);
    expect(shown(some(8), 0, room, 3)).toEqual([6, 7, 0, 2, 3]);
    expect(shown(some(8), 0, room, 5)).toEqual([5, 6, 0, 1, 2]);
    const narrow = { left: 180, right: 236, middle: 208 };
    expect(shown(some(8), 0, narrow)).toEqual([0]);
  });

  test('keeps the current window in the middle beside one with the focus', () => {
    for (let half = 28; half < 60; half++) {
      const narrow = { left: 208 - half, right: 208 + half, middle: 208 };
      for (let count = 2; count <= 8; count++)
        for (let selected = 0; selected < count; selected++)
          for (let focus = 0; focus < count; focus++) {
            const items = ring(some(count), selected, narrow, focus);
            const own = items.find(({ slot }) => !slot)!;
            expect(own.index).toBe(selected);
            expect(own.label.text.startsWith(`${selected}`)).toBeTrue();
            expect(Math.abs(own.x + own.width / 2 - 208)).toBeLessThan(1);
            const shown = items.find(({ index }) => index === focus)!;
            expect(shown.label.text.startsWith(`${focus}`)).toBeTrue();
            expect((((selected + shown.slot) % count) + count) % count).toBe(focus);
            expect(items[0].x).toBeGreaterThanOrEqual(narrow.left);
            expect(items.at(-1)!.x + items.at(-1)!.width).toBeLessThanOrEqual(narrow.right);
            items.slice(1).forEach((item, i) => expect(item.x).toBe(items[i].x + items[i].width + 1));
          }
    }
    // On the side with room, whichever way is shorter.
    const right = { left: 188, right: 280, middle: 208 };
    expect(ring(some(8), 0, right, 5).map(({ index, slot }) => [index, slot])).toEqual([[0, 0], [5, 5]]);
  });

  test('cuts a session name to nothing but the ellipsis', () => {
    expect(cutLabel({ text: 'customer-dashboard' }, 40).text).toMatch(/^cus.*…$/);
    expect(cutLabel({ text: 'customer-dashboard' }, 0).text).toBe('…');
    expect(cutLabel({ text: 'dev' }, 40).text).toBe('dev');
  });

  test('cuts long names to the longest start that fits, without a try for each', () => {
    for (const text of ['long name-'.repeat(200), 'größe 日本 '.repeat(200), 'dots and then ü'.repeat(100)]) {
      const chars = [...text];
      const cut = (end: number) => chars.slice(0, end).join('').trimEnd() + '…';
      const long = { text, marks: ['zoom'] as const };
      for (const room of [60, 140, 300]) {
        const { text } = cutLabel(long, room, 4);
        const end = Array.from({ length: 200 }, (_, i) => i).findLast((end) => cut(end) === text)!;
        expect(labelWidth({ ...long, text })).toBeLessThanOrEqual(room);
        for (let longer = end + 1; longer < end + 8; longer++)
          expect(labelWidth({ ...long, text: cut(longer) })).toBeGreaterThan(room);
      }
      const start = performance.now();
      for (let i = 0; i < 50; i++) ring(Array.from({ length: 5 }, (_, i) => label(text, i)), 0, room);
      // It took 23 ms for one of 1,000 characters.
      expect((performance.now() - start) / 50).toBeLessThan(5);
    }
  });
});

describe('a roll', () => {
  const rings = (count: number, at = room) => {
    const list = some(count);
    return (selected: number) => ring(list, ((selected % count) + count) % count, at);
  };

  test('goes the shorter way around', () => {
    expect(stepsTo(5, 0, 4)).toBe(-1);
    expect(stepsTo(5, 4, 1)).toBe(2);
    expect(stepsTo(12, 1, 6)).toBe(5);
    expect(stepsTo(4, 0, 2)).toBe(2);
    expect(stepsTo(4, 2, 0)).toBe(-2);
  });

  test('starts and ends as the selections look, and never jumps between', () => {
    for (const count of [1, 2, 3, 4, 5, 8]) {
      const at = rings(count);
      for (let spot = -1; spot < count; spot++) {
        const visible = (spot: number) =>
          rollFrame(at, spot)
            .names.flatMap(({ x, dots }) => dots.filter(({ off }) => off < 1).map((dot) => `${x + dot.x} ${dot.y}`))
            .sort();
        const still = at(spot).flatMap((item) => {
          const frame = rollFrame(() => [{ ...item, slot: 0 }], 0);
          return frame.names.filter(({ place }) => !place).flatMap(({ dots }) => dots.map((dot) => `${item.x + dot.x} ${dot.y}`));
        });
        expect(visible(spot)).toEqual([...new Set(still)].sort());
        // Just before a selection it looks the same as on it.
        const near = rollFrame(at, spot + 1 - 1e-9);
        const next = rollFrame(at, spot + 1);
        expect(near.block).toEqual(next.block);
        expect(visible(spot + 1 - 1e-9)).toEqual(visible(spot + 1));
      }
    }
  });

  test('turns names at the ends off dot by dot while the block stays in the middle', () => {
    const at = rings(8);
    let last = -1;
    for (let f = 0; f < 1; f += 0.05) {
      const { names, block } = rollFrame(at, f);
      expect(Math.abs((block[0] + block[1]) / 2 - room.middle)).toBeLessThanOrEqual(1);
      const leaving = names.find(({ place }) => place === -2)!;
      const off = leaving.dots.filter((dot) => dot.off >= 1).length;
      expect(off).toBeGreaterThanOrEqual(last);
      last = off;
    }
    expect(last).toBeGreaterThan(0);
  });

  test('starts from a window that only the focus shows', () => {
    const list = some(8);
    for (const at of [room, { left: 170, right: 246, middle: 208 }]) {
      const focused = ring(list, 0, at, 4);
      const rings = (selected: number) => (selected ? ring(list, selected, at) : focused);
      const visible = (spot: number) =>
        rollFrame(rings, spot)
          .names.filter(({ dots }) => dots.some(({ off }) => off < 1))
          .map(({ place, x }) => [place, x]);
      expect(visible(0).sort()).toEqual(focused.map(({ slot, x }) => [slot, x]).sort());
      expect(rollFrame(rings, 0).block).toEqual([focused.find(({ slot }) => !slot)!.x, focused.find(({ slot }) => !slot)!.x + focused.find(({ slot }) => !slot)!.width]);
      // Those that it stood in for come in between, dot by dot.
      expect(visible(0.02).map(([place]) => place).sort()).toEqual(visible(0).map(([place]) => place).sort());
      expect(visible(1).map(([place]) => place)).toContain(1);
    }
  });

  test('leaves on its own side where the neighbors change in number', () => {
    const list = labels('a', 'b', 'a-window-with-quite-a-long-name-here', 'c', 'd', 'e');
    const at = (selected: number) => ring(list, ((selected % 6) + 6) % 6, { left: 100, right: 316, middle: 208 });
    expect([at(1).length, at(2).length]).toEqual([5, 1]);
    const { names } = rollFrame(at, 1.5);
    const x = (place: number) => names.find((name) => name.place === place)!.x;
    expect(x(0)).toBeLessThan(x(1));
    expect(x(1)).toBeLessThan(x(2));
    expect(x(3)).toBeGreaterThan(x(2));
  });

  test('changes course from its place and speed, without a jump', () => {
    const roll: Roll = { spot: 0, goal: 2, speed: 0 };
    const frame = 1 / 120;
    for (let i = 0; i < 12; i++) expect(stepRoll(roll, frame)).toBeTrue();
    const { spot, speed } = roll;
    expect(spot).toBeGreaterThan(0);
    expect(speed).toBeGreaterThan(0);
    roll.goal = -1;
    stepRoll(roll, frame);
    // It still moves on for a moment, as fast as it was, and then turns.
    expect(roll.spot).toBeGreaterThan(spot);
    expect(roll.spot - spot).toBeLessThan(speed * frame);
    let furthest = roll.spot;
    let steps = 0;
    let before = roll.spot;
    while (stepRoll(roll, frame)) {
      expect(Math.abs(roll.spot - before)).toBeLessThan(0.2);
      before = roll.spot;
      furthest = Math.max(furthest, roll.spot);
      expect(++steps).toBeLessThan(240);
    }
    expect(furthest).toBeLessThan(2);
    expect(roll).toEqual({ spot: -1, goal: -1, speed: 0 });
  });

  test('takes as long at any frame rate', () => {
    const slow: Roll = { spot: 0, goal: 1, speed: 0 };
    const fast: Roll = { spot: 0, goal: 1, speed: 0 };
    for (let i = 0; i < 6; i++) stepRoll(slow, 1 / 30);
    for (let i = 0; i < 24; i++) stepRoll(fast, 1 / 120);
    expect(slow.spot).toBeCloseTo(fast.spot, 6);
  });
});
