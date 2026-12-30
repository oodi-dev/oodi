import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { chromium, type APIRequestContext, type Browser, type CDPSession, type Page } from 'playwright';
import { poll } from './browser-test-utils';
import { withReleaseStack } from './release-stack';

const TARGET_WINDOWS = 6;
const REVISITS = 30;
const TRACED = 12;
// Unrelated sessions × windows in each. The last two differ only in grouping.
const FIXTURES = [
  { sessions: 1, windows: 1 },
  { sessions: 6, windows: 5 },
  { sessions: 24, windows: 5 },
  { sessions: 6, windows: 20 },
];

// Below 768 pixels the sidebar is a closed drawer, which isolates its cost.
const ARMS = [
  { viewers: 1, width: 1200 },
  { viewers: 2, width: 1200 },
  { viewers: 1, width: 760 },
];

interface Target {
  session: string;
  window: string;
  name: string;
  pane: string;
}

interface Expected {
  from: string;
  to: Target;
  path: string;
  clicks: boolean;
}

/** Runs in the page. Frame contents stay there and are dropped by `take`. */
function installProbe() {
  const frames: { sent: boolean; at: number; end: number; data: string }[] = [];
  const sockets: Record<string, Record<string, number>> = {};
  let control: WebSocket | undefined;
  let expected: Expected | undefined;
  let clicks: number[] = [];
  let usable = 0;
  let wrong: string | undefined;
  const shown = (element: Element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    element.getBoundingClientRect().height > 0;
  const visiblePanes = () =>
    [...document.querySelectorAll<HTMLElement>('[data-pane-id]')].filter(shown).map((e) => e.dataset.paneId!);
  const ready = ({ to, path }: Expected) => {
    const pane = document.querySelector(`[data-pane-id="${to.pane}"]`);
    return (
      !!pane &&
      document.activeElement?.tagName === 'TEXTAREA' &&
      pane.contains(document.activeElement) &&
      [...pane.querySelectorAll('.term-row')].some((row) => row.textContent?.trim() && shown(row)) &&
      !!document.querySelector(`[data-tab-value="${to.window}"][aria-current="true"]`) &&
      location.pathname === path
    );
  };
  const frame = () => {
    if (!expected) return;
    const panes = visiblePanes();
    const stale = usable ? panes[0] !== expected.to.pane : panes[0] !== expected.from && panes[0] !== expected.to.pane;
    if (panes.length !== 1 || stale) wrong ??= `unexpected visible panes: ${panes}`;
    if (!usable && panes[0] === expected.to.pane && ready(expected)) usable = performance.now();
    requestAnimationFrame(frame);
  };
  document.addEventListener('click', (event) => clicks.push(event.timeStamp), true);
  window.WebSocket = class extends WebSocket {
    #control: boolean;
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      const path = new URL(this.url).pathname;
      this.#control = path === '/ws/control';
      if (this.#control) {
        control = this;
        let current: (typeof frames)[number];
        this.addEventListener('message', (event) => {
          current = { sent: false, at: performance.now(), end: 0, data: event.data };
          frames.push(current);
        });
        // Registered after the app's handler, so it runs once React has handled the message.
        queueMicrotask(() => this.addEventListener('message', () => (current.end = performance.now())));
      } else if (path.startsWith('/ws/pane/')) {
        const times: Record<string, number> = (sockets[path.slice(9)] = { start: performance.now() });
        this.addEventListener('open', () => (times.open = performance.now()));
        this.addEventListener('message', (event) => {
          times.message ??= performance.now();
          if (typeof event.data === 'string' && JSON.parse(event.data).type === 'ready')
            times.ready ??= performance.now();
        });
      }
    }
    send(data: string | ArrayBufferLike | Blob | ArrayBufferView<ArrayBuffer>) {
      if (this.#control) frames.push({ sent: true, at: performance.now(), end: 0, data: data as string });
      super.send(data);
    }
  };
  const summarize = ({ sent, at, end, data }: (typeof frames)[number]) => {
    const start = performance.now();
    const message = JSON.parse(data);
    const parse = performance.now() - start;
    const session = message.all_sessions?.find((s: { id: string }) => s.id === expected?.to.session);
    return {
      sent,
      type: message.type as string,
      bytes: new TextEncoder().encode(data).length,
      at,
      handled: end - at,
      parse,
      active: session?.windows[session.active_window].id as string | undefined,
      error: message.error as string | null | undefined,
    };
  };
  return {
    visiblePanes,
    /** Messages since the last call, as types, sizes and times. */
    take: () => frames.splice(0).map(summarize),
    arm(next: Expected) {
      expected = next;
      clicks = [];
      usable = 0;
      wrong = undefined;
      requestAnimationFrame(frame);
    },
    done() {
      if (wrong) return true;
      const answered = frames.some((f) => !f.sent && f.data.startsWith('{"type":"command_result"'));
      return usable > 0 && (!expected!.clicks || answered);
    },
    finish() {
      const result = {
        origin: performance.timeOrigin,
        clicks,
        usable,
        wrong,
        messages: frames.splice(0).map(summarize),
        attach: sockets[expected!.to.pane],
      };
      expected = undefined;
      return result;
    },
    /** Control round trip without state. */
    ping: () =>
      new Promise<number>((resolve) => {
        const start = performance.now();
        const id = `bench-${start}`;
        const onMessage = (event: MessageEvent) => {
          if (!event.data.includes(id)) return;
          control!.removeEventListener('message', onMessage);
          resolve(performance.now() - start);
        };
        control!.addEventListener('message', onMessage);
        control!.send(JSON.stringify({ type: 'ping', request_id: id }));
      }),
    idle: () =>
      !document.getAnimations().some(
        (a) =>
          a.playState === 'running' &&
          // Scroll-driven ones never finish.
          a.timeline instanceof DocumentTimeline &&
          a.effect?.getTiming().iterations !== Infinity,
      ),
  };
}

declare global {
  interface Window {
    switchProbe: ReturnType<typeof installProbe>;
  }
}

interface Tab {
  page: Page;
  cdp: CDPSession;
}

const METRICS = {
  script: 'ScriptDuration',
  style: 'RecalcStyleDuration',
  layout: 'LayoutDuration',
  task: 'TaskDuration',
};
async function cpu({ cdp }: Tab) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(
    Object.entries(METRICS).map(([key, name]) => [key, metrics.find((m) => m.name === name)!.value * 1000]),
  );
}

