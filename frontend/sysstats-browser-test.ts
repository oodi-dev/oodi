/** Plan limits and memory pressure in the rail and both sidebar heights. */
import assert from 'node:assert/strict';
import type { WebSocketRoute } from 'playwright';
import { launchBrowser, poll, schemes, settled } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const browser = await launchBrowser();
try {
  for (const colorScheme of schemes) {
    const hasTouch = colorScheme === 'dark';
    const context = await browser.newContext({ colorScheme, hasTouch, viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    let socket!: WebSocketRoute;
    const send = (pressure?: string) =>
      socket.send(
        JSON.stringify({
          cpu: [100],
          mem_used: 19 * 1024 ** 3,
          mem_total: 24 * 1024 ** 3,
          pressure,
          swap_used: Math.round(7.4 * 1024 ** 3),
          net_rx: 0,
          net_tx: 0,
          disk: { total: 24e9, available: 1e9 },
        }),
      );
    await page.routeWebSocket(/\/ws\/sysstat$/, (ws) => {
      socket = ws;
      send();
    });
    const limit = (type: string, label: string, percent: number, severity: string) => ({
      type,
      label,
      percent,
      severity,
      resets_at: Date.now() / 1000 + 1800,
    });
    const unused = limit('model', 'Fable', 0, 'critical');
    const agents = {
      'Claude Code': 'claude',
      Codex: 'codex',
      Antigravity: 'agy',
      Grok: 'grok',
      'GitHub Copilot': 'copilot',
    };
    const sample = (agent: string, limits: ReturnType<typeof limit>[]) => ({
      cli: agents[agent as keyof typeof agents],
      agent,
      plan: 'Pro',
      updated_at: Date.now() / 1000 - 450,
      limits,
      refreshing: false,
    });
    let samples = [
      sample('Claude Code', [
        limit('session', 'Session', 0.4, 'normal'),
        limit('weekly', 'Week', 57, 'warning'),
        unused,
      ]),
      sample('Codex', [limit('model', 'Spark', 40, 'critical'), limit('weekly', 'Weekly', 99.6, 'normal')]),
      sample('Grok', [unused]),
    ];
    await page.route('**/api/agent-limits*', (route) => route.fulfill({ json: samples }));
    await page.goto(url);
    await page.getByLabel('Access token').fill(token);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const memory = page.getByRole('meter', { name: 'Memory', exact: true });
    await memory.waitFor();
    assert.match(
      (await page.getByRole('meter', { name: 'Server home volume' }).getAttribute('aria-valuetext')) ?? '',
      /1.0G free of 24.0G/,
    );
    const expand = page.getByRole('button', { name: 'Expand sidebar' });
    if (!(await expand.isVisible())) await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    const group = page.getByRole('group', { name: 'Plan limits', exact: true });
    const claude = group.getByRole('link', { name: /Claude Code, Session <1% used, Week 57% used warning/ });
    const codex = group.getByRole('link', { name: /Codex, Spark 40% used critical, Weekly >99% used/ });
    await claude.waitFor();
    assert.equal(await group.getByRole('link').count(), 2);
    const nav = page.getByRole('navigation', { name: 'Navigation' });
    const rules = nav.locator('.btm-nav-divider');
    const checkDividers = async (recent: boolean, limits: boolean) => {
      const boundaries = await nav.evaluate((el) => {
        const sidebar = el.getBoundingClientRect();
        const border = getComputedStyle(el).borderRightColor;
        return Array.from(el.querySelectorAll('.btm-nav-divider'), (line) => {
          const box = line.getBoundingClientRect();
          const below = line.nextElementSibling!;
          return {
            inset: [box.left - sidebar.left, sidebar.left + el.clientWidth - box.right],
            height: box.height,
            themed: getComputedStyle(line).backgroundColor === border,
            next: below.hasAttribute('data-sys-stats')
              ? 'Stats'
              : below.getAttribute('aria-label') ?? below.firstElementChild?.textContent,
          };
        });
      });
      const groups = ['Pages', 'Sessions', ...(recent ? ['Recent'] : []), ...(limits ? ['Plan limits'] : []), 'Stats'];
      assert.deepEqual(boundaries, groups.map((next) => ({ inset: [16, 16], height: 1, themed: true, next })));
      const stats = nav.locator('[data-sys-stats]');
      const line = (await rules.last().boundingBox())!;
      assert.equal((await stats.boundingBox())!.y - line.y - line.height, 8);
      if (limits) {
        const plan = (await group.boundingBox())!;
        assert.equal(line.y - plan.y - plan.height, 8);
      }
    };
    const tip = page.getByRole('tooltip').filter({ hasText: 'Memory:' });
    for (const layout of ['rail', 'expanded', 'short']) {
      if (layout === 'expanded') await expand.click();
      if (layout === 'short') await page.setViewportSize({ width: 1440, height: 600 });
      await settled(page);
      const bars = claude.locator('[data-dot-plot]');
      const short = layout === 'short';
      const rail = layout === 'rail';
      if (rail) assert.equal(await rules.count(), 0);
      else await checkDividers(true, true);
      assert.equal(await bars.count(), short ? 0 : 2);
      assert.equal(await claude.locator('svg.lucide-triangle-alert').count(), 1);
      assert.equal(await codex.locator('svg.lucide-octagon-alert').count(), 1);
      assert.equal((await claude.innerText()).replace(/\s/g, ''), rail ? '' : short ? '57%' : '<1%57%');
      assert.equal((await codex.innerText()).replace(/\s/g, ''), rail ? '' : short ? '>99%' : '40%>99%');
      assert(await group.evaluate((el) => el.scrollWidth <= el.clientWidth), layout);
      if (!short) {
        // A rail step is half a dot. Expanded steps are whole columns.
        const level = rail ? 'half' : 'lit';
        const gap = rail ? 'half' : 'unlit';
        assert(await bars.first().locator(`[data-level="${level}"]`).getAttribute('d'));
        assert(await codex.locator('[data-dot-plot]').last().locator(`[data-level="${gap}"]`).getAttribute('d'));
        const bar = await bars.first().boundingBox();
        const system = await memory.locator('[data-dot-plot]').boundingBox();
        assert(bar && system);
        assert.equal(bar.x, system.x);
        assert.equal(bar.width, rail ? 24 : 159);
        assert.equal(
          await bars.last().evaluate((el) => getComputedStyle(el).color),
          await memory.locator('[data-dot-plot]').evaluate((el) => getComputedStyle(el).color),
        );
      }
      if (layout === 'expanded') {
        // Larger browser fonts should not add padding between stacked limits.
        const heights = await bars.first().evaluate((plot) => {
          const root = document.documentElement;
          const previous = root.style.fontSize;
          root.style.fontSize = '20px';
          const row = plot.parentElement!;
          const height = row.getBoundingClientRect().height;
          const content = Math.max(...Array.from(row.children, (child) => child.getBoundingClientRect().height));
          root.style.fontSize = previous;
          return { height, content };
        });
        assert.equal(heights.height, heights.content);
        const warning = await claude
          .locator('svg')
          .first()
          .evaluate((el) => getComputedStyle(el).color);
        assert.equal(
          await claude.locator('.lucide-calendar-days').evaluate((el) => getComputedStyle(el).color),
          warning,
        );
        assert.notEqual(await claude.locator('.lucide-timer').evaluate((el) => getComputedStyle(el).color), warning);
        if (!hasTouch) {
          await claude.hover();
          const details = page.getByRole('tooltip').filter({ hasText: 'Claude Code Pro' });
          await details.waitFor();
          assert.match(await details.innerText(), /Session · <1% used.*Resets in .*Fable · Unused.*Last read/s);
          await codex.hover();
          await page.getByRole('tooltip').filter({ hasText: 'Weekly · >99% used' }).waitFor();
        }
      }
      const icon = memory.locator('svg').first();
      const signs = memory.locator('svg:not([data-dot-plot])');
      const dots = memory.locator('[data-dot-plot]');
      assert.equal(await dots.count(), layout === 'short' ? 0 : 1);
      const geometry = await icon.boundingBox();
      assert(geometry);
      const color = () => icon.evaluate((el) => getComputedStyle(el).color);
      send();
      await poll(async () => !((await memory.getAttribute('aria-valuetext')) ?? '').includes('Pressure'));
      const neutral = await color();
      const dotColor = layout !== 'short' && (await dots.evaluate((el) => getComputedStyle(el).color));
      // Keep the tooltip open as new readings arrive and the socket drops.
      if (hasTouch) await memory.tap();
      else await memory.hover();
      await tip.waitFor();
      for (const pressure of [undefined, 'normal', 'warning', 'critical']) {
        send(pressure);
        const lines = ['79%, 19.0G of 24.0G used', ...(pressure ? [`Pressure: ${pressure}`] : []), 'Swap: 7.4G'];
        await poll(async () => (await memory.getAttribute('aria-valuetext')) === lines.join(', '));
        assert.equal(await tip.innerText(), `Memory: ${lines.join('\n')}`);
        assert.deepEqual(await icon.boundingBox(), geometry);
        if (dotColor) assert.equal(await dots.evaluate((el) => getComputedStyle(el).color), dotColor);
        const alert = pressure === 'warning' || pressure === 'critical';
        assert.equal(await signs.count(), alert ? 2 : 1);
        assert.equal((await color()) !== neutral, alert);
        if (layout !== 'rail') {
          assert.equal(await memory.innerText(), '79%');
          assert.equal(
            await memory.locator('div > span:last-child').evaluate((el) => getComputedStyle(el).color),
            await color(),
          );
        }
        if (!alert) continue;
        assert.equal(await tip.getByText(lines[1]).evaluate((el) => getComputedStyle(el).color), await color());
        const sign = signs.last();
        assert.equal(await sign.evaluate((el) => getComputedStyle(el).color), await color());
        assert.match((await sign.getAttribute('class')) ?? '', pressure === 'warning' ? /triangle/ : /octagon/);
        const box = await sign.boundingBox();
        assert(box);
        assert.equal(box.width, layout === 'expanded' ? 12 : 10);
        if (layout === 'expanded') {
          const value = await memory.locator('div > span:last-child > span').boundingBox();
          assert(value && Math.abs(value.x - box.x - box.width - 5) < 0.5);
        } else {
          assert.equal(box.y, geometry.y - 6);
          assert.equal(box.x + box.width, geometry.x + geometry.width + 6);
        }
      }
      if (layout === 'short') {
        await socket.close();
        await poll(async () => (await memory.getAttribute('aria-valuetext')) === 'Reconnecting…');
        assert.equal(await tip.innerText(), 'Memory: Reconnecting…');
        assert.equal(await signs.count(), 1);
        assert.equal(await color(), neutral);
      } else {
        if (hasTouch) await memory.tap();
        else await page.mouse.move(0, 0);
        await tip.waitFor({ state: 'hidden' });
      }
    }
    if (hasTouch) await claude.tap();
    else await claude.click();
    await page.locator('[data-agent-limits]').waitFor();
    await page.evaluate(() => {
      localStorage.removeItem('oodi-recent');
      window.dispatchEvent(new Event('oodi-recent'));
    });
    await settled(page);
    await checkDividers(false, true);
    for (const [name, visible, spoken] of [['Session', '<1%', '0.4%'], ['Weekly', '>99%', '99.6%']]) {
      const bar = page.getByRole('progressbar', { name, exact: true });
      await bar.getByText(`${visible} used`, { exact: true }).waitFor();
      assert.equal(await bar.getAttribute('aria-valuetext'), `${spoken} used`);
    }
    assert.equal(await page.getByRole('tooltip').filter({ hasText: 'Claude Code Pro' }).count(), 0);
    if (!hasTouch) {
      await page.setViewportSize({ width: 670, height: 560 });
      await page.getByRole('button', { name: 'Menu', exact: true }).click();
      await claude.waitFor();
      assert.equal(await claude.locator('[data-dot-plot]').count(), 2);
      assert.equal(await rules.count(), 0);
      await claude.click();
      await page.getByRole('dialog', { name: 'Navigation' }).waitFor({ state: 'hidden' });
    }
    const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const allAgents = (count: number, percent: number) =>
      Object.keys(agents).map((agent, i) =>
        sample(
          agent,
          Array.from({ length: i === 4 ? 1 : count }, (_, j) => limit('other', 'Plan ' + j, percent, 'critical')),
        ),
      );
    samples = allAgents(2, 100);
    await page.setViewportSize({ width: 1440, height: 760 });
    await refresh();
    await group.getByRole('link', { name: /GitHub Copilot/ }).waitFor();
    await settled(page);
    assert(
      await group.evaluate((el) => el.scrollHeight <= el.clientHeight),
      'nine limits fit with room for navigation',
    );
    const paths = await group
      .getByRole('link')
      .evaluateAll((links) =>
        links.map((link) => link.querySelector('svg[fill="currentColor"] path')?.getAttribute('d')),
      );
    assert(paths.every(Boolean) && new Set(paths).size === 5, 'each CLI has its own monochrome icon');
    samples = allAgents(20, 99.6);
    await refresh();
    await group
      .getByRole('link', { name: /Plan 19/ })
      .first()
      .waitFor();
    for (const collapsed of [false, true]) {
      if (collapsed) await page.getByRole('button', { name: 'Collapse sidebar' }).click();
      for (const height of [860, 760, 759, 700, 600, 480, 479, 360]) {
        await page.setViewportSize({ width: 1600, height });
        await settled(page);
        assert(await group.evaluate((el) => el.scrollWidth <= el.clientWidth), 'limits overflow at ' + height);
        if (height === 860) {
          const overflow = await group.evaluate((el) => ({
            scrolls: el.scrollHeight > el.clientHeight,
            mask: getComputedStyle(el).maskImage,
            scrollbar: getComputedStyle(el).scrollbarWidth,
          }));
          assert(overflow.scrolls);
          assert.match(overflow.mask, /linear-gradient/);
          if (collapsed) assert.equal(overflow.scrollbar, 'none');
        }
        for (const name of ['resources', 'sessions']) {
          await page.locator(`[data-nav-page="${name}"]`).click({ trial: true, timeout: 3000 });
        }
      }
    }
    samples = [sample('Grok', [unused])];
    await refresh();
    await group.waitFor({ state: 'detached' });
    await expand.click();
    await settled(page);
    await checkDividers(false, false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await settled(page);
    await checkDividers(false, false);
    await nav.locator('[data-nav-page="sessions"]').click();
    await nav.getByRole('group', { name: 'Recent' }).waitFor();
    await checkDividers(true, false);
    if (!hasTouch) {
      const timed = await context.newPage();
      await timed.clock.install();
      let reads = 0;
      await timed.route('**/api/agent-limits?sidebar=true', (route) => {
        const row = sample('Codex', [limit('weekly', 'Weekly', ++reads, 'normal')]);
        // Another tab started the CLIs 280 seconds before this tab opened.
        row.updated_at = Date.now() / 1000 - (reads === 1 ? 280 : 0);
        return route.fulfill({ json: [row] });
      });
      await timed.goto(url);
      const reading = (percent: number) => timed.getByRole('link', { name: `Codex, Weekly ${percent}% used` });
      await reading(1).waitFor();
      await timed.clock.fastForward(45_000);
      await settled(timed);
      assert.equal(reads, 1);
      await timed.clock.fastForward(15_000);
      await reading(2).waitFor();
      const hidden = (value: boolean) =>
        timed.evaluate((value) => {
          Object.defineProperty(document, 'hidden', { configurable: true, value });
          document.dispatchEvent(new Event('visibilitychange'));
        }, value);
      await hidden(true);
      await timed.clock.fastForward(310_000);
      await settled(timed);
      assert.equal(reads, 2);
      await hidden(false);
      await reading(3).waitFor();
      // Leaving Usage keeps its scheduled retry, now with sidebar cache policy.
      await timed.route('**/api/agent-limits', (route) =>
        route.fulfill({
          json: [{ ...sample('Codex', [limit('weekly', 'Weekly', 33, 'normal')]), refreshing: true }],
        }),
      );
      await timed.locator('[data-nav-page="usage"]').click();
      await reading(33).waitFor();
      await timed.locator('[data-nav-page="sessions"]').click();
      await settled(timed);
      assert.equal(reads, 3);
      await timed.clock.fastForward(4_000);
      await reading(4).waitFor();

      // A stalled request times out by the next poll without a tab switch.
      const stalled = Promise.withResolvers<void>();
      await timed.route('**/api/agent-limits?sidebar=true', () => stalled.resolve(), { times: 1 });
      await timed.clock.fastForward(60_000);
      await stalled.promise;
      await timed.clock.fastForward(60_000);
      await reading(5).waitFor({ timeout: 3000 });
    }
    await context.close();
  }
} finally {
  await browser.close();
}
