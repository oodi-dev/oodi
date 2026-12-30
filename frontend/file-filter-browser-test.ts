// browser-test-stack: missing-home
/** No matches in the file filter and searches show no stale preview, and recover. */
import { checkFilterCommits, checkRapidFilter, commitKeys, rapidKeys } from './rapid-filter-checks';
import { checkFilename } from './filename-checks';
import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, poll, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oodi-file-filter-')));
for (const name of ['alpha', 'beta', 'gamma']) writeFileSync(join(dir, `${name}.txt`), `${name} body\n`);
const locked = join(dir, 'zz-locked');
mkdirSync(locked);
writeFileSync(join(locked, 'unlocked.txt'), 'readable');
mkdirSync(join(dir, 'zz-empty'));
mkdirSync(join(dir, 'zz-hidden'));
writeFileSync(join(dir, 'zz-hidden', '.env'), 'X=1\n');

const created = await fetch(`${url}/api/sessions`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ name: `file-filter-${Date.now()}`, cwd: dir }),
});
assert(created.ok);
const session = await created.json();

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const actions: [string, string][] = [];
  const scans: string[] = [];
  page.on('websocket', (socket) => {
    if (!['/ws/control', '/ws/files'].includes(new URL(socket.url()).pathname)) return;
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const { type, path, text, payload: params } = JSON.parse(payload);
      if (type === 'git_status' && params.path !== '.') scans.push(params.path);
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
  const focusedRow = () => list.locator('[data-index][aria-current="true"]').textContent();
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

  const hints = page.locator('[data-file-hints]');
  const expectHints = async (...expected: string[]) => {
    assert.deepEqual(
      await hints
        .getByRole('button')
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label'))),
      expected,
    );
  };
  const expectEmptyHints = async (desktop: string[], narrow = desktop) => {
    for (const viewport of [
      { width: 320, height: 540 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await settled(page);
      await expectHints(...(viewport.width === 320 ? narrow : desktop));
      assert(
        await hints.evaluate((footer) => {
          const bounds = footer.getBoundingClientRect();
          return [...footer.querySelectorAll('button')].every((button) => {
            const rect = button.getBoundingClientRect();
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              rect.left >= Math.max(0, bounds.left) &&
              rect.right <= Math.min(innerWidth, bounds.right) &&
              rect.top >= 0 &&
              rect.bottom <= innerHeight
            );
          });
        }),
        `Empty hints clipped at ${viewport.width}px`,
      );
    }
  };
  await step('a question mark types into the filter', async () => {
    await page.keyboard.press('/');
    await page.keyboard.press('?');
    await page.getByText('Filter: ?', { exact: true }).waitFor();
    await expectHints('esc: close filter');
    await page.keyboard.press('Escape');
    await previewShows('beta body');
  });

  const navigation = ['up: navigate', 'down: navigate'];
  const insert = 'ctrl+enter: insert path';
  const closeFilter = 'esc: close filter';
  const fileSearch = ['tab: content search', 'esc: exit search'];
  const contentSearch = ['tab: file search', 'esc: exit search'];
  const typeQuery = async (query: string) => {
    const input = page.getByPlaceholder(/^Search (files|content)…$/);
    // Ctrl+A is the oodi prefix on Linux.
    for (const _ of await input.inputValue()) await page.keyboard.press('Backspace');
    await page.keyboard.type(query);
    assert.equal(await input.inputValue(), query);
  };

  const warning = page.getByRole('status').filter({ hasText: 'Partial results' });
  const alert = page.getByRole('alert').filter({ hasText: 'Can’t open' });
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  const content = page.getByPlaceholder('Search content…');
  const matches = page.getByRole('group', { name: 'Search results' });
  const longQuery = 'x'.repeat(200);
  const expectCentered = async (message: Locator) => {
    const offset = await message.evaluate((el) => {
      const area = el.closest('[data-preview-viewport]')!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return (box.top + box.bottom - area.top - area.bottom) / 2;
    });
    assert(Math.abs(offset) <= 1, `empty message off center by ${offset}px`);
  };
  const checkWrap = async (message: Locator) => {
    await message.waitFor();
    await settled(page);
    const size = await message.evaluate((element) => {
      const panel = element.closest('[data-preview-viewport]')!;
      const box = element.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      return {
        width: box.width,
        height: box.height,
        panel: bounds.width,
        fits:
          box.left >= bounds.left - 1 && box.right <= bounds.right + 1 && panel.scrollWidth <= panel.clientWidth + 1,
      };
    });
    assert(size.fits && size.height > 40, JSON.stringify(size));
    console.log('200-character miss', size);
  };

  await step('rapid file filter edits keep the matching preview', async () => {
    await page.keyboard.press('/');
    await checkRapidFilter(page, 'alp', 'files');
    assert.match((await focusedRow())!, /alpha.txt/);
    await previewShows('alpha body');
    const before = actions.length;
    await rapidKeys(page, 'q', 'Enter');
    assert.deepEqual(actions.slice(before), []);
    assert.equal(await list.innerText(), 'No files match “alpq”.');
    await expectCentered(list.getByText('No files match “alpq”.'));
    assert.equal(await page.locator('[data-launch-status]:not(:empty), [data-toast-id]').count(), 0);
    await page.keyboard.press('Escape');
  });

  await step('fast filter keys commit cleanly and reload only what changes', async () => {
    await checkFilterCommits(page, 'alp', 'a');
    await previewShows('alpha body');
    const [requests, scanned] = [actions.length, scans.length];
    await page.keyboard.press('/');
    assert.deepEqual(await commitKeys(page, 'z', 'z', '-'), ['z', 'zz', 'zz-']);
    assert.match((await focusedRow())!, /zz-empty/);
    await previewShows('Empty directory');
    assert.deepEqual(actions.slice(requests), [['list_tree', join(dir, 'zz-empty')]]);
    assert.deepEqual(scans.slice(scanned), []);
    await page.keyboard.press('Escape');
    await focus('alpha.txt');
    await previewShows('alpha body');
  });

  await step('long misses wrap in the filter and both search modes', async () => {
    await page.keyboard.press('/');
    await page.keyboard.type(longQuery);
    await page.getByText('Filter: ' + longQuery, { exact: true }).waitFor();
    await checkWrap(list.getByText(`No files match “${longQuery}”.`));
    await page.keyboard.press('Escape');
    await page.keyboard.press('f');
    await page.getByPlaceholder('Search files…').fill(longQuery);
    await checkWrap(matches.getByText(`No files match “${longQuery}”.`));
    await page.keyboard.press('Tab');
    await checkWrap(matches.getByText(`No file contains “${longQuery}”.`));
    await page.keyboard.press('Escape');
  });

  await step('a missing Home keeps the current listing and preview until retry succeeds', async () => {
    await focus('beta.txt');
    await previewShows('beta body');
    await page.keyboard.press('~');
    await alert.filter({ hasText: 'Can’t open Home. Folder not found.' }).waitFor();
    assert.equal(await alert.locator('[data-state-shape="error"]').getAttribute('aria-hidden'), 'true');
    assert((await alert.innerText()).includes(`Still showing ${dir}.`));
    assert.match((await focusedRow())!, /beta.txt/);
    await previewShows('beta body');
    const home = join(process.env.OODI_TEST_CONFIG_HOME!, '..', 'account');
    assert(!(await alert.innerText()).includes(home));
    mkdirSync(home);
    writeFileSync(join(home, 'home.txt'), 'test home');
    await retry.press('Enter');
    await list.getByText('home.txt').waitFor();
    assert.equal(await alert.count(), 0);
    await page.keyboard.press('q');
    await list.waitFor({ state: 'hidden' });
    await settled(page);
  });

  await step('a missing starting directory has no stale or empty listing', async () => {
    const missing = join(dir, 'missing');
    await page.evaluate(async (path) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      state.setFileBrowserOpen(true, path, [...state.terminals.keys()][0], 'files');
    }, missing);
    await alert.filter({ hasText: 'Folder not found' }).waitFor();
    const dialog = page.getByRole('dialog', { name: 'Files' });
    assert.doesNotMatch(await dialog.innerText(), /Still showing|Empty directory|home\.txt/);
    await page.keyboard.press('h');
    await list.getByText('beta.txt').waitFor();
    assert.equal(await alert.count(), 0);
    await page.keyboard.press('q');
    await list.waitFor({ state: 'hidden' });
    await settled(page);
  });

  await step('permission errors retain list focus and recover without closing Files', async () => {
    chmodSync(locked, 0);
    await openFiles();
    await focus('zz-locked');
    await previewShows('Permission denied');
    await page.keyboard.press('l');
    await alert.filter({ hasText: 'Permission denied' }).waitFor();
    const message = await alert.innerText();
    assert(message.includes('zz-locked') && message.includes(`Still showing ${dir}.`));
    assert.doesNotMatch(message, /os error/);
    assert.match((await focusedRow())!, /zz-locked/);
    await retry.focus();
    await page.keyboard.press('j');
    await previewShows('alpha body');
    assert.equal(await retry.evaluate((el) => el === document.activeElement), false);
    await retry.focus();
    await page.keyboard.press('/');
    await alert.waitFor({ state: 'hidden' });
    await page.keyboard.type('gam');
    await previewShows('gamma body');
    await page.keyboard.press('Escape');
    await page.keyboard.press('k');
    await previewShows('beta body');
    await page.keyboard.press('k');
    await previewShows('alpha body');
    // Reading names is insufficient when every metadata lookup fails.
    chmodSync(locked, 0o400);
    await page.keyboard.press('k');
    await previewShows('Permission denied', ['Empty directory']);
    await page.keyboard.press('l');
    await list.getByText('zz-locked').waitFor();
    assert.match(await alert.innerText(), /Permission denied/);
    assert.match((await focusedRow())!, /zz-locked/);
    chmodSync(locked, 0o700);
    await page.keyboard.press('l');
    await list.getByText('unlocked.txt').waitFor();
    assert.equal(await alert.count(), 0);
    await page.keyboard.press('h');
    await list.getByText('beta.txt').waitFor();
  });

  await step('a deeper preview keeps readable siblings of an inaccessible folder', async () => {
    const blocked = join(locked, 'blocked-child');
    const readable = join(locked, 'readable-child');
    mkdirSync(blocked);
    mkdirSync(readable);
    writeFileSync(join(readable, 'nested.txt'), 'nested');
    chmodSync(blocked, 0);
    try {
      await focus('zz-locked');
      await page.keyboard.press('Control+n');
      await previewShows('nested.txt', ['Permission denied']);
      await previewShows('blocked-child');
      await previewShows('unlocked.txt');
      await page.keyboard.press('Control+p');
      await previewShows('blocked-child', ['nested.txt']);
    } finally {
      chmodSync(blocked, 0o700);
    }
  });

  await step('partial matches, partial misses and invalid patterns stay distinct', async () => {
    chmodSync(locked, 0);
    await page.keyboard.press('s');
    await content.fill('gamma body');
    await warning.waitFor();
    await matches.getByText('gamma body').waitFor();
    await previewShows('gamma body');
    await expectHints(...navigation, 'enter: open at line', insert, ...contentSearch);
    await content.fill('absent');
    await matches.getByText('No matches for “absent” in the files that could be read.').waitFor();
    assert.equal(await matches.locator('[data-state-shape="error"]').count(), 0);
    await warning.waitFor();
    await neutral();
    assert.doesNotMatch(await matches.innerText(), /Content search failed|No file contains|gamma/);
    await expectHints(...contentSearch);
    await content.fill('[');
    const failed = matches.getByText(/Content search failed/);
    await failed.waitFor();
    assert.equal(await failed.locator('[data-state-shape="error"]').getAttribute('aria-hidden'), 'true');
    assert.equal(await warning.count(), 0);
    assert.doesNotMatch(await matches.innerText(), /No matches|ripgrep|exit status|gamma/);
    chmodSync(locked, 0o700);
    await content.fill('');
    await matches.getByText('Type to search').waitFor();
    await content.fill('alpha body');
    await previewShows('alpha body');
    assert.equal(await warning.count(), 0);
    assert.equal(await failed.count(), 0);
    await page.keyboard.press('Escape');
    await list.getByText('beta.txt').waitFor();
  });

  await focus('beta.txt');
  await previewShows('beta body');

  const pressWithoutMatch = async (key: string) => {
    assert.match((await focusedRow()) ?? '', /beta\.txt/);
    await page.keyboard.press('/');
    await page.keyboard.type('qqq');
    await list.getByText('No files match “qqq”.').waitFor();
    assert.equal(await list.getByText(/Empty directory/).count(), 0);
    await neutral();
    const before = actions.length;
    await page.keyboard.press(key);
    await settled(page);
    assert.equal(await list.innerText(), 'No files match “qqq”.');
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
      await expectEmptyHints([closeFilter]);
      for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
      await page.keyboard.type('gam');
      await previewShows('gamma body');
      await expectHints(...navigation, 'enter: open/cd', insert, 'ctrl+d: scroll', 'ctrl+u: scroll', closeFilter);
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
    await expectCentered(matches.getByText('Type to search'));
    await page.locator('[data-field]').filter({ has: files }).locator('svg').click();
    assert(await files.evaluate((el) => el === document.activeElement), 'search icon focuses the input');
    await page.keyboard.press('?');
    assert.equal(await files.inputValue(), '?');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('nonexistent');
    await page.getByText('No files match “nonexistent”.').waitFor();
    await neutral();
    await expectEmptyHints(fileSearch, ['tab: content', 'esc: exit search']);
    await page.keyboard.press('Tab');
    await page.getByPlaceholder('Search content…').waitFor();
    await page.getByText('No file contains “nonexistent”.').waitFor();
    await neutral();
    await expectEmptyHints(contentSearch, ['tab: files', 'esc: exit search']);
  });

  await step('a content match restores its preview, and Escape the list', async () => {
    await typeQuery('gamma body');
    await previewShows('gamma body');
    await expectHints(...navigation, 'enter: open at line', insert, ...contentSearch);
    await page.keyboard.press('Tab');
    await page.getByPlaceholder('Search files…').waitFor();
    await typeQuery('alpha');
    await previewShows('alpha body');
    await expectHints(...navigation, 'enter: open', insert, ...fileSearch);
    await typeQuery('nonexistent');
    await page.getByText('No files match “nonexistent”.').waitFor();
    await neutral();
    await page.keyboard.press('Escape');
    await list.getByText('beta.txt').waitFor();
    await settled(page);
    assert.equal((await list.locator('[data-index="0"]').getAttribute('aria-current')) === 'true', true);
    assert.equal(await preview.getByText('Select a file to preview').count(), 0);
  });

  await step('a real empty folder still says so', async () => {
    await focus('zz-empty');
    await previewShows('Empty directory', ['No visible entries']);
    await page.keyboard.press('l');
    await list.getByText('Empty directory. Press a to add a file.').waitFor();
    assert.equal(await list.getByText(/match/).count(), 0);
    await neutral();
  });

  await step('a folder of dotfiles says how to show them', async () => {
    await page.keyboard.press('h');
    await focus('zz-hidden');
    await previewShows('No visible entries', ['Empty directory']);
    await page.keyboard.press('l');
    await list.getByText('Only dotfiles here. Press . to show them.').waitFor();
    await page.keyboard.press('.');
    await list.getByText('.env').waitFor();
    await page.keyboard.press('.');
    await list.getByText('Only dotfiles here. Press . to show them.').waitFor();
  });

  await step('a late listing keeps the preview of the focused search result', async () => {
    const late = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    late.on('pageerror', (error) => errors.push(error.message));
    let release: (() => void) | undefined;
    await late.routeWebSocket(/\/ws\/files$/, (socket) => {
      const server = socket.connectToServer();
      let heldId: string | undefined;
      socket.onMessage((message) => {
        const { id, type } = JSON.parse(message.toString());
        if (type === 'list_dir') heldId ??= id;
        server.send(message);
      });
      server.onMessage((message) => {
        if (heldId && JSON.parse(message.toString()).id === heldId) release = () => socket.send(message);
        else socket.send(message);
      });
    });
    await late.goto(`${url}/s/${encodeURIComponent(session.name)}`);
    await late.getByLabel('Access token').fill(token);
    await late.getByRole('button', { name: 'Connect', exact: true }).click();
    await late.locator('[data-pane-terminal]').first().click();
    await settled(late);
    await late.keyboard.press('Control+a');
    await late.keyboard.press('f');
    const sendLate = await poll(() => release);
    await settled(late);
    await late.keyboard.press('f');
    await late.getByPlaceholder('Search files…').fill('alpha');
    const result = late.getByRole('group', { name: 'Search results' }).locator('[data-index="0"]');
    await result.getByText('alpha.txt').waitFor();
    // The preview says Loading until the listing arrives, even with the file read.
    await waitForAsync(late, async () => {
      const { useFileStore } = await import('/src/state/fileStore.ts' as string);
      return !!useFileStore.getState().fileContent?.content.includes('alpha body');
    });
    sendLate();
    await waitForAsync(late, async () => {
      const { useFileStore } = await import('/src/state/fileStore.ts' as string);
      return useFileStore.getState().entries.length > 0;
    });
    await settled(late);
    await late.locator('.file-preview-content').getByText('alpha body').waitFor({ timeout: 5000 });
    await checkFilename(late.locator('.file-preview-content'), 'alpha.txt');
    assert.match(await result.innerText(), /alpha\.txt/);
    await late.close();
  });

  await step('search in a narrow window wraps and ignores a late partial result', async () => {
    const narrow = await browser.newPage({
      viewport: { width: 390, height: 844 },
      colorScheme: 'light',
    });
    let release: (() => void) | undefined;
    let partial = false;
    let attempts = 0;
    const install = 'File search needs fd (`winget install sharkdp.fd`)';
    await narrow.routeWebSocket(/\/ws\/files$/, (socket) => {
      const server = socket.connectToServer();
      let heldId: string | undefined;
      socket.onMessage((message) => {
        const { id, type, payload } = JSON.parse(message.toString());
        if (type === 'search_files' && payload.query === 'missing-fd') {
          socket.send(JSON.stringify({ type: 'error', id, payload: { message: install } }));
          return;
        }
        if (type === 'search_content' && payload.query === 'alpha body' && ++attempts === 1) {
          void socket.close();
          return;
        }
        if (type === 'search_content' && payload.query === 'gamma body') heldId = id;
        server.send(message);
      });
      server.onMessage((message) => {
        const { id } = JSON.parse(message.toString());
        if (heldId && id === heldId) {
          partial = JSON.parse(message.toString()).payload.partial;
          release = () => socket.send(message);
        } else socket.send(message);
      });
    });
    narrow.on('pageerror', (error) => errors.push(error.message));
    await narrow.goto(`${url}/s/${encodeURIComponent(session.name)}`);
    await narrow.getByLabel('Access token').fill(token);
    const button = (name: string) => narrow.getByRole('button', { name, exact: true });
    await button('Connect').click();
    await narrow.locator('[data-pane-terminal]').first().click();
    await settled(narrow);
    chmodSync(locked, 0);
    await narrow.keyboard.press('Control+a');
    await narrow.keyboard.press('f');
    await narrow.getByRole('group', { name: 'Files', exact: true }).getByText('zz-locked').click();
    const denied = narrow.getByRole('alert').filter({ hasText: 'Permission denied' });
    await denied.waitFor();
    for (const [width, height] of [
      [320, 280],
      [844, 390],
      [390, 844],
    ]) {
      await narrow.setViewportSize({ width, height });
      await settled(narrow);
      const size = await denied.evaluate((el) => {
        const paths = Array.from(el.querySelectorAll('bdi'));
        return {
          height: el.clientHeight,
          scroll: el.scrollHeight,
          endsVisible:
            paths.length === 2 &&
            paths.every((path) => {
              const box = path.getBoundingClientRect();
              const viewport = path.parentElement!.getBoundingClientRect();
              return viewport.width >= 80 && box.right <= viewport.right + 1 && box.right > viewport.left;
            }),
        };
      });
      console.log('folder alert', width, size);
      assert(size.scroll <= size.height + 1 && size.endsVisible, JSON.stringify(size));
    }
    const retrySize = await button('Retry').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        height: r.height,
        width: r.width,
        hit: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
      };
    });
    assert(retrySize.hit, JSON.stringify(retrySize));
    console.log('retry', retrySize);
    chmodSync(locked, 0o700);
    await button('Retry').click();
    const files = narrow.getByRole('group', { name: 'Files', exact: true });
    await files.getByText('unlocked.txt').waitFor();
    await narrow.keyboard.press('h');
    await files.getByText('zz-locked').waitFor();
    await narrow.keyboard.press('f');
    const input = narrow.getByPlaceholder('Search files…');
    await input.fill(longQuery);
    const results = narrow.getByRole('group', { name: 'Search results' });
    await results.getByText(`No files match “${longQuery}”.`).waitFor();
    assert(await results.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await input.fill('missing-fd');
    await results.getByText(install).waitFor();
    await input.fill('');
    await input.press('Tab');
    const search = narrow.getByPlaceholder('Search content…');
    chmodSync(locked, 0);
    await search.fill('gamma body');
    const sendLate = await poll(() => release);
    chmodSync(locked, 0o700);
    await search.fill('beta body');
    await results.getByText('beta body').waitFor();
    assert(partial);
    sendLate();
    await settled(narrow);
    assert.equal(await narrow.getByText(/Partial results/).count(), 0);
    assert.equal(await results.getByText('gamma body').count(), 0);
    await results.getByText('beta body').click();
    await narrow.locator('.file-preview-content').getByText('beta body').waitFor();
    await button('Back to list').click();

    chmodSync(locked, 0);
    await search.fill('beta bod');
    await narrow.getByText(/Partial results/).waitFor();
    await results.getByText('beta body').click();
    await narrow.locator('.file-preview-content').getByText('beta body').waitFor();
    await checkFilename(narrow.locator('.file-preview-content'), 'beta.txt');
    await button('Back to list').click();
    await narrow.getByText(/Partial results/).waitFor();
    await results.locator('[aria-current="true"]').filter({ hasText: 'beta body' }).waitFor();
    chmodSync(locked, 0o700);

    writeFileSync(join(dir, 'long.txt'), 'filler\n'.repeat(80) + 'deep match\n' + 'filler\n'.repeat(80));
    await search.fill('deep match');
    const line = narrow.locator('.file-preview-content [data-line="81"]');
    await line.waitFor({ state: 'attached' });
    await results.getByText('deep match').click();
    await line.waitFor();
    await poll(
      () =>
        line.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const area = el.closest('[data-preview-viewport]')!.getBoundingClientRect();
          return box.top >= area.top && box.bottom <= area.bottom;
        }),
      { message: 'opening the hidden preview reveals the search result' },
    );
    await button('Back to list').click();

    await search.fill('alpha body');
    const disconnected = narrow.getByRole('status').filter({ hasText: 'Connection lost.' });
    await disconnected.waitFor();
    assert.equal(await search.inputValue(), 'alpha body');
    assert.doesNotMatch(await results.innerText(), /Content search failed|beta body/);
    await results.getByText('alpha body').waitFor();
    assert.equal(attempts, 2);
    assert.equal(await disconnected.count(), 0);
    await narrow.keyboard.press('Escape');
    await files.getByText('beta.txt').waitFor();
    await narrow.close();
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

    // Typed and accepted before a render, a binary match launches once.
    writeFileSync(join(dir, 'delta.bin'), Buffer.from([0, 1]));
    await openFiles();
    const beforeLaunch = actions.length;
    await rapidKeys(page, '/', 'd', 'e', 'l', 'Enter');
    await page.locator('[data-launch-status]').getByText('Asked the server to open delta.bin').waitFor();
    assert(await list.isVisible());
    assert.match((await focusedRow()) ?? '', /delta\.bin/);
    assert.deepEqual(
      actions.slice(beforeLaunch).filter(([type]) => type === 'open_if_binary'),
      [['open_if_binary', join(dir, 'delta.bin')]],
    );
    await page.keyboard.press('q');
    await list.waitFor({ state: 'hidden' });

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

  // Filters, previews, retries and late listings never opened anything.
  assert.deepEqual(
    actions.filter(([type]) => type === 'open_if_binary').map(([, path]) => path),
    [join(dir, 'delta.bin'), join(dir, 'gamma.txt')],
  );
  assert.deepEqual(errors, []);
  console.log('file filter browser test passed');
} finally {
  await browser.close();
  await fetch(`${url}/api/sessions/${session.id}`, { method: 'DELETE', headers }).catch(() => {});
  chmodSync(locked, 0o700);
  rmSync(dir, { recursive: true, force: true });
}
