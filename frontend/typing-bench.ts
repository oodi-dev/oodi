/**
 * Typing latency beside a quiet or busy pane, on the release build.
 * `bun frontend/typing-bench.ts [runs] [keys]`; see docs/engineering/testing.md.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, type APIRequestContext, type Page } from 'playwright';
import { poll } from './browser-test-utils';
import { withReleaseStack } from './release-stack';

/** Output beside the typing pane. `hidden` writes the same redraws in a session no tab shows. */
const CONDITIONS = {
  quiet: null,
  log: { mode: 'log', rate: 100, hidden: false },
  redraw: { mode: 'redraw', rate: 60, hidden: false },
  hidden: { mode: 'redraw', rate: 60, hidden: true },
} as const;
type Condition = keyof typeof CONDITIONS;
const NAMES = Object.keys(CONDITIONS) as Condition[];

const ECHO_ROWS = 20;
const WARMUP_KEYS = 20;
/** Output before the first key and after the last one is due. */
const LEAD_MS = 1500;
const TAIL_MS = 3000;
const FILL_CHUNKS = 20_000;

const DEFLATE = process.env.BENCH_DEFLATE === '1';
/** The frame loop keeps a frame pending, which can itself change input timing. */
const FRAMES = process.env.BENCH_FRAMES !== '0';

interface Sample {
  n: number;
  key: string;
  /** `KeyboardEvent.timeStamp`: when the browser got the key. */
  input: number;
  sent: number;
  received: number;
  dom: number;
  frame: number;
}
interface Probe {
  armed: boolean;
  keys: Sample[];
  observed: number[];
  frames: number[];
  longTasks: number[];
  load: { at: number; data: ArrayBuffer }[];
  decode(data: ArrayBuffer): Promise<Blob>;
  loadSockets: number;
  /** Panes whose replay has arrived. */
  ready: string[];
}

