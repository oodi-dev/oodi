/**
 * just test-browser-files --jobs 1 --repeat 3 terminal-bench.ts
 * BENCH_HEADED=1 needs the window in front for unthrottled animation frames.
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { poll, settled, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL!;
const token = process.env.OODI_AUTH_TOKEN!;
const dir = process.env.OODI_TEST_CONFIG_HOME!;
assert(url && token && dir, 'Run via browser-test-stack.ts');
const api = async (p: string, body?: unknown) => {
  const r = await fetch(url + p, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
  });
  assert(r.ok, `${p}: HTTP ${r.status}`);
  return r.json();
};

const session = await api('/api/sessions', { name: 'bench' });
const snapshot = await api(`/api/sessions/${session.id}`);
const pane: string = snapshot.windows[0].panes[0].id;
const sessionUrl = `${url}/s/bench`;
const browser = await chromium.launch({
  headless: !process.env.BENCH_HEADED,
  channel: 'chromium',
  args: [
    '--enable-gpu-rasterization',
    '--ignore-gpu-blocklist',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
  ],
});
// Bound stalled evaluations too, including a suspended animation loop.
const watchdog = setTimeout(() => {
  console.error('Terminal benchmark exceeded 5 minutes');
  void browser.close();
}, 300_000);
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  context.on('weberror', (e) => errors.push(e.error().message));
  context.on('page', (p) => p.on('crash', () => errors.push('page crashed')));
  const page = await context.newPage();
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#access-token'));
  context.on('console', (msg) => {
    if (msg.type() === 'error') errors.push('browser console error');
  });
  await page.goto(sessionUrl);
  await settled(page);

  async function ready(p: Page, id: string) {
    return waitForAsync(
      p,
      async (id) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const t = useStore.getState().terminals.get(id);
        // TerminalPane reveals the emulator after the socket's ready and paint frames.
        return t?.element.checkVisibility({ visibilityProperty: true }) && t.cols > 0 && t.rows > 0
          ? { cols: t.cols as number, rows: t.rows as number }
          : null;
      },
      id,
      120_000,
    );
  }

  const size = await ready(page, pane);
  assert(size);
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'none';
  });

  const results: unknown[] = [];
  const round = (o: Record<string, number>) =>
    Object.fromEntries(
      Object.entries(o).map(([k, v]) => {
        assert(Number.isFinite(v), k);
        return [k, Math.round(v * 100) / 100];
      }),
    );

  const tail = (p: Page, id: string) =>
    p.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const t = useStore.getState().terminals.get(id);
      const out: string[] = [];
      for (let y = Math.max(0, t.rowCount - t.rows - 4); y < t.rowCount; y++) out.push(t.readRow(y).text.trimEnd());
      return out;
    }, id);

  let serial = 0;
  async function workload(id: string, command: string, expected: string[], name?: string, bytes?: number) {
    const mark = `BENCH_${++serial}_`;
    // The shell expands both fields. Echoed input cannot contain the marker.
    const text = `${command}; printf 'BENCH_%s_%s\\n' ${serial} "$?"\r`;
    const before = await metrics();
    const start = performance.now();
    await api(`/api/panes/${id}/input`, { text });
    const lines = await poll(
      async () => {
        const rows = await tail(page, id);
        return rows.some((row) => row.startsWith(mark)) && rows;
      },
      { interval: 20, timeout: 180_000, message: name ?? 'shell setup' },
    );
    const wallMs = performance.now() - start;
    const taskMs = ((await metrics()).TaskDuration - before.TaskDuration) * 1000;
    assert(lines, name ?? 'shell setup');
    const index = lines.findIndex((row) => row.startsWith(mark));
    const suffix = [...expected, mark + '0'];
    assert.deepEqual(lines.slice(index - expected.length, index + 1), suffix, name ?? 'shell setup');
    if (name) results.push({ name, bytes, ...round({ wallMs, taskMs }) });
    return suffix;
  }

  const history = (p: Page): Promise<string[]> =>
    p.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const t = useStore.getState().terminals.get(id);
      return Array.from({ length: t.rowCount }, (_, y) => t.readRow(y).text);
    }, pane);

  const scrollLine = (i: number) => String(i).padStart(6, '0') + 'abcdefghijklmnopqrstuvwxyz'.repeat(4).slice(0, 94);
  const scrollCount = 80000;

  async function replay(name: 'short-replay' | 'full-replay', expected: string[]) {
    const p = await context.newPage();
    try {
      const start = performance.now();
      await p.goto(sessionUrl);
      assert.deepEqual(await ready(p, pane), size);
      const rows = await tail(p, pane);
      const end = rows.indexOf(expected.at(-1)!);
      assert(end >= expected.length - 1);
      assert.deepEqual(rows.slice(end + 1 - expected.length, end + 1), expected);
      const wallMs = performance.now() - start;
      const live = await history(page);
      const fresh = await history(p);
      // About 3 MiB of numbered lines remain behind the 5 MiB burst.
      const minRows = name === 'full-replay' ? 25000 : live.length;
      assert(
        fresh.length >= minRows && fresh.length <= live.length,
        `Unexpected replay length: ${fresh.length} fresh, ${live.length} live`,
      );
      const offset = live.length - fresh.length;
      // Only eviction can truncate the oldest retained line.
      const first = offset ? 1 : 0;
      for (let y = first; y < fresh.length; y++)
        assert.equal(fresh[y], live[offset + y], `Replay mismatch at row ${y}`);
      if (name === 'full-replay') {
        // The checked tail starts with the last two numbered lines.
        const tailStart = fresh.length - rows.length + end + 1 - expected.length;
        for (let y = first; y < tailStart; y++) {
          const number = scrollCount - 2 - (tailStart - y);
          assert.equal(fresh[y].trimEnd(), scrollLine(number), `Unexpected scroll output at row ${y}`);
        }
      }
      results.push({ name, liveRows: live.length, freshRows: fresh.length, ...round({ wallMs }) });
    } finally {
      await p.close();
      await page.bringToFront();
    }
  }

  // Generate bytes outside timed intervals. Both styles change the same glyphs.
  function screen({ cols, rows }: { cols: number; rows: number }, i: number, color: boolean) {
    let out = '\x1b[H';
    for (let r = 0; r < rows; r++) {
      if (r) out += '\r\n';
      for (let c = 0; c < cols; c++) {
        if (color && c % 8 === 0)
          out += `\x1b[38;5;${(r * 7 + c + i) % 256}m\x1b[48;5;${((r + c / 8 + i) % 24) + 232}m`;
        out += String.fromCharCode(65 + ((c + i + r) % 26));
      }
      out += '\x1b[0m';
    }
    return out;
  }

  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  };

  async function render(ids: string[], style: 'idle' | 'color' | 'plain') {
    const grids = await Promise.all(ids.map((id) => ready(page, id)));
    const count = style === 'idle' ? 120 : 600;
    const inputs = grids.map((grid, j) => {
      assert(grid);
      return {
        id: ids[j],
        frames: style === 'idle' ? [] : Array.from({ length: 16 }, (_, i) => screen(grid, i, style === 'color')),
      };
    });
    await page.evaluate(async (inputs) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const targets = inputs.map(({ id, frames }) => {
        const t = useStore.getState().terminals.get(id);
        if (frames.length) t.write('\x1b[?1049h');
        return { t, frames: frames.map((f) => new TextEncoder().encode(f)) };
      });
      (window as any).sample = async (count: number) => {
        const times: number[] = [];
        for (let i = 0; i <= count; i++) {
          times.push(await new Promise<number>((resolve) => requestAnimationFrame(resolve)));
          if (i < count) for (const { t, frames } of targets) if (frames.length) t.write(frames[i % frames.length]);
        }
        return times;
      };
      await (window as any).sample(16);
    }, inputs);
    const before = await metrics();
    const times: number[] = await page.evaluate((count) => (window as any).sample(count), count);
    const after = await metrics();
    assert.equal(times.length, count + 1);
    const gaps = times
      .slice(1)
      .map((t, i) => t - times[i])
      .sort((a, b) => a - b);
    assert(gaps[0] > 0);
    if (style === 'idle') assert(gaps[count / 2] < 25, 'Idle rAF throttled below 40 Hz');
    const ms = (k: string) => ((after[k] - before[k]) * 1000) / count;
    results.push({
      name: style,
      grids,
      count,
      ...round({
        fps: (1000 * count) / (times[count] - times[0]),
        p50: gaps[count / 2],
        p95: gaps[Math.floor(count * 0.95)],
        max: gaps[count - 1],
        taskMsPerFrame: ms('TaskDuration'),
        scriptMsPerFrame: ms('ScriptDuration'),
        layoutStyleMsPerFrame: ms('LayoutDuration') + ms('RecalcStyleDuration'),
      }),
    });
    await page.evaluate(
      async ({ ids, style, count }) => {
        delete (window as any).sample;
        if (style === 'idle') return;
        const { useStore } = await import('/src/state/store.tsx' as string);
        for (const id of ids) {
          const t = useStore.getState().terminals.get(id);
          const last = t.readRow(t.rowCount - 1).text;
          const expected = Array.from({ length: t.cols }, (_, c) =>
            String.fromCharCode(65 + ((c + ((count - 1) % 16) + t.rows - 1) % 26)),
          ).join('');
          if (last !== expected) throw new Error('Missing final redraw');
          t.write('\x1b[?1049l');
        }
      },
      { ids, style, count },
    );
  }

  const setup = (id: string) => workload(id, "PS1=; stty -echo && printf 'READY\\n'", ['READY']);
  const initial = await setup(pane);
  await replay('short-replay', initial);
  async function redraws(ids: string[]) {
    await render(ids, 'idle');
    for (let pair = 0; pair < 2; pair++) {
      await render(ids, 'plain');
      await render(ids, 'color');
    }
  }
  await redraws([pane]);

  async function burst(name: string, data: string, expected: string[]) {
    const file = path.join(dir, name);
    writeFileSync(file, data);
    return workload(pane, `cat '${file.replaceAll("'", "'\\''")}'`, expected, name, data.length);
  }
  const tuiData =
    '\x1b[?1049h\x1b[?25l' +
    Array.from({ length: 300 }, (_, i) => screen(size, i, true)).join('') +
    '\x1b[?25h\x1b[?1049l' +
    'TUI_END\n';
  await burst('tui-300-short', tuiData, ['TUI_END']);
  const seq = Array.from({ length: 200000 }, (_, i) => `${i + 1}\n`).join('');
  const scroll = Array.from({ length: scrollCount }, (_, i) => scrollLine(i) + '\n').join('');

  // Refill beyond the 8 MiB journal cap before each arm so eviction sees
  // the same stream. Bracket the browser-only clear with retained history.
  for (const arm of ['full', 'cleared', 'refilled']) {
    const suffix = arm === 'full' ? '' : '-' + arm;
    await burst('seq-200k' + suffix, seq, ['199999', '200000']);
    const expected = await burst('scroll-80k' + suffix, scroll, [
      scrollLine(scrollCount - 2),
      scrollLine(scrollCount - 1),
    ]);
    const browserRows = await page.evaluate(
      async ({ pane, clear }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const t = useStore.getState().terminals.get(pane);
        if (clear) t.write('\x1b[3J');
        return t.rowCount - t.rows;
      },
      { pane, clear: arm === 'cleared' },
    );
    assert(arm === 'cleared' ? browserRows === 0 : browserRows >= 60000, `${arm}: ${browserRows} scrollback rows`);
    await settled(page);
    const tui = await burst('tui-300-' + arm, tuiData, ['TUI_END']);
    if (arm === 'full') {
      await replay('full-replay', [...expected, ...tui]);
    }
  }
  await burst('tui-300-repeat', tuiData, ['TUI_END']);
  const split = async (id: string, direction: string): Promise<string> =>
    (await api(`/api/panes/${id}/split`, { direction, select: false })).pane_id;
  const right = await split(pane, 'right');
  const ids = [pane, right, await split(pane, 'down'), await split(right, 'down')];
  assert.equal(new Set(ids).size, 4);
  await settled(page);
  for (const id of ids.slice(1)) {
    await ready(page, id);
    await setup(id);
    await workload(id, 'seq 1 20000', ['19999', '20000']);
  }
  await redraws(ids);
  await context.close();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ chromium: browser.version(), gpu, size, results }));
} finally {
  clearTimeout(watchdog);
  await browser.close();
}
