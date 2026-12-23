/**
 * Find in a text large enough to be searched in a worker, whose replies the
 * test holds. Run with `just test-browser-files native-find-browser-test.ts`.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { launchBrowser, poll, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const api = async (path: string, body: unknown) => {
  const response = await fetch(`${url}${path}`, { headers, method: 'POST', body: JSON.stringify(body) });
  assert(response.ok, `${path}: ${response.status}`);
  return response.json();
};

const LINES = 4000;
const line = (n: number) => `line ${String(n).padStart(4, '0')} has a needle in it`;
/** Where `needle` is in a line. */
const NEEDLE = line(1).indexOf('needle');
const text = Array.from({ length: LINES }, (_, i) => line(i + 1)).join('\n');
assert(text.length > 64 * 1024);

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oodi-find-')));
const large = join(dir, 'large.txt');
const small = join(dir, 'small.txt');
writeFileSync(large, text);
writeFileSync(small, 'a needle\n');

const session: { id: string; name: string } = await api('/api/sessions', { name: `find-${Date.now()}`, cwd: dir });
const browser = await launchBrowser();
const errors: string[] = [];

/** Holds the search workers' replies: all, or all but the first match's. */
type Hold = 'all' | 'totals' | null;

function holdReplies() {
  const RealWorker = window.Worker;
  const passed = new WeakSet<Event>();
  const held: { worker: Worker; data: any }[] = [];
  const replies = {
    hold: null as Hold,
    held,
    /** Delivers what was held, even from workers ended since. */
    release() {
      replies.hold = null;
      for (const { worker, data } of held.splice(0)) {
        const event = new MessageEvent('message', { data });
        passed.add(event);
        worker.dispatchEvent(event);
      }
    },
  };
  Object.assign(window, { findReplies: replies });
  window.Worker = class extends RealWorker {
    constructor(script: string | URL, options?: WorkerOptions) {
      super(script, options);
      if (!String(script).includes('searchWorker')) return;
      this.addEventListener('message', (event) => {
        if (passed.has(event) || !replies.hold || (replies.hold === 'totals' && !('total' in event.data))) return;
        event.stopImmediatePropagation();
        held.push({ worker: this, data: event.data });
      });
    }
  };
}

async function openPage(setup?: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(holdReplies);
  await setup?.(page);
  await page.goto(url);
  await page.getByLabel('Access token').fill(token!);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#access-token'));
  await page.goto(`${url}/s/${encodeURIComponent(session.name)}`);
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().controlConnectionState === 'connected';
  });
  return page;
}

function editorOf(page: Page, paneId: string) {
  const pane = page.locator(`[data-editor-pane="${paneId}"]`);
  const input = page.locator(`[data-native-editor][data-pane-id="${paneId}"]`);
  const find = pane.getByRole('textbox', { name: 'Find', exact: true });
  const replace = pane.getByRole('textbox', { name: 'Replace', exact: true });
  const status = pane.getByRole('status', { name: 'Search results' });
  const regex = pane.getByRole('button', { name: 'Use regular expression' });
  /** The main selection, with `line` from 1. */
  const selection = () =>
    input.evaluate((content) => {
      const { state } = (content as any).cmTile.root.view;
      const { from, to } = state.selection.main;
      const at = state.doc.lineAt(from);
      return { line: at.number as number, ch: (from - at.from) as number, text: state.sliceDoc(from, to) as string };
    });
  const select = (lineNumber: number, ch: number) =>
    input.evaluate(
      (content, { lineNumber, ch }) => {
        const { view } = (content as any).cmTile.root;
        view.dispatch({ selection: { anchor: view.state.doc.line(lineNumber).from + ch } });
      },
      { lineNumber, ch },
    );
  const count = async (value: string) => {
    await poll(async () => (await status.textContent()) === value).catch(() => {});
    assert.equal(await status.textContent(), value);
  };
  const focused = (locator: typeof find) => locator.evaluate((el) => el === document.activeElement);
  const hold = (value: Exclude<Hold, null>) =>
    page.evaluate((value) => void ((window as any).findReplies.hold = value), value);
  /** Waits for the held total of the scan under way. The status stays blank. */
  const pending = async () => {
    await page.waitForFunction(() => (window as any).findReplies.held.some((reply: any) => 'total' in reply.data));
    assert.equal(await status.textContent(), '');
  };
  const release = () => page.evaluate(() => (window as any).findReplies.release());
  return { input, find, replace, status, regex, selection, select, count, focused, hold, pending, release };
}

const match = (lineNumber: number) => ({ line: lineNumber, ch: NEEDLE, text: 'needle' });