/** Runs in the page before the app. Records times, and leaves analysis for later. */
function installProbe({
  typing,
  neighbor,
  frames,
  deflate,
}: {
  typing: string;
  neighbor: string;
  frames: boolean;
  deflate: boolean;
}) {
  const probe: Probe = {
    armed: false,
    keys: [],
    observed: [],
    frames: [],
    longTasks: [],
    load: [],
    async decode(data) {
      if (!deflate) return new Blob([data]);
      const bytes = new Blob([new Uint8Array(data, 1)]);
      return new Uint8Array(data)[0]
        ? new Response(bytes.stream().pipeThrough(new DecompressionStream('deflate'))).blob()
        : bytes;
    },
    loadSockets: 0,
    ready: [],
  };
  (window as any).typingProbe = probe;
  const pending = new Map<string, Sample>();
  let sends = 0;
  let replies = '';
  const decoder = new TextDecoder();

  window.addEventListener(
    'keydown',
    (event) => {
      if (!probe.armed || !event.isTrusted) return;
      const n = probe.keys.length;
      const sample = { n, key: event.key, input: event.timeStamp, sent: 0, received: 0, dom: 0, frame: 0 };
      probe.keys.push(sample);
      pending.set(`[${String(n).padStart(6, '0')}:${event.key}]`, sample);
    },
    true,
  );

  window.WebSocket = class extends WebSocket {
    private typing: boolean;
    constructor(url: string | URL, protocols?: string | string[]) {
      const address = new URL(url);
      if (deflate && address.searchParams.has('deflate')) address.searchParams.set('deflate', 'remote');
      super(address, protocols);
      const { pathname } = new URL(this.url);
      this.typing = pathname === '/ws/pane/' + typing;
      if (pathname.startsWith('/ws/pane/')) {
        const ready = ({ data }: MessageEvent) => {
          if (typeof data !== 'string' || JSON.parse(data).type !== 'ready') return;
          probe.ready.push(pathname.slice('/ws/pane/'.length));
          this.removeEventListener('message', ready);
        };
        this.addEventListener('message', ready);
      }
      // Registered before the app's handler, which parses the output.
      if (this.typing) {
        this.addEventListener('message', ({ data }) => {
          if (!probe.armed || !(data instanceof ArrayBuffer)) return;
          const at = performance.now();
          replies += decoder.decode(new Uint8Array(data, deflate ? 1 : 0));
          for (const [token, sample] of pending) if (!sample.received && replies.includes(token)) sample.received = at;
          replies = replies.slice(-64);
        });
      } else if (pathname === '/ws/pane/' + neighbor) {
        probe.loadSockets++;
        this.addEventListener('message', ({ data }) => {
          if (data instanceof ArrayBuffer) probe.load.push({ at: performance.now(), data });
        });
      }
    }
    send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
      if (this.typing && probe.armed && typeof data !== 'string') {
        const at = performance.now();
        const { byteLength } = data as Uint8Array;
        for (let i = 0; i < byteLength; i++) if (probe.keys[sends]) probe.keys[sends++].sent = at;
      }
      super.send(data as never);
    }
  };

  // A task posted during a frame's callbacks runs after its style, layout and paint.
  const { port1, port2 } = new MessageChannel();
  const painted: Sample[][] = [];
  port1.onmessage = () => {
    const at = performance.now();
    for (const sample of painted.shift()!) sample.frame = at;
  };
  const root = () => document.querySelector(`[data-pane-id="${typing}"]`);
  const observer = new MutationObserver(() => {
    if (!pending.size) return;
    const at = performance.now();
    const rows = [...root()!.querySelectorAll('.term-row:not(.term-scrollback-row)')].map((row) => row.textContent);
    const found: Sample[] = [];
    for (const [token, sample] of pending) {
      if (!rows.some((row) => row?.includes(token))) continue;
      sample.dom = at;
      probe.observed.push(sample.n);
      pending.delete(token);
      found.push(sample);
    }
    if (found.length) {
      painted.push(found);
      port2.postMessage(0);
    }
  });

  new PerformanceObserver((list) => {
    if (probe.armed) for (const entry of list.getEntries()) probe.longTasks.push(entry.duration);
  }).observe({ type: 'longtask' });

  Object.assign(probe, {
    arm() {
      Object.assign(probe, {
        armed: true,
        keys: [],
        observed: [],
        frames: [],
        longTasks: [],
        load: [],
        loadSockets: 0,
      });
      pending.clear();
      sends = 0;
      replies = '';
      observer.observe(root()!, { childList: true, characterData: true, subtree: true });
      const tick = (at: number) => {
        if (!probe.armed) return;
        probe.frames.push(at);
        requestAnimationFrame(tick);
      };
      if (frames) requestAnimationFrame(tick);
    },
    disarm() {
      probe.armed = false;
      observer.disconnect();
    },
  });
}

/** Nearest rank. */
const percentile = (values: number[], q: number) =>
  values.toSorted((a, b) => a - b)[Math.max(0, Math.ceil(q * values.length) - 1)];
const round = (value: number) => Math.round(value * 100) / 100;
const spread = (values: number[]) =>
  values.length > 0 && {
    p50: round(percentile(values, 0.5)),
    p95: round(percentile(values, 0.95)),
    p99: round(percentile(values, 0.99)),
    max: round(Math.max(...values)),
  };

/** Key intervals, jittered so that keys land throughout a frame. */
function intervals(count: number, seed: number) {
  let state = seed * 2654435761;
  return Array.from({ length: count }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return 60 + (state / 2 ** 32) * 50;
  });
}

async function input(api: APIRequestContext, pane: string, command: string) {
  const response = await api.post(`/api/panes/${pane}/input`, { data: { text: command, keys: ['Enter'] } });
  assert(response.ok(), `pane input HTTP ${response.status()}`);
}

interface LoadResult {
  cols: number;
  rows: number;
  count: number;
  bytes: number;
  sha256: string;
  seconds: number;
  /** Wall clock, as `Date.now()`. */
  startedAt: number;
  endedAt: number;
  lateMs: number;
}

