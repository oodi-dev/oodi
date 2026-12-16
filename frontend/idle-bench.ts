import { dlopen, ptr } from 'bun:ffi';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, request, type APIRequestContext, type APIResponse, type Browser, type Page } from 'playwright';
import { poll } from './browser-test-utils';
import { withReleaseStack, type ReleaseStack } from './release-stack';

assert(process.platform === 'darwin', 'idle-bench reads macOS process counters');

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    panes: { type: 'string', default: '20' },
    runs: { type: 'string', default: '3' },
    seconds: { type: 'string', default: '60' },
    settle: { type: 'string', default: '15' },
    processes: { type: 'string', default: '600' },
  },
});
const count = (name: keyof typeof values, min: number) => {
  const value = Number(values[name]);
  assert(Number.isSafeInteger(value) && value >= min, `--${name} must be an integer of at least ${min}`);
  return value;
};
const many = count('panes', 2);
const runs = count('runs', 1);
const seconds = count('seconds', 2);
const settle = count('settle', 1);
const processes = count('processes', 1);
const compare = positionals[0] ?? 'panes';
const COMPARE: Record<string, Load[]> = {
  panes: ['panes', 'none'],
  processes: ['processes'],
  animations: ['animations'],
  updates: ['updates on', 'updates off'],
};
assert(compare in COMPARE, `compare one of ${Object.keys(COMPARE).join(', ')}`);
/** The update check first runs 60 s after startup. */
const WARM_MS = 75_000;

const { symbols: libc } = dlopen('libSystem.B.dylib', {
  proc_pid_rusage: { args: ['i32', 'i32', 'ptr'], returns: 'i32' },
  mach_timebase_info: { args: ['ptr'], returns: 'i32' },
});
const timebase = new Uint32Array(2);
libc.mach_timebase_info(ptr(timebase));

const zero = {
  cpuMs: 0,
  /** CPU of children it has reaped, so any short-lived subprocess shows. */
  reapedMs: 0,
  wakeups: 0,
  instructions: 0,
  rss: 0,
  footprint: 0,
};
type Usage = typeof zero;

function usage(pids: number[]): Usage {
  const total = { ...zero };
  for (const pid of pids) {
    const info = new BigUint64Array(64);
    // Offsets are 64-bit words in rusage_info_v4 (sys/resource.h).
    assert.equal(libc.proc_pid_rusage(pid, 4, ptr(info)), 0, `process ${pid} is gone`);
    const ms = (word: number) => (Number(info[word]) * timebase[0]) / timebase[1] / 1e6;
    total.cpuMs += ms(2) + ms(3);
    total.reapedMs += ms(12) + ms(13);
    total.wakeups += Number(info[4] + info[5]);
    total.instructions += Number(info[31]);
    total.rss += Number(info[8]);
    total.footprint += Number(info[9]);
  }
  return total;
}

const MiB = (bytes: number) => +(bytes / 2 ** 20).toFixed(2);

/** Rates over the sample, memory at its end, and CPU for each half. */
function change([start, middle, end]: Usage[], [first, second]: number[]) {
  const wall = first + second;
  const rate = (value: number, per = wall) => +((value * 1000) / per).toFixed(3);
  return {
    cpuMsPerS: rate(end.cpuMs - start.cpuMs),
    halves: [rate(middle.cpuMs - start.cpuMs, first), rate(end.cpuMs - middle.cpuMs, second)],
    wakeupsPerS: rate(end.wakeups - start.wakeups),
    mInstructionsPerS: rate((end.instructions - start.instructions) / 1e6),
    reapedMs: +(end.reapedMs - start.reapedMs).toFixed(3),
    rssMiB: MiB(end.rss),
    footprintMiB: MiB(end.footprint),
  };
}

