/** The sign of memory pressure in the rail and both sidebar heights, without plan limits. */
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
    // Only Usage reads plan limits.
    let limitReads = 0;
    await page.route('**/api/agent-limits*', (route) => {
      limitReads++;
      return route.fulfill({
        json: [
          {
            cli: 'claude',
            agent: 'Claude Code',
            plan: 'Pro',
            updated_at: Date.now() / 1000,
            limits: [['Session', 0.4], ['Weekly', 99.6]].map(([label, percent]) => ({
              type: 'other',
              label,
              percent,
              severity: 'critical',
              resets_at: null,
            })),
            refreshing: false,
          },
        ],
      });
    });
    await page.goto(url);
    await page.getByLabel('Access token').fill(token);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const expand = page.getByRole('button', { name: 'Expand sidebar' });
    await expand.or(page.getByRole('button', { name: 'Collapse sidebar' })).waitFor();
    if (!(await expand.isVisible())) await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    const nav = page.getByRole('navigation', { name: 'Navigation' });
    const rules = nav.locator('.btm-nav-divider');
    // Without a reconnect, its place takes no room: the list ends where the icons' padding starts.
    const noStatus = async () => {
      assert.equal(await nav.locator('[data-frame-status]').isVisible(), false);
      assert.equal(await nav.locator('[data-frame-status]').boundingBox(), null);
      assert.equal(await nav.getByRole('group', { name: 'Plan limits' }).count(), 0);
      assert.equal(await nav.getByText('%').count(), 0);
      assert.equal(await nav.getByRole('link', { name: /Claude Code|used/ }).count(), 0);
    };
    const checkDividers = async (recent: boolean) => {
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
      const groups = ['Pages', 'Sessions', ...(recent ? ['Recent'] : [])];
      assert.deepEqual(boundaries, groups.map((next) => ({ inset: [16, 16], height: 1, themed: true, next })));
      await noStatus();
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
      const rail = layout === 'rail';
      if (rail) {
        assert.equal(await rules.count(), 0);
        await noStatus();
      } else await checkDividers(true);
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
    assert.equal(limitReads, 0, 'the sidebar read plan limits');
    const usage = nav.locator('[data-nav-page="usage"]');
    if (hasTouch) await usage.tap();
    else await usage.click();
    await page.locator('[data-agent-limits]').waitFor();
    await page.evaluate(() => {
      localStorage.removeItem('oodi-recent');
      window.dispatchEvent(new Event('oodi-recent'));
    });
    await settled(page);
    await checkDividers(false);
    for (const [name, visible, spoken] of [['Session', '<1%', '0.4%'], ['Weekly', '>99%', '99.6%']]) {
      const bar = page.getByRole('progressbar', { name, exact: true });
      await bar.getByText(`${visible} used`, { exact: true }).waitFor();
      assert.equal(await bar.getAttribute('aria-valuetext'), `${spoken} used`);
    }
    if (!hasTouch) {
      await page.setViewportSize({ width: 670, height: 560 });
      await page.getByRole('button', { name: 'Menu', exact: true }).click();
      await resources.waitFor();
      assert.equal(await rules.count(), 0);
      await noStatus();
      send('critical');
      await named('critical');
      send();
      await usage.click();
      await page.getByRole('dialog', { name: 'Navigation' }).waitFor({ state: 'hidden' });
    }
    for (const collapsed of [false, true]) {
      await page.setViewportSize({ width: 1600, height: 900 });
      if (collapsed) await page.getByRole('button', { name: 'Collapse sidebar' }).click();
      for (const height of [860, 760, 759, 600, 480, 360]) {
        await page.setViewportSize({ width: 1600, height });
        await settled(page);
        for (const name of ['resources', 'sessions'])
          await page.locator(`[data-nav-page="${name}"]`).click({ trial: true, timeout: 3000 });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await expand.click();
    await nav.locator('[data-nav-page="sessions"]').click();
    await nav.getByRole('group', { name: 'Recent' }).waitFor();
    await settled(page);
    await checkDividers(true);
    await context.close();
  }
} finally {
  await browser.close();
}