const route = (session: string, target: Target) =>
  `/s/${encodeURIComponent(session)}/w/${encodeURIComponent(target.name)}`;

/** Time a click on the tab of `to` until each tab shows it and has focus in its pane. */
async function switchWindow(api: APIRequestContext, tabs: Tab[], session: string, from: Target, to: Target) {
  for (const { page } of tabs) {
    await page.waitForFunction(() => window.switchProbe.idle());
    await page.evaluate(() => window.switchProbe.take());
  }
  const before = await Promise.all(tabs.map(cpu));
  for (const [i, { page }] of tabs.entries()) {
    await page.evaluate((expected) => window.switchProbe.arm(expected), {
      from: from.pane,
      to,
      path: route(session, to),
      clicks: i === 0,
    });
  }
  // The location bar keeps some out of view.
  await tabs[0].page.locator(`[data-tab-value="${to.window}"]`).evaluate((el: HTMLElement) => el.click());
  await Promise.all(
    tabs.map(({ page }) => page.waitForFunction(() => window.switchProbe.done(), null, { timeout: 10_000 })),
  );
  const after = await Promise.all(tabs.map(cpu));
  const raw = await Promise.all(tabs.map(({ page }) => page.evaluate(() => window.switchProbe.finish())));

  const [origin] = raw;
  assert.equal(origin.clicks.length, 1);
  const click = origin.origin + origin.clicks[0];
  const results = raw.map((tab, i) => {
    assert.equal(tab.wrong, undefined);
    const states = tab.messages.filter((m) => m.type === 'state');
    assert(states.length > 0, 'no state received');
    const first = states.findIndex((m) => m.active === to.window);
    assert(first >= 0, 'selection lost');
    assert(
      states.every((m, n) => m.active === (n < first ? from.window : to.window)),
      'stale selection',
    );
    assert(
      tab.messages.every((m) => !m.error),
      'command failed',
    );
    const at = (time: number) => tab.origin + time - click;
    const state = states[first];
    return {
      state: at(state.at),
      handled: state.handled,
      parse: state.parse,
      usable: at(tab.usable),
      attach: tab.attach && {
        start: at(tab.attach.start),
        open: at(tab.attach.open),
        message: at(tab.attach.message),
        ready: at(tab.attach.ready),
      },
      cpu: Object.fromEntries(Object.keys(METRICS).map((key) => [key, after[i][key] - before[i][key]])),
      messages: tab.messages.map(({ sent, type, bytes }) => ({ sent, type, bytes })),
    };
  });
  const sent = origin.messages.filter((m) => m.sent && m.type === 'switch_window');
  assert.equal(sent.length, 1);

  // The pane takes input, and no other does. Erase it so every window stays alike.
  const token = randomBytes(6).toString('hex');
  const capture = async (target: Target) => {
    const response = await api.get(`/api/panes/${target.pane}/capture`);
    assert(response.ok());
    return response.text();
  };
  const rows = (present: boolean) =>
    Promise.all(
      tabs.map(({ page }) =>
        page.waitForFunction(
          ({ pane, token, present }) =>
            [...document.querySelectorAll(`[data-pane-id="${pane}"] .term-row`)].some((row) =>
              row.textContent?.includes(token),
            ) === present,
          { pane: to.pane, token, present },
        ),
      ),
    );
  await tabs[0].page.keyboard.insertText(token);
  await rows(true);
  await poll(async () => (await capture(to)).includes(token), { message: 'input missing from the target pane' });
  assert(!(await capture(from)).includes(token), 'input reached the previous pane');
  await tabs[0].page.keyboard.press('Control+U');
  await rows(false);
  const ping = await tabs[0].page.evaluate(() => window.switchProbe.ping());
  // Broadcasts after the selection, including any the input caused.
  const later = await Promise.all(tabs.map(({ page }) => page.evaluate(() => window.switchProbe.take())));
  for (const [i, messages] of later.entries()) {
    assert(
      messages.every((m) => m.type !== 'state' || m.active === undefined || m.active === to.window),
      'stale selection after the switch',
    );
    Object.assign(results[i], { laterStates: messages.filter((m) => m.type === 'state').length });
  }
  return { send: origin.origin + sent[0].at - click, ping, tabs: results };
}

