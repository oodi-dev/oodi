/** Run with `just test-browser-files resources-browser-test.ts`. */
import assert from 'node:assert/strict';
import type { Page, WebSocketRoute } from 'playwright';
import {
  checkContrast,
  expectActionKeys,
  expectPageHints,
  hasFocus,
  launchBrowser,
  poll,
  pressKey,
  setColorScheme,
  settled,
  signIn,
  step,
  waitForAsync,
} from './browser-test-utils';
import type { SessionSnapshot } from './src/generated/protocol';
import type { PortInfo, ProcessSample } from './src/protocol/process-messages';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const api = async (method: string, path: string, data?: unknown) => {
  const response = await fetch(`${url}/api${path}`, { method, headers, body: data && JSON.stringify(data) });
  const text = await response.text();
  assert(response.ok, `${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const create = async (name: string) => (await api('POST', '/sessions', { name })).pane_id as string;

const IDLE = Array.from({ length: 24 }, (_, i) => `idle-${String(i + 1).padStart(2, '0')}`);
const lone = await create('lone');
const build = await create('build');
const agent = (await api('POST', `/panes/${build}/split`, { direction: 'right' })).pane_id as string;
const idle = await Promise.all(IDLE.map(create));
await api('POST', `/panes/${agent}/agent-status`, { state: 'working', agent: 'claude' });
const listed = (await api('GET', '/sessions')) as { id: string; name: string }[];
const buildId = listed.find((s) => s.name === 'build')!.id;
await api('POST', `/sessions/${buildId}/windows`, { name: 'logs' });
const built = (await api('GET', `/sessions/${buildId}`)) as SessionSnapshot;
const [devWindow, logsWindow] = built.windows;
await api('POST', `/windows/${devWindow.id}/rename`, { name: 'dev' });
const logs = logsWindow.panes[0].id;

const MB = 2 ** 20;
const proc = (pid: number, parent: number, name: string, pane: string | null, over: Partial<ProcessSample> = {}) => ({
  pid,
  parent_pid: parent,
  name,
  command: `/usr/bin/${name} --watch`,
  binary: name,
  cpu: 0,
  memory: 8 * MB,
  virtual_memory: 64 * MB,
  status: 'Run',
  user: 'demo',
  start_time: 1_700_000_000 + pid,
  disk_read: 0,
  disk_write: 0,
  pane_id: pane,
  ...over,
});
const listen = (pid: number, local_port: number, local_address = '127.0.0.1'): PortInfo => ({
  pid,
  protocol: 'TCP',
  local_address,
  local_port,
  remote_address: null,
  state: 'LISTEN',
});
const base = () => ({
  processes: [
    proc(100, 1, 'fish', lone),
    proc(101, 100, 'vite', lone, { cpu: 12, memory: 300 * MB }),
    proc(102, 101, 'esbuild', lone, { cpu: 3, memory: 90 * MB }),
    proc(200, 1, 'fish', build),
    proc(201, 200, 'cargo', build, { cpu: 20, memory: 400 * MB, disk_write: 5 * MB }),
    ...[0, 1, 2, 3].map((i) =>
      proc(202 + i, 201, `rustc-${i}`, build, { cpu: 90 - 20 * i, memory: (600 - 100 * i) * MB, disk_read: MB }),
    ),
    proc(300, 1, 'fish', agent),
    proc(301, 300, 'claude', agent, { cpu: 8, memory: 350 * MB }),
    proc(400, 1, 'fish', logs),
    proc(401, 400, 'tail', logs, { cpu: 0.5 }),
    ...idle.map((pane, i) => proc(1000 + i, 1, 'fish', pane)),
    proc(900, 1, 'postgres', null, { cpu: 40, memory: 3000 * MB }),
    proc(901, 1, 'launchd', null, { cpu: 1, memory: 40 * MB }),
  ] as ProcessSample[],
  ports: [listen(101, 5174), listen(101, 5174, '::1'), listen(301, 8000), listen(900, 5432)] as PortInfo[] | null,
  ports_error: null as string | null,
  uncounted_panes: [] as string[],
});

/** A page whose readings the test sends. */
async function open(page: Page) {
  const server = {
    data: base(),
    open: 0,
    opened: 0,
    kills: [] as { type: string; pid: number; start_time: number; signal: string }[],
    socket: null as WebSocketRoute | null,
    held: false,
    at: 1_800_000_000,
    /** Sends a reading, `seconds` after the last. */
    send(seconds = 1) {
      this.at += seconds;
      this.socket?.send(
        JSON.stringify({
          type: 'snapshot',
          seq: 1,
          sampled_at: this.at,
          cpu_count: 8,
          mem_used: 8000 * MB,
          mem_total: 16_384 * MB,
          load_average: [1, 1, 1],
          ...this.data,
        }),
      );
    },
    set(pid: number, over: Partial<ProcessSample>) {
      this.data.processes = this.data.processes.map((p) => (p.pid === pid ? { ...p, ...over } : p));
    },
    drop(...pids: number[]) {
      this.data.processes = this.data.processes.filter((p) => !pids.includes(p.pid));
      this.data.ports = this.data.ports && this.data.ports.filter((port) => !pids.includes(port.pid!));
    },
  };
  await page.routeWebSocket(/\/ws\/processes$/, (socket) => {
    server.opened++;
    server.open++;
    server.socket = socket;
    socket.onMessage((message) => server.kills.push(JSON.parse(String(message))));
    socket.onClose(() => void server.open--);
    if (!server.held) server.send();
  });
  await signIn(page, `${url}/resources`);
  return server;
}

const tree = (page: Page) => page.getByRole('treegrid', { name: 'Resources by session' });
const details = (page: Page) => page.getByRole('group', { name: 'Details', exact: true });
const names = (page: Page) =>
  tree(page)
    .locator('tbody tr')
    .evaluateAll((rows) => rows.map((row) => row.querySelector('td div')!.children[1].textContent));
const selected = async (page: Page) =>
  tree(page)
    .locator('tr[aria-selected="true"]')
    .evaluate((row) => row.querySelector('td div')!.children[1].textContent);
const row = (page: Page, name: string) =>
  tree(page)
    .locator('tbody tr')
    .filter({ has: page.getByText(name, { exact: true }) });
/** Presses keys, then checks which row they selected. */
const keys = async (page: Page, pressed: string[], want: string) => {
  for (const key of pressed) await page.keyboard.press(key);
  await settled(page);
  assert.equal(await selected(page), want, pressed.join(' '));
};
const viewFocused = (page: Page) => page.evaluate(() => document.activeElement?.matches('[data-pages-view]'));

const shots = process.env.OODI_RESOURCES_SCREENSHOTS;
const capture = async (page: Page, name: string) => {
  await settled(page);
  if (shots) await page.screenshot({ path: `${shots}-${name}.png` });
};

const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const server = await open(page);

  await step('sessions, the busiest unfolded, with idle and outside rows last', async () => {
    await tree(page).waitFor();
    await settled(page);
    assert.deepEqual(await names(page), [
      'build',
      'dev',
      'pane 0',
      'Claude Code',
      'logs',
      'tail',
      'lone',
      // With the stack's own.
      '25 idle sessions',
      'Outside panes',
    ]);
    await capture(page, 'light');
    assert.equal(await selected(page), 'build');
    await page.getByText('27 sessions · 29 panes · 37 processes · 2 ports').waitFor();
    await checkContrast(page.locator('#page-resources'), 'light');
    await setColorScheme(page, 'dark');
    await capture(page, 'dark');
    await checkContrast(page.locator('#page-resources'), 'dark');
    await setColorScheme(page, 'light');
  });

  await step('the bars split what is in use by the selected row, other panes and the rest', async () => {
    const cpu = page.getByRole('region', { name: 'CPU', exact: true });
    const memory = page.getByRole('region', { name: 'Memory', exact: true });
    assert.deepEqual(await cpu.getByRole('listitem').allTextContents(), ['build2.7', 'Other panes0.1', 'Outside panes0.4']);
    assert.match(await cpu.innerText(), /^CPU\s+3\.2\s+of 8 cores/);
    assert.match(await memory.innerText(), /of 16\.0G/);
    const parts = () =>
      cpu
        .locator('[data-plot] [data-group]')
        .evaluateAll((paths) =>
          paths.map((path) => [path.getAttribute('data-group'), Math.round((path as SVGPathElement).getBBox().width)]),
        );
    const before = await parts();
    assert.deepEqual(before.map(([kind]) => kind), ['selected', 'other', 'outside', 'free']);
    await keys(page, ['G'], 'Outside panes');
    assert.deepEqual(await cpu.getByRole('listitem').allTextContents(), ['Panes2.8', 'Outside panes0.4']);
    await keys(page, ['g'], 'build');
    // Still: no animation runs by itself, and the same reading changes nothing.
    server.send();
    await settled(page);
    assert.deepEqual(await parts(), before);
    assert.equal(await page.evaluate(() => document.getAnimations().filter((a) => a.effect?.getTiming().iterations === Infinity).length), 0);
  });

  await step('keys move, fold and unfold', async () => {
    assert(await viewFocused(page));
    await keys(page, ['j'], 'dev');
    await keys(page, ['ArrowDown'], 'pane 0');
    await keys(page, ['l'], 'pane 0');
    assert((await names(page)).includes('cargo'));
    // Unfolded, it goes in.
    await keys(page, ['ArrowRight'], 'cargo');
    await keys(page, ['Space', 'j'], 'rustc-0');
    // A leaf goes to its parent, and then folds it.
    await keys(page, ['h'], 'cargo');
    await keys(page, ['ArrowLeft'], 'cargo');
    assert(!(await names(page)).includes('rustc-0'));
    await keys(page, ['k', 'k', 'k'], 'build');
    await keys(page, ['k'], 'build');
    await keys(page, ['G', 'j'], 'Outside panes');
    // The stack's own session.
    await keys(page, ['k', 'l', 'j'], '0');
    await keys(page, ['h', 'h'], '25 idle sessions');
    await keys(page, ['g', 'Control+d'], await names(page).then((all) => all.at(-1)!));
    await keys(page, ['Control+u'], 'build');
    // Folding what holds the selection selects it.
    await keys(page, ['j', 'j', 'j'], 'cargo');
    await row(page, 'dev').getByRole('button', { name: 'Fold dev' }).click();
    assert.equal(await selected(page), 'dev');
    assert(await viewFocused(page), 'a click leaves the keys with the page');
    await row(page, 'dev').getByRole('button', { name: 'Unfold dev' }).click();
    await row(page, 'lone').dblclick();
    assert((await names(page)).includes('vite'));
    await row(page, 'lone').dblclick();
    await keys(page, ['g'], 'build');
  });

  await step('sorting by key and header', async () => {
    const sorted = () => tree(page).locator('th[aria-sort]').innerText();
    assert.equal(await sorted(), 'CPU');
    for (const name of ['Memory', 'Disk', 'Session', 'CPU']) {
      await pressKey(page, 's');
      assert.equal(await sorted(), name);
    }
    await tree(page).getByRole('button', { name: 'Session', exact: true }).click();
    assert.deepEqual((await names(page)).filter((name) => ['build', 'lone'].includes(name!)), ['build', 'lone']);
    await tree(page).getByRole('button', { name: 'CPU', exact: true }).click();
    assert.equal(await sorted(), 'CPU');
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-pages-view]')!.focus());
  });

  await step('rows reorder around the selection, but not for small changes', async () => {
    await row(page, 'lone').click();
    await pressKey(page, 'l');
    await row(page, 'vite').click();
    assert.equal(await selected(page), 'vite');
    server.set(101, { cpu: 300 });
    server.send();
    await settled(page);
    // One reading isn't enough.
    assert.equal((await names(page))[0], 'build');
    for (let i = 0; i < 12; i++) server.send();
    await settled(page);
    assert.equal((await names(page))[0], 'lone');
    assert.equal(await selected(page), 'vite');
    await details(page).getByRole('heading', { name: 'vite' }).waitFor();
    // About as busy: they stay.
    server.set(101, { cpu: 260 });
    for (let i = 0; i < 12; i++) server.send();
    await settled(page);
    assert.equal((await names(page))[0], 'lone');
    server.set(101, { cpu: 12 });
    for (let i = 0; i < 12; i++) server.send();
    await settled(page);
    assert.equal((await names(page))[0], 'build');
    assert.equal(await selected(page), 'vite');
    await keys(page, ['h', 'h'], 'lone');
    await keys(page, ['g'], 'build');
  });

  await step('many rows keep the selected one in view, and scrolling by hand stays', async () => {
    await page.setViewportSize({ width: 1440, height: 620 });
    await row(page, '25 idle sessions').getByRole('button').click();
    const list = page.getByRole('group', { name: 'Resources by session' });
    const inView = (name: string) =>
      row(page, name).evaluate((el) => {
        const list = el.closest('[role="group"]')!.getBoundingClientRect();
        const head = el.closest('table')!.tHead!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return box.top >= head.bottom - 1 && box.bottom <= list.bottom + 1;
      });
    await keys(page, ['G'], 'Outside panes');
    assert(await inView('Outside panes'));
    for (let i = 0; i < 10; i++) await page.keyboard.press('k');
    await settled(page);
    assert(await inView((await selected(page))!));
    await list.evaluate((el) => el.scrollTo(0, 0));
    await settled(page);
    server.send();
    await settled(page);
    assert.equal(await list.evaluate((el) => el.scrollTop), 0);
    await row(page, 'build').click();
    await row(page, '25 idle sessions').getByRole('button').click();
    await keys(page, ['g'], 'build');
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  const filter = page.getByRole('searchbox', { name: 'Filter resources' });
  await step('the filter finds names, ports, agents and PIDs, and keeps the rows above', async () => {
    await page.keyboard.press('/');
    assert(await hasFocus(filter));
    // Letters are text there.
    await page.keyboard.type('esbuild');
    await settled(page);
    assert.deepEqual(await names(page), ['lone', 'vite', 'esbuild']);
    assert.equal(await selected(page), 'esbuild');
    await page.keyboard.press('Enter');
    assert(await viewFocused(page));
    await keys(page, ['k'], 'vite');
    // Clearing keeps the selection, unfolded.
    await page.keyboard.press('Escape');
    await settled(page);
    assert.equal(await filter.inputValue(), '');
    assert.equal(await selected(page), 'vite');
    for (const [query, want] of [
      [':8000', 'claude'],
      ['Claude', 'Claude Code'],
      ['203', 'rustc-1'],
      ['idle-07', 'idle-07'],
    ]) {
      await filter.fill(query);
      await settled(page);
      assert.equal(await selected(page), want, query);
    }
    await filter.fill('nothing at all');
    await page.getByRole('heading', { name: 'Nothing matches the filter.' }).waitFor();
    await page.keyboard.press('Escape');
    await settled(page);
    assert.equal(await selected(page), 'idle-07');
    assert(await hasFocus(filter));
    await page.keyboard.press('Escape');
    assert(await viewFocused(page));
    await keys(page, ['h', 'h', 'g'], 'build');
  });

  await step('details lead to ports and processes', async () => {
    await row(page, 'lone').click();
    await details(page).getByText('127.0.0.1:5174, [::1]:5174').waitFor();
    await details(page).getByRole('img', { name: /^CPU\. Last minute: / }).waitFor();
    await row(page, 'build').click();
    const top = details(page).getByRole('table', { name: 'Top processes' });
    assert.deepEqual(
      await top.locator('tr').evaluateAll((rows) => rows.map((row) => row.cells[0].textContent)),
      ['rustc-0', 'rustc-1', 'rustc-2', 'rustc-3', 'cargo', 'claude'],
    );
    await top.getByText('claude', { exact: true }).click();
    await settled(page);
    assert.equal(await selected(page), 'claude');
    await details(page).getByText('301', { exact: true }).waitFor();
    await details(page).getByText('/usr/bin/claude --watch').waitFor();
    await keys(page, ['g'], 'build');
  });

  await step('hints, the keys of every button, and Tab', async () => {
    await expectPageHints(
      page,
      ['tab: next page', 'j: select row', 'h: fold/unfold', 'enter: go to session', '/: filter', 's: sort'],
      ['x', 'X'],
    );
    await row(page, 'dev').click();
    await expectPageHints(page, ['enter: go to window']);
    await keys(page, ['j', 'j'], 'cargo');
    await expectPageHints(page, ['enter: go to pane', 'x: terminate', 'X: kill']);
    const found = await expectActionKeys(page, { exempt: ['button[aria-label^="Copy"]'] });
    assert.deepEqual(found.sort(), ['resource-go', 'resource-sort', 'resource-terminate', 'resource-toggle']);
    await keys(page, ['G'], 'Outside panes');
    await expectPageHints(page, [], ['enter', 'x', 'X']);
    // Tab from the page's controls ends at the next page.
    await page.keyboard.press('/');
    for (let i = 0; i < 20 && new URL(page.url()).pathname === '/resources'; i++) await page.keyboard.press('Tab');
    await poll(() => new URL(page.url()).pathname === '/needs-you');
    await pressKey(page, 'Shift+Tab');
    await poll(() => new URL(page.url()).pathname === '/resources');
    await tree(page).waitFor();
    await settled(page);
  });

  await step('processes are read only while the page shows', async () => {
    assert.equal(server.open, 1);
    const before = server.opened;
    await page.keyboard.press('Tab');
    await poll(() => server.open === 0);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('r');
    await poll(() => server.open === 1);
    assert.equal(server.opened, before + 1);
    assert.equal(new URL(page.url()).pathname, '/resources');
    await tree(page).waitFor();
    await settled(page);
  });

  const dialog = page.getByRole('alertdialog');
  await step('a signal asks first, and names the PID with its start time', async () => {
    await keys(page, ['g', 'j', 'j', 'l', 'j', 'l', 'j'], 'rustc-0');
    await page.keyboard.press('x');
    await dialog.getByText('Terminate process?').waitFor();
    await dialog.getByText('rustc-0 (PID 202) is asked to exit.').waitFor();
    await page.keyboard.press('n');
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(server.kills, []);
    await poll(() => viewFocused(page));
    await page.keyboard.press('x');
    await dialog.waitFor();
    await page.keyboard.press('y');
    await dialog.waitFor({ state: 'detached' });
    await poll(() => server.kills.length === 1);
    assert.deepEqual(server.kills.pop(), { type: 'kill', pid: 202, start_time: 1_700_000_202, signal: 'term' });
    server.socket!.send(JSON.stringify({ type: 'kill_result', pid: 202, success: true, message: 'Sent SIGTERM to 202' }));
    await page.locator('[data-toast-id]', { hasText: 'Sent SIGTERM to 202' }).waitFor();
    await poll(() => viewFocused(page));
    await page.keyboard.press('X');
    await dialog.getByText('Kill process?').waitFor();
    await page.keyboard.press('y');
    await poll(() => server.kills.length === 1);
    assert.equal(server.kills.pop()!.signal, 'kill');
    await dialog.waitFor({ state: 'detached' });
    await details(page).getByRole('button', { name: 'Terminate' }).click();
    await dialog.waitFor();
    // The PID now names another process: nothing of the question holds.
    server.set(202, { start_time: 1_800_000_000, name: 'reused' });
    server.send();
    await dialog.waitFor({ state: 'detached' });
    await settled(page);
    assert.equal(await selected(page), 'cargo', 'a row that goes away selects what contained it');
    assert.deepEqual(server.kills, []);
    server.set(202, { start_time: 1_700_000_202, name: 'rustc-0' });
    server.send();
  });

  await step('ports that can’t be read, and panes that aren’t counted', async () => {
    const ports = server.data.ports;
    server.data.ports = null;
    server.data.ports_error = 'Could not read network ports: test';
    server.data.uncounted_panes = [logs];
    server.send();
    await page.getByRole('alert').filter({ hasText: 'Could not read network ports: test' }).waitFor();
    assert.equal(await row(page, 'build').locator('td').nth(1).innerText(), '?');
    await page.getByText('27 sessions · 29 panes · 37 processes', { exact: true }).waitFor();
    await row(page, 'build').getByText('partial', { exact: true }).waitFor();
    await row(page, 'logs').getByText('not counted', { exact: true }).waitFor();
    await row(page, 'logs').click();
    await details(page).getByText('so they aren\'t counted.').waitFor();
    server.data.ports = ports;
    server.data.ports_error = null;
    server.data.uncounted_panes = [];
    server.send();
    await page.getByRole('alert').filter({ hasText: 'Could not read' }).waitFor({ state: 'detached' });
  });

  await step('the last readings stay while reconnecting', async () => {
    await row(page, 'cargo').click();
    server.held = true;
    await server.socket!.close();
    await page.getByRole('status').filter({ hasText: 'Reconnecting…' }).waitFor();
    assert.equal(await selected(page), 'cargo');
    server.at += 5;
    await poll(() => server.open === 1);
    server.held = false;
    server.send();
    await page.getByRole('status').filter({ hasText: 'Reconnecting…' }).waitFor({ state: 'detached' });
    assert.equal(await selected(page), 'cargo');
  });

  await step('Go to opens the pane, window or session', async () => {
    const shown = (path: string, pane: string) =>
      poll(async () => {
        if (new URL(page.url()).pathname !== path) return false;
        return waitForAsync(
          page,
          async (session) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            const found = useStore.getState().allSessions.find((s: SessionSnapshot) => s.name === session);
            const win = found?.windows[found.active_window];
            return win?.panes[win.active_pane]?.id as string;
          },
          path.split('/')[2],
        ).then((active) => active === pane);
      });
    const back = async () => {
      await page.keyboard.press('Control+a');
      await page.keyboard.press('r');
      await tree(page).waitFor();
      await settled(page);
    };
    await row(page, 'Claude Code').click();
    await page.keyboard.press('Enter');
    await shown('/s/build/w/dev', agent);
    await back();
    await row(page, 'logs').click();
    await details(page).getByRole('button', { name: 'Go to window' }).click();
    await shown('/s/build/w/logs', logs);
    await back();
    await row(page, 'lone').click();
    await page.keyboard.press('Enter');
    await poll(() => new URL(page.url()).pathname.startsWith('/s/lone'));
    await back();
    // The window last shown in the session.
    await row(page, 'build').click();
    await page.keyboard.press('Enter');
    await shown('/s/build/w/logs', logs);
    await back();
  });

  await step('narrow windows and tablets', async () => {
    const scrolls = (selector: string) =>
      page.locator(selector).evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    for (const width of [1100, 820, 640, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await capture(page, `w${width}`);
      assert(!(await scrolls('[data-page-section="resources"]')), `${width}: the page fits`);
      const [list, side] = await Promise.all([tree(page).boundingBox(), details(page).boundingBox()]);
      if (width < 900) assert(side!.y > list!.y && side!.width > width / 2, `${width}: details below the tree`);
      else assert(side!.x > list!.x + 200, `${width}: details beside the tree`);
      for (const name of ['CPU', 'Memory']) assert(await tree(page).getByRole('columnheader', { name }).isVisible());
    }
    await page.setViewportSize({ width: 640, height: 480 });
    await keys(page, ['G'], 'Outside panes');
    // The page scrolls too there.
    const shown = (locator: ReturnType<Page['locator']>) =>
      locator.evaluate((el) => {
        const page = el.closest('[data-page-section]')!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return box.top >= page.top - 1 && box.bottom <= page.bottom + 1;
      });
    assert(await shown(row(page, 'Outside panes')));
    await capture(page, 'short');
    await pressKey(page, 'PageDown');
    assert(await shown(details(page)), 'Page Down shows the details');
    await keys(page, ['g'], 'build');
    assert(await shown(row(page, 'build')));
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await step('with nothing running, everything is outside', async () => {
    server.data.processes = server.data.processes.filter((p) => !p.pane_id);
    server.data.ports = [];
    server.send();
    await settled(page);
    assert.equal((await names(page)).at(-1), 'Outside panes');
    assert.equal(await row(page, 'build').locator('td').nth(3).innerText(), '—');
  });
  assert.deepEqual(errors, []);
  await context.close();

  await step('the server’s own readings', async () => {
    const real = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await real.newPage();
    await signIn(page, `${url}/resources`);
    await tree(page).waitFor();
    await row(page, 'Outside panes').waitFor();
    await poll(async () => /[1-9]\d* processes · /.test(await page.locator('#page-resources').innerText()));
    await real.close();
  });

  await step('phones go to Now instead', async () => {
    const phone = await browser.newContext({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });
    const page = await phone.newPage();
    let sockets = 0;
    await page.routeWebSocket(/\/ws\/processes$/, () => void sockets++);
    await signIn(page, `${url}/resources`);
    await poll(() => new URL(page.url()).pathname === '/');
    assert.equal(sockets, 0);
    await phone.close();
  });
} finally {
  await browser.close();
}
