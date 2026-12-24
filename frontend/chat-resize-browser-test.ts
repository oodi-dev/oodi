/** A visible epic planner’s chat keeps a reader’s line, or keeps following, as the window or its pane changes size. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright';
import type { EpicView, Workspace } from './src/generated/protocol';
import { engines, launchBrowser, poll, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

type Size = [width: number, height: number];
/** Where a line of text is, and the scrollers around it. `line` is its offset from the top of the transcript. */
type Place = {
  line: number;
  top: number;
  range: number;
  client: number;
  header: number;
  follow: boolean;
  detail: number;
};
type Trial = {
  name: string;
  /** Pixels above the bottom, 0 to follow. */
  up: number;
  sizes: Size[];
  text: string;
  /** Whether the line's offset fits the last size. */
  fits?: boolean;
  /** How the reader returns to the bottom, if they stay away until then. */
  back?: 'pill' | 'wheel';
  /** The reply finishes after the reader scrolls up, which renders it again. */
  streams?: boolean;
  /** After this many sizes. */
  during?: { after: number; act: 'up' | 'bottom' | 'pill' };
};

const lines = (count: number, text: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => text(i)).join('\n\n');
// Never wrap, so only the heights change.
const SHORT = lines(90, (i) => `Line ${i}.`);
const WRAPS = lines(
  40,
  (i) => `Paragraph ${i}. ${'Words that take fewer lines in a wider chat. '.repeat(3 + (i % 5))}`,
);
const STREAMS = WRAPS.split('\n\n').slice(0, 13).join('\n\n');
const drag = (from: number, by: number, steps = 24): Size[] =>
  Array.from({ length: steps + 1 }, (_, i) => [from + i * by, 800]);

// Both layouts at a height of 800px. The page splits at about 1175px.
const NARROW_TO_WIDE = drag(800, 25);
const WIDE_TO_NARROW = drag(1400, -25);
const ACROSS = drag(1075, 25, 8);
const wide: Size = [1400, 900];
const stacked: Size = [800, 600];
const short: Size = [1400, 640];
const TRIALS: Trial[] = [
  // The first wide layout is taller than the last, as the header wraps a layout later. Fonts decide if the line fits.
  { name: 'widened, short lines', up: 230, sizes: [stacked, wide], text: SHORT, back: 'pill' },
  { name: 'widened, wrapping', up: 1500, sizes: [stacked, wide], text: WRAPS, fits: true, back: 'wheel' },
  { name: 'narrowed, wrapping', up: 1500, sizes: [wide, stacked], text: WRAPS, fits: true, back: 'pill' },
  {
    name: 'widened as a reply ended',
    up: 800,
    sizes: [stacked, wide],
    text: STREAMS,
    fits: true,
    back: 'pill',
    streams: true,
  },
  { name: 'taller', up: 100, sizes: [short, wide], text: SHORT, fits: false, back: 'wheel' },
  // The line comes back once it fits again.
  { name: 'taller and back', up: 100, sizes: [short, wide, short], text: WRAPS, fits: true, back: 'pill' },
  { name: 'dragged wider', up: 400, sizes: NARROW_TO_WIDE, text: WRAPS, back: 'pill' },
  { name: 'dragged wider', up: 1500, sizes: NARROW_TO_WIDE, text: WRAPS, fits: true, back: 'wheel' },
  { name: 'dragged narrower', up: 1500, sizes: WIDE_TO_NARROW, text: WRAPS, fits: true, back: 'pill' },
  { name: 'unchanged', up: 400, sizes: [wide], text: WRAPS, fits: true, back: 'pill' },
  // The header still wraps a layout after the text.
  { name: 'widened', up: 0, sizes: [stacked, wide], text: WRAPS },
  { name: 'shorter', up: 0, sizes: [wide, short], text: SHORT },
  { name: 'shorter', up: 400, sizes: [wide, short], text: WRAPS, fits: true, back: 'pill' },
  { name: 'dragged narrower', up: 0, sizes: WIDE_TO_NARROW, text: WRAPS },
  {
    name: 'dragged, scrolling up',
    up: 1500,
    sizes: ACROSS,
    text: WRAPS,
    fits: true,
    back: 'pill',
    during: { after: 2, act: 'up' },
  },
  { name: 'dragged, back at the bottom', up: 1500, sizes: ACROSS, text: WRAPS, during: { after: 2, act: 'bottom' } },
  { name: 'dragged, New messages', up: 1500, sizes: ACROSS, text: WRAPS, during: { after: 2, act: 'pill' } },
];