type Sample = Awaited<ReturnType<typeof switchWindow>>;

async function openTab(page: Page, path: string, pane: string): Promise<Tab> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  await page.goto(path, { waitUntil: 'commit' });
  await page.waitForFunction((s) => document.querySelector(s), `[data-pane-id="${pane}"] textarea:focus`);
  return { page, cdp };
}

async function measure(runs: number, traceDir?: string) {
  const samples: { fixture: string; viewers: number; width: number; kind: string; sample: Sample }[] = [];
  const skews: number[] = [];
  let browserVersion = '';
  for (let run = 0; run < runs; run++) {
    for (let f = 0; f < FIXTURES.length; f++) {
      const fixture = FIXTURES[(run + f) % FIXTURES.length];
      const label = `${fixture.sessions}x${fixture.windows}`;
      await withReleaseStack(async ({ url, token }) => {
        const headers = { Authorization: `Bearer ${token}` };
        const browser = await chromium.launch();
        try {
          browserVersion = browser.version();
          const setup = await browser.newContext({ baseURL: url, extraHTTPHeaders: headers });
          const api = setup.request;
          const get = async (path: string) => {
            const response = await api.get(path);
            assert(response.ok(), `${path}: ${response.status()}`);
            return response.json();
          };
          const post = async (path: string, data: object) => {
            const response = await api.post(path, { data });
            assert(response.ok(), `${path}: ${response.status()}`);
            return response;
          };
          const session = async (name: string, windows: number): Promise<Target[]> => {
            const { id } = await (await post('/api/sessions', { name, window_name: `${name}-0` })).json();
            for (let w = 1; w < windows; w++)
              await post(`/api/sessions/${id}/windows`, { name: `${name}-${w}`, select: false });
            const snapshot = await get(`/api/sessions/${id}`);
            return snapshot.windows.map((w: { id: string; name: string; panes: { id: string }[] }) => {
              assert.equal(w.panes.length, 1);
              return { session: id, window: w.id, name: w.name, pane: w.panes[0].id };
            });
          };
          const initial = await get('/api/sessions');
          const target = await session('target', TARGET_WINDOWS);
          const other: Target[][] = [];
          for (let s = 0; s < fixture.sessions; s++)
            other.push(await session(`other-${String(s).padStart(2, '0')}`, fixture.windows));
          // The default session would be one more than the fixture says.
          for (const { id } of initial) assert((await api.delete(`/api/sessions/${id}`)).ok());
          // Panes start their shell on first use.
          const panes = [target, ...other].flat();
          for (const { pane } of panes)
            await post(`/api/panes/${pane}/input`, { text: "printf 'fixture_%s\\n' ready", keys: ['Enter'] });
          for (const { pane } of panes)
            await poll(
              async () => (await (await api.get(`/api/panes/${pane}/capture`)).text()).includes('fixture_ready'),
              {
                message: 'shell fixture',
                timeout: 30_000,
              },
            );

          for (let a = 0; a < ARMS.length; a++) {
            const { viewers, width } = ARMS[(run + a) % ARMS.length];
            await post(`/api/windows/${target[0].window}/select`, {});
            const first = route('target', target[0]);
            const context = await browser.newContext({ baseURL: url, viewport: { width, height: 800 } });
            await context.addInitScript({ content: `window.switchProbe = (${installProbe})()` });
            // Bearer authentication issues the browser cookie.
            assert((await context.request.get('/api/sessions', { headers })).ok());
            const tabs: Tab[] = [];
            while (tabs.length < viewers) tabs.push(await openTab(await context.newPage(), first, target[0].pane));
            let current = target[0];
            const go = async (to: Target) => {
              const sample = await switchWindow(api, tabs, 'target', current, to);
              current = to;
              return sample;
            };
            const record = (kind: string, sample: Sample) => {
              samples.push({ fixture: label, viewers, width, kind, sample });
              console.log(JSON.stringify({ run: run + 1, fixture: label, viewers, width, kind, ...sample }));
            };
            for (const to of target.slice(1)) {
              const sample = await go(to);
              assert(
                sample.tabs.every((v) => v.attach),
                'expected a new pane socket',
              );
              record('first', sample);
            }
            for (let i = 0; i < REVISITS; i++) {
              const sample = await go(target[i % TARGET_WINDOWS]);
              // Sockets opened on the first visit stay open.
              assert(
                sample.tabs.every((v) => !v.attach || v.attach.start < 0),
                'revisit reconnected its pane',
              );
              for (const viewer of sample.tabs) viewer.attach = undefined as never;
              record('revisit', sample);
            }
            // Selecting the shown window broadcasts to idle tabs, whose clocks should agree.
            for (let i = 0; viewers === 2 && i < 5; i++) {
              await Promise.all(tabs.map(({ page }) => page.evaluate(() => window.switchProbe.take())));
              await post(`/api/windows/${current.window}/select`, {});
              const times = await Promise.all(
                tabs.map(async ({ page }) => {
                  const result = await page.evaluate(async () => {
                    await window.switchProbe.ping();
                    const state = window.switchProbe.take().find((m) => m.type === 'state');
                    return state && performance.timeOrigin + state.at;
                  });
                  assert(result, 'no state received');
                  return result;
                }),
              );
              skews.push(times[1] - times[0]);
            }
            // Untimed and slower.
            if (traceDir && run === 0 && viewers === 1 && width === 1200) {
              await browser.startTracing(tabs[0].page, {
                path: path.join(traceDir, `window-switch-${label}.json`),
                categories: ['devtools.timeline', 'blink.user_timing', 'disabled-by-default-v8.cpu_profiler'],
              });
              for (let i = 0; i < TRACED; i++) await go(target[i % TARGET_WINDOWS]);
              await browser.stopTracing();
            }
            // Untimed: a tab on another session gets the state and stays put.
            const [bystander] = other[0];
            const elsewhere = await openTab(await context.newPage(), route('other-00', bystander), bystander.pane);
            await elsewhere.page.evaluate(() => window.switchProbe.take());
            const before = elsewhere.page.url();
            await go(target[1]);
            await elsewhere.page.evaluate(() => window.switchProbe.ping());
            assert((await elsewhere.page.evaluate(() => window.switchProbe.take())).some((m) => m.type === 'state'));
            assert.equal(elsewhere.page.url(), before);
            assert.deepEqual(await elsewhere.page.evaluate(() => window.switchProbe.visiblePanes()), [bystander.pane]);
            await context.close();
          }
        } finally {
          await browser.close();
        }
      });
    }
  }
  return { samples, skews, browserVersion };
}

