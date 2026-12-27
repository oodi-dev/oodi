/** Paced chat streams after short, long and capped histories on the release build. See docs/engineering/testing.md. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, errors, type BrowserContext, type Page } from 'playwright';
import { poll } from './browser-test-utils';
import { releasePath, withReleaseStack, type ReleaseStack } from './release-stack';
import type { ChatServerMessage, SeqEvent } from './src/generated/protocol';
import { historyTurn, SEGMENT_TOKENS, streamTurn, type Emitted, type Tool } from './test-fixtures/chat-bench-agent';

/** ChatSurface keeps 400 rows (MAX_ROWS). Six rows a turn, then 30 streamed. */
const MAX_ROWS = 400;
const HISTORY_ROWS = 6;
const STREAM_ROWS = 30;
const ARMS = { short: 2, long: 60, capped: 300 };
type Arm = keyof typeof ARMS;
const IDLE_MS = 3000;

// Put the paced stream ahead of test-bin's claude.
const bin = mkdtempSync(path.join(tmpdir(), 'oodi-chat-bench-'));
process.on('exit', () => rmSync(bin, { recursive: true, force: true }));
const agent = path.join(import.meta.dir, 'test-fixtures', 'chat-bench-agent.ts');
writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${agent}' "$@"\n`, { mode: 0o755 });
const PATH = [bin, releasePath()].join(path.delimiter);

interface Received {
  at: number;
  data: string;
}
/** What a frame was about to paint. */
interface Frame {
  raf: number;
  at: number;
  /** The newest token in the DOM, and whether its line was in view. */
  token: string;
  inView: boolean;
  /** Distance from the scroll bottom. */
  gap: number;
  /** Tool rows in the last group: name and whether complete. */
  tools: [string, boolean][];
}
interface Probe {
  frames: Frame[];
  received: Received[];
  sockets: number[];
  longTasks: number[];
  probeMs: number;
}
declare global {
  interface Window {
    __chatBench: Probe;
  }
}

/** Runs in the page: records socket frames unparsed and samples each frame. */
function installProbe() {
  const probe: Probe = { frames: [], received: [], sockets: [], longTasks: [], probeMs: 0 };
  window.__chatBench = probe;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) probe.longTasks.push(entry.duration);
  }).observe({ type: 'longtask' });
  window.WebSocket = class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      if (!new URL(this.url).pathname.startsWith('/ws/chat/')) return;
      probe.sockets.push(performance.now());
      // Added before the app's handler, so this marks arrival in the page.
      this.addEventListener('message', (event) => probe.received.push({ at: performance.now(), data: event.data }));
    }
  };
  let raf = 0;
  // Runs in each frame after its layout, so reading geometry forces no extra work.
  const sample = new ResizeObserver(() => {
    const at = performance.now();
    const scroller = document.querySelector('[data-chat-scroller]');
    const list = scroller?.querySelector('[role="log"]')?.firstElementChild;
    const frame: Frame = { raf, at, token: '', inView: false, gap: 0, tools: [] };
    if (scroller && list) {
      frame.gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      let row = list.lastElementChild;
      for (let i = 0; row && i < 3 && !frame.token; i++, row = row.previousElementSibling) {
        const kind = row.getAttribute('data-chat-row');
        if (kind === 'tools' && !frame.tools.length) {
          for (const call of row.querySelectorAll('[data-tool-call]')) {
            const name = /(?:run|edit)-[hs]\d{6}/.exec(call.textContent!)?.[0];
            if (name) frame.tools.push([name, call.textContent!.startsWith('Complete')]);
          }
        }
        if (kind !== 'assistant') continue;
        frame.token = row.textContent!.match(/[hs]\d{6}/g)?.at(-1) ?? '';
        // Syntax highlighting can split a token, and copy buttons add text after it.
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let node = walker.lastChild();
        for (let text = ''; node; node = walker.previousNode()) {
          text = node.textContent + text;
          if (frame.token && text.includes(frame.token)) break;
        }
        if (node) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const rects = range.getClientRects();
          const line = rects[rects.length - 1];
          const dock = scroller.querySelector('[data-chat-dock]')!.getBoundingClientRect();
          const middle = line && (line.top + line.bottom) / 2;
          frame.inView = !!line && middle > scroller.getBoundingClientRect().top && middle < dock.top;
        }
      }
    }
    probe.frames.push(frame);
    probe.probeMs += performance.now() - at;
  });
  const tick = (time: number) => {
    raf = time;
    // Observing anew reports once even if the size is unchanged.
    sample.unobserve(document.documentElement);
    sample.observe(document.documentElement);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Wall time minus performance.now(), read at a tick. timeOrigin drifts in this long-lived process. */
function wallOrigin() {
  const start = Date.now();
  let now = start;
  while (now === start) now = Date.now();
  return now - performance.now();
}
const round = (value: number) => Math.round(value * 10) / 10;
function stats(values: number[]) {
  assert(values.length && values.every(Number.isFinite), 'missing samples');
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => round(sorted[Math.ceil(p * sorted.length) - 1]);
  return { p50: at(0.5), p95: at(0.95), max: at(1) };
}

/** CPU seconds of the process so far. */
function cpu(pid: number) {
  const time = execFileSync('/bin/ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' }).trim();
  return time.split(/[-:]/).reduce((sum, part) => sum * 60 + Number(part), 0);
}