try {
  const page = await openPage();
  const paneId: string = await page.evaluate(async (id) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().getActivePaneId(id);
  }, session.id);
  const open = (path: string) => api(`/api/panes/${paneId}/open-editor`, { path, line: 1, editor: null });
  const length = () =>
    page.evaluate(
      (id) =>
        (document.querySelector(`[data-native-editor][data-pane-id="${id}"]`) as any)?.cmTile.root.view.state.doc
          .length ?? 0,
      paneId,
    );
  const lineText = (n: number) =>
    page.evaluate(
      ({ id, n }) =>
        (document.querySelector(`[data-native-editor][data-pane-id="${id}"]`) as any).cmTile.root.view.state.doc.line(n)
          .text as string,
      { id: paneId, n },
    );
  await open(large);
  const editor = editorOf(page, paneId);
  const { input, find, replace, status, regex, selection, select, count, focused, hold, pending, release } = editor;
  await input.waitFor();
  await poll(async () => (await length()) === text.length);
  await input.focus();
  await page.keyboard.press('ControlOrMeta+f');
  await find.waitFor();

  await find.fill('needle');
  await count(`1 of ${LINES}`);
  assert.deepEqual(await selection(), match(1));
  await page.keyboard.press('Shift+F3');
  await count(`${LINES} of ${LINES}`);
  assert.deepEqual(await selection(), match(LINES));
  console.log('PASS a large text gets its first match, count and steps');

  // Nothing moves before the scan answers. Then each press counts once.
  await select(100, 0);
  await count(`${LINES} matches`);
  await hold('all');
  await find.fill('needl');
  await pending();
  for (const key of ['F3', 'Enter', 'Shift+F3', 'F3', 'Shift+Enter', 'F3', 'Enter']) await page.keyboard.press(key);
  assert.deepEqual(await selection(), { line: 100, ch: 0, text: '' });
  assert.equal(await status.textContent(), '');
  await release();
  await count(`4 of ${LINES}`);
  assert.deepEqual(await selection(), { ...match(4), text: 'needl' });
  assert(await focused(find));
  console.log('PASS keys during a scan step once each');

  // The first match shows while the total is pending. Backward wraps.
  await hold('totals');
  await find.fill('needle');
  await poll(async () => (await selection()).text === 'needle');
  assert.deepEqual(await selection(), match(1));
  await pending();
  for (const key of ['Shift+F3', 'Shift+Enter', 'F3', 'Enter', 'F3']) await page.keyboard.press(key);
  assert.deepEqual(await selection(), match(1));
  await release();
  await count(`2 of ${LINES}`);
  assert.deepEqual(await selection(), match(2));
  await hold('totals');
  await find.fill('needl');
  await pending();
  await page.keyboard.press('Shift+F3');
  await release();
  await count(`${LINES} of ${LINES}`);
  assert(await focused(find));
  console.log('PASS the first match comes before the total, and stepping back wraps');

  // Between matches, next then previous differs from previous then next.
  await find.fill('needle');
  await count(`1 of ${LINES}`);
  for (const [keys, expected] of [
    [['F3', 'Shift+Enter'], 9],
    [['Shift+F3', 'Enter'], 10],
  ] as const) {
    await input.focus();
    await select(10, 0);
    await hold('all');
    await page.keyboard.type('x');
    await pending();
    await find.focus();
    for (const key of keys) await page.keyboard.press(key);
    assert.deepEqual(await selection(), { line: 10, ch: 1, text: '' });
    await release();
    await count(`${expected} of ${LINES}`);
    assert.equal((await selection()).line, expected);
    await input.focus();
    await page.keyboard.press('ControlOrMeta+z');
    await poll(async () => (await length()) === text.length);
  }
  console.log('PASS keys during a scan after an edit keep their order');

  // Replacing by hand from the text: what's typed after F3 goes to the match.
  await input.focus();
  await select(10, 0);
  await hold('all');
  await page.keyboard.type('x');
  await pending();
  await page.keyboard.press('F3');
  await page.keyboard.type('y');
  assert.deepEqual(await selection(), { line: 10, ch: NEEDLE + 2, text: '' });
  assert.equal(await lineText(10), `x${line(10).replace('needle', 'y')}`);
  await page.keyboard.press('Shift+F3');
  await page.keyboard.press('F3');
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await selection(), { ...match(11), text: '' });
  await release();
  await count(`${LINES - 1} matches`);
  for (let i = 0; i < 4 && (await length()) !== text.length; i++) await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await length(), text.length);
  console.log('PASS typing after a step in the text goes to its match');

  // A selection made meanwhile stays, with focus.
  await hold('all');
  await find.fill('needl');
  await pending();
  await page.keyboard.press('Enter');
  await input.focus();
  await select(200, 3);
  await page.keyboard.press('Shift+ArrowRight');
  const mine = { line: 200, ch: 3, text: 'e' };
  await release();
  await count(`${LINES} matches`);
  assert.deepEqual(await selection(), mine);
  assert(await focused(input));
  console.log('PASS a newer selection wins over a pending match');

  // An edit drops the count under way, even if its reply still comes.
  await find.fill('needle');
  await count(`1 of ${LINES}`);
  await hold('all');
  await find.fill('needl');
  await pending();
  await input.focus();
  await select(1, 0);
  await page.keyboard.type('needle ');
  assert.equal(await status.textContent(), '');
  // The edit's own scan comes after the one it replaced.
  await page.waitForFunction(
    (total) => (window as any).findReplies.held.some((reply: any) => reply.data.total === total),
    LINES + 1,
  );
  await page.evaluate(() => {
    const replies = (window as any).findReplies;
    const statusText = () => document.querySelector('[role=status][aria-label="Search results"]')!.textContent;
    const seen: (string | null)[] = [];
    new MutationObserver(() => seen.push(statusText())).observe(
      document.querySelector('[role=status][aria-label="Search results"]')!,
      { childList: true, characterData: true, subtree: true },
    );
    Object.assign(window, { seenCounts: seen });
    replies.release();
  });
  await count(`${LINES + 1} matches`);
  assert.deepEqual(await page.evaluate(() => (window as any).seenCounts), [`${LINES + 1} matches`]);
  assert.deepEqual(await selection(), { line: 1, ch: 7, text: '' });
  await page.keyboard.press('ControlOrMeta+z');
  await poll(async () => (await length()) === text.length);
  await count(`${LINES} matches`);
  console.log('PASS an edit never shows the count it replaced');

  // Zero-width matches, then an invalid pattern while they are pending.
  await regex.click();
  await hold('all');
  await find.fill('^');
  await pending();
  for (const key of ['F3', 'Shift+Enter', 'Shift+F3', 'Shift+Enter']) await page.keyboard.press(key);
  await release();
  await count(`${LINES - 1} of ${LINES}`);
  assert.deepEqual(await selection(), { line: LINES - 1, ch: 0, text: '' });
  for (const key of ['F3', 'Enter', 'F3']) await page.keyboard.press(key);
  await count(`2 of ${LINES}`);
  await hold('all');
  await find.fill('^l');
  await pending();
  await page.keyboard.press('F3');
  await page.keyboard.press('Enter');
  await find.fill('[');
  await release();
  assert.equal(await status.textContent(), '');
  assert.deepEqual(await selection(), { line: 2, ch: 0, text: '' });
  await page.keyboard.press('F3');
  assert.equal(await find.inputValue(), '[');
  assert.deepEqual(await selection(), { line: 2, ch: 0, text: '' });
  assert.equal(await status.textContent(), '');
  await find.fill('^');
  await count(`1 of ${LINES}`);
  await hold('all');
  await find.fill('^l');
  await pending();
  await page.keyboard.press('F3');
  await find.fill('');
  await release();
  assert.equal(await status.textContent(), '');
  assert.deepEqual(await selection(), { line: 1, ch: 0, text: '' });
  await regex.click();
  console.log('PASS empty matches step and wrap, and an invalid or empty query drops the scan');

  // Replace acts on the first match even if the scan hasn't found it yet.
  await select(50, 0);
  await hold('all');
  await find.fill('needle');
  await replace.fill('thread');
  await pending();
  await replace.press('Enter');
  assert.deepEqual(await selection(), match(2));
  assert(await focused(replace));
  await release();
  await count(`1 of ${LINES - 1}`);
  await input.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await count(`1 of ${LINES}`);
  assert.equal(await length(), text.length);
  // The replacement text leaves the matches and a pending scan alone.
  await hold('totals');
  await find.fill('needl');
  await pending();
  await page.keyboard.press('Enter');
  await replace.fill('');
  await release();
  await count(`2 of ${LINES}`);
  console.log('PASS replacing waits for the first match, and its text for nothing');

  // Closing ends the scan. Reopening counts again.
  await find.fill('needle');
  await count(`1 of ${LINES}`);
  await hold('all');
  await find.fill('needl');
  await pending();
  await page.keyboard.press('F3');
  await page.keyboard.press('Escape');
  await find.waitFor({ state: 'detached' });
  await poll(() => page.workers().length === 0);
  await release();
  assert.deepEqual(await selection(), match(1));
  assert(await focused(input));
  await page.keyboard.press('ControlOrMeta+f');
  await count(`1 of ${LINES}`);

  // So does another file, whose own panel is unaffected.
  await hold('all');
  await find.fill('needl');
  await pending();
  await open(small);
  await poll(async () => (await length()) === 9);
  await poll(() => page.workers().length === 0);
  await input.focus();
  await page.keyboard.press('ControlOrMeta+f');
  await find.fill('needle');
  await count('1 of 1');
  await release();
  await count('1 of 1');
  assert.deepEqual(await selection(), { line: 1, ch: 2, text: 'needle' });
  assert(await focused(find));
  console.log('PASS closing Find or changing files ends the scan');
  await page.context().close();

  // Without its script, such as after an upgrade, the search still runs.
  const blocked = await openPage((page) => page.route('**/searchWorker*', (route) => route.abort()));
  await open(large);
  const other = editorOf(blocked, paneId);
  await other.input.waitFor();
  await blocked.waitForFunction(
    ({ id, length }) =>
      (document.querySelector(`[data-native-editor][data-pane-id="${id}"]`) as any)?.cmTile.root.view.state.doc
        .length === length,
    { id: paneId, length: text.length },
  );
  await other.input.focus();
  await blocked.keyboard.press('ControlOrMeta+f');
  await other.find.fill('needle');
  await other.count(`1 of ${LINES}`);
  await blocked.keyboard.press('F3');
  await other.count(`2 of ${LINES}`);
  console.log('PASS Find works without its worker');

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