function spread(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
  const middle = sorted.length / 2;
  const median = sorted.length % 2 ? sorted[Math.floor(middle)] : (sorted[middle - 1] + sorted[middle]) / 2;
  return `${median.toFixed(1)} (${at(0.05).toFixed(1)}–${at(0.95).toFixed(1)}, max ${at(1).toFixed(1)})`;
}

const runs = Number(process.argv[2] ?? 5);
assert(Number.isSafeInteger(runs) && runs > 0);
const { samples, skews, browserVersion } = await measure(runs, process.argv[3]);

// stdout holds only the samples.
console.error(`Chromium ${browserVersion}. Median (p5–p95, max) in ms from the click. Bytes are per tab and switch.`);
console.error(`Second tab's receipt of a broadcast to idle tabs, relative to the first: ${spread(skews)}`);
for (const kind of ['first', 'revisit'])
  for (const { sessions, windows } of FIXTURES)
    for (const { viewers, width } of ARMS) {
      const fixture = `${sessions}x${windows}`;
      const group = samples.filter(
        (s) => s.kind === kind && s.fixture === fixture && s.viewers === viewers && s.width === width,
      );
      for (let tab = 0; tab < viewers; tab++) {
        const values = (pick: (sample: Sample) => number) => spread(group.map((s) => pick(s.sample)));
        const received = (sample: Sample) => sample.tabs[tab].messages.filter((m) => !m.sent);
        const row: Record<string, string | number> = {
          n: group.length,
          send: values((s) => s.send),
          state: values((s) => s.tabs[tab].state),
          handled: values((s) => s.tabs[tab].handled),
          parse: values((s) => s.tabs[tab].parse),
          usable: values((s) => s.tabs[tab].usable),
        };
        if (kind === 'first') {
          row.attachStart = values((s) => s.tabs[tab].attach.start);
          row.attachReady = values((s) => s.tabs[tab].attach.ready);
        }
        for (const key of Object.keys(METRICS)) row[key] = values((s) => s.tabs[tab].cpu[key]);
        if (tab === 0) row.ping = values((s) => s.ping);
        row.messages = values((s) => received(s).length);
        row.bytes = values((s) => received(s).reduce((sum, m) => sum + m.bytes, 0));
        console.error(
          `\n${kind}, ${fixture} unrelated, ${viewers} viewing at ${width} px, ${tab ? 'other tab' : 'clicked tab'}`,
        );
        for (const [name, value] of Object.entries(row)) console.error(`  ${name.padEnd(12)} ${value}`);
      }
    }