/** A second viewer of the chat outside the browser: sends prompts and shows delivery without rendering. */
async function observe(stack: ReleaseStack, pane: string) {
  const received: Received[] = [];
  const events: SeqEvent[] = [];
  let live = false;
  let problem = '';
  const socket = new WebSocket(`${stack.url.replace('http', 'ws')}/ws/chat/${pane}`, {
    headers: { Authorization: `Bearer ${stack.token}` },
  } as unknown as string[]);
  const follow = (message: ChatServerMessage) => {
    if (message.type === 'snapshot' && message.chat) {
      live = message.chat.live;
      events.push(...message.chat.events);
    } else if (message.type === 'events') events.push(...message.events);
    else if (message.type === 'live') live = message.live;
    else if (message.type === 'error') problem = message.message;
  };
  socket.onmessage = ({ data }) => {
    received.push({ at: performance.now(), data: String(data) });
    follow(JSON.parse(String(data)));
  };
  socket.onclose = () => (problem ||= 'the observer socket closed');
  const until = (message: string, check: () => boolean, timeout = 20_000) =>
    poll(
      () => {
        if (problem) throw new Error(problem);
        return check();
      },
      { interval: 2, timeout, message },
    );
  await until('the chat host', () => live);
  const ends = () => events.filter((event) => event.type === 'turn_ended');
  return {
    received,
    events,
    close: () => {
      socket.onclose = null;
      socket.close();
    },
    /** Sends a prompt and waits for its turn. */
    async prompt(text: string, timeout?: number) {
      const before = events.length;
      socket.send(JSON.stringify({ type: 'prompt', text }));
      await until(`the turn for ${text}`, () => events.slice(before).some((e) => e.type === 'turn_ended'), timeout);
      const end = ends().at(-1);
      assert(end?.type === 'turn_ended' && end.reason === 'done', `${text} ended ${JSON.stringify(end)}`);
      return events.slice(before);
    },
  };
}

async function metrics(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  return async () => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  };
}
type Metrics = Record<string, number>;
/** Main-thread ms per second of wall time. */
function load(before: Metrics, after: Metrics, probeMs: number) {
  const wall = after.Timestamp - before.Timestamp;
  const per = (name: string) => round(((after[name] - before[name]) * 1000) / wall);
  return {
    task: per('TaskDuration'),
    script: per('ScriptDuration'),
    style: per('RecalcStyleDuration'),
    layout: per('LayoutDuration'),
    stylesPerSec: round((after.RecalcStyleCount - before.RecalcStyleCount) / wall),
    probe: round(probeMs / wall),
  };
}

const tokenOf = (text: string) => Number(text.slice(1));
const textOf = (pieces: string[]) => pieces.join('');

/** The streamed turn as events, checked for order and final state. */
function checkEvents(events: SeqEvent[]) {
  for (let i = 1; i < events.length; i++) assert(events[i].seq > events[i - 1].seq, 'events out of order');
  const turn = streamTurn();
  const got: unknown[] = [];
  for (const event of events) {
    if (event.type === 'user_message') got.push(['user', event.text]);
    if (event.type === 'assistant_message') got.push(['text', event.text]);
    if (event.type === 'tool_call') got.push(['call', event.id]);
    if (event.type === 'tool_update') got.push([event.status, event.id, event.output]);
    if (event.type === 'turn_ended') got.push(['ended', event.reason]);
    assert(event.type !== 'error', 'the chat reported an error');
  }
  const want = turn.flatMap(({ pieces, tools }) => [
    ['text', textOf(pieces)],
    ...tools.flatMap((tool: Tool) => [
      ['call', tool.id],
      ['completed', tool.id, tool.output],
    ]),
  ]);
  assert.deepEqual(got, [['user', 'stream'], ...want, ['ended', 'done']]);
  const deltas = events.flatMap((e) => (e.type === 'assistant_delta' ? [e.text] : []));
  assert.deepEqual(
    deltas,
    turn.flatMap((s) => s.pieces),
    'deltas',
  );
}

