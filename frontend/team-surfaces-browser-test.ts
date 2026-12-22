// browser-test-stack: team
// browser-test-stack: surface-stubs
/**
 * Team mode turns off the built-in browser, Neovim, and VS Code: the config
 * leaves them out, their routes refuse, their actions say so, and
 * `oodi open-editor` falls back to `$EDITOR`. The native editor still works,
 * and stands in for a configured VS Code. Stub programs on the server's `PATH`
 * record any run, through startup, Health, and an upgrade.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import {
  launchBrowser,
  openSettingsSection,
  poll,
  settled,
  signInAs,
  step,
  teamMembers,
  waitForAsync,
  writeConfig,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const { Ada } = teamMembers();
const bearer = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oodi-team-surfaces-')));
const file = join(dir, 'notes.txt');
writeFileSync(file, 'team notes\n');

const stubCalls = process.env.OODI_TEST_SURFACES;
assert(stubCalls, 'OODI_TEST_SURFACES is required');
/** Nothing ran Neovim, VS Code, or Chromium. */
const noneRan = (when: string) =>
  assert(!existsSync(stubCalls), `${when}: ${existsSync(stubCalls) ? readFileSync(stubCalls, 'utf8') : ''}`);

type Init = { method?: string; headers?: Record<string, string>; body?: string };
/** A request from the page, with the member's cookie. */
const status = (page: Page, path: string, init: Init = {}) =>
  page.evaluate(([path, init]) => fetch(path, { cache: 'no-store', ...init }).then((r) => r.status), [
    path,
    init,
  ] as const);

