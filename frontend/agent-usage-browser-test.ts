/** Run with `bun browser-test-stack.ts agent-usage-browser-test.ts`. */
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { pageHints, expectActionKeys, expectSectionRing, launchBrowser, poll, pressKey, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token);
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const post = async (path: string, data: unknown) => {
  const response = await fetch(`${url}${path}`, { method: 'POST', headers, body: JSON.stringify(data) });
  assert(response.ok, `${path}: ${response.status} ${await response.text()}`);
};
const create = async (name: string) => {
  const response = await fetch(`${url}/api/sessions`, { method: 'POST', headers, body: JSON.stringify({ name }) });
  assert(response.ok);
  return (await response.json()).pane_id as string;
};
const codex = await create('usage-codex');
const claude = await create('usage-claude');
await post(`/api/panes/${codex}/agent-status`, { state: 'working', agent: 'codex' });
const attr = (key: string, value: string | number) => ({
  key,
  value: typeof value === 'string' ? { stringValue: value } : { doubleValue: value },
});
const now = Math.floor(Date.now() / 60000) * 60;
const nanos = (seconds: number) => String(BigInt(seconds) * 1_000_000_000n);
const logs = Array.from({ length: 20 }, (_, i) => ({
  timeUnixNano: nanos(now - (19 - i) * 60),
  body: { stringValue: 'private test content' },
  attributes: [
    attr('event.name', 'codex.sse_event'),
    attr('event.kind', 'response.completed'),
    attr('model', 'codex-test'),
    attr('input_token_count', 1000 + (i % 5) * 500),
    attr('output_token_count', 100 + (i % 3) * 100),
    attr('cached_token_count', 500),
  ],
}));
const metrics = ['input', 'output', 'cacheRead'].map((kind, j) => ({
  name: 'claude_code.token.usage',
  sum: {
    isMonotonic: true,
    aggregationTemporality: 1,
    dataPoints: Array.from({ length: 20 }, (_, i) => ({
      startTimeUnixNano: nanos(now - (20 - i) * 60),
      timeUnixNano: nanos(now - (19 - i) * 60),
      asDouble: [800, 200, 500][j],
      attributes: [attr('type', kind), attr('model', 'claude-test')],
    })),
  },
}));
// The real endpoint, whose result depends on the machine's logins.
const realLimits = await fetch(`${url}/api/agent-limits`, { headers });
assert(realLimits.ok, `agent limits: ${realLimits.status}`);
assert(Array.isArray(await realLimits.json()));
assert.equal((await fetch(`${url}/api/agent-limits`)).status, 401);
const limitsNow = Date.now() / 1000;
let limitReads = 0;
let limitsHeld: Promise<void> = Promise.resolve();
let limitsFail = false;
// `age` is seconds before the reply, which turns it into `updated_at`.
type LimitsFixture = { agent: string; age: number; refreshing?: boolean; [key: string]: unknown };
let limitsReply: LimitsFixture[] = [
  {
    cli: 'claude',
    agent: 'Claude Code',
    plan: 'max',
    age: 0,
    limits: [
      { type: 'session', label: 'Current session', percent: 20.4, resets_at: limitsNow + 3600, severity: 'normal' },
      { type: 'weekly', label: 'Current week', percent: 85, resets_at: limitsNow + 5 * 86400, severity: 'warning' },
      { type: 'model', label: 'Current week (Fable)', percent: 100, resets_at: null, severity: 'critical' },
    ],
  },
  {
    cli: 'codex',
    agent: 'Codex',
    plan: 'prolite',
    age: 0,
    limits: [{ type: 'weekly', label: 'Weekly', percent: 6.999999999999995, resets_at: limitsNow + 1800, severity: 'normal' }],
  },
];
const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await context.route('**/api/agent-limits', async (route) => {
  limitReads += 1;
  // Replies hold the limits of when they were asked for, as the server's do.
  const reply = limitsReply;
  await limitsHeld;
  if (limitsFail) return route.fulfill({ status: 500 });
  const now = Date.now() / 1000;
  return route.fulfill({
    json: reply.map(({ age, refreshing = false, ...agent }) => ({ ...agent, updated_at: now - age, refreshing })),
  });
});
await context.addInitScript(() => {
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args) {
      const socket = new target(...(args as [string, string[]?]));
      if (socket.url.includes('/ws/control')) (window as any).__controlSocket = socket;
      return socket;
    },
  });
});
const errors: string[] = [];
const holdLimits = () => {
  let release = () => {};
  limitsHeld = new Promise((resolve) => (release = resolve));
  return release;
};
const hintsOf = pageHints;
// Only the first page logs in; later pages share its cookie.
let loggedIn = false;
const prepare = async (page: Page) => {
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/usage-codex`);
  if (!loggedIn) {
    loggedIn = true;
    await page.getByLabel('Access token').fill(token);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
  }
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().controlConnectionState === 'connected';
  });
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn('/usage');
  });
};

try {
  const page = await context.newPage();
  const releaseLimits = holdLimits();
  await prepare(page);
  // The first read shows it is pending.
  await page.locator('[data-agent-limits-loading]').waitFor();
  assert.equal(await page.locator('[data-agent-limits]').count(), 0);
  // Nothing to reach yet: no Down into the controls.
  await settled(page);
  assert(!(await hintsOf(page)).includes('down: controls'), `${await hintsOf(page)}`);
  await expectActionKeys(page);
  releaseLimits();
  // Chromium limits spread arguments; a full day across the pane limit must fit.
  const slots = await page.evaluate(async () => {
    const { emptyUsage, modelSlots } = await import('/src/lib/agentUsage.ts' as string);
    const telemetry = (model: string, timestamps: number[]) => ({
      models: [
        {
          agent: 'codex',
          model,
          totals: emptyUsage(),
          buckets: timestamps.map((timestamp) => ({ timestamp, usage: emptyUsage() })),
        },
      ],
    });
    const day = Array.from({ length: 1440 }, (_, i) => 6000 + i * 60);
    const panes = [...Array.from({ length: 128 }, () => telemetry('a', day)), telemetry('b', [5940])];
    return [...modelSlots(panes)];
  });
  assert.deepEqual(slots, [
    ['codex\0b', 0],
    ['codex\0a', 1],
  ]);
  await page.getByRole('heading', { name: 'No usage received yet' }).waitFor();
  for (const command of ['oodi claude', 'oodi codex', 'oodi agy', 'oodi grok', 'oodi opencode', 'oodi copilot']) {
    await page.getByText(command, { exact: true }).waitFor();
  }
  // Limits don't depend on telemetry, and rows keep their order and grade.
  await page.locator('[data-agent-limits]').waitFor();
  assert.deepEqual(
    await page
      .locator('[data-agent-limit]')
      .evaluateAll((rows) =>
        rows.map((row) => [row.getAttribute('data-agent-limit'), row.getAttribute('data-severity')]),
      ),
    [
      ['Current session', 'normal'],
      ['Current week', 'warning'],
      ['Current week (Fable)', 'critical'],
      ['Weekly', 'normal'],
    ],
  );
  // Each agent's full-color logo is decorative beside its name.
  for (const [agent, color] of [
    ['Claude Code', '#D97757'],
    ['Codex', '#7A9DFF'],
  ]) {
    const logo = page.locator(`[data-agent-limit-agent="${agent}"] [data-agent-limit-logo][aria-hidden="true"]`);
    assert.equal(await logo.count(), 1, `${agent} logo`);
    assert((await logo.evaluate((svg) => svg.outerHTML)).includes(color), `${agent} logo color`);
  }
  const session = page.locator('[data-agent-limit="Current session"]');
  assert.match(await session.innerText(), /20% used/);
  const reading = session.getByRole('progressbar', { name: 'Current session' });
  assert.equal(await reading.getAttribute('aria-valuenow'), '20.4');
  assert.equal(await reading.getAttribute('aria-valuetext'), '20.4% used');
  const weeklyReading = page.locator('[data-agent-limit="Weekly"]').getByRole('progressbar', { name: 'Weekly' });
  assert.equal(await weeklyReading.getAttribute('aria-valuenow'), '6.999999999999995');
  assert.equal(await weeklyReading.getAttribute('aria-valuetext'), '7% used');
  assert.match(await weeklyReading.innerText(), /7% used/);
  assert.match(await session.innerText(), /Resets in (59m|1h 0m)/);
  assert.match(await page.locator('[data-agent-limit="Current week"]').innerText(), /Resets (?!in )/);
  assert.doesNotMatch(await page.locator('[data-agent-limit="Current week (Fable)"]').innerText(), /Resets/);
  assert.equal(await page.locator('[data-agent-limit-agent="Claude Code"] [data-agent-limit-stale]').count(), 0);
  assert.equal(await page.locator('[data-agent-limit-agent="Codex"] [data-agent-limit-stale]').count(), 0);
  assert.equal(await page.locator('[data-agent-limits-loading]').count(), 0);
  assert.equal(limitReads, 1);
  // The limits' info tip is a control to go to.
  assert((await hintsOf(page)).includes('down: controls'));
  await expectActionKeys(page);
  // On a short screen the empty state scrolls below the limits instead of covering them.
  for (const viewport of [
    { width: 375, height: 667 },
    { width: 320, height: 568 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    const panel = await page.locator('[data-agent-limits]').boundingBox();
    const title = await page.getByRole('heading', { name: 'No usage received yet' }).boundingBox();
    assert(panel && title);
    assert(panel.y + panel.height <= title.y, `empty state overlaps limits at ${viewport.width}x${viewport.height}`);
    const note = page.getByText('Usage history covers');
    await note.scrollIntoViewIfNeeded();
    const box = await note.boundingBox();
    assert(box && box.y + box.height <= viewport.height, `empty state clipped at ${viewport.width}x${viewport.height}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Without a subscription there is nothing to show.
  const saved = limitsReply;
  limitsReply = [];
  await page.locator('a[data-nav-page="live"]').click();
  await page.locator('a[data-nav-page="usage"]').click();
  await page.getByRole('heading', { name: 'No usage received yet' }).waitFor();
  await waitForAsync(page, () => document.querySelector('[data-agent-limits]') === null);
  assert.equal(limitReads, 2);
  assert.equal(await page.getByRole('group', { name: 'Plan limits', exact: true }).count(), 0);
  limitsReply = saved;
  await page.locator('a[data-nav-page="live"]').click();
  await page.locator('a[data-nav-page="usage"]').click();
  await page.locator('[data-agent-limits]').waitFor();
  // Reopening keeps the last limits while it reads again.
  const releaseReopen = holdLimits();
  await page.locator('a[data-nav-page="live"]').click();
  await page.locator('a[data-nav-page="usage"]').click();
  await page.locator('[data-agent-limits]').waitFor();
  assert.equal(await page.locator('[data-agent-limits-loading]').count(), 0);
  releaseReopen();
  // Reopening after a while shows old limits, then the fresh ones the server read meanwhile, well before a full poll.
  const codexLimits = limitsReply[1];
  limitsReply = [limitsReply[0], { ...codexLimits, age: 600, refreshing: true }];
  await page.locator('a[data-nav-page="live"]').click();
  await page.locator('a[data-nav-page="usage"]').click();
  await page.locator('[data-agent-limit-agent="Codex"] [data-agent-limit-stale]').waitFor();
  const staleReads = limitReads;
  limitsReply = [
    limitsReply[0],
    {
      ...codexLimits,
      limits: [{ type: 'weekly', label: 'Weekly', percent: 9, resets_at: limitsNow + 1800, severity: 'normal' }],
    },
  ];
  await page.locator('[data-agent-limit="Weekly"]', { hasText: '9% used' }).waitFor({ timeout: 30_000 });
  assert.equal(await page.locator('[data-agent-limit-stale]').count(), 0);
  assert(limitReads > staleReads);
  // A reply from before the tab was hidden doesn't replace a newer one that came first.
  const weekly = (percent: number) => [
    limitsReply[0],
    {
      ...codexLimits,
      limits: [{ type: 'weekly', label: 'Weekly', percent, resets_at: limitsNow + 1800, severity: 'normal' }],
    },
  ];
  const setHidden = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  limitsReply = weekly(7);
  const releaseEarlier = holdLimits();
  const earlierReads = limitReads;
  await setHidden(false);
  await poll(() => limitReads > earlierReads);
  limitsHeld = Promise.resolve();
  limitsReply = weekly(10);
  await setHidden(true);
  await setHidden(false);
  await page.locator('[data-agent-limit="Weekly"]', { hasText: '10% used' }).waitFor();
  const earlier = page.waitForResponse((response) => response.url().includes('/api/agent-limits'));
  releaseEarlier();
  await earlier;
  await settled(page);
  assert.match(await page.locator('[data-agent-limit="Weekly"]').innerText(), /10% used/);
  await page.evaluate(() => delete (document as { hidden?: boolean }).hidden);
  // A failed first read stops showing it is pending.
  const failing = await context.newPage();
  limitsFail = true;
  await prepare(failing);
  await waitForAsync(failing, () => document.querySelector('[data-agent-limits-loading]') === null);
  assert.equal(await failing.locator('[data-agent-limits]').count(), 0);
  limitsFail = false;
  await failing.close();
  // Polls once a minute while Usage shows in a visible tab, and after a stalled request.
  const timed = await context.newPage();
  await timed.clock.install();
  let reads = 0;
  await timed.route('**/api/agent-limits', (route) => {
    const [row] = weekly(++reads).slice(1);
    return route.fulfill({ json: [{ ...row, updated_at: Date.now() / 1000, refreshing: false }] });
  });
  await prepare(timed);
  const weeklyAt = (percent: number) => timed.locator('[data-agent-limit="Weekly"]', { hasText: `${percent}% used` });
  await weeklyAt(1).waitFor();
  await timed.clock.fastForward(45_000);
  await settled(timed);
  assert.equal(reads, 1);
  await timed.clock.fastForward(15_000);
  await weeklyAt(2).waitFor();
  await timed.locator('a[data-nav-page="live"]').click();
  await weeklyAt(2).waitFor({ state: 'hidden' });
  await timed.clock.fastForward(310_000);
  await settled(timed);
  assert.equal(reads, 2, 'read with Usage closed');
  await timed.locator('a[data-nav-page="usage"]').click();
  await weeklyAt(3).waitFor();
  const stalled = Promise.withResolvers<void>();
  await timed.route('**/api/agent-limits', () => stalled.resolve(), { times: 1 });
  await timed.clock.fastForward(60_000);
  await stalled.promise;
  await timed.clock.fastForward(60_000);
  await weeklyAt(4).waitFor();
  await timed.close();
  const aboutLimits = page.getByRole('button', { name: 'About plan limits' });
  await aboutLimits.focus();
  assert(await aboutLimits.evaluate((button) => button === document.activeElement));
  await post(`/api/panes/${codex}/telemetry/v1/logs`, { resourceLogs: [{ scopeLogs: [{ logRecords: logs }] }] });
  await post(`/api/panes/${claude}/telemetry/v1/metrics`, { resourceMetrics: [{ scopeMetrics: [{ metrics }] }] });
  await post(`/api/panes/${claude}/telemetry/v1/metrics`, {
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
                      startTimeUnixNano: nanos(now - 1200),
                      timeUnixNano: nanos(now),
                      asDouble: 0.25,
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
  await page.getByRole('table', { name: 'Agent usage by pane' }).waitFor();
  await waitForAsync(page, () => document.querySelectorAll('[data-agent-chart]').length === 4);
  assert(await aboutLimits.evaluate((button) => button === document.activeElement), 'first telemetry moved focus');
  assert.equal(await page.locator('[data-usage-total="Tokens"]').textContent(), '73.9K');
  assert.match((await page.locator('[data-usage-total="Reported cost"]').textContent()) ?? '', /0\.25/);
  await page.keyboard.press('Shift');
  const usageSection = page.locator('[data-page-section="usage"]');
  for (const width of [500, 900, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await usageSection.focus();
    await expectSectionRing(page, 'usage');
    const clear = await usageSection.evaluate((scroller) => {
      const box = scroller.parentElement!.getBoundingClientRect();
      const y = box.top + box.height / 2;
      return (
        scroller.scrollWidth === scroller.clientWidth &&
        [box.left - 7, box.right + 7].every((x) => !document.elementsFromPoint(x, y).includes(scroller))
      );
    });
    assert(clear, 'Usage overflows its focus ring at ' + width);
  }
  // Home can interrupt PageDown mid-scroll and leave the section partway down.
  const scroll = await usageSection.evaluateHandle((el) => {
    const state = { ended: false };
    el.addEventListener(
      'scrollend',
      () => {
        state.ended = true;
      },
      { once: true },
    );
    return state;
  });
  await page.keyboard.press('PageDown');
  await poll(() => scroll.evaluate((state) => state.ended), { message: 'PageDown did not finish scrolling Usage' });
  assert(await usageSection.evaluate((el) => el.scrollTop > 0), 'PageDown did not scroll Usage');
  await page.keyboard.press('Home');
  await poll(() => usageSection.evaluate((el) => el.scrollTop === 0), { message: 'Home did not scroll Usage' });
  // At this height the first chart is partly visible. Let focus reveal its outline.
  await page.setViewportSize({ width: 1440, height: 700 });
  await settled(page);
  const chart = usageSection.getByRole('img', { name: /, running total$/ }).first();
  await chart.focus();
  assert(
    await chart.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const scroller = el.closest('[data-page-section="usage"]')!;
      const bounds = scroller.getBoundingClientRect();
      return (
        el.matches(':focus-visible') &&
        Math.round(box.top - bounds.top) >= 4 &&
        Math.round(bounds.bottom - box.bottom) >= 4 &&
        box.left - bounds.left >= 4 &&
        bounds.right - box.right >= 4 &&
        document.elementsFromPoint(box.left - 3, box.top + box.height / 2).includes(scroller)
      );
    }),
    'Usage clips the focused chart',
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Tab moves on from a Usage control, while the Tab hint still changes the view.
  const selectedView = () => page.locator('[data-nav-page][aria-current="page"]').getAttribute('data-nav-page');
  await page.getByRole('radio', { checked: true }).first().click();
  await page.keyboard.press('Tab');
  assert.equal(await selectedView(), 'usage');
  // The navigation tooltip takes Escape until it finishes closing.
  await page.locator('[role="tooltip"]:popover-open').waitFor({ state: 'detached' });
  // Esc gives the keyboard back to the view, whose Tab hint changes the page.
  await page.keyboard.press('Escape');
  await settled(page);
  for (const next of ['resources', 'recent-windows', 'needs-you', 'epics', 'tasks', 'workspaces', 'live', 'usage']) {
    await page.locator('[data-page-hints]').getByText('next page', { exact: true }).click();
    assert.equal(await selectedView(), next);
  }
  await page.getByRole('table', { name: 'Agent usage by pane' }).waitFor();
  // Re-exporting the same batch leaves totals unchanged.
  await post(`/api/panes/${codex}/telemetry/v1/logs`, { resourceLogs: [{ scopeLogs: [{ logRecords: logs }] }] });
  assert.equal(await page.locator('[data-usage-total="Tokens"]').textContent(), '73.9K');
  await page.getByRole('button', { name: /usage-codex \/ / }).click();
  await page.getByRole('heading', { level: 2, name: /usage-codex/ }).waitFor();
  assert.equal(await page.locator('[data-usage-total="Reported cost"]').textContent(), 'Unavailable');
  await page.getByRole('button', { name: 'All agents', exact: true }).click();
  await page.getByRole('radio', { name: '15 min', exact: true }).click();
  assert.notEqual(await page.locator('[data-usage-total="Tokens"]').textContent(), '73.9K');
  await page.getByRole('radio', { name: '1 hour', exact: true }).click();
  assert.equal(await page.locator('[data-usage-total="Tokens"]').textContent(), '73.9K');
  await page.getByRole('radio', { name: '24 hours', exact: true }).click();
  assert.equal(await page.locator('[data-usage-total="Tokens"]').textContent(), '73.9K');
  await page.getByRole('img', { name: 'Tokens, running total' }).waitFor();
  // Higher values are lower on the chart.
  const rising = await page.evaluate(() =>
    [...document.querySelectorAll<SVGPolylineElement>('[data-agent-chart] polyline')].map((line) => {
      const ys = line
        .getAttribute('points')!
        .split(' ')
        .map((point) => Number(point.split(',')[1]));
      return {
        line: line.dataset.line,
        neverFalls: ys.every((y, i) => i === 0 || y <= ys[i - 1]),
        rises: ys[ys.length - 1] < ys[0],
      };
    }),
  );
  assert(
    rising.every((line) => line.neverFalls && line.rises),
    `charts must only rise: ${JSON.stringify(rising)}`,
  );
  const linesOf = (chart: string, target = page) =>
    target
      .locator(`[data-agent-chart="${chart}"] polyline`)
      .evaluateAll((lines) => lines.map((line) => (line as SVGPolylineElement).dataset.line));
  // Each model gets a line, with a total beside them.
  assert.deepEqual(await linesOf('Tokens'), ['Total', 'codex-test', 'claude-test']);
  assert.deepEqual(await linesOf('Completed requests'), ['codex-test']);
  assert.deepEqual(await linesOf('Tool calls'), []);
  assert.deepEqual(await linesOf('Reported cost'), ['claude-test']);
  // The token type changes only the tokens chart.
  await page.getByRole('radio', { name: 'Cached', exact: true }).click();
  const cachedEnd = await page.getByRole('img', { name: 'Tokens, running total' }).locator('desc').textContent();
  assert.match(cachedEnd ?? '', /codex-test: 10K/);
  await page.getByRole('radio', { name: 'Total', exact: true }).click();
  // Every model is listed, most tokens first, with its share.
  const rows = await page.getByRole('table', { name: 'Agent usage by model' }).locator('tbody tr').allInnerTexts();
  assert.equal(rows.length, 2);
  assert.match(rows[0], /codex-test[\s\S]*59\.4%/);
  assert.match(rows[1], /claude-test[\s\S]*40\.6%/);
  // Filtering to a pane keeps a model's color.
  const stroke = (name: string) =>
    page.locator(`[data-agent-chart="Tokens"] polyline[data-line="${name}"]`).getAttribute('stroke');
  const codexColor = await stroke('codex-test');
  await page.getByRole('button', { name: /usage-codex \/ / }).click();
  await page.getByRole('heading', { level: 2, name: /usage-codex/ }).waitFor();
  assert.deepEqual(await linesOf('Tokens'), ['codex-test']);
  assert.equal(await stroke('codex-test'), codexColor);
  await page.getByRole('button', { name: 'All agents', exact: true }).click();
  await step('keys', async () => {
    const view = page.locator('[data-pages-view]');
    const press = (key: string) => pressKey(page, key);
    const hinted = () => hintsOf(page);
    const focusName = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return 'body';
        return `${el.getAttribute('role') ?? el.tagName.toLowerCase()} ${el.getAttribute('aria-label') || el.textContent?.trim()}`;
      });
    const inView = () => view.evaluate((el) => el === document.activeElement);
    // The cleared filter's button went away: the control now in its place has focus.
    assert.equal(await focusName(), 'radio Total');
    // The Usage binding keeps the page; Esc in the controls gives the keyboard back to the view.
    await press('Control+a');
    await press('u');
    assert.equal(await selectedView(), 'usage');
    await press('Escape');
    assert(await inView(), `focus on ${await focusName()}`);
    const heading = async () => (await view.getByRole('heading', { level: 2 }).textContent())?.trim();
    const checked = (group: string) =>
      page.getByRole('radiogroup', { name: group }).getByRole('radio', { checked: true }).textContent();
    const tokens = () => page.locator('[data-usage-total="Tokens"]').textContent();

    // From the view: the filters, the range, and the way into the controls.
    assert.equal(await checked('Usage time range'), '24 hours');
    assert.deepEqual(await hinted(), [
      'tab: next page',
      'down: controls',
      'm: filter by model',
      'a: filter by agent',
      '[: shorter',
      't: token type',
    ]);
    await expectActionKeys(page);
    // A press on a number in a table that fits leaves the section in charge of the keyboard.
    for (const name of ['Agent usage by model', 'Agent usage by pane']) {
      const number = page.getByRole('table', { name }).getByRole('cell').nth(1);
      for (const key of ['Tab', 'ArrowDown']) {
        await number.click();
        await settled(page);
        assert((await hinted()).includes('down: controls'), `${name}: ${await hinted()}`);
        await press(key);
        assert.equal(await selectedView(), 'usage');
        assert.equal(await focusName(), 'radio Total');
      }
    }
    await press('Escape');
    for (const range of ['8 hours', '1 hour', '15 min']) {
      await press('[');
      assert.equal(await checked('Usage time range'), range);
    }
    assert(!(await hinted()).includes('[: shorter'), 'no shorter range than 15 min');
    await press('[');
    assert.equal(await checked('Usage time range'), '15 min');
    for (const range of ['1 hour', '8 hours', '24 hours']) {
      await press(']');
      assert.equal(await checked('Usage time range'), range);
    }
    assert(!(await hinted()).includes(']: longer'), 'no longer range than 24 hours');
    assert.equal(await tokens(), '73.9K');

    // m cycles the models, most tokens first, then all again.
    await press('m');
    assert.equal(await heading(), 'All agents · codex-test');
    assert.deepEqual(await linesOf('Tokens'), ['codex-test']);
    assert.notEqual(await tokens(), '73.9K');
    assert.equal(await page.locator('[data-usage-model="codex-test"] button[aria-pressed="true"]').count(), 1);
    let keys = await hinted();
    for (const key of ['m: next model', 'esc: show all']) assert(keys.includes(key), `${key} in ${keys}`);
    assert((await expectActionKeys(page)).includes('usage-model'));
    await press('m');
    assert.equal(await heading(), 'All agents · claude-test');
    assert.deepEqual(await linesOf('Tokens'), ['claude-test']);
    await press('m');
    assert.equal(await heading(), 'All agents');
    assert.equal(await tokens(), '73.9K');

    // a cycles the open panes, then all again.
    const agents: string[] = [];
    for (let i = 0; i < 2; i++) {
      await press('a');
      const name = (await heading()) ?? '';
      assert.match(name, /^usage-(codex|claude) \//);
      agents.push(name.split(' ')[0]);
      assert(await page.getByRole('button', { name: 'All agents', exact: true }).isVisible());
      assert((await expectActionKeys(page)).includes('usage-agent'));
    }
    assert.deepEqual(agents.sort(), ['usage-claude', 'usage-codex']);
    assert((await hinted()).includes('a: next agent'));
    await press('a');
    assert.equal(await heading(), 'All agents');

    // Both filters at once; esc clears them.
    while (!(await heading())?.startsWith('usage-codex')) await press('a');
    await press('m');
    assert.match((await heading()) ?? '', /^usage-codex .* · codex-test$/);
    assert.deepEqual((await expectActionKeys(page)).sort(), [
      'usage-agent',
      'usage-model',
      'usage-range',
      'usage-token-type',
    ]);
    await press('Escape');
    assert.equal(await heading(), 'All agents');
    assert(!(await hinted()).includes('esc: show all'));

    // t cycles the token type.
    for (const type of ['Input', 'Output', 'Cached', 'Total']) {
      await press('t');
      assert.equal(await checked('Token type'), type);
    }

    // Down enters the controls; Tab reaches each with visible focus, then the next page.
    await press('ArrowDown');
    keys = await hinted();
    assert(keys.includes('tab: next control'), `${keys}`);
    assert(!keys.includes('tab: next page'), `${keys}`);
    const stops: string[] = [];
    const tabHints: (string | null | undefined)[] = [];
    for (let i = 0; i < 30 && (await selectedView()) === 'usage'; i++) {
      tabHints.push((await hinted()).find((key) => key?.startsWith('tab:')));
      const stop = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el.matches('[data-pages-view]')) return null;
        const style = getComputedStyle(el);
        const visible =
          el.matches(':focus-visible') &&
          ((style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none');
        const name = el.getAttribute('aria-label') || el.textContent?.trim() || el.tagName;
        return `${el.getAttribute('role') ?? el.tagName.toLowerCase()} ${name}${visible ? '' : ' (no focus ring)'}`;
      });
      assert(stop, 'focus stays on a control');
      stops.push(stop);
      await press('Tab');
    }
    assert(!stops.some((stop) => stop.endsWith('(no focus ring)')), `focus must show: ${stops.join('\n')}`);
    const expected = [
      /^radio Total$/,
      /^radio 24 hours$/,
      /^button About plan limits$/,
      /^img Tokens, running total$/,
      /^img Completed requests, running total$/,
      /^img Tool calls, running total$/,
      /^img Reported cost, running total$/,
      /^button codex-test$/,
      /^button claude-test$/,
      /^button usage-\w+ \//,
      /^button usage-\w+ \//,
    ];
    assert.equal(stops.length, expected.length, stops.join('\n'));
    stops.forEach((stop, i) => assert.match(stop, expected[i]));
    // Tab's hint names where it goes.
    assert.deepEqual(tabHints, [...expected.slice(1).map(() => 'tab: next control'), 'tab: next page']);
    assert.equal(await selectedView(), 'resources');
    // Shift+Tab comes back, and from the first control goes to the previous page.
    await press('Shift+Tab');
    assert.equal(await selectedView(), 'usage');
    await page.getByRole('table', { name: 'Agent usage by pane' }).waitFor();
    await press('ArrowDown');
    await press('Shift+Tab');
    assert.equal(await selectedView(), 'live');
    await press('Tab');
    assert.equal(await selectedView(), 'usage');
    await page.getByRole('table', { name: 'Agent usage by pane' }).waitFor();
    // Enter on a row's model picks it; esc in the controls shows all, then leaves them.
    await press('ArrowDown');
    for (let i = 0; i < 7; i++) await press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'codex-test');
    await press('Enter');
    assert.equal(await heading(), 'All agents · codex-test');
    await press('Escape');
    assert.equal(await heading(), 'All agents');
    assert((await hinted()).includes('esc: leave controls'));
    await press('Escape');
    assert(await inView());
    assert((await hinted()).includes('tab: next page'));

    // Clearing a filter from its focused button keeps focus on the page, and keys keep working.
    await press('ArrowDown');
    assert.equal(await focusName(), 'radio Total');
    await press('m');
    keys = await hinted();
    assert(keys.includes('esc: show all') && !keys.includes('esc: leave controls'), `${keys}`);
    await press('Shift+Tab');
    assert.equal(await focusName(), 'button All models');
    await press('Enter');
    assert.equal(await heading(), 'All agents');
    assert.equal(await focusName(), 'radio Total');
    keys = await hinted();
    assert(keys.includes('esc: leave controls') && !keys.includes('esc: show all'), `${keys}`);
    while (!(await heading())?.startsWith('usage-codex')) await press('a');
    await press('m');
    assert.match((await heading()) ?? '', /^usage-codex .* · codex-test$/);
    assert.equal(await focusName(), 'radio Total');
    await press('Shift+Tab');
    assert.equal(await focusName(), 'button All models');
    await press('Shift+Tab');
    assert.equal(await focusName(), 'button All agents');
    await press('Enter');
    assert.equal(await heading(), 'All agents · codex-test');
    assert.equal(await focusName(), 'button All models');
    await press('Enter');
    assert.equal(await heading(), 'All agents');
    assert.equal(await focusName(), 'radio Total');
    await press('m');
    assert.equal(await heading(), 'All agents · codex-test');
    await press('Escape');

    // The page remounted, back at 8 hours. A key changing a focused segmented control moves focus to its new segment, so Tab goes on from there.
    await press('t');
    assert.equal(await focusName(), 'radio Input');
    await press('Tab');
    assert.equal(await focusName(), 'radio 8 hours');
    await press('[');
    assert.equal(await focusName(), 'radio 1 hour');
    await press('Tab');
    assert.equal(await focusName(), 'button About plan limits');
    await press('Tab');
    assert.equal(await focusName(), 'img Tokens, running total');
    await press('Shift+Tab');
    assert.equal(await focusName(), 'button About plan limits');
    await press('Shift+Tab');
    assert.equal(await focusName(), 'radio 1 hour');
    await press('Shift+Tab');
    assert.equal(await focusName(), 'radio Input');
    for (let i = 0; i < 3; i++) await press('t');
    assert.equal(await focusName(), 'radio Total');
    await press(']');
    assert.equal(await checked('Usage time range'), '8 hours');

    // A key removing the focused row leaves focus on the page.
    for (let i = 0; i < 15 && (await focusName()) !== 'button claude-test'; i++) await press('Tab');
    assert.equal(await focusName(), 'button claude-test');
    while (!(await heading())?.startsWith('usage-codex')) await press('a');
    assert.equal(await page.locator('[data-usage-model="claude-test"]').count(), 0);
    assert(
      await page.evaluate(() => {
        const root = document.querySelector('[data-agent-usage]');
        return !!root && root !== document.activeElement && root.contains(document.activeElement);
      }),
      `focus on ${await focusName()}`,
    );
    assert((await hinted()).some((key) => key?.startsWith('tab: next')));
    await press('Escape');
    assert.equal(await heading(), 'All agents');
    await press('Escape');
    assert(await inView());
  });
  if (process.env.OODI_TEST_SCREENSHOT)
    await page.screenshot({ path: process.env.OODI_TEST_SCREENSHOT, fullPage: true });
  const other = await context.newPage();
  await prepare(other);
  assert.equal(await other.locator('[data-usage-total="Tokens"]').textContent(), '73.9K');
  await other.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().updateAgentTelemetry([], true);
    (window as any).__controlSocket.close();
  });
  await waitForAsync(other, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return (
      useStore.getState().controlConnectionState === 'connected' &&
      Object.keys(useStore.getState().agentTelemetry).length === 2
    );
  });
  assert.equal(await other.locator('[data-usage-total="Tokens"]').textContent(), '73.9K');
  assert(
    !(await other.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return JSON.stringify(useStore.getState().agentTelemetry).includes('private test content');
    })),
  );
  // A push holds only the changed minute; earlier minutes must survive it.
  await other.evaluate(() => {
    (window as any).__updates = [];
    (window as any).__controlSocket.addEventListener('message', (event: MessageEvent) => {
      const message = JSON.parse(event.data);
      if (message.type === 'agent_telemetry') (window as any).__updates.push(message);
    });
  });
  const attributes = logs[19].attributes.filter((item) => item.key !== 'input_token_count');
  const logRecords = [{ ...logs[19], attributes: [...attributes, attr('input_token_count', 1100)] }];
  await post(`/api/panes/${codex}/telemetry/v1/logs`, { resourceLogs: [{ scopeLogs: [{ logRecords }] }] });
  await waitForAsync(other, () => (window as any).__updates.length > 0);
  const update = await other.evaluate(() => (window as any).__updates[0]);
  assert.equal(update.replace, false);
  assert.equal(update.panes[0].models[0].buckets.length, 1);
  await waitForAsync(other, () => document.querySelector('[data-usage-total="Tokens"]')?.textContent !== '73.9K');
  const afterUpdate = await other.locator('[data-usage-total="Tokens"]').textContent();
  assert.equal(afterUpdate, '75.2K');
  // A closed pane's usage stays in the totals, in its own row.
  assert.equal(await other.locator('[data-usage-closed]').count(), 0);
  // A control given up to nothing doesn't take focus back when its row goes away.
  await other.getByRole('button', { name: /usage-claude \/ / }).focus();
  await other.evaluate(() => (document.activeElement as HTMLElement).blur());
  const killed = await fetch(`${url}/api/panes/${claude}`, { method: 'DELETE', headers });
  assert(killed.ok, `kill pane: ${killed.status}`);
  await other.locator('[data-usage-closed]').waitFor();
  assert.equal(await other.locator('[data-usage-total="Tokens"]').textContent(), afterUpdate);
  assert.equal(await other.getByRole('button', { name: /usage-claude \/ / }).count(), 0);
  await settled(other);
  assert(await other.evaluate(() => document.activeElement === document.body));
  await other.setViewportSize({ width: 390, height: 844 });
  await other.getByRole('img', { name: 'Tokens, running total' }).waitFor();
  assert(await other.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await other.keyboard.press('Escape');
  await other.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  console.log(
    'Agent telemetry: live updates, retry handling, filtering, ranges, reconnect snapshots, and mobile layout passed.',
  );
} finally {
  await browser.close();
}