/** The rows in the DOM: tokens and completed tools in order. */
const domRows = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-chat-scroller] [data-chat-row]')].map((row) => {
      const kind = row.getAttribute('data-chat-row')!;
      if (kind === 'user') return [kind, row.textContent!.trim()];
      if (kind === 'assistant') return [kind, ...row.textContent!.match(/[hs]\d{6}/g)!];
      const calls = [...row.querySelectorAll('[data-tool-call]')].flatMap((call) => {
        const name = /(?:run|edit)-[hs]\d{6}/.exec(call.textContent!)?.[0];
        return name ? [`${name} ${/^Complete/.test(call.textContent!) ? 'complete' : 'open'}`] : [];
      });
      return [kind, ...calls];
    }),
  );
function rowsOf(prompt: string, turn: ReturnType<typeof streamTurn>) {
  const rows = [['user', prompt]];
  for (const { pieces, tools } of turn) {
    rows.push(['assistant', ...pieces.map((p) => /[hs]\d{6}/.exec(p)![0])]);
    if (tools.length) rows.push(['tools', ...tools.map((t) => `${t.id} complete`)]);
  }
  return rows;
}

/** Loads the finished history and waits until its last line is in view at the bottom. */
async function showHistory(context: BrowserContext, route: string, turns: number) {
  const page = await context.newPage();
  await page.addInitScript(installProbe);
  await page.goto(route, { waitUntil: 'commit' });
  const last = /h\d{6}/.exec(historyTurn(turns - 1)[1].pieces.at(-1)!)![0];
  await page.waitForFunction((last) => {
    const frame = window.__chatBench.frames.at(-1);
    return frame?.token === last && frame.inView && frame.gap < 1;
  }, last);
  const shown = await page.evaluate((last) => {
    const { frames, received, sockets } = window.__chatBench;
    const frame = frames.find((f) => f.token === last && f.inView && f.gap < 1)!;
    const snapshot = received[0];
    return { socketMs: sockets[0], snapshotMs: snapshot.at, shownMs: frame.at, snapshotBytes: snapshot.data.length };
  }, last);
  const rows = await domRows(page);
  const all = Array.from({ length: turns }, (_, i) => rowsOf(`history ${i}`, historyTurn(i))).flat();
  const hidden = Math.max(0, turns * HISTORY_ROWS - MAX_ROWS);
  if (!hidden) assert.deepEqual(rows, all, 'history rows');
  else {
    // The cut can fall inside a turn or tool group, so compare whole rows after it.
    const tail = rows.slice(5);
    assert.deepEqual(tail, all.slice(-tail.length), 'history rows');
    await page.getByText(`${hidden} earlier entries not shown`).waitFor();
  }
  return { page, shown, domRows: rows.length };
}

