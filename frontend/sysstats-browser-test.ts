/** Plan limits and the sign of memory pressure in the rail and both sidebar heights. */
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
    // Counts React's commits.
    await context.addInitScript(() => {
      const counter = window as any;
      counter.commits = 0;
      counter.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        renderers: new Map(),
        supportsFiber: true,
        inject: () => 1,
        onScheduleFiberRoot() {},
        onCommitFiberRoot: () => void counter.commits++,
        onCommitFiberUnmount() {},
      };
    });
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
    const expand = page.getByRole('button', { name: 'Expand sidebar' });
    await expand.or(page.getByRole('button', { name: 'Collapse sidebar' })).waitFor();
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
        const lines = [...el.querySelectorAll('.btm-nav-divider')].filter((line) => line.checkVisibility());
        return lines.map((line) => {
          const box = line.getBoundingClientRect();
          const below = line.nextElementSibling!;
          return {
            inset: [box.left - sidebar.left, sidebar.left + el.clientWidth - box.right],
            height: box.height,
            themed: getComputedStyle(line).backgroundColor === border,
            next: below.getAttribute('aria-label') ?? below.firstElementChild?.textContent,
          };
        });
      });
      const groups = ['Pages', 'Sessions', ...(recent ? ['Recent'] : []), ...(limits ? ['Plan limits'] : [])];
      assert.deepEqual(boundaries, groups.map((next) => ({ inset: [16, 16], height: 1, themed: true, next })));
      // Without limits, their place takes no room either.
      assert.equal(await nav.locator('[data-frame-status]').isVisible(), limits);
      if (limits) {
        const line = (await rules.last().boundingBox())!;
        const first = (await group.getByRole('link').first().boundingBox())!;
        assert.equal(first.y - line.y - line.height, 8);
      }
    };
    const resources = nav.locator('[data-nav-page="resources"]');
    const named = (pressure?: string) =>
      nav
        .getByRole('link', { name: `Resources${pressure ? `, Memory pressure: ${pressure}` : ''}`, exact: true })
        .waitFor();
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
        assert.equal(bar!.width, rail ? 24 : 159);
        // A warning colors no dots.
        assert.equal(
          await bars.last().evaluate((el) => getComputedStyle(el).color),
          await bars.first().evaluate((el) => getComputedStyle(el).color),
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
      const icon = resources.locator('svg').first();
      const signs = resources.locator('svg:not(.lucide-activity)');
      const color = () => icon.evaluate((el) => getComputedStyle(el).color);
      const geometry = await icon.boundingBox();
      assert(geometry);
      await named();
      const neutral = await color();
      const colors = new Set([neutral]);
      for (const pressure of ['normal', 'warning', 'critical', undefined, 'critical']) {
        send(pressure);
        const alert = pressure === 'warning' || pressure === 'critical';
        await named(alert ? pressure : undefined);
        assert.deepEqual(await icon.boundingBox(), geometry);
        assert.equal(await signs.count(), alert ? 1 : 0);
        assert.equal((await color()) !== neutral, alert);
        if (!alert) continue;
        colors.add(await color());
        assert.equal(await signs.evaluate((el) => getComputedStyle(el).color), await color());
        assert.match((await signs.getAttribute('class')) ?? '', pressure === 'warning' ? /triangle/ : /octagon/);
        const box = (await signs.boundingBox())!;
        assert.equal(box.width, 10);
        assert.equal(box.y, geometry.y - 6);
        assert.equal(box.x + box.width, geometry.x + geometry.width + 6);
        if (hasTouch) continue;
        await resources.hover();
        const text = `${rail ? 'Resources · ' : ''}Memory pressure: ${pressure}`;
        await page.getByRole('tooltip').getByText(text, { exact: true }).waitFor();
        await page.mouse.move(700, 300);
        await page.getByRole('tooltip').waitFor({ state: 'hidden' });
      }
      assert.equal(colors.size, 3);
      // A stale reading says nothing.
      await socket.close();
      await named();
      assert.equal(await signs.count(), 0);
      const lost = socket;
      await poll(() => socket !== lost);
    }
    // Frames that change nothing leave the sidebar alone, but not Resources' plots.
    const commitsOf20 = async () => {
      send('normal');
      await named();
      await settled(page);
      const before = await page.evaluate(() => (window as any).commits);
      for (let i = 0; i < 20; i++) send('normal');
      send('warning');
      await named('warning');
      return (await page.evaluate(() => (window as any).commits)) - before;
    };
    const elsewhere = await commitsOf20();
    assert(elsewhere < 10, `${elsewhere} commits for 20 frames of the same pressure`);
    await resources.click();
    await page.getByRole('region', { name: 'Cores' }).waitFor();
    assert((await commitsOf20()) >= 20, 'Resources shows each frame');
    send();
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
      send('critical');
      await named('critical');
      send();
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
        // Only a short rail scrolls them with the pages. The sidebar has a row for them.
        assert.equal(
          await nav.locator('.btm-nav-body ~ [data-frame-status]').count(),
          collapsed && height <= (hasTouch ? 731 : 603) ? 1 : 0,
          `${collapsed ? 'rail' : 'sidebar'} at ${height}`,
        );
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
