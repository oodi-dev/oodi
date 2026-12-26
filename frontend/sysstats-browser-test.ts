/** Memory pressure in the rail and both sidebar heights. */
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
    const tip = page.getByRole('tooltip').filter({ hasText: 'Memory:' });
    for (const layout of ['rail', 'expanded', 'short']) {
      if (layout === 'expanded') await expand.click();
      if (layout === 'short') await page.setViewportSize({ width: 1440, height: 600 });
      await settled(page);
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
    await context.close();
  }
} finally {
  await browser.close();
}
