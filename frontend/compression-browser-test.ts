/** Exercise the remote wire format on an isolated loopback stack. */
import assert from 'node:assert/strict';
import { command, launchBrowser, settled, signIn, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL!;
const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const sockets = new Map<string, WebSocket>();
    const compressed = new Set<string>();
    Object.assign(window, { sockets, compressed });
    window.WebSocket = class extends WebSocket {
      constructor(input: string | URL, protocols?: string | string[]) {
        const url = new URL(input);
        const remote = url.searchParams.get('deflate') === 'relay';
        if (remote) url.searchParams.set('deflate', 'remote');
        super(url, protocols);
        if (!remote) return;
        sockets.set(url.pathname, this);
        this.addEventListener('message', ({ data }) => {
          if (data instanceof ArrayBuffer && (!url.pathname.startsWith('/ws/pane/') || new Uint8Array(data)[0] === 1))
            compressed.add(url.pathname);
        });
      }
    };
  });
  await signIn(page, url + '/s/0');
  const pane = await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return [...useStore.getState().terminals.keys()][0] as string;
  });
  const shell = page.locator(`[data-pane-id="${pane}"]`);
  const input = await page.request.post(`${url}/api/panes/${pane}/input`, {
    data: { text: "printf '%32768s\\nREPLAY_%d\\n' x 42", keys: ['Enter'] },
  });
  assert(input.ok());
  await shell.getByText('REPLAY_42', { exact: true }).first().waitFor();
  await page.reload();
  await shell.getByText('REPLAY_42', { exact: true }).first().waitFor();
  await page.waitForFunction((id) => (window as any).compressed.has('/ws/pane/' + id), pane);
  await page.waitForFunction(() => (window as any).compressed.has('/ws/control'));
  await command(page, { type: 'update_config', update: { animations: true } });
  assert(
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().config.animations;
    }),
  );
  console.log('PASS compressed replay and control config before command result');

  const created = await page.request.post(url + '/api/chats', {
    data: { pane_id: pane, window: true, agent: 'claude', prompt: 'a long reply' },
  });
  assert(created.ok(), await created.text());
  const { pane_id: chat } = await created.json();
  const surface = page.locator(`[data-chat-pane="${chat}"]`);
  const last = surface.getByText('Line 59 of a long reply.');
  await last.waitFor();
  await surface.locator('[data-chat-header]').getByText('Ready', { exact: true }).waitFor({ state: 'attached' });
  await page.reload();
  await last.waitFor();
  await page.waitForFunction((id) => (window as any).compressed.has('/ws/chat/' + id), chat);
  await page.evaluate((id) => {
    const sockets = (window as any).sockets;
    sockets.get('/ws/chat/' + id).close();
    sockets.get('/ws/control').close();
  }, chat);
  await page.waitForFunction((id) => {
    const sockets = (window as any).sockets;
    const chat = sockets.get('/ws/chat/' + id);
    return chat?.readyState === 1 && chat.url.includes('since=') && sockets.get('/ws/control')?.readyState === 1;
  }, chat);
  await settled(page);
  await last.waitFor();
  assert.equal(await last.count(), 1);
  assert.deepEqual(errors, []);
  console.log('PASS compressed chat snapshot and incremental reconnect');
} finally {
  await browser.close();
}
