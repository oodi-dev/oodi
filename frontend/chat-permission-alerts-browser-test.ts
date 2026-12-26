/** Codex chat permission alerts: hook-only auto review vs requests that wait, on an isolated stack. */
import assert from 'node:assert/strict';
import type { BrowserType } from 'playwright';
import { atChatSize, checkChatLayout, checkChatSizes } from './chat-browser-utils';
import { engines, launchBrowser, poll, step, testDevices, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

type Note = { pane_id: string; event: string; title: string | null; body: string | null };

for (const type of engines) for (const device of testDevices) await checkAlerts(type, device);

async function checkAlerts(type: BrowserType, { name, phone, options }: (typeof testDevices)[number]) {
  const check = (what: string, run: () => Promise<void>) => step(`${type.name()} ${name}: ${what}`, run);
  const browser = await launchBrowser(type);
  try {
    const context = await browser.newContext(options);
    // Records the pane notifications each control socket receives.
    await context.addInitScript(() => {
      const notes: unknown[] = [];
      (window as any).paneNotes = notes;
      const Original = window.WebSocket;
      window.WebSocket = class extends Original {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          if (new URL(url, location.href).pathname !== '/ws/control') return;
          this.addEventListener('message', (event) => {
            if (typeof event.data !== 'string') return;
            const message = JSON.parse(event.data);
            if (message.type === 'pane_notification') notes.push(message);
          });
        }
      };
    });
    const errors: string[] = [];
    const open = async (session: 'new' | 'authenticated') => {
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${url}/s/0`);
      if (session === 'new') {
        await page.getByLabel('Access token').fill(token);
        await page.getByRole('button', { name: 'Connect', exact: true }).click();
      }
      await waitForAsync(page, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().terminals.size > 0;
      });
      return page;
    };
    let page = await open('new');
    const notes = async (pane: string) =>
      ((await page.evaluate(() => (window as any).paneNotes)) as Note[]).filter((note) => note.pane_id === pane);
    const surface = (pane: string) => page.locator(`[data-chat-pane="${pane}"]`);
    const state = async (pane: string) => {
      const agents = (await (await fetch(`${url}/api/agents`, { headers })).json()) as {
        pane_id: string;
        status: { state: string };
      }[];
      return agents.find((agent) => agent.pane_id === pane)?.status.state;
    };
    const waitState = (pane: string, want: string) =>
      poll(async () => (await state(pane)) === want, { timeout: 20_000, interval: 100, message: `state ${want}` });
    // What Codex's PermissionRequest hook posts before its own review.
    const hook = async (pane: string) => {
      const response = await fetch(`${url}/api/panes/${pane}/notify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          hook_event_name: 'PermissionRequest',
          session_id: 'codex-thread',
          tool_name: 'Bash',
          tool_input: { command: "curl -H 'Authorization: Bearer hunter2' https://example.com" },
        }),
      });
      assert.equal(response.status, 204);
    };
    const prompt = async (pane: string, text: string) => {
      const input = surface(pane).getByRole('combobox', { name: 'Message', exact: true });
      await input.click();
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
    };

    const first = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      const window = session.windows[session.active_window];
      return window.panes[window.active_pane].id as string;
    });
    // A split would leave each run's chat narrower than the last.
    const created = await fetch(`${url}/api/chats`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ pane_id: first, window: true, agent: 'codex' }),
    });
    const reply = await created.text();
    assert(created.ok, reply);
    const codex = (JSON.parse(reply) as { pane_id: string }).pane_id;
    await surface(codex).waitFor({ timeout: 20_000 });

    await check('a hook for a call Codex reviews itself does not alert, in Auto', async () => {
      if (phone) await page.getByRole('button', { name: 'Chat settings' }).tap();
      const controls = phone ? page.getByRole('dialog', { name: 'Chat settings' }) : surface(codex);
      await controls.getByRole('button', { name: 'Auto', exact: true }).waitFor();
      if (phone) await controls.getByRole('button', { name: 'Close', exact: true }).tap();
      await prompt(codex, 'hello codex');
      await surface(codex).getByText('You said: hello codex').waitFor({ timeout: 20_000 });
      await hook(codex);
      await waitState(codex, 'done');
      // A later event is delivered after any alert the hook would have sent.
      await prompt(codex, 'hello again');
      await surface(codex).getByText('You said: hello again').waitFor({ timeout: 20_000 });
      assert.deepEqual(await notes(codex), []);
    });

    await check('a request that waits for the user alerts once, without its command', async () => {
      await prompt(codex, 'a long path please');
      await hook(codex);
      await surface(codex).getByRole('button', { name: 'Allow once', exact: true }).waitFor({ timeout: 20_000 });
      await waitState(codex, 'blocked');
      const request = surface(codex).getByRole('region', { name: 'Permission', exact: true });
      const mark = request.locator('[data-state-shape]');
      assert.equal(await mark.getAttribute('data-state-shape'), 'attention');
      assert.equal(await mark.getAttribute('aria-hidden'), 'true');
      assert.equal(await request.locator('[aria-live]:not(:empty), [role="alert"], [role="status"]').count(), 0);
      const actions = ['Allow once', 'Allow for this session', 'Deny', 'Deny and stop'];
      // A phone has no splits.
      if (phone) await checkChatLayout(surface(codex), actions, 110);
      else await checkChatSizes(surface(codex), actions);
      await surface(codex).getByRole('button', { name: 'Inspect request' }).click();
      const dialog = page.getByRole('dialog', { name: 'Permission' });
      await dialog.getByText(/x{60}\/key.*List the files/s).waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await poll(async () => (await notes(codex)).length > 0, { timeout: 10_000, message: 'the alert' });
      const sent = await notes(codex);
      assert.equal(sent.length, 1, JSON.stringify(sent));
      assert.equal(sent[0].event, 'PermissionRequest');
      assert.equal(sent[0].title, 'Permission needed');
      assert.doesNotMatch(JSON.stringify(sent[0]), /hunter2|curl|zsh|folders|List the files|\bcat\b|\bls\b/);
      const unread = await page.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        for (const session of useStore.getState().allSessions)
          for (const window of session.windows)
            for (const p of window.panes) if (p.id === pane) return p.unread != null;
        return false;
      }, codex);
      assert(unread, 'the pane is marked');
    });

    await check('reloading while it waits replays no alert', async () => {
      await page.close();
      page = await open('authenticated');
      await surface(codex).getByRole('button', { name: 'Allow once', exact: true }).click();
      await surface(codex).getByRole('button', { name: 'Yes', exact: true }).click();
      await surface(codex).getByText('Removed', { exact: false }).first().waitFor({ timeout: 20_000 });
      await waitState(codex, 'done');
      assert.deepEqual(await notes(codex), []);
    });

    await check('completion still alerts through hooks', async () => {
      const response = await fetch(`${url}/api/panes/${codex}/notify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ hook_event_name: 'Stop', session_id: 'codex-thread' }),
      });
      assert.equal(response.status, 204);
      await poll(async () => (await notes(codex)).some((note) => note.event === 'Stop'), {
        timeout: 10_000,
        message: 'the completion alert',
      });
    });

    await check('the request shows the command tail and reason beside the decisions', async () => {
      // Leave room for a 900px chat beside the terminal.
      if (!phone) await page.setViewportSize({ width: 2100, height: 900 });
      const chat = surface(codex);
      const card = chat.locator('[data-request-text]');
      for (const [message, tail, sizes] of [
        [
          'wrapped permission',
          'last-directory',
          [
            [625, 871],
            [500, 800],
            [360, 600],
          ],
        ],
        [
          'ask permission',
          'ls',
          [
            [600, 360],
            [900, 300],
          ],
        ],
      ] as const) {
        await prompt(codex, message);
        await card.waitFor();
        // A phone's chat has only its own size.
        const own = await chat.evaluate((el) => [el.offsetWidth, el.offsetHeight]);
        for (const [width, height] of phone ? [own] : sizes) {
          await atChatSize(chat, width, height, async () => {
            await checkChatLayout(chat, ['Allow once', 'Allow for this session', 'Deny', 'Deny and stop'], 100);
            const text = await card.evaluate((el) => {
              const bounds = el.getBoundingClientRect();
              return [...el.children].map((child) => {
                const range = document.createRange();
                range.selectNodeContents(child);
                const last = [...range.getClientRects()].at(-1)!;
                return {
                  content: child.textContent,
                  visible:
                    last.width > 0 &&
                    last.right <= bounds.right + 1 &&
                    last.bottom <= bounds.bottom + 1 &&
                    child.scrollWidth <= child.clientWidth + 1,
                };
              });
            });
            assert(text[0].content?.endsWith(tail) && text[1].content === 'List the files', JSON.stringify(text));
            assert(
              text.every((line) => line.visible),
              JSON.stringify({ width, height, text }),
            );
          });
        }
        await chat.getByRole('button', { name: 'Deny', exact: true }).click();
        await card.waitFor({ state: 'detached' });
        await waitState(codex, 'done');
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
