/** Usage, the process viewer, and Git mode fit phones: labels keep their size and headers cut nothing. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator, Page, WebSocketRoute } from 'playwright';
import { command, launchBrowser, poll, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const post = async (api: string, data: unknown) => {
  const response = await fetch(`${url}${api}`, { method: 'POST', headers, body: JSON.stringify(data) });
  const text = await response.text();
  assert(response.ok, `${api}: ${response.status} ${text}`);
  return text;
};

const PHONES = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
];
const DESKTOP = { width: 1440, height: 900 };

const temp = mkdtempSync(path.join(tmpdir(), 'oodi-phone-views-'));
const DIRECTORY = 'oodi-task-259';
const repo = path.join(temp, DIRECTORY);
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=oodi', '-c', 'user.email=oodi@example.invalid', ...args], {
    cwd: repo,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
git('init', '--initial-branch=main');
writeFileSync(path.join(repo, 'README'), 'one\n');
git('add', 'README');
git('commit', '-m', 'Initial');
writeFileSync(path.join(repo, 'README'), 'two\n');

const pane = JSON.parse(await post('/api/sessions', { name: 'phone-views' })).pane_id as string;
const now = Math.floor(Date.now() / 60_000) * 60;
const attr = (key: string, value: string | number) => ({
  key,
  value: typeof value === 'string' ? { stringValue: value } : { doubleValue: value },
});
await post(`/api/panes/${pane}/telemetry/v1/logs`, {
  resourceLogs: [
    {
      scopeLogs: [
        {
          logRecords: Array.from({ length: 10 }, (_, i) => ({
            timeUnixNano: String(BigInt(now - (9 - i) * 60) * 1_000_000_000n),
            body: { stringValue: 'usage' },
            attributes: [
              attr('event.name', 'codex.sse_event'),
              attr('event.kind', 'response.completed'),
              attr('model', 'codex-test'),
              attr('input_token_count', 123_456),
              attr('output_token_count', 1000),
              attr('cached_token_count', 500),
            ],
          })),
        },
      ],
    },
  ],
});

let costs = 0;
const reportCost = (cost: number) =>
  post(`/api/panes/${pane}/telemetry/v1/metrics`, {
    resourceMetrics: [
      {
        scopeMetrics: [
          {
            metrics: [
              {
                name: 'claude_code.cost.usage',
                sum: {
                  isMonotonic: true,
                  aggregationTemporality: 1,
                  dataPoints: [
                    {
                      startTimeUnixNano: String(BigInt(now - 600 + costs * 60) * 1_000_000_000n),
                      timeUnixNano: String(BigInt(now - 600 + ++costs * 60) * 1_000_000_000n),
                      asDouble: cost,
                      attributes: [attr('model', 'claude-test')],
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  });

/** Visible text in `root` that a clipping ancestor or the viewport cuts off. */
const cutText = (root: Locator) =>
  root.evaluate((root) => {
    const cut: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      if (!text.width) continue;
      let left = 0;
      let right = innerWidth;
      for (let el = node.parentElement; el; el = el === root ? null : el.parentElement) {
        if (getComputedStyle(el).overflowX === 'visible') continue;
        const box = el.getBoundingClientRect();
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      if (text.left < left - 0.5 || text.right > right + 0.5)
        cut.push(`"${node.textContent}" at ${text.left}–${text.right}, shown ${left}–${right}`);
    }
    return cut;
  });

/** The Usage heading, its description and Token type, measured in one frame. */
async function usageLayout(page: Page) {
  const usage = page.locator('[data-pages-view="usage"] [data-page-section="usage"]');
  const [section, heading, description, controls] = await Promise.all([
    usage.elementHandle(),
    usage.getByRole('heading', { name: 'All agents', exact: true }).elementHandle(),
    usage.getByText(/^Running total over/).elementHandle(),
    usage.getByRole('radiogroup', { name: 'Token type', exact: true }).elementHandle(),
  ]);
  // One snapshot, so nothing moves between Playwright calls.
  return page.evaluate(
    ({ section, ...parts }) => {
      const measure = (element: Element) => {
        const { x, y, width, height, bottom } = element.getBoundingClientRect();
        const shown =
          section.contains(element) &&
          element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
          width > 0 &&
          height > 0;
        return { x, y, width, height, bottom, connected: element.isConnected, shown };
      };
      const pages = section.closest('[data-pages-view="usage"]');
      const text = document.createRange();
      text.selectNodeContents(parts.description);
      return {
        heading: measure(parts.heading),
        description: measure(parts.description),
        controls: measure(parts.controls),
        descriptionLines: new Set(Array.from(text.getClientRects(), ({ top }) => Math.round(top))).size,
        active: section.isConnected && !!pages,
        viewport: { width: innerWidth, height: innerHeight, visualTop: visualViewport?.offsetTop },
        limitsLoading: !!section.querySelector('[data-agent-limits-loading]'),
        scroll: { window: scrollY, pages: pages?.scrollTop, usage: section.scrollTop },
      };
    },
    { section: section!, heading: heading!, description: description!, controls: controls! },
  );
}