const browser = await launchBrowser();
try {
  const ada = await signInAs(browser, url, Ada);
  noneRan('startup');
  /** The config's surfaces as the page has it. */
  const surfaces = () =>
    ada.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { browser, editors, editor, team_url } = useStore.getState().config;
      return { browser, editors, editor, team: !!team_url };
    });
  const offConfig = { browser: false, editors: ['native'], editor: 'native', team: true };
  const nativeEditor = () => ada.locator('[data-native-editor]').first();
  const paneId = await ada.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const s = useStore.getState();
    const session = s.allSessions[0];
    const win = session.windows[session.active_window];
    return win.panes[win.active_pane].id as string;
  });

  await step('a configured VS Code falls back to the native editor', async () => {
    writeConfig(
      `editor = "vscode"\nwindow-grid-count = 7\n[keys]\neditor-vscode = "V"\neditor-neovim = "N"\n[team]\nurl = "${url}"\n`,
    );
    await waitForAsync(ada, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().config?.window_grid_count === 7;
    });
    assert.deepEqual(await surfaces(), offConfig);
    // No browser button; the editor button is the native editor's.
    assert.equal(await ada.getByRole('button', { name: 'Browser', exact: true }).count(), 0);
    assert.equal(await ada.getByRole('button', { name: /Neovim|VS Code/ }).count(), 0);
    await ada.getByRole('button', { name: 'Editor', exact: true }).click();
    await nativeEditor().waitFor();
    await ada.getByRole('button', { name: 'Hide editor', exact: true, pressed: true }).click();
    await nativeEditor().waitFor({ state: 'hidden' });
    // Without a kind, `oodi open-editor` follows the setting, so the native editor.
    const reply = await fetch(`${url}/api/panes/${paneId}/open-editor`, {
      method: 'POST',
      headers: bearer,
      body: JSON.stringify({ path: file, line: 1, editor: null }),
    });
    assert.deepEqual(await reply.json(), { opened: true });
    await nativeEditor().getByText('team notes').waitFor();
    await ada.getByRole('button', { name: 'Hide editor', exact: true }).click();
    await nativeEditor().waitFor({ state: 'hidden' });
    noneRan('config reload');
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
    noneRan('routes and Health');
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

  await step('key help and Settings list none of them', async () => {
    const off = await ada.evaluate(async () => {
      const { actionLabel } = await import('/src/lib/actionLabel.ts' as string);
      return ['browser', 'editor-neovim', 'editor-vscode', 'shut-down-neovim', 'shut-down-vscode'].map((a) =>
        actionLabel(a),
      ) as string[];
    });
    const listsNone = async (where: string, text: string) => {
      const lines = text.split('\n').map((line) => line.trim());
      for (const label of off) assert(!lines.includes(label), `${where} lists ${label}`);
    };
    await ada.locator('[data-pane-terminal]').first().click();
    await ada.keyboard.press('Control+a');
    await ada.keyboard.type('?');
    const help = ada.getByRole('dialog');
    await help.getByText('File browser', { exact: true }).waitFor();
    await listsNone('key help', await help.innerText());
    await ada.keyboard.press('Escape');
    await help.waitFor({ state: 'detached' });

    await ada.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setSettingsOpen(true);
    });
    const settings = ada.locator('dialog[open]');
    await openSettingsSection(settings, 'Key binds');
    await settings.locator('[data-tab-panel]').getByText('File browser', { exact: true }).waitFor();
    await listsNone('Settings', await settings.locator('[data-tab-panel]').innerText());
    await ada.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setSettingsOpen(false);
    });
    await settings.waitFor({ state: 'detached' });
  });

  await step('their keys say they are off', async () => {
    await ada.locator('[data-pane-terminal]').first().click();
    await ada.keyboard.press('Control+a');
    await ada.keyboard.press('b');
    await ada.getByText('The browser is off in team mode', { exact: true }).first().waitFor();
    await ada.keyboard.press('Control+a');
    await ada.keyboard.press('Shift+V');
    await ada.getByText('VS Code is off in team mode', { exact: true }).first().waitFor();
    await ada.keyboard.press('Control+a');
    await ada.keyboard.press('Shift+N');
    await ada.getByText('Neovim is off in team mode', { exact: true }).first().waitFor();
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
    await ada.locator(`[data-native-editor][data-pane-id="${paneId}"]`).waitFor({ state: 'hidden' });
  });

  await step('an upgrade starts none of them either', async () => {
    const info = (await (await fetch(`${url}/api/info`, { headers: bearer })).json()) as {
      executable: string;
      instance: string;
    };
    const upgrade = await fetch(`${url}/api/server/upgrade`, {
      method: 'POST',
      headers: bearer,
      body: JSON.stringify({ executable: info.executable }),
    });
    assert.equal(upgrade.status, 202);
    await poll(async () => {
      const now = await fetch(`${url}/api/info`, { headers: bearer }).catch(() => null);
      return !!now?.ok && ((await now.json()) as { instance: string }).instance !== info.instance;
    });
    await waitForAsync(ada, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().controlConnectionState === 'connected';
    });
    await settled(ada);
    assert.deepEqual(await surfaces(), offConfig);
    noneRan('upgrade');
  });

  await step('oodi open-editor --kind neovim or vscode runs $EDITOR', async () => {
    const input = (text: string) =>
      fetch(`${url}/api/panes/${paneId}/input`, {
        method: 'POST',
        headers: bearer,
        body: JSON.stringify({ text, keys: ['Enter'] }),
      });
    const screen = async (expected: (text: string) => boolean, what: string) => {
      let text = '';
      await poll(
        async () => {
          text = await (await fetch(`${url}/api/panes/${paneId}/capture`, { headers: bearer })).text();
          return expected(text);
        },
        { timeout: 15_000 },
      ).catch(() => assert.fail(`${what}:\n${text}`));
    };
    for (const kind of ['neovim', 'vscode']) {
      assert((await input(`clear; "$OODI_BIN" open-editor --kind ${kind} ${file}; echo "rc-${kind}=$?"`)).ok);
      await screen((text) => text.includes('[test-editor]') && text.includes('team notes'), `${kind}: no $EDITOR`);
      await input('');
      await screen((text) => text.includes(`rc-${kind}=0`), `${kind}: $EDITOR didn't exit`);
    }
    noneRan('open-editor');
  });
} finally {
  await browser.close();
}