async function result<T>(file: string, timeout: number): Promise<T> {
  await poll(() => existsSync(file), { timeout, message: 'fixture result ' + path.basename(file) });
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** The neighbor's bytes as the page got them, with the time each chunk arrived. */
async function checkLoad(page: Page, marker: string, expected: LoadResult) {
  // Decode after sampling, without opening thousands of blob streams at once.
  const chunks = await page.evaluate(async () => {
    const { load, decode } = (window as any).typingProbe as Probe;
    const chunks = [];
    for (const { at, data } of load) {
      const decoded = await decode(data);
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(decoded);
      });
      chunks.push({ at, data: url.slice(url.indexOf(',') + 1) });
    }
    return chunks;
  });
  const parts = chunks.map(({ at, data }) => ({ at, data: Buffer.from(data, 'base64') }));
  const all = Buffer.concat(parts.map(({ data }) => data));
  const begin = all.indexOf('<<BEGIN>>');
  const end = all.indexOf(marker);
  assert(begin >= 0 && end > begin, 'neighbor output markers missing');
  const payload = all.subarray(begin + '<<BEGIN>>'.length, end);
  assert.equal(payload.length, expected.bytes, 'neighbor byte count');
  assert.equal(createHash('sha256').update(payload).digest('hex'), expected.sha256, 'neighbor bytes differ');
  let offset = 0;
  const times: number[] = [];
  for (const { at, data } of parts) {
    if (offset + data.length > begin && offset < end) times.push(at);
    offset += data.length;
  }
  return times;
}

