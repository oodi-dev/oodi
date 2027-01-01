/** Opening terminals while fonts and WASM load. */
import assert from 'node:assert/strict';
import { engines, launchBrowser, settled, signIn, step, testDevices } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';

for (const type of engines)
  for (const { name, options } of testDevices)
    await step(`${type.name()} ${name}: a terminal opens outside the observers' callbacks`, async () => {
      const browser = await launchBrowser(type);
      try {
        const page = await browser.newPage(options);
        const resizes: string[] = [];
        page.on('websocket', (socket) => {
          if (!new URL(socket.url()).pathname.startsWith('/ws/pane/')) return;
          socket.on('framesent', ({ payload }) => {
            if (typeof payload === 'string' && JSON.parse(payload).type === 'resize') resizes.push(payload);
          });
        });
        await page.addInitScript(() => {
          // In Chromium, Playwright's `pageerror` leaves out a ResizeObserver loop.
          const errors: string[] = ((window as any).pageErrors = []);
          window.addEventListener('error', (event) => errors.push(event.message));
          const counts = ((window as any).wasmLoads = { held: 0, released: 0, between: 0 });
          const instantiate = WebAssembly.instantiate as (...args: unknown[]) => Promise<unknown>;
          (WebAssembly as any).instantiate = async (...args: unknown[]) => {
            const instance = await instantiate(...args);
            counts.held++;
            // Deeper than any terminal, so one first observed from here on is left for the next frame, with an error.
            const outer = document.createElement('div');
            let inner = outer;
            for (let i = 0; i < 60; i++) inner = inner.appendChild(document.createElement('div'));
            document.body.append(outer);
            return new Promise((resolve) => {
              const terminals = () => document.querySelectorAll('.wterm').length;
              let before = 0;
              const first = new ResizeObserver(() => {
                before = terminals();
                counts.released++;
                resolve(instance);
              });
              // In the same pass, after what waited for the instance.
              const second = new ResizeObserver(() => {
                counts.between += terminals() - before;
                first.disconnect();
                second.disconnect();
                outer.remove();
              });
              first.observe(inner);
              second.observe(inner);
            });
          };
        });
        await signIn(page, `${url}/s/0`);
        await page.locator('[data-pane-terminal]:visible .term-row').first().waitFor();
        await settled(page);
        const { held, released, between } = await page.evaluate(() => (window as any).wasmLoads);
        assert(released > 0 && released === held, `${released} of ${held} WASM loads released`);
        assert.equal(between, 0, 'terminals mounted between two callbacks');
        assert.deepEqual(await page.evaluate(() => (window as any).pageErrors), []);
        assert.deepEqual(resizes, [], 'opened at its size');
      } finally {
        await browser.close();
      }
    });

for (const type of engines)
  await step(`${type.name()}: Recent windows survives a failed terminal WASM load`, async () => {
    const browser = await launchBrowser(type);
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const wasm = '**/ghostty-vt.wasm*';
      await page.route(wasm, (route) => route.abort());
      await signIn(page, `${url}/s/0`);
      // Let the main pane report its failure so the mirror needs a fresh request.
      await page.getByRole('status').filter({ hasText: /TypeError/ }).waitFor();
      await Promise.all([
        page.waitForEvent('requestfailed', (request) => request.url().includes('ghostty-vt.wasm')),
        page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().navigateFn('/recent-windows');
        }),
      ]);
      await page.getByRole('region', { name: 'Recent windows' }).waitFor();
      await settled(page);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

for (const type of engines)
  await step(`${type.name()}: a terminal opens with a fallback when its font download fails`, async () => {
    const browser = await launchBrowser(type);
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      let aborted = false;
      await page.route('**/geist-mono-latin-wght-normal.woff2', (route) => {
        aborted = true;
        return route.abort();
      });
      await signIn(page, `${url}/s/0`);
      await page.locator('[data-pane-terminal]:visible .term-row').first().waitFor();
      await settled(page);
      assert(aborted, 'expected a cold Geist Mono load');
      assert.equal(await page.getByText(/Font "Geist Mono" not found/).count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
