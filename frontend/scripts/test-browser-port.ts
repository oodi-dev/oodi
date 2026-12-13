// Run from frontend with bun scripts/test-browser-port.ts.
import assert from 'node:assert/strict';
import { launchBrowser } from '../browser-test-utils';

if (process.env.OODI_TEST_URL) {
  const url = new URL(process.env.OODI_TEST_URL);
  assert.equal(url.hostname, 'localhost');
  assert.notEqual(url.port, process.env.OODI_TEST_VITE_PORT);
  const client = new URL('/@vite/client', url).href;
  assert.match(await (await fetch(client)).text(), /\[vite\]/);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.goto(url.origin);
    assert.equal(new URL(page.url()).hostname, 'localhost');
    assert.match(await page.evaluate(async () => (await fetch('/@vite/client')).text()), /\[vite\]/);
  } finally {
    await browser.close();
  }
} else {
  const other = Bun.serve({
    hostname: '::1',
    port: 0,
    fetch: () => new Response(null, { status: 404 }),
  });
  try {
    const stack = Bun.spawn(['bun', 'browser-test-stack.ts', import.meta.path], {
      env: { ...process.env, OODI_TEST_VITE_PORT: String(other.port) },
      stdout: 'inherit',
      stderr: 'inherit',
    });
    assert.equal(await stack.exited, 0);
  } finally {
    other.stop(true);
  }
}