function expectUsageLayout(layout: Awaited<ReturnType<typeof usageLayout>>, at: string) {
  const { heading, description, controls } = layout;
  const measured = `${at}: ${JSON.stringify(layout)}`;
  assert(layout.active, `Usage is not the active page ${measured}`);
  for (const [name, part] of Object.entries({ heading, description, controls }))
    assert(part.connected && part.shown, `the ${name} is not visible ${measured}`);
  assert(description.height < 1.5 * heading.height, `the description wraps ${measured}`);
  // Two lines of the smaller description fit within that height.
  assert.equal(layout.descriptionLines, 1, `the description takes several lines ${measured}`);
  assert(controls.y >= description.bottom, `the controls are beside the heading ${measured}`);
}

async function usagePress(page: Page, touch: boolean, reply: () => Promise<void>) {
  const tokens = page.getByRole('radiogroup', { name: 'Token type' });
  const range = page.getByRole('radiogroup', { name: 'Usage time range' });
  const input = tokens.getByRole('radio', { name: 'Input', exact: true });
  const total = tokens.getByRole('radio', { name: 'Total', exact: true });
  const originalRange = range.getByRole('radio', { name: '8 hours', exact: true });
  const bounds = () => Promise.all([tokens.boundingBox(), range.boundingBox()]);
  const before = await bounds();
  assert(await originalRange.isChecked());
  const box = await input.boundingBox();
  assert(box);
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const hitsInput = () => input.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point);
  const session = touch ? await page.context().newCDPSession(page) : null;
  const down = async () => {
    if (session) await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    else {
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
    }
  };
  assert(await hitsInput());
  await down();
  assert(await total.isChecked());
  await reply();
  const hit = await hitsInput();
  const after = await bounds();
  assert(await total.isChecked());
  if (session) await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  else await page.mouse.up();
  await settled(page);
  assert(hit, 'original press point must still hit Input before release');
  assert.deepEqual(after, before);
  assert(await input.isChecked());
  assert(await originalRange.isChecked());

  await input.focus();
  await page.keyboard.press('ArrowLeft');
  assert(await total.isChecked());
  await down();
  if (session) await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  else {
    await page.mouse.move(0, 0);
    await page.mouse.up();
  }
  await settled(page);
  assert(await total.isChecked());
  assert(await originalRange.isChecked());
}