async function run(index: number, keys: number) {
  return withReleaseStack(async ({ url, token, dir }) => {
    const browser = await chromium.launch({ args: process.env.BENCH_CHROMIUM_ARGS?.split(' ') });
    try {
      const context = await browser.newContext({ baseURL: url, viewport: { width: 1400, height: 900 } });
      const api = context.request;
      const headers = { Authorization: `Bearer ${token}` };
      const sessions = await (await api.get('/api/sessions', { headers })).json();
      const hiddenSession = await (await api.post('/api/sessions', { data: { name: 'hidden' } })).json();

      // Two side-by-side panes per session, so hidden and visible output match in size.
      const panes = async (id: string) => {
        const { windows } = await (await api.get('/api/sessions/' + id)).json();
        const left: string = windows[0].panes[0].id;
        const split = await api.post(`/api/panes/${left}/split`, { data: { direction: 'right', select: false } });
        assert(split.ok(), `split HTTP ${split.status()}`);
        return { left, right: (await split.json()).pane_id as string };
      };
      const { left: typing, right: neighbor } = await panes(sessions[0].id);
      const { left: hiddenLeft, right: hidden } = await panes(hiddenSession.id);

      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript(installProbe, { typing, neighbor, frames: FRAMES, deflate: DEFLATE });
      const show = async (name: string, ids: string[]) => {
        await page.goto('/s/' + encodeURIComponent(name));
        await page.waitForFunction(
          (ids) =>
            ids.every((id) => {
              const pane = document.querySelector(`[data-pane-id="${id}"]`);
              return (
                ((window as any).typingProbe as Probe).ready.includes(id) &&
                pane?.querySelector('.term-row') &&
                ![...pane.querySelectorAll('[role=status]')].some((e) => /onnecting/.test(e.textContent ?? ''))
              );
            }),
          ids,
        );
      };
      const fixture = path.join(import.meta.dir, 'typing-fixture.py');
      const start = (pane: string, mode: string, file: string, ...args: number[]) =>
        input(api, pane, `python3 '${fixture}' ${mode} '${file}' ${args.join(' ')}`);
      // Show both sessions once so their panes get a size, then fill both
      // journals with no tab attached: unpaced output can outrun a viewer.
      await show('hidden', [hiddenLeft, hidden]);
      await show(sessions[0].name, [typing, neighbor]);
      await page.goto('about:blank');
      const fills = [];
      for (const pane of [hidden, neighbor]) {
        const file = path.join(dir, `fill-${pane}.json`);
        await start(pane, 'fill', file, FILL_CHUNKS, 0);
        fills.push(await result<LoadResult>(file, 60_000));
      }
      const size = { cols: fills[1].cols, rows: fills[1].rows };
      assert.deepEqual({ cols: fills[0].cols, rows: fills[0].rows }, size, 'pane sizes differ');
      assert(fills[1].bytes > 8 * 1024 * 1024, 'replay journal not full');
      await show(sessions[0].name, [typing, neighbor]);

      const echoFile = path.join(dir, 'echo.json');
      const typed: string[] = [];
      const cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
      const taskSeconds = async () =>
        (await cdp.send('Performance.getMetrics')).metrics.find(({ name }) => name === 'TaskDuration')!.value;
      const evaluateProbe = (method: 'arm' | 'disarm') =>
        page.evaluate((method) => (window as any).typingProbe[method](), method);

      // Rotate the order so no condition always runs first.
      const order = NAMES.map((_, i) => NAMES[(i + index) % NAMES.length]);
      const results = [];
      for (const [position, condition] of order.entries()) {
        const load = CONDITIONS[condition];
        // Each condition gets a new echo program, so numbering matches the probe's.
        const echo = `${echoFile}.${condition}`;
        await start(typing, 'echo', echo, ECHO_ROWS);
        const textarea = `[data-pane-id="${typing}"] textarea`;
        await page.waitForFunction(
          (pane) => document.querySelector(`[data-pane-id="${pane}"]`)?.textContent?.includes('ECHO_READY'),
          typing,
        );
        await page.locator(textarea).focus();
        await page.waitForTimeout(500);

        const waits = intervals(WARMUP_KEYS + keys, index * NAMES.length + position + 1);
        const typingMs = waits.reduce((sum, wait) => sum + wait, 0);
        const count = load ? Math.ceil(((LEAD_MS + typingMs + TAIL_MS) / 1000) * load.rate) : 0;
        const loadFile = path.join(dir, `load-${condition}.json`);
        await evaluateProbe('arm');
        if (load) await start(load.hidden ? hidden : neighbor, load.mode, loadFile, count, load.rate);
        await Bun.sleep(LEAD_MS);

        const tasksBefore = await taskSeconds();
        const typingStart = performance.now();
        const typingStartedAt = Date.now();
        let due = typingStart;
        const presses: Promise<void>[] = [];
        for (const [i, wait] of waits.entries()) {
          due += wait;
          await Bun.sleep(Math.max(0, due - performance.now()));
          const key = String.fromCharCode(97 + ((i * 7) % 26));
          typed.push(key);
          // Not awaited: a slow response must not delay the next key.
          presses.push(page.keyboard.press(key));
        }
        await Promise.all(presses);
        const taskShare = ((await taskSeconds()) - tasksBefore) / ((performance.now() - typingStart) / 1000);
        await page.waitForFunction(
          (count) => {
            const { keys } = (window as any).typingProbe as Probe;
            return keys.length === count && keys.every((sample) => sample.frame);
          },
          waits.length,
          { timeout: 10_000 },
        );
        const renderedAt = Date.now();
        const loadResult = load ? await result<LoadResult>(loadFile, 30_000) : null;
        if (load && !load.hidden) {
          await page.waitForFunction(async (marker) => {
            const { load, decode } = (window as any).typingProbe as Probe;
            const tail = await Promise.all(load.slice(-5).map(async ({ data }) => (await decode(data)).text()));
            return tail.join('').includes(marker);
          }, `<<END ${load.mode}>>`);
        }
        await evaluateProbe('disarm');
        const probe = await page.evaluate(() => {
          const { keys, observed, frames, longTasks, loadSockets, load } = (window as any).typingProbe as Probe;
          return { keys, observed, frames, longTasks, loadSockets, loadMessages: load.length };
        });

        // Every key arrived once, in order, and its reply rendered in order.
        const sequence = waits.map((_, n) => n);
        assert.deepEqual(
          probe.keys.map(({ key }) => key),
          typed.splice(0),
          'keys seen by the page',
        );
        assert.deepEqual(probe.observed, sequence, 'replies rendered out of order');
        for (const { n, input, sent, received, dom, frame } of probe.keys) {
          assert(
            input <= sent && sent <= received && received <= dom && dom <= frame,
            `key ${n} has inconsistent times`,
          );
        }
        const visible = await page.evaluate((pane) => {
          const rows = [...document.querySelectorAll(`[data-pane-id="${pane}"] .term-row:not(.term-scrollback-row)`)];
          return rows.filter((row) => {
            const { top, bottom, height } = row.getBoundingClientRect();
            const shown = row.checkVisibility({ opacityProperty: true, visibilityProperty: true });
            return (
              /\[\d{6}:[a-z]\]/.test(row.textContent ?? '') && shown && height > 0 && top >= 0 && bottom <= innerHeight
            );
          }).length;
        }, typing);
        assert.equal(visible, ECHO_ROWS, 'replies not visible');
        await page.keyboard.press('Control+d');
        assert.equal(
          await result<string>(echo, 10_000),
          probe.keys.map(({ key }) => key).join(''),
          'keys seen by the program',
        );

        const samples = probe.keys.slice(WARMUP_KEYS);
        const first = samples[0].input;
        const last = samples.at(-1)!.frame;
        let neighborOutput;
        if (load && loadResult) {
          assert.deepEqual({ cols: loadResult.cols, rows: loadResult.rows }, size, 'pane size changed');
          assert.equal(loadResult.count, count);
          assert(
            loadResult.startedAt < typingStartedAt && loadResult.endedAt > renderedAt,
            'output does not span typing',
          );
          neighborOutput = {
            ...size,
            mibPerSecond: round(loadResult.bytes / loadResult.seconds / 1024 / 1024),
            updatesPerSecond: round(loadResult.count / loadResult.seconds),
            seconds: round(loadResult.seconds),
            lateMs: round(loadResult.lateMs),
          };
          if (load.hidden) {
            assert.equal(probe.loadMessages, 0, 'visible neighbor was not quiet');
            const screen = await (await api.get(`/api/panes/${hidden}/capture`)).text();
            assert(screen.includes(`<<END ${load.mode}>>`), 'hidden output incomplete');
          } else {
            const times = await checkLoad(page, `<<END ${load.mode}>>`, loadResult);
            assert(times[0] < first && times.at(-1)! > last, 'output does not span the samples');
            const during = times.filter((at) => at >= first && at <= last);
            const gaps = during.slice(1).map((at, i) => at - during[i]);
            assert(Math.max(...gaps) < 1000, 'output paused during the samples');
            Object.assign(neighborOutput, { messageGapMs: spread(gaps) });
          }
        } else {
          assert.equal(probe.loadMessages, 0, 'neighbor was not quiet');
        }
        assert.equal(probe.loadSockets, 0, 'neighbor reconnected');
        assert.deepEqual(errors, []);

        const frames = probe.frames.filter((at) => at >= first && at <= last);
        const stages = {
          latencyMs: samples.map((s) => s.dom - s.input),
          frameMs: samples.map((s) => s.frame - s.input),
          toSendMs: samples.map((s) => s.sent - s.input),
          roundTripMs: samples.map((s) => s.received - s.sent),
          toDomMs: samples.map((s) => s.dom - s.received),
          domToFrameMs: samples.map((s) => s.frame - s.dom),
          frameGapMs: frames.slice(1).map((at, i) => at - frames[i]),
        };
        results.push({ condition, stages });
        console.log(
          JSON.stringify({
            run: index + 1,
            position: position + 1,
            condition,
            samples: samples.length,
            ...Object.fromEntries(Object.entries(stages).map(([name, values]) => [name, spread(values)])),
            gapsOver25Ms: stages.frameGapMs.filter((gap) => gap > 25).length,
            frames: frames.length,
            longTasks: probe.longTasks.length,
            mainThreadPercent: round(taskShare * 100),
            neighbor: neighborOutput,
          }),
        );
      }
      return { chromium: browser.version(), results };
    } finally {
      await browser.close();
    }
  });
}

const runs = Number(process.argv[2] ?? 4);
const keys = Number(process.argv[3] ?? 300);
assert(Number.isSafeInteger(runs) && runs > 0 && Number.isSafeInteger(keys) && keys >= ECHO_ROWS);
const all = [];
for (let index = 0; index < runs; index++) all.push(await run(index, keys));
for (const condition of NAMES) {
  const stages = all.flatMap(({ results }) => results.filter((r) => r.condition === condition)).map((r) => r.stages);
  const pooled = (name: keyof (typeof stages)[number]) => spread(stages.flatMap((s) => s[name]));
  console.log(
    JSON.stringify({
      pooled: condition,
      deflate: DEFLATE,
      chromium: all[0].chromium,
      samples: stages.reduce((sum, s) => sum + s.latencyMs.length, 0),
      latencyMs: pooled('latencyMs'),
      frameMs: pooled('frameMs'),
      toSendMs: pooled('toSendMs'),
      roundTripMs: pooled('roundTripMs'),
      toDomMs: pooled('toDomMs'),
      domToFrameMs: pooled('domToFrameMs'),
      frameGapMs: pooled('frameGapMs'),
    }),
  );
}