/** An idle chat planner in an epic with enough drafts to scroll its details. */
async function startPlanner(url: string, token: string) {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-resize-test-')));
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], {
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
  mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
  git('add', '.');
  git('commit', '-qm', 'Initial');
  const rest = async <T>(route: string, body?: object): Promise<T> => {
    const response = await fetch(url + route, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    assert(response.ok, text);
    return JSON.parse(text);
  };
  const agent = { cli: 'claude', model: null, effort: null };
  const { id } = await rest<EpicView>('/api/epics', { title: 'Resize', repo, planner: true, agent: 'claude' });
  for (let i = 0; i < 16; i++)
    await rest('/api/tasks', { title: `Task ${i}`, body: '', repo, implementer: agent, draft: true, epic: id });
  const pane = await poll(
    async () =>
      (await rest<Workspace[]>('/api/workspaces')).find((ws) => ws.owner && 'epic' in ws.owner && ws.owner.epic === id)
        ?.agent?.pane_id,
    { timeout: 30_000, message: 'no planner' },
  );
  return { id, pane };
}

/** A planner chat that stays on screen while the window changes size. */
async function checkVisibleResize(
  browser: Browser,
  engine: string,
  url: string,
  token: string,
  { id, pane }: { id: number; pane: string },
  reduced: boolean,
) {
  const page = await browser.newPage({
    viewport: { width: 1400, height: 900 },
    reducedMotion: reduced ? 'reduce' : 'no-preference',
  });
  await page.goto(`${url}/epics/${id}`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const chat = page.locator(`[data-epic-page="${id}"] [data-chat-pane="${pane}"]`);
  const scroller = chat.locator('[data-chat-scroller]');
  const input = chat.getByRole('combobox', { name: 'Message', exact: true });
  const pill = chat.getByRole('button', { name: 'New messages', exact: true });
  // Its first turn is over, so the real header is idle.
  await chat.locator('[data-chat-header]').getByText('Ready', { exact: true }).waitFor({ timeout: 30_000 });
  await page.locator('[data-epic-tasks] [data-task-row]').nth(15).waitFor();
  const original = await scroller.elementHandle();

  let sent = 0;
  const reply = async (text: string, type = 'assistant_message', id = `resize-${sent++}`) => {
    const end = text.split('\n').pop()!.trim();
    const shown = () => scroller.evaluate((el, end) => el.textContent!.split(end).length, end);
    const before = await shown();
    await chat.evaluate(
      async (_, { pane, id, text, type }) => {
        const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
        const connection = chatConnection(pane);
        const seq = connection.state.view.lastSeq + 1;
        connection.receive({ type: 'events', events: [{ seq, at: Date.now(), type, id, text }] });
      },
      { pane, id, text, type },
    );
    // Wait for the last line before taking the measurement.
    if (type === 'assistant_delta')
      await poll(async () => (await shown()) > before, { timeout: 60_000, message: `streaming ${end}` });
    await settled(page);
    return id;
  };
  const follows = () => scroller.evaluate((el) => el.hasAttribute('data-chat-following'));
  /** For a few frames at most `within` px from the bottom. */
  const following = async (when: string, within = 10) => {
    let last: unknown;
    await poll(
      async () => {
        last = await scroller.evaluate(async (el, within) => {
          for (let i = 0; i < 5; i++) {
            const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
            const follow = el.hasAttribute('data-chat-following');
            if (!follow || gap >= within) return { gap, follow };
            await new Promise(requestAnimationFrame);
          }
          return null;
        }, within);
        return !last;
      },
      { message: () => `following ${when}: ${JSON.stringify(last)}` },
    );
    assert(!(await pill.isVisible()), `New messages ${when}`);
  };
  /** The newest line ends above the dock, with no output since. */
  const latestShown = async (when: string) => {
    await following(when, 1);
    const { over, text } = await scroller.evaluate((el) => {
      const rows = el.querySelectorAll('[data-chat-row]');
      const range = document.createRange();
      range.selectNodeContents(rows[rows.length - 1]);
      const line = [...range.getClientRects()].filter(({ width }) => width).pop()!;
      const dock = el.lastElementChild!.getBoundingClientRect();
      return { over: line.bottom - dock.top, text: line.height };
    });
    assert(text > 0 && over <= 0, `the last line ends ${over}px into the dock ${when}`);
  };
  const wheel = async (y: number) => {
    // Stacked, the details can cut the transcript off.
    const point = await scroller.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const end = el.lastElementChild!.getBoundingClientRect().top;
      const x = box.x + box.width / 2;
      for (let y = end - 20; y > box.top; y -= 10) if (el.contains(document.elementFromPoint(x, y))) return { x, y };
      throw new Error('the transcript is out of view');
    });
    await page.mouse.move(point.x, point.y);
    const before = await scroller.evaluate((el) => el.scrollTop);
    await page.mouse.wheel(0, y);
    // WebKit on Linux gets there over several frames.
    const left = () =>
      scroller.evaluate(
        (el, to) => Math.abs(Math.max(0, Math.min(to, el.scrollHeight - el.clientHeight)) - el.scrollTop),
        before + y,
      );
    await poll(async () => (await left()) < 1, { message: `wheel ${y}` });
    await settled(page);
    await page.mouse.move(0, 0);
  };
  const resize = async ([width, height]: Size) => {
    await page.setViewportSize({ width, height });
    await waitForAsync(page, ([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await settled(page);
  };
  /**
   * Follows the first fully visible line by its first character, found by hit
   * testing: a row can be many screens tall. Also logs each layout and scroll.
   */
  const track = () =>
    scroller.evaluateHandle((el) => {
      const range = document.createRange();
      const rect = (node: Node, index: number) => {
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        return range.getBoundingClientRect();
      };
      const box = el.getBoundingClientRect();
      let found: { node: Node; index: number } | undefined;
      for (let y = box.top + 1; y < el.lastElementChild!.getBoundingClientRect().top && !found; y += 2) {
        const caret = document.caretRangeFromPoint(box.left + 24, y);
        const node = caret?.startContainer;
        if (!node || node.nodeType !== Node.TEXT_NODE || !el.contains(node)) continue;
        const index = Math.min(caret.startOffset, node.nodeValue!.length - 1);
        const { top, bottom, width } = rect(node, index);
        if (width && top >= box.top && y >= top && y <= bottom) found = { node, index };
      }
      if (!found) throw new Error('no fully visible line');
      const { node, index } = found;
      const read = (): Place => ({
        line: Number((rect(node, index).top - el.getBoundingClientRect().top).toFixed(2)),
        top: el.scrollTop,
        range: el.scrollHeight - el.clientHeight,
        client: el.clientHeight,
        header: el.closest('[data-chat-pane]')!.querySelector('[data-chat-header]')!.clientHeight,
        follow: el.hasAttribute('data-chat-following'),
        detail:
          document.querySelector('[data-epic-page]')!.scrollTop ||
          document.querySelector('[data-epic-details]')!.scrollTop,
      });
      const log: (Place & { event: string })[] = [];
      const note = (event: string) => {
        if (log.length === 40) log.shift();
        log.push({ event, ...read() });
      };
      const onScroll = (event: Event) => event.target === el && note(event.type);
      const root = el.closest('[data-chat-pane]')!;
      for (const type of ['scroll', 'scrollend']) root.addEventListener(type, onScroll, { capture: true });
      const layout = new ResizeObserver(() => note('layout'));
      layout.observe(el);
      const stop = () => {
        layout.disconnect();
        for (const type of ['scroll', 'scrollend']) root.removeEventListener(type, onScroll, { capture: true });
      };
      return { read, log, stop };
    });
  const show = (p: Place) =>
    `line ${p.line} at ${p.top}/${p.range}, client ${p.client}, header ${p.header}, detail ${p.detail}${p.follow ? ', follows' : ''}`;

  for (const trial of TRIALS) {
    const { up, sizes, back, during } = trial;
    const name = `${engine}: visible planner ${trial.name}, ${up ? `${up}px up` : 'following'}${reduced ? ', reduced motion' : ''}`;
    await step(name, async () => {
      // Stacked, focus keeps the composer in view and lets the wheel scroll the chat.
      await input.evaluate((el) => (el as HTMLElement).focus());
      await resize(sizes[0]);
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await following('before the reply');
      const id = await reply(trial.text, trial.streams ? 'assistant_delta' : undefined);
      // The spring could still move over the wheel.
      await following('the long reply', 1);
      if (up) {
        await wheel(-up);
        await poll(async () => !(await follows()), { message: 'scrolled up' });
        if (trial.streams) await reply(trial.text, 'assistant_message', id);
      }
      let line = await track();
      let before = await line.evaluate((t) => t.read());
      const start = before;
      let kept = up > 0;
      const log = async () => (await line.evaluate((t) => t.log.map((l) => JSON.stringify(l)))).join('\n');
      /** The line is where it was, or as near as the range allows, and the chat doesn't follow. */
      const holds = async (when: string) => {
        const now = await line.evaluate((t) => t.read());
        const wanted = now.top + now.line - before.line;
        const details = async () => `${when}: ${show(before)} → ${show(now)}, wanted ${wanted}\n${await log()}`;
        const fits = wanted <= now.range + 1;
        if (fits ? Math.abs(now.line - before.line) > 1 : now.range - now.top >= 1) assert.fail(await details());
        assert(!now.follow, await details());
        return { now, fits };
      };
      for (const [i, size] of sizes.entries()) {
        if (i) await resize(size);
        if (!kept) await latestShown(`at ${size.join('×')}`);
        else await holds(`at ${size.join('×')}`);
        if (during?.after !== i) continue;
        if (during.act === 'up') {
          await wheel(-200);
          await line.evaluate((t) => t.stop());
          line = await track();
          before = await line.evaluate((t) => t.read());
        } else {
          kept = false;
          if (during.act === 'bottom') await wheel(5000);
          else {
            await reply('Output during the drag.');
            await pill.click();
          }
          await following('the reader’s return');
        }
      }
      if (kept) {
        const { now, fits } = await holds('after the resize');
        console.log(`  ${show(start)}\n  ${show(now)}`);
        if (trial.fits !== undefined) assert.equal(fits, trial.fits, `${show(before)} → ${show(now)}\n${await log()}`);
        for (const later of ['next', 'one after']) {
          await reply(`Later output, the ${later}.`);
          const place = await line.evaluate((t) => t.read());
          assert(
            place.top === now.top && place.line === now.line && !place.follow,
            `${later}: ${show(now)} → ${show(place)}\n${await log()}`,
          );
          assert(place.range > now.range);
          await pill.waitFor();
        }
        if (back === 'pill') await pill.click();
        else await wheel(5000);
      }
      if (kept) await following('the return');
      for (const later of ['next', 'one after']) {
        await reply(`Following output, the ${later}.`);
        await following(`the ${later} reply`);
      }
      await line.evaluate((t) => t.stop());
    });
  }
  const motion = reduced ? ', reduced motion' : '';
  await step(`${engine}: visible planner leaves a reader at the bottom away${motion}`, async () => {
    await resize([1400, 640]);
    await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await following('before scrolling up', 1);
    await wheel(-100);
    await resize([1400, 900]);
    const gap = () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    assert((await gap()) < 1 && !(await follows()));
    // Ends within the 10px that otherwise follow again.
    await wheel(-5);
    assert(!(await follows()) && (await gap()) >= 1);
    // No new message, so no pill, but a way back.
    const id = await reply('Growing.', 'assistant_delta');
    await pill.click();
    await following('New messages');
    await resize([1400, 640]);
    // More output closes the gap that a shorter window leaves.
    await reply('In a shorter window.');
    await following('a shorter window', 1);
    await wheel(-100);
    await resize([1400, 900]);
    assert((await gap()) < 1 && !(await follows()));
    const { scrollTop } = await scroller.evaluate(({ scrollTop }) => ({ scrollTop }));
    await reply(
      lines(20, (i) => `More of the same message ${i}.`),
      'assistant_delta',
      id,
    );
    assert.equal(await scroller.evaluate((el) => el.scrollTop), scrollTop);
    await chat.getByRole('button', { name: 'Scroll to bottom', exact: true }).click();
    await following('the button', 1);
  });
  /** Keeps the browser's own events from the chat, not those it sends itself. */
  const hold = (...types: string[]) =>
    scroller.evaluateHandle((el, types) => {
      const stop = (event: Event) => event.target === el && event.isTrusted && event.stopImmediatePropagation();
      for (const type of types) el.addEventListener(type, stop, true);
      return () => types.forEach((type) => el.removeEventListener(type, stop, true));
    }, types);
  const at = () =>
    scroller.evaluate((el) => ({
      top: el.scrollTop,
      gap: el.scrollHeight - el.clientHeight - el.scrollTop,
      follow: el.hasAttribute('data-chat-following'),
    }));
  /** Later output leaves the reader where they are, until New messages. */
  const staysAway = async (top: number) => {
    await reply('Output while away.');
    const now = await at();
    assert(!now.follow && now.top === top, JSON.stringify({ top, now }));
    await pill.click();
    await following('New messages');
  };
  await step(`${engine}: visible planner resized before a return’s scrollend${motion}`, async () => {
    await resize(wide);
    await wheel(-400);
    assert(!(await follows()));
    const release = await hold('scrollend');
    await wheel(5000);
    // The chat still waits for it.
    assert(!(await follows()));
    // Shorter, so the bottom moves away from the reader.
    await resize(short);
    await release.evaluate((stop) => stop());
    await reply('After the return.');
    await following('the return');
  });
  await step(`${engine}: visible planner resized as a reader leaves a return${motion}`, async () => {
    await resize(wide);
    await reply('At the bottom.');
    await following('before the return', 1);
    await wheel(-400);
    const scrollend = await hold('scrollend');
    await wheel(5000);
    assert(!(await follows()));
    const scroll = await hold('scroll');
    const top = await scroller.evaluate((el) => (el.scrollTop -= 100));
    await resize(short);
    const now = await at();
    for (const release of [scroll, scrollend]) await release.evaluate((stop) => stop());
    assert(now.top === top && !now.follow, JSON.stringify({ top, now }));
    // The held one.
    await scroller.evaluate((el) => el.dispatchEvent(new Event('scroll')));
    await staysAway(top);
  });
  await step(`${engine}: visible planner reply that ends shorter leaves a reader away${motion}`, async () => {
    await resize(wide);
    const id = await reply(
      lines(60, (i) => `Draft ${i}.`),
      'assistant_delta',
    );
    await following('the draft', 1);
    await wheel(-60);
    const before = await at();
    assert(!before.follow);
    await reply('```\nFinal.\n```', 'assistant_message', id);
    const now = await at();
    // WebKit can move the reader before the shorter text is in, a little above the bottom.
    assert(now.top < before.top && now.gap < before.gap && !now.follow, JSON.stringify({ before, now }));
    await staysAway(now.top);
  });
  await step(`${engine}: visible planner in a taller pane${motion}`, async () => {
    await resize(wide);
    /** Only the chat's height changes, and its header and dock with it. */
    const pane = async (height: number) => {
      await chat.evaluate(
        (el, height) => Object.assign((el as HTMLElement).style, { flex: 'none', height }),
        `${height}px`,
      );
      await settled(page);
    };
    const style = await chat.getAttribute('style');
    for (const height of [480, 600]) {
      await pane(400);
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await following('a short pane', 1);
      await wheel(-60);
      const line = await track();
      const before = await line.evaluate((t) => t.read());
      await pane(height);
      const now = await line.evaluate((t) => t.read());
      await line.evaluate((t) => t.stop());
      const fits = now.top + now.line - before.line <= now.range + 1;
      assert(
        !now.follow && (fits ? Math.abs(now.line - before.line) <= 1 : now.range - now.top < 1),
        `${height}px: ${show(before)} → ${show(now)}`,
      );
    }
    await chat.evaluate(
      (el, style) => (style === null ? el.removeAttribute('style') : el.setAttribute('style', style)),
      style,
    );
    await settled(page);
    await staysAway((await at()).top);
  });
  await step(`${engine}: visible planner leaves a reader away as earlier text grows${motion}`, async () => {
    await resize(short);
    const id = await reply('Earlier.', 'assistant_delta');
    await reply(SHORT);
    await following('before scrolling up', 1);
    await wheel(-100);
    await resize(wide);
    const before = await at();
    assert(before.gap < 1 && !before.follow, JSON.stringify(before));
    await reply(
      lines(6, (i) => `Earlier line ${i}.`),
      'assistant_delta',
      id,
    );
    // Chromium moves the reader along with their text.
    const now = await at();
    assert(!now.follow, JSON.stringify({ before, now }));
    await staysAway(now.top);
  });
  await step(`${engine}: visible planner follows after output before a return’s scrollend${motion}`, async () => {
    await resize(wide);
    await wheel(-400);
    const release = await hold('scrollend');
    await wheel(5000);
    assert(!(await follows()));
    await reply(lines(3, (i) => `As the reader returns ${i}.`));
    await release.evaluate((stop) => stop());
    // The held one.
    await scroller.evaluate((el) => el.dispatchEvent(new Event('scrollend')));
    await following('the return', 1);
  });
  /** Runs with only the chat's height set, and its header and dock with it. */
  const inPane = async (height: number, run: (set: (height: number) => Promise<void>) => Promise<void>) => {
    const style = await chat.getAttribute('style');
    const set = async (height: number) => {
      await chat.evaluate(
        (el, height) => Object.assign((el as HTMLElement).style, { flex: 'none', height }),
        `${height}px`,
      );
      await settled(page);
    };
    await set(height);
    try {
      await run(set);
    } finally {
      await chat.evaluate(
        (el, style) => (style === null ? el.removeAttribute('style') : el.setAttribute('style', style)),
        style,
      );
    }
    await settled(page);
  };
  await step(`${engine}: visible planner follows in a shorter pane${motion}`, async () => {
    await resize(wide);
    await reply(SHORT);
    await following('the reply', 1);
    await inPane(700, async (set) => {
      await latestShown('in the pane');
      for (const height of [560, 480, 400, 330, 600, 420]) {
        const focused = await page.evaluateHandle(() => document.activeElement);
        // Measure after the app's observer on each layout. A timer can catch the
        // plan expanding after paint, before the next layout's observers run.
        const gaps = await chat.evaluateHandle((root, height) => {
          const el = root.querySelector('[data-chat-scroller]')!;
          const samples: number[] = [];
          const observer = new ResizeObserver(() => {
            samples.push(el.scrollHeight - el.clientHeight - el.scrollTop);
          });
          observer.observe(el);
          root.style.height = `${height}px`;
          return () => {
            observer.disconnect();
            return samples;
          };
        }, height);
        await settled(page);
        await latestShown(`at ${height}px`);
        const painted = await gaps.evaluate((read) => read());
        assert(painted.length > 0, `no layout at ${height}px`);
        for (const gap of painted) assert(gap < 1, `${gap}px left at ${height}px`);
        assert(await focused.evaluate((el) => el === document.activeElement), 'the focus stays');
      }
      await reply('Output in the shorter pane.');
      await latestShown('after more output');
      // Following, a scroll up still stops it.
      await wheel(-60);
      const { top } = await at();
      await set(360);
      await staysAway(top);
      await latestShown('after New messages');
      await wheel(-200);
      await set(330);
      assert(!(await follows()));
      await wheel(5000);
      await set(300);
      await latestShown('after a wheel back');
    });
  });
  await step(`${engine}: visible planner leaves a held reader away in a shorter pane${motion}`, async () => {
    await resize(wide);
    await inPane(500, async (set) => {
      await following('in the pane', 1);
      await wheel(-60);
      const line = await track();
      const before = await line.evaluate((t) => t.read());
      await set(700);
      const held = await line.evaluate((t) => t.read());
      assert(held.range - held.top < 1 && !held.follow, `${show(before)} → ${show(held)}`);
      // Their line fits again.
      await set(500);
      const now = await line.evaluate((t) => t.read());
      assert(!now.follow && Math.abs(now.line - before.line) <= 1, `${show(before)} → ${show(now)}`);
      await set(700);
      const { top } = await at();
      await reply('Output while held.');
      await set(560);
      await line.evaluate((t) => t.stop());
      const later = await at();
      assert(!later.follow && later.gap > 50 && later.top <= top, JSON.stringify({ top, later }));
      await staysAway(later.top);
    });
  });
  await step(`${engine}: visible planner scrolled up as its pane gets shorter${motion}`, async () => {
    await resize(wide);
    await inPane(800, async (set) => {
      await following('in the pane', 1);
      const scroll = await hold('scroll');
      const top = await chat.evaluate((root) => {
        const el = root.querySelector('[data-chat-scroller]')!;
        const top = (el.scrollTop -= 3);
        root.style.height = '700px';
        return top;
      });
      await settled(page);
      assert.equal((await at()).top, top);
      await scroll.evaluate((stop) => stop());
      // The held one.
      await scroller.evaluate((el) => el.dispatchEvent(new Event('scroll')));
      await set(600);
      assert(!(await follows()));
      await staysAway(top);
    });
  });
  await step(`${engine}: visible planner in a pane that gets shorter amid a reply${motion}`, async () => {
    await resize(wide);
    await inPane(800, async () => {
      await following('in the pane', 1);
      const tops = await chat.evaluate(
        async (root, { pane, text }) => {
          const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
          const connection = chatConnection(pane);
          const el = root.querySelector('[data-chat-scroller]')!;
          const seq = connection.state.view.lastSeq + 1;
          const event = { seq, at: Date.now(), type: 'assistant_message', id: `resize-${seq}`, text };
          connection.receive({ type: 'events', events: [event] });
          const tops: number[] = [];
          for (let frame = 0; frame < 40; frame++) {
            if (frame === 5 || frame === 6 || frame === 20) root.style.height = `${root.offsetHeight - 50}px`;
            await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
            tops.push(el.scrollTop);
          }
          return tops;
        },
        { pane, text: SHORT },
      );
      // The spring goes on from where it was.
      assert(
        tops.every((top, i) => !i || top >= tops[i - 1]),
        tops.join(', '),
      );
      await latestShown('after the reply');
      await wheel(-35);
      const { top, follow } = await at();
      assert(!follow);
      await staysAway(top);
    });
  });
  /**
   * Positions and gaps after each paint. `text` arrives first, `shrink` follows once `within` px are left, and
   * `then` right after it. Sizes in px.
   */
  const frames = (options: { text?: string; within?: number; shrink: number; narrow?: number; then?: string }) =>
    chat.evaluate(
      async (root, { pane, text, within = Infinity, shrink, narrow = 0, then }) => {
        const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
        const connection = chatConnection(pane);
        const el = root.querySelector('[data-chat-scroller]')!;
        const say = (text: string) => {
          const seq = connection.state.view.lastSeq + 1;
          const event = { seq, at: Date.now(), type: 'assistant_message', id: `resize-${seq}`, text };
          connection.receive({ type: 'events', events: [event] });
        };
        const paint = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
        const read = () => ({ top: el.scrollTop, gap: el.scrollHeight - el.clientHeight - el.scrollTop });
        if (text) say(text);
        if (within < Infinity) {
          await paint();
          for (let i = 0; i < 300 && read().gap > within; i++) await paint();
        }
        const before = read();
        root.style.height = `${root.offsetHeight - shrink}px`;
        if (narrow) root.style.width = `${root.offsetWidth - narrow}px`;
        let previous: Element | null = null;
        if (then) {
          // Pinned, but before the next frame.
          await paint();
          previous = el.querySelector('[data-chat-row]:last-child');
          say(then);
        }
        let firstReplyFrame = -1;
        const after: { top: number; gap: number }[] = [];
        for (let i = 0; i < 30; i++) {
          await paint();
          // React may commit the new row after the first paint.
          if (firstReplyFrame < 0 && previous?.nextElementSibling) firstReplyFrame = i;
          after.push(read());
        }
        return { before, after, firstReplyFrame };
      },
      { pane, ...options },
    );
  type Frames = Awaited<ReturnType<typeof frames>>;
  /** The spring took the chat to the bottom without a step back. */
  const smooth = async ({ before, after }: Frames, when: string) => {
    const tops = [before, ...after].map(({ top }) => top);
    assert(
      tops.every((top, i) => !i || top >= tops[i - 1]),
      `${when}: ${tops.join(', ')}`,
    );
    await latestShown(when);
  };
  const width = await chat.evaluate((el) => el.style.width);
  await step(`${engine}: visible planner shrinks as the spring ends${motion}`, async () => {
    await resize(wide);
    await reply(SHORT);
    await inPane(800, async (set) => {
      const few = lines(4, (i) => `Tail ${i}.`);
      // It jumps with reduced motion.
      for (const within of reduced ? [0.5] : [12, 5, 3, 1.5, 0.5]) {
        await set(800);
        await following(`before ${within}px`, 1);
        await smooth(await frames({ text: few, within, shrink: 4 }), `${within}px before the end`);
      }
      for (const shrink of [4, 8, 12, 22]) {
        await set(800);
        await following(`before ${shrink}px`, 1);
        await smooth(await frames({ text: 'One line.', shrink }), `a line and ${shrink}px`);
        await set(800);
        await following(`before ${shrink}px and narrower`, 1);
        await smooth(await frames({ shrink, narrow: 1 }), `${shrink}px and narrower`);
        await chat.evaluate((el, width) => (el.style.width = width), width);
      }
    });
  });
  await step(`${engine}: visible planner leaves a reply after a resize to the spring${motion}`, async () => {
    await resize(wide);
    await inPane(800, async () => {
      await following('in the pane', 1);
      const result = await frames({ shrink: 60, then: SHORT });
      const first = result.firstReplyFrame;
      assert(first >= 0, 'the reply appeared within 30 frames');
      const { gap } = result.after[first];
      console.log(`  first reply frame ${first}, gap ${gap}px`);
      if (!reduced) assert(gap > 1000, `${gap}px left at the first reply frame (${first})`);
      await smooth(result, 'the reply');
    });
  });
  await step(`${engine}: visible planner shows the last line without a spring${motion}`, async () => {
    await resize(wide);
    await inPane(800, async (set) => {
      await following('in the pane', 1);
      // Within the 10px that follow again, where it stays.
      await wheel(-5);
      await poll(follows, { message: 'follows again' });
      assert((await at()).gap >= 1);
      const nudged = await frames({ shrink: 60 });
      assert(nudged.after[0].gap < 1, `${nudged.after[0].gap}px left after a nudge`);
      // Most of these wrap no line, so nothing scrolls and no event tells.
      for (let i = 0; i < 4; i++) {
        await chat.evaluate((el) => (el.style.width = `${el.offsetWidth - 1}px`));
        await latestShown('once narrower');
        const narrowed = await frames({ shrink: 20 });
        assert(narrowed.after[0].gap < 1, `${narrowed.after[0].gap}px left once narrower`);
      }
      await chat.evaluate((el, width) => (el.style.width = width), width);
      // Less than a pixel more text can round the list's height up, and nothing scrolls either.
      const list = chat.getByRole('log');
      for (const more of [0.2, 0.4, 0.6, 0.8, 1]) {
        await list.evaluate((el, more) => (el.style.paddingBottom = `${more}px`), more);
        await settled(page);
        const grown = await frames({ shrink: 20 });
        assert(grown.after[0].gap <= 1, `${grown.after[0].gap}px left after ${more}px more`);
      }
      await list.evaluate((el) => (el.style.paddingBottom = ''));
      // From a pane that shows everything.
      await set(await scroller.evaluate((el) => el.scrollHeight + 1000));
      assert.equal((await at()).top, 0);
      await set(600);
      await latestShown('once it scrolls');
    });
  });
  // WebKit has no box for most of a run of collapsed spaces.
  await step(`${engine}: visible planner keeps lines among runs of spaces${motion}`, async () => {
    await input.evaluate((el) => (el as HTMLElement).focus());
    await resize(stacked);
    await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await reply(
      Array.from({ length: 150 }, (_, i) => `Sentence ${i} ends here.   And it goes on for a bit.`).join(' '),
    );
    await following('the paragraph', 1);
    await wheel(-300);
    const moves: string[] = [];
    for (let i = 0; i < 10; i++) {
      await wheel(-110);
      const line = await track();
      const before = await line.evaluate((t) => t.read());
      await resize(wide);
      const now = await line.evaluate((t) => t.read());
      if (Math.abs(now.line - before.line) > 1) moves.push(`${show(before)} → ${show(now)}`);
      await line.evaluate((t) => t.stop());
      await resize(stacked);
    }
    assert.deepEqual(moves, []);
  });
  // The same scroller throughout.
  assert(await scroller.evaluate((el, original) => el === original, original));
  await page.close();
}

const planner = await startPlanner(url, token);
for (const type of engines) {
  const browser = await launchBrowser(type);
  try {
    // Two pages of the same chat, whose synthetic text stays in each.
    await Promise.all(
      [false, true].map((reduced) => checkVisibleResize(browser, type.name(), url, token, planner, reduced)),
    );
  } finally {
    await browser.close();
  }
}
