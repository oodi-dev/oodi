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
    const index = lines.findIndex((row) => row.startsWith(mark));
    const suffix = [...expected, mark + '0'];
    assert.deepEqual(lines.slice(index - expected.length, index + 1), suffix, name);
    if (name) results.push({ name, bytes, ...round({ wallMs }) });
    return suffix;
  }

  async function replay(name: string, expected: string[]) {
    const p = await context.newPage();
    try {
      const start = performance.now();
      await p.goto(sessionUrl);
      assert.deepEqual(await ready(p, pane), size);
      const rows = await tail(p, pane);
      const end = rows.indexOf(expected.at(-1)!);
      assert(end >= expected.length - 1);
      assert.deepEqual(rows.slice(end + 1 - expected.length, end + 1), expected);
      results.push({ name, ...round({ wallMs: performance.now() - start }) });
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
  await render([pane], 'idle');
  await render([pane], 'color');
  await render([pane], 'plain');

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
  await burst('seq-200k', Array.from({ length: 200000 }, (_, i) => `${i + 1}\n`).join(''), ['199999', '200000']);
  const line = (i: number) => String(i).padStart(6, '0') + 'abcdefghijklmnopqrstuvwxyz'.repeat(4).slice(0, 94);
  const scroll = await burst('scroll-80k', Array.from({ length: 80000 }, (_, i) => line(i) + '\n').join(''), [
    line(79998),
    line(79999),
  ]);
  const tui = await burst('tui-300-full', tuiData, ['TUI_END']);
  await replay('full-replay', [...scroll, ...tui]);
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
  await render(ids, 'idle');
  await render(ids, 'color');
  await render(ids, 'plain');
  await context.close();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ chromium: browser.version(), gpu, size, results }));
} finally {
  clearTimeout(watchdog);
  await browser.close();
}
