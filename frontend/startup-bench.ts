import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chromium, type BrowserContext } from 'playwright';
import { poll } from './browser-test-utils';
import { withReleaseStack } from './release-stack';

async function visit(context: BrowserContext, url: string, pane: string) {
  const page = await context.newPage();
  const suffix = randomBytes(6).toString('hex');
  const marker = 'echo_' + suffix;
  const selector = `[data-pane-id="${pane}"]`;
  await page.addInitScript((pane) => {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        performance.measure('longTask', { start: entry.startTime, duration: entry.duration });
      }
    });
    observer.observe({ type: 'longtask' });
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const path = new URL(this.url).pathname;
        const name = path === '/ws/control' ? 'control' : path === '/ws/pane/' + pane ? 'pane' : null;
        if (!name) return;
        performance.mark(name + 'Start');
        for (const event of ['open', 'message']) {
          this.addEventListener(event, () => performance.mark(name + event), { once: true });
        }
      }
    };
    performance.setResourceTimingBufferSize(2000);
    document.addEventListener('input', () => performance.mark('firstInput'), { capture: true, once: true });
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Enter') performance.mark('submit');
      },
      true,
    );
  }, pane);
  await page.goto(url, { waitUntil: 'commit' });
  await page.waitForFunction((s) => document.querySelector(s), selector + ' textarea:focus');
  // Only the shell's output contains the contiguous marker.
  await page.keyboard.insertText(`printf 'echo_%s\\n' ${suffix}`);
  await page.keyboard.press('Enter');
  const result = await (
    await page.waitForFunction(
      ({ selector, marker }) => {
        const rows = document.querySelectorAll(selector + ' .term-row:not(.term-scrollback-row)');
        if (
          ![...rows].some(
            (row) =>
              row.textContent?.includes(marker) &&
              row.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
              row.getBoundingClientRect().top >= 0 &&
              row.getBoundingClientRect().bottom <= innerHeight &&
              row.getBoundingClientRect().height > 0,
          )
        )
          return false;
        const echoMs = performance.now();
        const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
        const assets = (extension: string) => {
          const matches = resources.filter((r) => new URL(r.name).pathname.endsWith(extension));
          return {
            count: matches.length,
            bytes: matches.reduce((sum, r) => sum + r.transferSize, 0),
            start: Math.min(...matches.map((r) => r.startTime)),
            end: Math.max(...matches.map((r) => r.responseEnd)),
          };
        };
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
        const sessions = resources.find((r) => new URL(r.name).pathname === '/api/sessions')!;
        const mark = (name: string) => performance.getEntriesByName(name)[0].startTime;
        const socket = (name: string) => ({
          start: mark(name + 'Start'),
          open: mark(name + 'open'),
          message: mark(name + 'message'),
        });
        return {
          longTasks: performance
            .getEntriesByName('longTask')
            .map((e) => ({ start: e.startTime, duration: e.duration })),
          sessions: { start: sessions.startTime, end: sessions.responseEnd },
          control: socket('control'),
          pane: socket('pane'),
          inputMs: mark('firstInput'),
          submitMs: mark('submit'),
          echoMs,
          htmlMs: nav.responseEnd,
          domMs: nav.domContentLoadedEventEnd,
          css: assets('.css'),
          fonts: assets('.woff2'),
          js: assets('.js'),
          wasm: assets('.wasm'),
        };
      },
      { selector, marker },
    )
  ).jsonValue();
  assert(result && result.js.count && result.wasm.count, 'missing asset timings');
  await poll(
    async () => (await (await context.request.get('/api/panes/' + pane + '/capture')).text()).includes(marker),
    { message: 'echo missing from pane capture' },
  );
  await page.close();
  return result;
}

const runs = Number(process.argv[2] ?? 5);
assert(Number.isSafeInteger(runs) && runs > 0);
for (let run = 1; run <= runs; run++) {
  await withReleaseStack(async ({ url, token, readyMs }) => {
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ baseURL: url, viewport: { width: 1200, height: 800 } });
      const api = context.request;
      // Bearer authentication issues the browser cookie without loading any assets.
      const sessions = await (await api.get('/api/sessions', { headers: { Authorization: `Bearer ${token}` } })).json();
      assert.equal(sessions.length, 1);
      const [session] = sessions;
      const { windows } = await (await api.get('/api/sessions/' + session.id)).json();
      assert.equal(windows.length, 1);
      assert.equal(windows[0].panes.length, 1);
      const pane = windows[0].panes[0].id;
      const input = await api.post(`/api/panes/${pane}/input`, {
        data: { text: "printf 'fixture_%s\\n' ready", keys: ['Enter'] },
      });
      assert(input.ok());
      await poll(async () => (await (await api.get(`/api/panes/${pane}/capture`)).text()).includes('fixture_ready'), {
        message: 'shell fixture',
      });
      const route = url + '/s/' + encodeURIComponent(session.name);
      const fresh = await visit(context, route, pane);
      const warm = await visit(context, route, pane);
      assert(fresh.js.bytes && fresh.wasm.bytes && !warm.js.bytes && !warm.wasm.bytes, 'unexpected cache behavior');
      console.log(JSON.stringify({ run, chromium: browser.version(), readyMs, fresh, warm }));
    } finally {
      await browser.close();
    }
  });
}
