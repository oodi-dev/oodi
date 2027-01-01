/** Run with `just test-browser-files resources-browser-test.ts`. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import type { Page, WebSocketRoute } from 'playwright';
import {
  checkContrast,
  expectActionKeys,
  expectPageHints,
  expectSelectionTint,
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
import type { ListeningPort, OutsidePanes, ProcessSample, ProcessSnapshotMessage } from './src/protocol/process-messages';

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
const proc = (pid: number, parent: number, name: string, pane: string, over: Partial<ProcessSample> = {}) => ({
  pid,
  parent_pid: parent,
  name,
  command: `/usr/bin/${name} --watch`,
  cpu: 0,
  memory: 8 * MB,
  start_time: 1_700_000_000 + pid,
  disk_read: 0,
  disk_write: 0,
  pane_id: pane,
  ...over,
});
const listen = (pid: number, local_port: number, local_address = '127.0.0.1'): ListeningPort => ({
  pid,
  protocol: 'TCP',
  local_address,
  local_port,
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
  ] as ProcessSample[],
  ports: [listen(101, 5174), listen(101, 5174, '::1'), listen(301, 8000)] as ListeningPort[] | null,
  ports_error: null as string | null,
  outside: { cpu: 41, memory: 3040 * MB, disk_read: 0, disk_write: 0, processes: 2, ports: 1 } as OutsidePanes,
  uncounted_panes: [] as string[],
});

const READINGS = {
  cpu: [100, 20, 0, 0, 40, 0, 0, 0],
  mem_used: 8000 * MB,
  mem_total: 16_384 * MB,
  pressure: 'normal',
  swap_used: 1.2 * 1024 * MB,
  net_rx: 3e6,
  net_tx: 3e3,
  disk: { total: 994e9, available: 189e9 },
};

/** A page whose readings the test sends. */
async function open(page: Page, { data = base(), held = false } = {}) {
  const server = {
    data,
    open: 0,
    opened: 0,
    kills: [] as { type: string; pid: number; start_time: number; signal: string }[],
    socket: null as WebSocketRoute | null,
    held,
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
          mem_total: 16_384 * MB,
          ...this.data,
        }),
      );
    },
    set(pid: number, over: Partial<ProcessSample>) {
      this.data.processes = this.data.processes.map((p) => (p.pid === pid ? { ...p, ...over } : p));
    },
    drop(...pids: number[]) {
      this.data.processes = this.data.processes.filter((p) => !pids.includes(p.pid));
      this.data.ports = this.data.ports && this.data.ports.filter((port) => !pids.includes(port.pid));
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
  const machine = {
    socket: null as WebSocketRoute | null,
    opened: 0,
    held: false,
    send(over = {}) {
      this.socket?.send(JSON.stringify({ ...READINGS, ...over }));
    },
  };
  await page.routeWebSocket(/\/ws\/sysstat$/, (socket) => {
    machine.opened++;
    machine.socket = socket;
    if (!machine.held) machine.send();
  });
  await signIn(page, `${url}/resources`);
  return Object.assign(server, { machine });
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

  await step('cores, network, disk, swap and memory pressure', async () => {
    const region = (name: string) => page.getByRole('region', { name, exact: true });
    const tip = page.getByRole('tooltip');
    for (const [name, value, spoken] of [
      ['Cores', 'max 100%', 'Load of each core: 20% average across 8, busiest 100%'],
      ['Network', '↑  3K ↓  3M', 'Network: ↑ 3K/s sent, ↓ 3M/s received'],
      ['Disk', '81%', 'Server home volume: 81% used, 189G free of 994G'],
    ]) {
      await region(name).getByText(value, { exact: true }).waitFor();
      await region(name).getByRole('img', { name: spoken, exact: true }).hover();
      await tip.filter({ hasText: spoken }).waitFor();
    }
    await region('Disk').getByText('189G free of 994G').waitFor();
    const memory = region('Memory');
    await memory.getByText('Swap 1.2G').waitFor();
    const bar = await memory.locator('[data-plot]').boundingBox();
    for (const [pressure, sign] of [['warning', 'triangle'], ['critical', 'octagon'], ['normal', null], [undefined, null]] as const) {
      server.machine.send({ pressure });
      if (sign) await memory.getByText(`Pressure: ${pressure}`, { exact: true }).locator(`svg.lucide-${sign}-alert`).waitFor();
      else await memory.getByText(/^Pressure/).waitFor({ state: 'detached' });
      assert.deepEqual(await memory.locator('[data-plot]').boundingBox(), bar, 'the bar stays in place');
      await checkContrast(memory, `pressure ${pressure}`);
    }
    server.machine.send({ disk: null });
    await region('Disk').getByText('Unknown', { exact: true }).waitFor();
    // What was last read stays, without numbers or alarm.
    server.machine.send({ pressure: 'critical' });
    await memory.getByText('Pressure: critical').waitFor();
    const { opened } = server.machine;
    server.machine.held = true;
    await server.machine.socket!.close();
    await memory.getByText('Swap –').waitFor();
    assert.equal(await memory.getByText(/^Pressure/).count(), 0);
    await region('Disk').getByRole('img', { name: 'Server home volume: Reconnecting…' }).waitFor();
    await poll(() => server.machine.opened > opened);
    server.machine.held = false;
    server.machine.send();
    await memory.getByText('Swap 1.2G').waitFor();
  });

  await step('keys move, fold and unfold', async () => {
    assert(await viewFocused(page));
    await keys(page, ['j'], 'dev');
    await keys(page, ['ArrowDown'], 'pane 0');
    assert(await viewFocused(page));
    await expectSelectionTint(tree(page).locator('tr[aria-selected="true"]'));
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
    // No row, so no key acts on one.
    await page.keyboard.press('Tab');
    await expectPageHints(page, ['/: filter'], ['j', 'enter', 'x']);
    await filter.focus();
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
    await poll(() => new URL(page.url()).pathname === '/recent-windows');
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
    await setColorScheme(page, 'dark');
    await capture(page, 'process');
    await setColorScheme(page, 'light');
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

  await step('a long name in the question wraps, with its buttons in view', async () => {
    const name = 'process' + 'z'.repeat(248);
    server.set(202, { name });
    server.send();
    await settled(page);
    await row(page, name).click();
    for (const [width, height] of [[320, 540], [568, 320], [768, 320]]) {
      await page.setViewportSize({ width, height });
      await page.keyboard.press('X');
      await dialog.waitFor();
      await settled(page);
      const text = dialog.getByText(`${name} (PID 202) ends at once, without saving.`);
      assert(await text.evaluate((el) => el.scrollWidth <= el.clientWidth), `${width}: the name wraps`);
      for (const button of ['Kill', 'Back']) {
        const box = (await dialog.getByRole('button', { name: button }).boundingBox())!;
        assert(
          box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
          `${width}: ${button} ${JSON.stringify(box)}`,
        );
      }
      await page.keyboard.press('n');
      await dialog.waitFor({ state: 'detached' });
    }
    assert.deepEqual(server.kills, []);
    await page.setViewportSize({ width: 1440, height: 900 });
    server.set(202, { name: 'rustc-0' });
    server.send();
    await settled(page);
  });

  await step('readings of three digits keep clear of the next column', async () => {
    const { cpu, memory } = server.data.processes.find((p) => p.pid === 202)!;
    server.set(202, { cpu: 234.5, memory: 1023 * MB });
    server.send();
    for (const width of [320, 390, 800, 1440, 2200]) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const cells = await row(page, 'rustc-0').evaluate((row) =>
        [...(row as HTMLTableRowElement).cells].slice(1).filter((cell) => cell.checkVisibility()).map((cell) => {
          const range = document.createRange();
          range.selectNodeContents(cell);
          const [text, box] = [range.getBoundingClientRect(), cell.getBoundingClientRect()];
          return { text: cell.textContent, spill: Math.max(box.left - text.left, text.right - box.right) };
        }),
      );
      assert(cells.some(({ text }) => text === '234.5%'), `${width}: ${JSON.stringify(cells)}`);
      for (const { text, spill } of cells) assert(spill <= 0.5, `${width}: ${text} leaves its cell by ${spill}px`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    server.set(202, { cpu, memory });
    server.send();
    await settled(page);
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
    const top = async (name: string) => (await page.getByRole('region', { name, exact: true }).boundingBox())!.y;
    // One row beside a rail, two beside the sidebar.
    for (const [width, rows] of [[1440, 1], [1300, 2]]) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      assert.equal((await top('CPU')) === (await top('Memory')), true);
      for (const name of ['Cores', 'Network', 'Disk'])
        assert.equal(await top(name) > (await top('CPU')) + 20, rows === 2, `${name} at ${width}`);
    }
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
    // The strip and an error wrap, and still leave whole rows in the tree.
    const { data } = server;
    server.data = { ...base(), ports: null, ports_error: 'Could not read network ports: Operation not permitted (os error 1)' };
    server.set(201, { name: 'a-process-with-a-very-long-name-that-wraps', binary: 'a-process-with-a-very-long-name-that-wraps' });
    server.send();
    server.machine.send({ pressure: 'warning' });
    await row(page, 'pane 0').click();
    await page.keyboard.press('l');
    for (const [width, height] of [[360, 640], [700, 500], [1000, 400]]) {
      await page.setViewportSize({ width, height });
      for (const [key, name] of [['G', 'Outside panes'], ['g', 'build']]) {
        await keys(page, [key], name);
        const { above, below, rows } = await row(page, name).evaluate((el) => {
          const area = el.closest('[role="group"]')!.getBoundingClientRect();
          const header = el.closest('table')!.querySelector('thead')!.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return { above: box.top - header.bottom, below: area.bottom - box.bottom, rows: (area.bottom - header.bottom) / box.height };
        });
        const at = `${name} at ${width}×${height}`;
        assert(above > -1 && below > -1, `${at} is hidden in the tree: ${above}, ${below}`);
        assert(rows >= 4, `${at}: room for ${rows} rows`);
        assert(await shown(row(page, name)), `${at} is outside the page`);
      }
      await row(page, 'a-process-with-a-very-long-name-that-wraps').click();
      await settled(page);
      assert(await shown(row(page, 'a-process-with-a-very-long-name-that-wraps')), `the long name at ${width}×${height}`);
      await capture(page, `short-${width}`);
    }
    await row(page, 'pane 0').click();
    await page.keyboard.press('h');
    await row(page, 'build').click();
    server.data = data;
    server.send();
    server.machine.send();
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await step('readings stay in their plots at larger font sizes', async () => {
    // At the usual size, a value is beside its title.
    for (const name of ['Cores', 'Network', 'Disk']) {
      const line = page.getByRole('region', { name, exact: true }).getByRole('heading').locator('..');
      assert(await line.evaluate((el) => el.clientHeight < 1.5 * el.firstElementChild!.clientHeight), `${name} wraps`);
    }
    for (const [width, height, size] of [[820, 1000, 20], [1280, 900, 22], [1600, 900, 22], [480, 900, 32]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate((size) => (document.documentElement.style.fontSize = `${size}px`), size);
      await settled(page);
      const boxes = await page.locator('section:has([data-dot-plot]):visible').evaluateAll((plots) =>
        plots.map((plot) => {
          const { left, right, top, bottom } = plot.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(plot);
          return { left, right, top, bottom, text: Math.max(...[...text.getClientRects()].map((rect) => rect.right)) };
        }),
      );
      const at = `${width}px, font ${size}px: ${JSON.stringify(boxes)}`;
      assert.equal(boxes.length, 3);
      for (const [i, box] of boxes.entries()) {
        assert(box.text <= box.right + 0.5, `text leaves its plot at ${at}`);
        for (const other of boxes.slice(i + 1))
          assert(box.right <= other.left || other.right <= box.left || box.bottom <= other.top, `plots overlap at ${at}`);
      }
      await capture(page, `font-${width}-${size}`);
    }
    await page.evaluate(() => (document.documentElement.style.fontSize = ''));
    await page.setViewportSize({ width: 1440, height: 900 });
    await settled(page);
  });

  await step('Tab to Go to, then keys and readings that remove it', async () => {
    const toGo = async () => {
      const go = details(page).getByRole('button', { name: /^Go to/ });
      await tree(page).getByRole('button', { name: 'Memory', exact: true }).focus();
      for (let i = 0; i < 40 && !(await hasFocus(go)); i++) await page.keyboard.press('Tab');
      assert(await hasFocus(go));
    };
    await keys(page, ['g'], 'build');
    await toGo();
    await keys(page, ['j', 'j'], (await names(page))[2]!);
    assert(await viewFocused(page));
    await row(page, 'Claude Code').click();
    await keys(page, ['l', 'j'], 'claude');
    await toGo();
    server.drop(301);
    server.send();
    await settled(page);
    await poll(() => viewFocused(page));
    assert.equal(await selected(page), 'Claude Code');
    await keys(page, ['g', 'j'], 'dev');
    server.data = base();
    server.send();
  });

  await step('another row’s details start at the top, and readings leave them', async () => {
    await page.setViewportSize({ width: 640, height: 600 });
    const top = () => details(page).evaluate((el) => el.scrollTop);
    await row(page, 'pane 0').click();
    await keys(page, ['l', 'j'], 'cargo');
    await pressKey(page, 'PageDown');
    const scrolled = await top();
    assert(scrolled > 0);
    server.set(201, { cpu: 21 });
    server.send();
    await settled(page);
    assert.equal(await top(), scrolled);
    await pressKey(page, 'k');
    assert.equal(await top(), 0);
    await keys(page, ['g'], 'build');
    await pressKey(page, 'PageDown');
    assert((await top()) > 0);
    await details(page).getByRole('table', { name: 'Top processes' }).getByText('rustc-0').click();
    await settled(page);
    assert.equal(await selected(page), 'rustc-0');
    assert.equal(await top(), 0);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await step('a match that goes away selects no other process', async () => {
    server.set(101, { name: 'worker', command: 'worker' });
    server.set(201, { name: 'worker', command: 'worker' });
    server.send();
    // Either session's, while the other's still matches.
    for (const [pid, session] of [[101, 'lone'], [201, 'build']] as const) {
      await filter.fill('worker');
      await page.keyboard.press('Enter');
      const own = tree(page).locator(`[data-resource-row="process:${pid}:${1_700_000_000 + pid}"]`);
      await own.click();
      assert.equal(await own.getAttribute('aria-selected'), 'true');
      server.drop(pid);
      server.send();
      await settled(page);
      assert(!(await names(page)).includes(session));
      assert.notEqual(await selected(page), 'worker');
      await page.keyboard.press('x');
      await settled(page);
      assert.equal(await dialog.count(), 0);
      server.data = base();
      server.set(101, { name: 'worker', command: 'worker' });
      server.set(201, { name: 'worker', command: 'worker' });
      server.send();
      await settled(page);
    }
    await page.keyboard.press('Escape');
    server.data = base();
    server.send();
  });

  await step('a long name leaves the other columns alone', async () => {
    // Fold buttons are larger there.
    const touch = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true, isMobile: true });
    const page = await touch.newPage();
    const id = listed.find((s) => s.name === 'lone')!.id;
    const long = 'a-session-with-quite-a-long-name-for-its-column';
    await api('POST', `/sessions/${id}/rename`, { name: long });
    await api('POST', `/panes/${lone}/agent-status`, { state: 'working', agent: 'claude' });
    const data = { ...base(), uncounted_panes: [lone, agent] };
    data.ports!.push(listen(101, 15_175), listen(101, 15_176), listen(301, 18_001), listen(301, 18_002));
    await open(page, { data });
    await row(page, long).getByText('not counted').waitFor();
    for (const width of [1440, 1280, 1100, 900, 820, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const { spills, label, scrolls } = await row(page, long).evaluate((el) => {
        const spills = [...el.closest('tbody')!.rows].flatMap((row) => {
          const cell = row.cells[0].getBoundingClientRect();
          return [...row.cells[0].querySelector('div')!.children]
            .filter((part) => part.getBoundingClientRect().right > cell.right + 0.5)
            .map((part) => part.textContent);
        });
        const list = el.closest('[role="group"]')!;
        return {
          spills,
          label: el.querySelector('td div')!.children[1].getBoundingClientRect().width,
          scrolls: list.scrollWidth - list.clientWidth,
        };
      });
      await capture(page, `long-${width}`);
      assert.deepEqual(spills, [], `${width}: parts of a name end in its cell`);
      assert(label > 80, `${width}: the name keeps ${label}px`);
      assert(scrolls <= 0, `${width}: the table fits`);
    }
    await api('POST', `/sessions/${id}/rename`, { name: 'lone' });
    await api('DELETE', `/panes/${lone}/agent-status`);
    await touch.close();
  });

  await step('with nothing running, everything is outside', async () => {
    server.data.processes = [];
    server.data.ports = [];
    server.send();
    await settled(page);
    assert.equal((await names(page)).at(-1), 'Outside panes');
    assert.equal(await row(page, 'build').locator('td').nth(3).innerText(), '—');
  });
  assert.deepEqual(errors, []);
  await context.close();

  await step('the first reading picks the busiest session, by however little', async () => {
    const late = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await late.newPage();
    const data = base();
    data.processes = [proc(200, 1, 'fish', build, { cpu: 50 }), proc(100, 1, 'fish', lone, { cpu: 50.5 }), proc(101, 100, 'vite', lone)];
    const server = await open(page, { data, held: true });
    // The sessions are there before.
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions.length > 20;
    });
    await page.getByText('Loading resources…').waitFor();
    await settled(page);
    server.send();
    await tree(page).waitFor();
    await settled(page);
    assert.deepEqual((await names(page)).slice(0, 3), ['lone', 'vite', 'build']);
    assert.equal(await selected(page), 'lone');
    await late.close();
  });

  await step('sessions fold as idle only when that is known, and never the selected one', async () => {
    const quiet = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    const page = await quiet.newPage();
    const all = ((await api('GET', '/sessions')) as SessionSnapshot[]).map((s) => s.id);
    const panes = (await Promise.all(all.map((id) => api('GET', `/sessions/${id}`) as Promise<SessionSnapshot>)))
      .flatMap((s) => s.windows.flatMap((w) => w.panes.map((pane) => pane.id)));
    const uncountedBut = (...counted: string[]) => panes.filter((id) => !counted.includes(id));
    const data = { ...base(), ports: null, ports_error: 'Could not read network ports: test' };
    const server = await open(page, { data });
    const group = tree(page).locator('[data-resource-row="idle"]');
    await tree(page).waitFor();
    await settled(page);
    assert.equal(await group.count(), 0, 'ports unknown from the start');
    server.data = { ...base(), uncounted_panes: uncountedBut(idle[0], idle[1]) };
    server.send();
    await settled(page);
    assert.equal(await group.count(), 0, 'programs not counted');
    await row(page, 'idle-01').click();
    for (const [counted, want] of [[3, null], [4, '3 idle sessions'], [5, '4 idle sessions']] as const) {
      server.data.uncounted_panes = uncountedBut(...idle.slice(0, counted));
      server.send();
      await settled(page);
      assert.equal(await selected(page), 'idle-01');
      assert.equal(await group.count(), want ? 1 : 0);
      if (want) await group.getByText(want).waitFor();
    }
    await group.click();
    await details(page).getByText('Each under 1% CPU and 50 MB, without ports').waitFor();
    server.data.ports = null;
    server.data.ports_error = 'Could not read network ports: test';
    server.send();
    await details(page).getByText('Each under 1% CPU and 50 MB, ports unknown').waitFor();
    assert.equal(await group.locator('td').nth(1).innerText(), '?');
    await quiet.close();
  });

  await step('the network plot shows sleep as a gap, even if the connection outlives it', async () => {
    const laptop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await laptop.newPage();
    await page.clock.install();
    const { machine } = await open(page);
    await tree(page).waitFor();
    // Columns with a sample have a dot in the middle row.
    const sampled = async () => {
      await settled(page);
      const half = await page.locator('[data-dot-plot="network"] [data-level="half"]').getAttribute('d');
      return [...half!.matchAll(/M([\d.]+) 16\.5h/g)].map(([, x]) => (Number(x) - 1.5) / 3);
    };
    machine.send();
    machine.send();
    const awake = await sampled();
    assert(awake.length >= 3 && awake.includes(51), `${awake}`);
    const { opened } = machine;
    await page.clock.fastForward(3_600_000);
    machine.send();
    assert.deepEqual(await sampled(), [52]);
    assert.equal(machine.opened, opened, 'on the same connection');
    // A frame a few seconds late is no gap.
    await page.clock.fastForward(4000);
    machine.send();
    assert.deepEqual(await sampled(), [51, 52]);
    await laptop.close();
  });

  await step('the server’s own readings, and signals only to what runs in panes', async () => {
    const real = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await real.newPage();
    // Frames as sent, and a way to send what the page wouldn't.
    const frames: (Partial<ProcessSnapshotMessage> & { type: string; success?: boolean; message?: string })[] = [];
    let upstream: WebSocketRoute | undefined;
    let client: WebSocketRoute | undefined;
    let sockets = 0;
    await page.routeWebSocket(/\/ws\/processes$/, (socket) => {
      sockets++;
      client = socket;
      const server = (upstream = socket.connectToServer());
      server.onMessage((message) => {
        frames.push(JSON.parse(String(message)));
        socket.send(message);
      });
    });
    const free = createServer();
    await new Promise<void>((resolve) => free.listen(0, '127.0.0.1', resolve));
    const { port } = free.address() as AddressInfo;
    await new Promise((resolve) => free.close(resolve));
    // Outside panes.
    const own = createServer();
    await new Promise<void>((resolve) => own.listen(0, '127.0.0.1', resolve));
    await api('POST', `/panes/${lone}/input`, {
      text: `'${process.execPath}' -e "require('net').createServer().listen(${port},'127.0.0.1');setTimeout(process.exit,60000)"\n`,
    });
    await signIn(page, `${url}/resources`);
    await tree(page).waitFor();
    await row(page, 'Outside panes').waitFor();
    await poll(async () => /[1-9]\d* processes · /.test(await page.locator('#page-resources').innerText()));
    await page.getByRole('img', { name: /^Load of each core: \d+%/ }).waitFor();
    await page.getByRole('img', { name: /^Network: ↑ \S+\/s sent, ↓ \S+\/s received$/ }).waitFor();
    await page.getByRole('img', { name: /^Server home volume: \d+% used, \S+ free of / }).waitFor();
    await page.getByRole('region', { name: 'Memory', exact: true }).getByText(/^Swap [\d.]+[BKMG]$/).waitFor();

    // Port samples come every third second.
    await page.getByRole('searchbox', { name: 'Filter resources' }).fill(`:${port}`);
    await details(page).getByText(`127.0.0.1:${port}`).waitFor({ timeout: 15_000 });
    const first = frames[0];
    assert.equal(first.type, 'snapshot');
    const pids = new Set(first.processes!.map((p) => p.pid));
    assert(first.processes!.length > 0 && first.processes!.every((p) => p.pane_id));
    assert(!pids.has(process.pid) && first.ports!.every((p) => pids.has(p.pid)));
    assert(first.outside!.processes > 0 && first.outside!.ports > 0 && first.outside!.memory > 0);
    const sent = JSON.stringify(frames);
    assert(!sent.includes('resources-browser-test'), 'no command line from outside panes');
    assert(!sent.includes(`"local_port":${(own.address() as AddressInfo).port},`), 'no port from outside panes');

    // Its start time is known to a few seconds, and a wrong one gets another refusal.
    const outsider = spawn('sleep', ['60'], { stdio: 'ignore' });
    try {
      const now = Math.floor(Date.now() / 1000);
      const reused = 'Process no longer exists (PID was reused)';
      let answer: string | undefined = reused;
      for (let start = now - 3; start <= now + 3 && answer === reused; start++) {
        const results = () => frames.filter((frame) => frame.type === 'kill_result');
        const before = results().length;
        upstream!.send(JSON.stringify({ type: 'kill', pid: outsider.pid, start_time: start, signal: 'kill' }));
        await poll(() => results().length > before);
        answer = results().at(-1)!.message;
      }
      assert.equal(answer, 'Refusing to signal a process outside panes');
      assert.equal(outsider.exitCode ?? outsider.signalCode, null);
    } finally {
      outsider.kill();
    }

    // A lost frame starts over with a snapshot, ports included.
    frames.length = 0;
    client!.send(JSON.stringify({ type: 'delta', seq: 9999, removed: [], added: [], changed: [] }));
    await poll(() => sockets === 2 && frames.length > 1);
    assert.equal(frames[0].type, 'snapshot');
    assert(frames[0].ports!.some((p) => p.local_port === port));

    // What the page asks for reaches the process.
    await page.getByRole('searchbox', { name: 'Filter resources' }).press('Enter');
    await page.keyboard.press('x');
    await page.getByRole('alertdialog').waitFor();
    await page.keyboard.press('y');
    await page.locator('[data-toast-id]', { hasText: 'Termination signal sent' }).waitFor();
    await page.getByRole('heading', { name: 'Nothing matches the filter.' }).waitFor({ timeout: 15_000 });
    own.close();
    await real.close();
  });

  await step('phones go to Now instead', async () => {
    const phone = await browser.newContext({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });
    const page = await phone.newPage();
    let sockets = 0;
    await page.routeWebSocket(/\/ws\/(processes|sysstat)$/, () => void sockets++);
    await signIn(page, `${url}/resources`);
    await poll(() => new URL(page.url()).pathname === '/');
    assert.equal(sockets, 0);
    await phone.close();
  });
} finally {
  await browser.close();
}
