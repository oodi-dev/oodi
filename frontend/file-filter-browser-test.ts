/** No matches in the file filter and searches show no stale preview, and recover. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oodi-file-filter-')));
for (const name of ['alpha', 'beta', 'gamma']) writeFileSync(join(dir, `${name}.txt`), `${name} body\n`);
mkdirSync(join(dir, 'zz-empty'));

const created = await fetch(`${url}/api/sessions`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ name: `file-filter-${Date.now()}`, cwd: dir }),
});
assert(created.ok);
const session = await created.json();

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const actions: [string, string][] = [];
  page.on('websocket', (socket) => {
    if (!['/ws/control', '/ws/files'].includes(new URL(socket.url()).pathname)) return;
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const { type, path, text, payload: params } = JSON.parse(payload);
      if (type === 'change_directory') actions.push([type, path]);
      if (type === 'write_pane_input') actions.push([type, text]);
      if (type === 'list_dir' || type === 'list_tree') actions.push([type, params.root]);
      if (type === 'open_if_binary' || type === 'read_file') actions.push([type, params.path]);
    });
  });
  await page.goto(`${url}/s/${encodeURIComponent(session.name)}`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().terminals.size > 0;
  });
  await page.locator('[data-pane-terminal]').first().click();

  const preview = page.locator('.file-preview-content');
  const list = page.getByRole('group', { name: 'Files', exact: true });
  /** Waits until the preview shows `text` and none of the file bodies in `absent`. */
  const previewShows = async (text: string, absent: string[] = []) => {
    await waitForAsync(
      page,
      ({ text, absent }) => {
        const content = document.querySelector('.file-preview-content')?.textContent ?? '';
        return content.includes(text) && absent.every((body) => !content.includes(body));
      },
      { text, absent },
    );
  };
  const bodies = ['alpha body', 'beta body', 'gamma body'];
  const neutral = async () => {
    await previewShows('Select a file to preview', bodies);
    await settled(page);
    assert.equal(await preview.getByText(/ body$/).count(), 0);
  };
  const focusedRow = () => list.locator('[data-index].bg-accent-bg').textContent();
  /** Moves the list focus down to `name`. */
  const focus = async (name: string) => {
    for (let i = 0; i < 5 && !((await focusedRow()) ?? '').includes(name); i++) {
      await page.keyboard.press('j');
      await settled(page);
    }
    assert.match((await focusedRow()) ?? '', new RegExp(name.replace('.', '\\.')));
  };

  const openFiles = async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('f');
    await list.getByText('beta.txt').waitFor();
    await settled(page);
  };

  await step('open on a file', async () => {
    await openFiles();
    await focus('beta.txt');
    await previewShows('beta body');
  });

  const pressWithoutMatch = async (key: string) => {
    assert.match((await focusedRow()) ?? '', /beta\.txt/);
    await page.keyboard.press('/');
    await page.keyboard.type('qqq');
    await list.getByText('No matches').waitFor();
    assert.equal(await list.getByText('Empty directory').count(), 0);
    await neutral();
    const before = actions.length;
    await page.keyboard.press(key);
    await settled(page);
    assert.equal(await list.innerText(), 'No matches');
    assert(await page.getByText('Filter: qqq', { exact: true }).isVisible());
    assert.equal(await preview.innerText(), 'Select a file to preview');
    assert.deepEqual(actions.slice(before), []);
  };

  for (const key of ['Enter', 'Control+Enter']) {
    await step(`${key} without a match lets Escape restore the previous file`, async () => {
      await pressWithoutMatch(key);
      await page.keyboard.press('Escape');
      await previewShows('beta body');
      assert.match((await focusedRow()) ?? '', /beta\.txt/);
    });

    await step(`${key} without a match leaves the filter editable`, async () => {
      await pressWithoutMatch(key);
      for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
      await page.keyboard.type('gam');
      await previewShows('gamma body');
      assert.match((await focusedRow()) ?? '', /gamma\.txt/);

      await page.keyboard.press('Escape');
      await list.getByText('alpha.txt').waitFor();
      await previewShows('gamma body');
      assert.match((await focusedRow()) ?? '', /gamma\.txt/);
      await page.keyboard.press('k');
      await previewShows('beta body');
    });
  }

  await step('file and content search without results clear the preview', async () => {
    await page.keyboard.press('f');
    const files = page.getByPlaceholder('Search files…');
    await files.waitFor();
    await neutral();
    await page.keyboard.type('nonexistent');
    await page.getByText('No results').waitFor();
    await neutral();
    await page.keyboard.press('Tab');
    await page.getByPlaceholder('Search content…').waitFor();
    await page.getByText('No results').waitFor();
    await neutral();
  });

  await step('a content match restores its preview, and Escape the list', async () => {
    await page.getByPlaceholder('Search content…').fill('gamma body');
    await previewShows('gamma body');
    await page.keyboard.press('Tab');
    await page.getByPlaceholder('Search files…').fill('alpha');
    await previewShows('alpha body');
    await page.getByPlaceholder('Search files…').fill('nonexistent');
    await page.getByText('No results').waitFor();
    await neutral();
    await page.keyboard.press('Escape');
    await list.getByText('beta.txt').waitFor();
    await settled(page);
    assert.equal(
      await list
        .locator('[data-index="0"]')
        .getAttribute('class')
        .then((c) => c?.includes('bg-accent-bg')),
      true,
    );
    assert.equal(await preview.getByText('Select a file to preview').count(), 0);
  });

  await step('a real empty folder still says so', async () => {
    await focus('zz-empty');
    await page.keyboard.press('l');
    await list.getByText('Empty directory').waitFor();
    assert.equal(await list.getByText('No matches').count(), 0);
    await neutral();
  });

  await step('Ctrl+Enter inserts the focused match and Enter opens a matching file', async () => {
    await page.keyboard.press('h');
    await list.getByText('beta.txt').waitFor();
    await page.keyboard.press('/');
    await page.keyboard.type('txt');
    await page.keyboard.press('ArrowDown');
    await previewShows('beta body');
    const beforeInsert = actions.length;
    await page.keyboard.press('Control+Enter');
    await list.waitFor({ state: 'hidden' });
    await settled(page);
    assert.deepEqual(actions.slice(beforeInsert), [['write_pane_input', join(dir, 'beta.txt')]]);

    await openFiles();
    await page.keyboard.press('/');
    await page.keyboard.type('gam');
    await previewShows('gamma body');
    const beforeOpen = actions.length;
    await page.keyboard.press('Enter');
    await list.waitFor({ state: 'hidden' });
    await settled(page);
    assert.deepEqual(actions.slice(beforeOpen), [['open_if_binary', join(dir, 'gamma.txt')]]);
  });

  assert.deepEqual(errors, []);
  console.log('file filter browser test passed');
} finally {
  await browser.close();
  await fetch(`${url}/api/sessions/${session.id}`, { method: 'DELETE', headers }).catch(() => {});
  rmSync(dir, { recursive: true, force: true });
}