async function measure(stack: ReleaseStack, arm: Arm) {
  const turns = ARMS[arm];
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: stack.url, viewport: { width: 1200, height: 800 } });
    const api = context.request;
    const sessions = await (
      await api.get('/api/sessions', { headers: { Authorization: `Bearer ${stack.token}` } })
    ).json();
    const [session] = sessions;
    const { windows } = await (await api.get('/api/sessions/' + session.id)).json();
    const shell = windows[0].panes[0].id;
    // Refuse to start a chat if a pane would find another claude.
    await api.post(`/api/panes/${shell}/input`, {
      data: { text: 'printf "agent=%s\\n" "$(command -v claude)"', keys: ['Enter'] },
    });
    const capture = async () => (await api.get(`/api/panes/${shell}/capture`)).text();
    await poll(async () => /agent=\//.test((await capture()).replaceAll('\n', '')), { message: 'the fake agent' });
    const unwrapped = (await capture()).replaceAll('\n', '');
    assert(unwrapped.includes(`agent=${path.join(bin, 'claude')}`), 'not the fake agent');

    const created = await api.post('/api/chats', { data: { pane_id: shell, window: true, agent: 'claude' } });
    assert(created.ok(), await created.text());
    const { pane_id: pane } = await created.json();
    await poll(
      async () => {
        const response = await api.get(`/api/panes/${pane}/chat`);
        return response.ok() && (await response.json())?.live;
      },
      { message: 'the chat host' },
    );
    const observer = await observe(stack, pane);
    const route = stack.url + '/s/' + encodeURIComponent(session.name);

    // Caches the app and sizes the pane.
    const warm = await context.newPage();
    await warm.goto(route);
    await warm.locator(`[data-chat-pane="${pane}"]`).getByText('Ready', { exact: true }).waitFor();
    await warm.close();

    for (let turn = 0; turn < turns; turn++) await observer.prompt(`history ${turn}`);
    const { page, shown, domRows: historyRows } = await showHistory(context, route, turns);
    const chat = page.locator(`[data-chat-pane="${pane}"]`);
    const read = await metrics(page);
    const reset = () =>
      page.evaluate(() => {
        const { frames, received, longTasks } = window.__chatBench;
        frames.length = received.length = longTasks.length = 0;
        window.__chatBench.probeMs = 0;
      });

    await reset();
    const idleStart = await read();
    await page.waitForFunction(
      (end) => performance.now() > end,
      (await page.evaluate(() => performance.now())) + IDLE_MS,
    );
    const idleEnd = await read();
    const idleProbe = await page.evaluate(() => window.__chatBench.probeMs);

    const offset = await page.evaluate(() => performance.timeOrigin);
    await reset();
    observer.received.length = 0;
    const observerOrigin = wallOrigin();
    const serverBefore = cpu(stack.pid);
    const before = await read();
    const events = await observer.prompt('stream', 60_000);
    const expected = streamTurn();
    const total = expected.length * SEGMENT_TOKENS;
    await page.waitForFunction((last) => Number(window.__chatBench.frames.at(-1)!.token.slice(1)) === last, total - 1);
    await chat.locator('[data-chat-header]').getByText('Ready', { exact: true }).waitFor();
    const after = await read();
    const serverCpuMs = round((cpu(stack.pid) - serverBefore) * 1000);
    const probeMs = await page.evaluate(() => window.__chatBench.probeMs);
    // Following can stop for good, which hides the latest message.
    const followed = await page
      .waitForFunction(
        () => {
          const frame = window.__chatBench.frames.at(-1)!;
          return frame.inView && frame.gap < 1;
        },
        undefined,
        { timeout: 3000 },
      )
      .then(
        () => true,
        (error) => {
          if (error instanceof errors.TimeoutError) return false;
          throw error;
        },
      );
    const probe = await page.evaluate(() => window.__chatBench);

    // Correctness, outside the timed window.
    checkEvents(events);
    const inPage = probe.received.map((r) => JSON.parse(r.data) as ChatServerMessage);
    assert.deepEqual(
      inPage.flatMap((m) => (m.type === 'events' ? m.events : [])),
      events,
      'the page got other events than the observer',
    );
    assert.equal(probe.sockets.length, 1, 'the chat socket reconnected');
    const want = rowsOf('stream', expected);
    const rows = await domRows(page);
    assert.deepEqual(rows.slice(-want.length), want, 'streamed rows');
    assert.equal(await chat.locator('[role="log"]').getAttribute('aria-busy'), null);
    const hidden = Math.max(0, turns * HISTORY_ROWS + STREAM_ROWS - MAX_ROWS);
    assert.equal(await page.getByText(/earlier entr(y|ies) not shown/).count(), hidden ? 1 : 0);
    if (hidden) await page.getByText(`${hidden} earlier entries not shown`).waitFor();

    const file = path.join(stack.dir, 'chat-bench-emit.json');
    await poll(() => existsSync(file), { message: 'the emission log' });
    const emitted = JSON.parse(readFileSync(file, 'utf8')) as Emitted;
    assert.equal(emitted.tokens.length, total);

    // When each token and tool event reached a viewer, in wall time.
    const arrivals = (received: Received[], origin: number) => {
      const tokens: number[] = [];
      const calls: number[] = [];
      const results: number[] = [];
      for (const { at, data } of received) {
        const message = JSON.parse(data) as ChatServerMessage;
        if (message.type !== 'events') continue;
        for (const event of message.events) {
          if (event.type === 'assistant_delta') tokens.push(at + origin);
          if (event.type === 'tool_call') calls.push(at + origin);
          if (event.type === 'tool_update') results.push(at + origin);
        }
      }
      return { tokens, calls, results };
    };
    const direct = arrivals(observer.received, observerOrigin);
    const arrived = arrivals(probe.received, offset);
    const frames = probe.frames.map((f) => ({
      ...f,
      at: f.at + offset,
      shown: f.token[0] === 's' ? tokenOf(f.token) : -1,
    }));
    // First frame whose DOM had each token, and first with the newest line in view.
    const inDom: number[] = [];
    const inView: number[] = [];
    const called = new Map<string, number>();
    const completed = new Map<string, number>();
    const backlog: number[] = [];
    let next = 0;
    for (const frame of frames) {
      while (inDom.length <= frame.shown) inDom.push(frame.at);
      if (frame.inView) while (inView.length <= frame.shown) inView.push(frame.at);
      for (const [name, complete] of frame.tools) {
        if (!called.has(name)) called.set(name, frame.at);
        if (complete && !completed.has(name)) completed.set(name, frame.at);
      }
      while (next < total && arrived.tokens[next] <= frame.at) next++;
      if (next && (next < total || inDom.length < total)) backlog.push(next - inDom.length);
    }
    // The newest token when the latest line was last in view.
    const lastInView = frames.findLast((f) => f.inView)?.shown ?? -1;
    const ids = expected.flatMap((s) => s.tools.map((t) => t.id));
    const since = (from: number[], to: number[]) => stats(to.map((at, i) => at - from[i]));
    const streamed = frames.filter((f) => f.at >= emitted.tokens[0] && f.at <= emitted.ended);
    const gaps = streamed.slice(1).map((f, i) => f.raf - streamed[i].raf);

    return {
      arm,
      turns,
      rows: turns * HISTORY_ROWS,
      historyRows,
      nodes: idleEnd.Nodes,
      history: {
        snapshotBytes: shown.snapshotBytes,
        socketMs: round(shown.socketMs),
        snapshotMs: round(shown.snapshotMs),
        shownMs: round(shown.shownMs),
        renderMs: round(shown.shownMs - shown.snapshotMs),
      },
      idle: load(idleStart, idleEnd, idleProbe),
      stream: {
        followed,
        ...(followed ? {} : { lastTokenInView: lastInView, finalGapPx: round(frames.at(-1)!.gap) }),
        wallMs: round((after.Timestamp - before.Timestamp) * 1000),
        load: load(before, after, probeMs),
        serverCpuMs,
        emitLateMs: round(emitted.lateMs),
        // Milliseconds from the agent's write.
        observerMs: since(emitted.tokens, direct.tokens),
        pageMs: since(emitted.tokens, arrived.tokens),
        domMs: since(emitted.tokens, inDom),
        viewMs: followed ? since(emitted.tokens, inView) : null,
        toolCallMs: since(
          emitted.calls,
          ids.map((id) => called.get(id)!),
        ),
        toolDoneMs: since(
          emitted.results,
          ids.map((id) => completed.get(id)!),
        ),
        // Tokens the page had received but not shown, at each frame.
        backlog: stats(backlog),
        frames: gaps.length,
        frameGapMs: stats(gaps),
        gapsOver25: gaps.filter((gap) => gap > 25).length,
        gapsOver50: gaps.filter((gap) => gap > 50).length,
        longTasks: probe.longTasks.map(round),
      },
      chromium: browser.version(),
    };
  } finally {
    await browser.close();
  }
}

const runs = Number(process.argv[2] ?? 5);
assert(Number.isSafeInteger(runs) && runs > 0);
const arms = Object.keys(ARMS) as Arm[];
for (let run = 1; run <= runs; run++) {
  // Rotate the order so drift doesn't favor one history.
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[(i + run - 1) % arms.length];
    try {
      const result = await withReleaseStack((stack) => measure(stack, arm), { PATH });
      console.log(JSON.stringify({ run, ...result }));
      if (!result.stream.followed) process.exitCode = 1;
    } catch (error) {
      // Report the rejected run and keep the others.
      console.log(JSON.stringify({ run, arm, error: String(error) }));
      process.exitCode = 1;
    }
  }
}
