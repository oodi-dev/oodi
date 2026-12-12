// browser-test-stack: team
/**
 * Team mode turns off the built-in browser, Neovim, and VS Code: the config
 * leaves them out, their routes refuse, their actions say so, and
 * `oodi open-editor` falls back to `$EDITOR`. The native editor still works.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { launchBrowser, poll, settled, signInAs, step, teamMembers } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const { Ada } = teamMembers();
const bearer = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oodi-team-surfaces-')));
const file = join(dir, 'notes.txt');
writeFileSync(file, 'team notes\n');

type Init = { method?: string; headers?: Record<string, string>; body?: string };
/** A request from the page, with the member's cookie. */
const status = (page: Page, path: string, init: Init = {}) =>
  page.evaluate(
    ([path, init]) => fetch(path, { cache: 'no-store', ...init }).then((r) => r.status),
    [path, init] as const,
  );

const browser = await launchBrowser();
try {
  const ada = await signInAs(browser, url, Ada);
  const paneId = await ada.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const s = useStore.getState();
    const session = s.allSessions[0];
    const win = session.windows[session.active_window];
    return win.panes[win.active_pane].id as string;
  });

  await step('the config leaves the three surfaces out', async () => {
    const config = await ada.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { browser, editors, editor, team_url } = useStore.getState().config;
      return { browser, editors, editor, team: !!team_url };
    });
    assert.deepEqual(config, { browser: false, editors: ['native'], editor: 'native', team: true });
    // No browser button; the editor button is the native editor's.
    assert.equal(await ada.getByRole('button', { name: 'Browser', exact: true }).count(), 0);
    assert.equal(await ada.getByRole('button', { name: /Neovim|VS Code/ }).count(), 0);
  });

  await step('their routes refuse members and the token alike', async () => {
    for (const [path, init] of [
      ['/ws/browser', {}],
      ['/ws/nvim', {}],
      ['/api/nvim/file', {}],
      ['/api/vscode', {}],
      ['/api/vscode/license', { method: 'POST' }],
      ['/vscode/', {}],
    ] as const) {
      assert.equal(await status(ada, path, init), 403, `member: ${path}`);
      const response = await fetch(`${url}${path}`, { headers: bearer, method: init.method ?? 'GET' });
      assert.equal(response.status, 403, `token: ${path}`);
    }
    for (const editor of ['neovim', 'vscode']) {
      const reply = await fetch(`${url}/api/panes/${paneId}/open-editor`, {
        method: 'POST',
        headers: bearer,
        body: JSON.stringify({ path: file, line: 1, editor }),
      });
      assert.equal(reply.status, 403, editor);
    }
    // The Health tab doesn't even run them for a version.
    const health = (await (await fetch(`${url}/api/health`, { headers: bearer })).json()) as {
      groups: { title: string }[];
    };
    assert(!health.groups.some((group) => group.title === 'Surfaces'), JSON.stringify(health.groups));
  });

  await step('the palette lists none of them', async () => {
    await ada.locator('[data-pane-terminal]').first().click();
    await ada.keyboard.press('Control+a');
    await ada.keyboard.type(':');
    const palette = ada.getByRole('dialog');
    const input = palette.getByRole('combobox').first();
    for (const query of ['neovim', 'vs code', 'browser']) {
      await input.fill(query);
      await settled(ada);
      const labels = await palette.getByRole('option').allInnerTexts();
      assert(!labels.some((label) => /Neovim|VS Code|^Browser/.test(label)), `${query}: ${labels.join(' | ')}`);
    }
    await ada.keyboard.press('Escape');
    await palette.waitFor({ state: 'detached' });
  });

  await step('the browser key says it is off', async () => {
    await ada.locator('[data-pane-terminal]').first().click();
    await ada.keyboard.press('Control+a');
    await ada.keyboard.press('b');
    await ada.getByText('The browser is off in team mode', { exact: true }).first().waitFor();
    const open = await ada.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const s = useStore.getState();
      s.setNvimOpen(true);
      s.setVscodeOpen(true);
      const after = useStore.getState();
      return after.browserOpen || after.nvimOpen || after.vscodeOpen;
    });
    assert.equal(open, false);
  });

  await step('the editor key opens the native editor', async () => {
    await ada.locator('[data-pane-terminal]').first().click();
    await ada.keyboard.press('Control+a');
    await ada.keyboard.press('e');
    await ada.locator(`[data-native-editor][data-pane-id="${paneId}"]`).waitFor();
    await ada.keyboard.press('Control+a');
    await ada.keyboard.press('e');
    await ada.locator(`[data-native-editor][data-pane-id="${paneId}"]`).waitFor({ state: 'detached' });
  });

  await step('oodi open-editor --kind neovim runs $EDITOR', async () => {
    const input = await fetch(`${url}/api/panes/${paneId}/input`, {
      method: 'POST',
      headers: bearer,
      body: JSON.stringify({ text: `clear; "$OODI_BIN" open-editor --kind neovim ${file}`, keys: ['Enter'] }),
    });
    assert(input.ok, `input: ${input.status}`);
    let text = '';
    await poll(
      async () => {
        text = await (await fetch(`${url}/api/panes/${paneId}/capture`, { headers: bearer })).text();
        return text.includes('[test-editor]') && text.includes('team notes');
      },
      { timeout: 15_000 },
    ).catch(() => assert.fail(`$EDITOR didn't run:\n${text}`));
    await fetch(`${url}/api/panes/${paneId}/input`, {
      method: 'POST',
      headers: bearer,
      body: JSON.stringify({ text: '', keys: ['Enter'] }),
    });
  });
} finally {
  await browser.close();
}