/** Every descendant of `root`, and the number of processes on the host. */
function processTree(root: number) {
  const rows = execFileSync('/bin/ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number));
  const found = [root];
  for (const parent of found) found.push(...rows.filter(([, ppid]) => ppid === parent).map(([pid]) => pid));
  return { children: found.slice(1).sort((a, b) => a - b), host: rows.length };
}

function hostBusyMs() {
  return os.cpus().reduce((sum, { times }) => sum + times.user + times.nice + times.sys, 0);
}

async function ok(response: Promise<APIResponse>) {
  const result = await response;
  assert(result.ok(), `${result.status()} from ${new URL(result.url()).pathname}`);
  return result;
}

interface Tab {
  page: Page;
  traffic: Map<string, number>;
  sockets: Map<string, number>;
  pids: () => Promise<Map<string, number[]>>;
  metrics: () => Promise<Map<string, number>>;
}

async function openTab(browser: Browser, url: string, token: string, session: string, pane: string): Promise<Tab> {
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1200, height: 800 } });
  await ok(context.request.get('/api/sessions', { headers: { Authorization: `Bearer ${token}` } }));
  const page = await context.newPage();
  const traffic = new Map<string, number>();
  const sockets = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, by: number) => map.set(key, (map.get(key) ?? 0) + by);
  page.on('request', () => add(traffic, 'http', 1));
  page.on('websocket', (socket) => {
    const path = new URL(socket.url()).pathname.replace(/^\/ws\/pane\/.*/, '/ws/pane');
    add(sockets, path, 1);
    socket.on('close', () => add(sockets, path, -1));
    for (const [event, name] of [
      ['framereceived', 'in'],
      ['framesent', 'out'],
    ] as const) {
      socket.on(event as 'framereceived', ({ payload }) => {
        add(traffic, `${path} ${name}`, 1);
        add(traffic, `${path} ${name} bytes`, Buffer.byteLength(payload));
      });
    }
  });
  await page.goto('/s/' + encodeURIComponent(session));
  await page.waitForFunction((id) => document.querySelector(`[data-pane-id="${id}"] textarea:focus`), pane);
  const system = await browser.newBrowserCDPSession();
  const performance = await context.newCDPSession(page);
  await performance.send('Performance.enable');
  return {
    page,
    traffic,
    sockets,
    pids: async () => {
      const { processInfo } = await system.send('SystemInfo.getProcessInfo');
      const byType = new Map<string, number[]>();
      for (const { type, id } of processInfo) byType.set(type, [...(byType.get(type) ?? []), id]);
      return byType;
    },
    metrics: async () => {
      const { metrics } = await performance.send('Performance.getMetrics');
      return new Map(metrics.map(({ name, value }) => [name, value]));
    },
  };
}

async function captures(api: APIRequestContext, panes: string[]) {
  return Promise.all(panes.map(async (pane) => (await ok(api.get(`/api/panes/${pane}/capture`))).text()));
}