const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: PHONES[0] });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  // A process on more than two cores, with a tenth of the memory.
  const busy = (message: string) => {
    const data = JSON.parse(message);
    if (data.type !== 'snapshot') return message;
    Object.assign(data.processes[0], { cpu: 234.5, memory: data.mem_total * 0.1234 });
    return JSON.stringify(data);
  };
  let held = false;
  const waiting: (() => void)[] = [];
  const open = new Map<string, WebSocketRoute>();
  for (const api of ['processes', 'files']) {
    await page.routeWebSocket(new RegExp(`/ws/${api}$`), async (socket) => {
      open.set(api, socket);
      if (held) await new Promise<void>((resolve) => waiting.push(resolve));
      const server = socket.connectToServer();
      if (api === 'processes') server.onMessage((message) => socket.send(busy(String(message))));
    });
  }
  const release = () => {
    held = false;
    for (const resolve of waiting.splice(0)) resolve();
  };

  await page.goto(`${url}/s/phone-views`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(
    page,
    async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return !!useStore.getState().config && useStore.getState().terminals.has(pane);
    },
    pane,
  );
  const openBrowser = (mode: 'process' | 'git', dir: string | null = null) =>
    page.evaluate(
      async ({ mode, dir, pane }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setFileBrowserOpen(true, dir, pane, mode);
      },
      { mode, dir, pane },
    );
  const header = page.locator('[data-loading-header]');
  const close = async (name: string) => {
    await page.getByRole('button', { name, exact: true }).click();
    await header.waitFor({ state: 'detached' });
  };

  for (const phone of PHONES) {
    const at = `at ${phone.width}px`;
    await page.setViewportSize(phone);

    await step(`the process viewer's header cuts nothing ${at}`, async () => {
      held = true;
      await openBrowser('process');
      const summary = page.locator('[data-process-summary]');
      const uncut = async (state: string) => {
        await settled(page);
        assert.deepEqual(await cutText(header), [], `${state} ${at}`);
        assert.equal(await header.getByText(/^sort:/).count(), 0, 'the column header shows the sort');
      };
      await summary.getByText('Connecting…', { exact: true }).waitFor();
      await uncut('connecting');
      const connecting = await header.boundingBox();
      release();
      await summary.getByText(/^load \d/).waitFor();
      await uncut('processes');
      const title = (await header.getByText('Processes', { exact: true }).boundingBox())!;
      assert((await summary.boundingBox())!.y >= title.y + title.height, 'the summary has its own line');
      if (phone.width === 390) assert.deepEqual(await header.boundingBox(), connecting, 'the header keeps its height');
      await page.keyboard.press('/');
      await page.keyboard.type('oodi');
      await header.getByText('Filter: oodi', { exact: true }).waitFor();
      await uncut('filtering');
      await page.keyboard.press('Escape');
      await header.getByText(/^Filter:/).waitFor({ state: 'detached' });
      // The most it holds: ports sorted by a column, with follow on.
      await page.keyboard.press('F');
      await header.getByText('follow', { exact: true }).waitFor();
      await page.keyboard.press('p');
      await page.locator('[data-port-list]').waitFor();
      await page.getByRole('button', { name: 'Sort by port', exact: true }).click();
      await header.getByRole('button', { name: 'Sort by listeners first' }).waitFor();
      await uncut('ports');
      await header.getByRole('button', { name: 'Sort by listeners first' }).click();
      await page.keyboard.press('p');
      await page.keyboard.press('F');
      await header.getByText('follow', { exact: true }).waitFor({ state: 'detached' });
      held = true;
      await open.get('processes')!.close();
      await summary.getByText('Reconnecting…', { exact: true }).waitFor();
      await uncut('reconnecting');
      release();
      await summary.getByText(/^load \d/).waitFor();
      await close('Close process viewer');
    });

    await step(`Git mode shows the current directory ${at}`, async () => {
      await openBrowser('git', repo);
      const branch = header.getByRole('button', { name: 'Branch changes', exact: true });
      // It appears with Git's status, taking room from the path.
      await branch.waitFor();
      const name = header.getByRole('navigation', { name: 'Current directory' }).getByText(DIRECTORY, { exact: true });
      const shown = () =>
        name.evaluate((name) => {
          const range = document.createRange();
          range.selectNodeContents(name);
          const text = range.getBoundingClientRect();
          let scroller = name.parentElement!;
          while (getComputedStyle(scroller).overflowX !== 'auto') scroller = scroller.parentElement!;
          const box = scroller.getBoundingClientRect();
          return text.width > 0 && text.left >= box.left - 0.5 && text.right <= box.right + 0.5;
        });
      await settled(page);
      await poll(shown, { message: `${DIRECTORY} is cut off beside Branch changes ${at}` });
      held = true;
      await open.get('files')!.close();
      await header.getByRole('status').getByText('Reconnecting…', { exact: true }).waitFor({ state: 'attached' });
      await settled(page);
      await poll(shown, { message: `${DIRECTORY} is cut off while reconnecting ${at}` });
      release();
      await header.getByText('Reconnecting…', { exact: true }).waitFor({ state: 'detached' });
      await close('Close file browser');
    });

    await step(`Usage is readable ${at}`, async () => {
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateFn('/usage');
      });
      await page.locator('[data-agent-chart]').first().waitFor();
      await settled(page);
      await expectChartLabels(at);
      expectUsageLayout(await usageLayout(page), at);
      await page.goBack();
      await page.locator('[data-agent-chart]').first().waitFor({ state: 'detached' });
    });
  }

  async function firstVisit(phone: typeof DESKTOP, touch: boolean, populated: boolean) {
    const at = `on a first visit at ${phone.width}px, ${touch ? 'touch' : 'mouse'}, ${populated ? 'populated' : 'empty'}`;
    await step(`Usage stays usable while plan limits load ${at}`, async () => {
      const fresh = await browser.newPage({
        viewport: phone,
        storageState: await context.storageState(),
        hasTouch: touch,
        colorScheme: touch ? 'dark' : 'light',
      });
      fresh.on('pageerror', (error) => errors.push(error.message));
      const reply = Promise.withResolvers<void>();
      const requested = fresh.waitForRequest('**/api/agent-limits');
      await fresh.route('**/api/agent-limits', async (route) => {
        await reply.promise;
        await route.fulfill({
          json: populated
            ? [
                {
                  agent: 'Codex',
                  plan: 'pro',
                  updated_at: Math.floor(Date.now() / 1000),
                  limits: [{ label: 'Weekly', percent: 20, resets_at: null, severity: 'normal' }],
                },
              ]
            : [],
        });
      });
      const loading = fresh.locator('[data-agent-limits-loading]');
      await fresh.goto(`${url}/usage`);
      await requested;
      await fresh.locator('[data-agent-chart]').first().waitFor();
      await loading.waitFor();
      await settled(fresh);
      const pending = await usageLayout(fresh);
      assert(pending.limitsLoading, 'plan limits are still loading');
      if (phone !== DESKTOP) expectUsageLayout(pending, `${at}, limits loading`);
      await usagePress(fresh, touch, async () => {
        reply.resolve();
        await loading.waitFor({ state: 'detached' });
        await settled(fresh);
        const loaded = await usageLayout(fresh);
        assert(!loaded.limitsLoading, 'plan limits have loaded');
        if (phone !== DESKTOP) expectUsageLayout(loaded, `${at}, loaded`);
        if (populated) assert.match(await fresh.locator('[data-agent-limit="Weekly"]').innerText(), /20% used/);
        else assert.equal(await fresh.locator('[data-agent-limits]').count(), 0);
      });

      if (!touch && !populated && phone !== DESKTOP) {
        const description = fresh.getByText(/^Running total over/);
        const rejects = async (style: string, message: RegExp) => {
          await description.evaluate((element, style) => element.setAttribute('style', style), style);
          const broken = await usageLayout(fresh);
          assert.throws(() => expectUsageLayout(broken, at), message);
          await description.evaluate((element) => element.removeAttribute('style'));
        };
        await rejects('max-width: 80px', /the description wraps/);
        await rejects('max-width: 200px', /the description takes several lines/);
        await rejects('position: relative; top: 20px', /the controls are beside the heading/);
        await rejects('visibility: hidden', /the description is not visible/);
        expectUsageLayout(await usageLayout(fresh), `${at}, restored`);
      }
      await fresh.close();
    });
  }

  for (const viewport of [...PHONES, DESKTOP]) {
    for (const touch of [false, true]) {
      await firstVisit(viewport, touch, false);
      await firstVisit(viewport, touch, true);
    }
  }

  /** Every chart's labels are 11px on screen, inside the chart, and apart. */
  async function expectChartLabels(at: string, count = 6) {
    const measure = () =>
      page.getByRole('img', { name: /, running total$/ }).evaluateAll((charts, count) =>
        charts.flatMap((chart) => {
          const svg = chart as SVGSVGElement;
          const name = svg.querySelector('title')!.textContent;
          const size = 11 * svg.getScreenCTM()!.a;
          const problems = Math.abs(size - 11) > 0.1 ? [`${name}: labels are ${size}px`] : [];
          const box = svg.getBoundingClientRect();
          const labels = [...svg.querySelectorAll('text')].map((text) => ({
            text: text.textContent,
            box: text.getBoundingClientRect(),
          }));
          if (labels.length !== count) problems.push(`${name}: ${labels.length} labels`);
          for (const [i, label] of labels.entries()) {
            if (label.box.left < box.left - 0.5 || label.box.right > box.right + 0.5)
              problems.push(`${name}: ${label.text} leaves the chart`);
            for (const other of labels.slice(i + 1))
              if (
                label.box.left < other.box.right + 4 &&
                other.box.left < label.box.right + 4 &&
                label.box.top < other.box.bottom &&
                other.box.top < label.box.bottom
              )
                problems.push(`${name}: ${label.text} touches ${other.text}`);
          }
          return problems;
        }), count,
      );
    let problems: string[] = [];
    await poll(async () => (problems = await measure()).length === 0, {
      message: () => `chart labels ${at}: ${problems.join(', ')}`,
    });
  }

  await step('chart labels keep their size when the window is resized', async () => {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn('/usage');
    });
    await page.locator('[data-agent-chart]').first().waitFor();
    for (const width of [390, DESKTOP.width, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      await expectChartLabels(`after resizing to ${width}px`);
    }
    await page.setViewportSize(PHONES[1]);
    const cost = page.locator('[data-agent-chart="Reported cost"]');
    for (const [added, total] of [
      [0.0123, '$0.0123'],
      [98.7531, '$98.7654'],
      [1234.5678, '$1,333.3332'],
    ] as const) {
      await reportCost(added);
      await cost.getByText(total, { exact: true }).last().waitFor();
      await expectChartLabels(`with a cost of ${total}`);
    }
    // Too narrow for three times, the middle one goes.
    const charts = page.locator('[data-agent-chart]');
    await charts.evaluateAll((all) => all.forEach((chart) => ((chart as HTMLElement).style.width = '200px')));
    await expectChartLabels('in a 200px chart', 5);
    await page.goBack();
    await page.locator('[data-agent-chart]').first().waitFor({ state: 'detached' });
  });

  await step('a three-digit CPU% keeps clear of the next column', async () => {
    // Between them these use each of the list's column layouts.
    for (const fontSize of [null, 24]) {
      if (fontSize) await command(page, { type: 'update_config', update: { font_size: fontSize } });
      for (const width of [320, 390, 800, 1440, 2200]) {
        await page.setViewportSize({ width, height: 900 });
        await openBrowser('process');
        const row = page.locator('[data-process-pid]', { hasText: '234.5%' });
        await row.waitFor();
        await settled(page);
        const gaps = await row.evaluate((row) => {
          const boxes = [...row.children].map((cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return { text: cell.textContent, box: range.getBoundingClientRect(), cell: cell.getBoundingClientRect() };
          });
          return boxes.flatMap(({ text, box }, i) =>
            text?.endsWith('%') ? [{ text, gap: boxes[i + 1].cell.left - box.right }] : [],
          );
        });
        assert(gaps.length > 0);
        for (const { text, gap } of gaps)
          assert(gap >= 4, `${text} is ${gap}px from the next column at ${width}px, font ${fontSize ?? 'default'}`);
        await close('Close process viewer');
      }
    }
  });

  await step('touch drawer and scrolling page hints in both orientations', async () => {
    const session = JSON.parse(await post('/api/sessions', { name: 'many' }));
    for (let i = 1; i < 7; i++) await command(page, { type: 'create_window', session_id: session.id });
    await post('/api/tasks', {
      title: 'Phone draft', body: '', repo, implementer: { cli: 'claude', model: null, effort: null }, draft: true,
    });
    const phone = await browser.newPage({
      hasTouch: true, viewport: PHONES[0], storageState: await context.storageState(), colorScheme: 'dark',
    });
    await phone.goto(url + '/usage');
    await phone.locator('[data-pages-view]').waitFor();
    await phone.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions.find((s: { id: string }) => s.id === id);
      const places = session.windows.map(({ id }: { id: string }) => ({ kind: 'window', id }));
      localStorage.setItem('oodi-recent', JSON.stringify(places));
      window.dispatchEvent(new Event('oodi-recent'));
    }, session.id);
    await step('opening the drawer under the mouse keeps footer tooltips closed', async () => {
      const mouse = await browser.newPage({
        viewport: { width: 700, height: 800 }, storageState: await phone.context().storageState(),
      });
      await mouse.goto(url + '/s/many');
      const sessionButton = mouse.getByRole('toolbar', { name: 'Terminal controls' })
        .getByRole('button', { name: 'many', exact: true });
      const nav = mouse.locator('dialog.btm-side-nav');
      const cpu = nav.getByRole('img', { name: /^CPU:/ });
      const quiet = async () => {
        await cpu.waitFor();
        await settled(mouse);
        await mouse.waitForTimeout(400); // absence: past the tooltip's 200ms hover delay
        assert.deepEqual(await mouse.getByRole('tooltip').allTextContents(), []);
      };
      await sessionButton.waitFor();
      await mouse.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setTailscale({ state: 'error', message: 'tailscale is not running' });
      });
      await sessionButton.click();
      await quiet();
      const animations = nav.getByRole('button', { name: /animations/ });
      assert(await animations.evaluate((el) => el.matches(':hover')), 'the drawer opened over the pointer');
      for (const control of [
        cpu, nav.getByRole('meter', { name: 'Memory' }), nav.getByRole('img', { name: /^Network:/ }),
        nav.getByRole('button', { name: 'Tailnet: not serving' }), nav.getByRole('button', { name: 'Settings' }),
        nav.getByRole('button', { name: 'Key bindings' }), nav.getByRole('button', { name: 'About oodi' }),
      ]) {
        const box = (await control.boundingBox())!;
        await mouse.keyboard.press('Escape');
        await nav.waitFor({ state: 'hidden' });
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        await mouse.mouse.move(point.x, point.y);
        await sessionButton.press('Enter');
        await quiet();
        assert(await control.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point),
          `pointer over ${control} at ${point.x}, ${point.y}`);
      }
      await mouse.mouse.move(600, 100);
      await cpu.hover();
      await mouse.getByRole('tooltip').filter({ hasText: /^CPU:/ }).waitFor();
      await mouse.close();
    });
    const menu = phone.locator('[data-pages-view]').getByRole('button', { name: 'Menu', exact: true });
    const drawer = phone.locator('dialog.btm-side-nav');
    const landscape = { width: 844, height: 390 };
    const hints = phone.locator('[data-page-hints]');
    const lastHint = async (key: string, confirmation: RegExp) => {
      const last = hints.locator('button').last();
      await hints.getByRole('button', { name: key, exact: true }).waitFor();
      await settled(phone);
      assert.equal(await last.getAttribute('aria-label'), key);
      const width = await hints.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
        return el.scrollLeft;
      });
      assert(width > 0, key);
      assert.deepEqual(await cutText(hints.locator(':scope > :last-child')), []);
      assert(await hit(last), key);
      await last.tap();
      const prompt = phone.getByRole('alertdialog', { name: confirmation });
      await prompt.getByRole('button', { name: 'Back', exact: true }).tap();
      await prompt.waitFor({ state: 'hidden' });
    };
    const hit = (target: Locator) => target.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return [1, height / 2, height - 1].every((y) => el.contains(document.elementFromPoint(left + width / 2, top + y)));
    });
    await menu.tap();
    await drawer.waitFor();
    await settled(phone);
    assert(await drawer.evaluate((el) => el.contains(document.activeElement)));
    const appearance = drawer.getByRole('button', { name: /^Appearance:/ });
    const tooltip = phone.getByRole('tooltip').filter({ hasText: 'Appearance' });
    assert.equal(await tooltip.count(), 0);
    // A tap with no prior pointer movement must still reveal the reading.
    const cpu = drawer.getByRole('img', { name: /^CPU:/ });
    const reading = phone.getByRole('tooltip').filter({ hasText: /^CPU:/ });
    await cpu.tap();
    await reading.waitFor();
    // The mouse that browsers emulate can leave the row. Only a press closes it.
    await phone.mouse.move(195, 300);
    await settled(phone);
    assert.equal(await reading.count(), 1);
    await drawer.getByText('Recent', { exact: true }).tap();
    await reading.waitFor({ state: 'hidden' });
    await cpu.tap();
    await reading.waitFor();
    await cpu.tap();
    await reading.waitFor({ state: 'hidden' });
    // A real mouse opens and closes it as before the taps.
    await cpu.hover();
    await reading.waitFor();
    await phone.mouse.move(195, 300);
    await reading.waitFor({ state: 'hidden' });
    const box = (await appearance.boundingBox())!;
    await drawer.getByRole('button', { name: 'Close navigation' }).tap();
    await drawer.waitFor({ state: 'hidden' });
    // A stationary mouse gets a synthetic enter when the drawer opens under it.
    await phone.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await menu.press('Enter');
    await appearance.waitFor();
    await settled(phone);
    await phone.waitForTimeout(400); // absence: past the tooltip's 200ms hover delay
    assert.equal(await tooltip.count(), 0);
    await drawer.locator('[data-recent-item]').last().focus();
    await phone.keyboard.press('Tab');
    await tooltip.waitFor();
    assert.match(await tooltip.innerText(), /Until restart or config reload/);
    assert(await appearance.evaluate((el) => el === document.activeElement));
    await phone.keyboard.press('Escape');
    await tooltip.waitFor({ state: 'hidden' });
    await phone.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    await waitForAsync(phone, () => document.activeElement?.getAttribute('aria-label') === 'Menu');
    await phone.setViewportSize(landscape);
    await menu.tap();
    const rows = drawer.locator('[data-recent-item]');
    await rows.nth(6).waitFor();
    await settled(phone);
    assert(await hit(rows.first()), 'first Recent link on opening');
    // Seven 44px rows don't fit on their side.
    await rows.last().scrollIntoViewIfNeeded();
    assert(await hit(rows.last()), 'seventh Recent link');
    await rows.first().scrollIntoViewIfNeeded();
    const first = await rows.first().boundingBox();
    await phone.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      for (const message of ['First', 'Second']) useStore.getState().showToast(message, 'error');
    });
    const dismiss = drawer.locator('[data-btm-dismiss-all]');
    await dismiss.waitFor();
    await settled(phone);
    // They may cover links, but leave them where they are.
    assert.deepEqual(await rows.first().boundingBox(), first);
    await dismiss.tap();
    await dismiss.waitFor({ state: 'hidden' });
    assert(await hit(rows.first()), 'first Recent link after the notifications');
    await phone.setViewportSize({ width: 844, height: 280 });
    await settled(phone);
    await rows.last().focus();
    await settled(phone);
    assert(await hit(rows.last()), 'focused Recent link');
    for (const size of [PHONES[0], { width: 844, height: 280 }, { width: 599, height: 390 }, landscape]) {
      await phone.setViewportSize(size);
      await settled(phone);
      assert(await rows.last().evaluate((el) => el === document.activeElement));
      assert(await hit(rows.last()), `focused Recent link at ${size.width}×${size.height}`);
    }
    await drawer.locator('[data-nav-page="tasks"]').tap();
    await phone.waitForURL(/\/tasks$/);
    await lastHint('d: delete', /Delete draft/);
    await phone.setViewportSize(PHONES[0]);
    await settled(phone);
    const create = (kind: string) => phone.getByRole('button', { name: `New ${kind}`, exact: true }).first();
    assert(await hit(create('task')));
    const filter = phone.locator('[data-page-filter] input');
    const clear = phone.getByRole('button', { name: 'Clear filter', exact: true });
    await filter.fill('absent');
    await clear.waitFor();
    await settled(phone);
    assert(await hit(clear));
    await clear.tap();
    const task = phone.locator('[data-task-row]').first();
    await task.tap();
    const back = phone.locator('[data-page-action="tasks-back"]');
    await back.getByText('All tasks').tap();
    await task.waitFor();
    await phone.getByRole('radio', { name: 'Timeline' }).tap();
    const bar = phone.locator('[data-timeline-row-button]').first();
    await bar.tap();
    await back.getByText('Timeline').tap();
    await bar.waitFor();
    await phone.getByRole('radio', { name: 'List', exact: true }).tap();
    for (const kind of ['epic', 'workspace']) {
      await menu.tap();
      await drawer.locator(`[data-nav-page="${kind}s"]`).tap();
      await phone.getByRole('heading', { name: `No ${kind}s yet` }).waitFor();
      await settled(phone);
      assert(await hit(create(kind)));
    }
    await phone.close();
  });

  await step('Menu shows the live session and window above the keyboard and after rotation', async () => {
    const { id: session_id, pane_id } = JSON.parse(await post('/api/sessions', { name: 'acme-api' }));
    await command(page, { type: 'rename_window', session_id, name: 'dev' });
    await page.setViewportSize({ width: 767, height: 900 });
    await page.goto(url + '/s/acme-api');
    const status = page.getByRole('toolbar', { name: 'Terminal controls' });
    await status.getByRole('button', { name: 'acme-api', exact: true }).waitFor();
    assert.equal(await status.getByRole('group', { name: 'Windows' }).locator('[aria-current="true"]').innerText(), '0 · dev');
    assert.equal(await page.locator('[data-phone-dock]').count(), 0);
    const phone = await browser.newPage({
      hasTouch: true, viewport: PHONES[0], storageState: await context.storageState(), colorScheme: 'dark',
    });
    await phone.goto(url + '/s/acme-api');
    const dock = phone.locator('[data-phone-dock]');
    const menu = dock.getByRole('button', { name: /^Menu, session / });
    const map = dock.getByRole('navigation', { name: 'Panes' });
    const location = async (session: string, window: string, long = false) => {
      await dock.getByRole('button', { name: `Menu, session ${session}, window ${window}`, exact: true }).waitFor();
      await settled(phone);
      for (const name of [session, window]) {
        const label = menu.getByText(name, { exact: true });
        assert(await label.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth &&
            el.closest('button')!.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }), name);
      }
      assert.equal((await cutText(menu)).length, long ? 2 : 0);
    };
    const toolbar = dock.getByRole('toolbar', { name: 'Quick actions' });
    await menu.waitFor();
    const setActions = async (count: number) => {
      await phone.evaluate(async (count) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.setState({
          config: { ...useStore.getState().config, chat_agents: count >= 12 ? ['claude'] : [], multipass: count >= 13 },
          tailscale: count === 14 ? { state: 'serving', url: location.origin } : null,
        });
      }, count);
    };
    for (const split of [false, true]) {
      if (split) {
        await post(`/api/panes/${pane_id}/split`, { direction: 'right' });
        await map.waitFor();
      }
      const checkDock = async (count: number, width: number, height: number) => {
        await setActions(count);
        const size = { width, height: width === 844 ? 390 : 844 };
        await phone.setViewportSize(size);
        await phone.waitForFunction(({ width, height }) => {
          const shell = document.querySelector('[data-app-shell]');
          return shell?.clientWidth === width && shell.clientHeight === height;
        }, size);
        await location('acme-api', 'dev');
        const at = `${count} buttons at ${width}px, split=${split}`;
        const buttons = await toolbar.getByRole('button').evaluateAll((buttons) =>
          buttons.map((button) => button.getBoundingClientRect().toJSON()),
        );
        assert.equal(buttons.length, count, at);
        assert(buttons.every((b) => b.width >= 44 && b.height === 44 && b.left >= 0 && b.right <= width), at);
        assert.equal(await map.isVisible(), split, at);
        assert.equal((await dock.boundingBox())!.height, height, at);
        if (width === 844) {
          for (let i = 1; i < count; i++) assert.equal(buttons[i].left - buttons[i - 1].right, 4, at);
          if (split && count <= 13) assert.equal((await map.boundingBox())!.width, 160, at);
        }
      };
      await checkDock(12, 320, split ? 170 : 122);
      await checkDock(14, 375, split ? 170 : 122);
      await checkDock(12, 390, 122);
      await checkDock(13, 390, split ? 170 : 122);
      for (const count of [11, 12, 14, 13]) await checkDock(count, 844, 74);
      if (!split) {
        await command(phone, { type: 'rename_session', session_id, name: 'customer-dashboard' });
        await command(phone, { type: 'rename_window', session_id, name: 'storybook-visual' });
        await location('customer-dashboard', 'storybook-visual');
        await command(phone, { type: 'rename_window', session_id, name: 'dev' });
        await command(phone, { type: 'rename_session', session_id, name: 'acme-api' });
      }
    }
    await menu.getByText('dev').tap();
    const drawer = phone.locator('dialog.btm-side-nav');
    await drawer.getByRole('button', { name: 'Close navigation' }).tap();
    await drawer.waitFor({ state: 'hidden' });
    await phone.emulateMedia({ colorScheme: 'light' });
    // At this keyboard height 12 actions fit in two rows. A thirteenth needs three.
    await phone.setViewportSize({ width: 390, height: 300 });
    await map.waitFor({ state: 'detached' });
    await setActions(12);
    await map.waitFor();
    await location('acme-api', 'dev');
    assert.equal((await dock.boundingBox())!.height, 122);
    // A Tailnet update changes the count without reloading config and refocusing the terminal.
    const tailnet = async (available: boolean) => {
      await phone.evaluate(async (available) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setTailscale(available ? { state: 'serving', url: location.origin } : null);
      }, available);
    };
    await tailnet(true);
    await map.waitFor({ state: 'detached' });
    const keys = dock.getByRole('button', { name: 'Keys', exact: true });
    await keys.tap();
    await location('acme-api', 'dev');
    const compactKeys = await keys.elementHandle();
    await compactKeys.focus();
    await tailnet(false);
    await location('acme-api', 'dev');
    assert(await compactKeys.evaluate((button) => button.isConnected && document.activeElement === button));
    await phone.setViewportSize({ width: 390, height: 464 });
    await map.waitFor();
    await location('acme-api', 'dev');
    assert.equal((await dock.boundingBox())!.height, 232);
    await phone.setViewportSize({ width: 390, height: 300 });
    await map.waitFor({ state: 'detached' });
    await location('acme-api', 'dev');
    assert.equal((await dock.boundingBox())!.height, 54);
    const session = 'customer-onboarding-dashboard-experiments';
    const window = 'storybook-and-visual-regression';
    await command(phone, { type: 'create_window', session_id });
    await command(phone, { type: 'rename_window', session_id, name: window });
    await command(phone, { type: 'rename_session', session_id, name: session });
    await location(session, window, true);
    await command(phone, { type: 'switch_window', session_id, index: 0 });
    await command(phone, { type: 'rename_session', session_id, name: 'work' });
    await location('work', 'dev');
    const other = JSON.parse(await post('/api/sessions', { name: 'docs' }));
    await command(phone, { type: 'rename_window', session_id: other.id, name: 'site' });
    await phone.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn('/s/docs');
    });
    await menu.getByText('site', { exact: true }).waitFor();
    await location('docs', 'site');
    await phone.close();
  });

  assert.deepEqual(errors, []);
  console.log('PASS Usage, the process viewer, and Git mode fit phones');
} finally {
  await browser.close();
  rmSync(temp, { recursive: true, force: true });
}