async function sample(api: APIRequestContext, server: number, panes: string[], tab?: Tab) {
  // Initial output, page load and allocator work finish before the sample.
  await Bun.sleep(settle * 1000);
  const listed = async () => {
    const all = await (await ok(api.get('/api/panes'))).json();
    assert(all.every((pane: { pane_dead: boolean }) => !pane.pane_dead));
    assert.equal(all.find((pane: { window_active: boolean }) => pane.window_active).pane_id, panes[0]);
    return all.map((pane: { pane_id: string }) => pane.pane_id).sort();
  };
  const visible = () =>
    tab?.page.evaluate(() => {
      assertForeground();
      return [...document.querySelectorAll('[data-pane-id]')]
        .filter((pane) => pane.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
        .map((pane) => (pane as HTMLElement).dataset.paneId);
      function assertForeground() {
        if (document.visibilityState !== 'visible' || !document.hasFocus()) throw new Error('tab is not in front');
      }
    });
  assert.deepEqual(await listed(), [...panes].sort());
  if (tab) assert.deepEqual(await visible(), [panes[0]]);
  const before = await captures(api, panes);
  const tree = processTree(server);
  assert.equal(tree.children.length, panes.length, 'expected one shell per pane and no other child');
  const browserPids = await tab?.pids();
  const groups = new Map([['server', [server]], ['shells', tree.children], ...(browserPids ?? [])]);
  // These requests wake the server, so let them drain.
  await Bun.sleep(1000);

  const metrics = [await tab?.metrics()];
  const traffic = new Map(tab?.traffic);
  const read = () => ({
    at: performance.now(),
    usage: new Map([...groups].map(([name, pids]) => [name, usage(pids)])),
  });
  const busy = hostBusyMs();
  const start = read();
  await Bun.sleep(seconds * 500);
  const middle = read();
  await Bun.sleep(seconds * 500);
  const end = read();
  const hostBusyCores = (hostBusyMs() - busy) / (end.at - start.at);
  const afterTraffic = new Map(tab?.traffic);
  metrics.push(await tab?.metrics());

  const after = processTree(server);
  assert.deepEqual(after.children, tree.children, 'child processes changed');
  assert.deepEqual(await tab?.pids(), browserPids, 'browser processes changed');
  assert.deepEqual(await captures(api, panes), before, 'a quiet pane printed output');
  assert.deepEqual(await listed(), [...panes].sort());
  if (tab) assert.deepEqual(await visible(), [panes[0]]);

  const halves = [middle.at - start.at, end.at - middle.at];
  const perSecond = (value: number) => +((value * 1000) / (halves[0] + halves[1])).toFixed(3);
  const metric = (name: string) => perSecond(metrics[1]!.get(name)! - metrics[0]!.get(name)!);
  const usages = Object.fromEntries(
    [...groups].map(([name, pids]) => [
      name,
      {
        count: pids.length,
        ...change(
          [start, middle, end].map((s) => s.usage.get(name)!),
          halves,
        ),
      },
    ]),
  );
  return {
    ...usages,
    host: { processes: [tree.host, after.host], busyCores: +hostBusyCores.toFixed(2) },
    ...(tab && {
      sockets: Object.fromEntries(tab.sockets),
      // Counts over the sample. Protocol-level pings are not reported here.
      traffic: Object.fromEntries(
        [...afterTraffic].map(([key, value]) => [key, value - (traffic.get(key) ?? 0)]).filter(([, value]) => value),
      ),
      page: {
        taskMsPerS: +(metric('TaskDuration') * 1000).toFixed(2),
        scriptMsPerS: +(metric('ScriptDuration') * 1000).toFixed(2),
        layoutsPerS: metric('LayoutCount'),
        stylesPerS: metric('RecalcStyleCount'),
        heapMiB: MiB(metrics[1]!.get('JSHeapUsedSize')!),
        nodes: metrics[1]!.get('Nodes'),
      },
    }),
  };
}

/** `none` adds no load, to show drift. */
type Load = 'none' | 'panes' | 'processes' | 'animations' | 'updates on' | 'updates off';

const PLAN: Record<Load, { viewers: ('none' | 'tab')[]; phases: string[] }> = {
  none: { viewers: ['none', 'tab'], phases: ['before', 'with', 'after'] },
  panes: { viewers: ['none', 'tab'], phases: ['before', 'with', 'after'] },
  processes: { viewers: ['none'], phases: ['before', 'with', 'after'] },
  animations: { viewers: ['tab'], phases: ['before', 'no cursor blink', 'no animations', 'after'] },
  'updates on': { viewers: ['none'], phases: ['steady'] },
  'updates off': { viewers: ['none'], phases: ['steady'] },
};

/** One server through the phases of `load`, first without a tab, then with one. */
async function measure(run: number, load: Load) {
  const launched = performance.now();
  const bench = async ({ url, token, pid, dir }: ReleaseStack) => {
    // Loaded long before the first check, as if set before startup.
    const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
    let browser: Browser | undefined;
    const sleepers: Bun.Subprocess[] = [];
    try {
      if (load === 'updates off') {
        // Reloaded long before the first check, so the same as set at startup.
        const config = path.join(dir, 'config', 'oodi');
        mkdirSync(config, { recursive: true });
        writeFileSync(path.join(config, 'config.toml'), 'check-for-updates = false\n');
        await poll(async () => (await (await ok(api.get('/api/update'))).json()).state === 'disabled', {
          message: 'config reload',
        });
      }
      const [session] = await (await ok(api.get('/api/sessions'))).json();
      const panes: string[] = (await (await ok(api.get('/api/panes'))).json()).map(
        (pane: { pane_id: string }) => pane.pane_id,
      );
      assert.equal(panes.length, 1);
      // A pane starts its shell on its first input or viewer.
      const start = async (pane: string) => {
        await ok(
          api.post(`/api/panes/${pane}/input`, { data: { text: "printf 'idle_%s\\n' ready", keys: ['Enter'] } }),
        );
        await poll(async () => (await captures(api, [pane]))[0].includes('idle_ready'), { message: 'shell fixture' });
      };
      await start(panes[0]);
      await Bun.sleep(WARM_MS - (performance.now() - launched));
      const { viewers, phases } = PLAN[load];
      for (const viewer of viewers) {
        let tab: Tab | undefined;
        if (viewer === 'tab') {
          browser = await chromium.launch();
          tab = await openTab(browser, url, token, session.name, panes[0]);
        }
        for (const phase of phases) {
          if (phase === 'with' && load === 'panes') {
            while (panes.length < many) {
              const created = await ok(api.post(`/api/sessions/${session.id}/windows`, { data: { select: false } }));
              const { pane_id } = await created.json();
              panes.push(pane_id);
              await start(pane_id);
            }
          }
          if (phase === 'with' && load === 'processes') {
            for (let i = 0; i < processes; i++) sleepers.push(Bun.spawn(['/bin/sleep', '3600']));
          }
          if (phase === 'after') {
            for (const pane of panes.splice(1)) await ok(api.delete('/api/panes/' + pane));
            for (const sleeper of sleepers) sleeper.kill();
            await Promise.all(sleepers.splice(0).map((sleeper) => sleeper.exited));
          }
          if (load === 'animations') {
            const selector = { 'no cursor blink': '.term-cursor', 'no animations': '*, ::before, ::after' }[phase];
            await tab!.page.evaluate((selector) => {
              document.getElementById('idle-bench')?.remove();
              if (!selector) return;
              const style = document.createElement('style');
              style.id = 'idle-bench';
              style.textContent = `${selector} { animation: none !important; transition: none !important }`;
              document.head.append(style);
            }, selector);
          }
          const result = await sample(api, pid, panes, tab);
          console.log(JSON.stringify({ run, load, viewer, phase, panes: panes.length, ...result }));
        }
      }
    } finally {
      for (const sleeper of sleepers) sleeper.kill();
      await browser?.close();
      await api.dispose();
    }
  };
  // The launcher turns update checks off, which is not the default and has its
  // own cost. Leave them on, but unable to reach the network.
  await withReleaseStack(bench, { OODI_NO_UPDATE_CHECK: undefined, HTTPS_PROXY: 'http://127.0.0.1:9' });
}

for (let run = 1; run <= runs; run++) {
  // Alternate which server goes first.
  const loads = run % 2 ? COMPARE[compare] : COMPARE[compare].toReversed();
  for (const load of loads) await measure(run, load);
}
