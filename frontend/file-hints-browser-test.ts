/** Run with `bun browser-test-stack.ts file-hints-browser-test.ts`. */
import { checkFilename } from './filename-checks';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchBrowser, poll, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-hints-')));
const unborn = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-unborn-')));
const binaries = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-binaries-')));
const opener = process.env.OODI_TEST_OPENER;
assert(opener, 'run through browser-test-stack.ts');
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=oodi', '-c', 'user.email=oodi@example.invalid', ...args], {
    cwd: repo,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).toString();
const write = (name: string, text: string) => writeFileSync(path.join(repo, name), text);
const LONG = 'a-rather-long-file-name-that-wraps-in-narrow-and-short-windows-zz.txt';
git('init', '--initial-branch=main');
for (let i = 0; i < 12; i++) write(`file-${String(i).padStart(2, '0')}.txt`, 'one\n');
mkdirSync(path.join(repo, 'nested/directory/path'), { recursive: true });
write(`nested/directory/path/${LONG}`, 'one\n');
write(`zz-${LONG}`, 'one\n');
git('add', '.');
git('commit', '-m', 'Initial');
for (let i = 1; i <= 8; i++) git('commit', '--allow-empty', '-m', `Commit ${i}`);
for (let i = 0; i < 12; i++) write(`file-${String(i).padStart(2, '0')}.txt`, 'changed\n');
write(`nested/directory/path/${LONG}`, 'changed\n');

const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const response = await fetch(`${url}/api/sessions`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ name: `hints-${Date.now()}` }),
});
assert(response.ok);
const session = await response.json();
const pane = (await (await fetch(`${url}/api/sessions/${session.id}`, { headers })).json()).windows[0].panes[0]
  .id as string;
const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const open = (mode: 'files' | 'git') => openBrowser(page, mode);

async function openBrowser(page: Page, mode: 'files' | 'git', dir = repo, unstaged = 13) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { useFileStore } = await import('/src/state/fileStore.ts' as string);
    useStore.getState().setFileBrowserOpen(false);
    useFileStore.getState().setGitStatus(null);
  });
  await page.getByRole('button', { name: 'Close file browser' }).waitFor({ state: 'detached' });
  await page.evaluate(
    async ({ pane, repo, mode }) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateToPane(pane);
      useStore.getState().setFileBrowserOpen(true, repo, pane, mode);
    },
    { pane, repo: dir, mode },
  );
  if (mode === 'git')
    await waitForAsync(page, async (count) => {
      const { useFileStore } = await import('/src/state/fileStore.ts' as string);
      return useFileStore.getState().gitStatus?.unstaged.length === count;
    }, unstaged);
  else await page.locator('[data-index]').first().waitFor();
  await page
    .getByRole('button', { name: 'Close file browser' })
    .evaluate((button) => (button.closest('[tabindex="-1"]') as HTMLElement).focus());
  await settled(page);
}

/** The visible list's viewport and the selected row in it, and the hints footer. */
const layout = (page: Page, row: string) =>
  page.evaluate((row) => {
    const selected = [...document.querySelectorAll<HTMLElement>(row)].find((el) =>
      el.ariaCurrent === 'true',
    );
    const viewport = selected?.closest<HTMLElement>('[data-preview-viewport]');
    const footer = document.querySelector<HTMLElement>('[data-file-hints]')!;
    const box = (el?: HTMLElement | null) => {
      const r = el?.getBoundingClientRect();
      return r && { top: r.top, bottom: r.bottom, height: r.height };
    };
    const style = getComputedStyle(footer);
    return {
      text: selected?.textContent ?? '',
      row: box(selected),
      viewport: box(viewport),
      footer: box(footer),
      wrap: style.flexWrap,
      scrollable: footer.scrollWidth > footer.clientWidth,
      bottom: window.innerHeight,
    };
  }, row);

/** The selected row is whole, in a list that shows several rows, above a one-row footer. */
async function expectListVisible(label: string, row: string, text: string, minRows = 3) {
  const l = await layout(page, row);
  const { row: selected, viewport, footer } = l;
  assert(selected && viewport && footer, `${label}: ${JSON.stringify(l)}`);
  assert(l.text.includes(text), `${label}: selected ${l.text}`);
  assert(selected.top >= viewport.top - 0.5 && selected.bottom <= viewport.bottom + 0.5, `${label}: row clipped`);
  const lineHeight = await page.evaluate(
    () => parseFloat(getComputedStyle(document.querySelector('[data-file-hints]')!).fontSize) * 1.25,
  );
  assert(viewport.height >= minRows * lineHeight, `${label}: list only ${viewport.height}px`);
  assert(footer.height < 48, `${label}: footer ${footer.height}px`);
  assert(footer.bottom <= l.bottom + 0.5, `${label}: footer off screen`);
  assert.equal(l.wrap, 'nowrap', label);
  assert(!l.scrollable, `${label}: hints fit`);
  const bar = page.locator('[data-file-hints]');
  assert(await bar.getByRole('button', { name: '?: all keys' }).isVisible());
  assert(await bar.getByRole('button', { name: /^q: (close|exit git)$/ }).isVisible());
}

/** The selected row lies within its list's scroll viewport. */
async function expectRowInView(label: string, row: string, text: string) {
  const l = await layout(page, row);
  assert(l.row && l.viewport, `${label}: ${JSON.stringify(l)}`);
  assert(l.text.includes(text), `${label}: selected ${l.text}`);
  const where = `${label}: row ${JSON.stringify(l.row)} outside ${JSON.stringify(l.viewport)}`;
  // A row taller than the list shows its top; others fit whole.
  if (l.row.height > l.viewport.height) assert(Math.abs(l.row.top - l.viewport.top) <= 1, where);
  else assert(l.row.top >= l.viewport.top - 0.5 && l.row.bottom <= l.viewport.bottom + 0.5, where);
}

const scrollTop = (row: string, top?: number) =>
  page.evaluate(
    ({ row, top }) => {
      const selected = [...document.querySelectorAll<HTMLElement>(row)].find((el) =>
        el.ariaCurrent === 'true',
      );
      const viewport = selected!.closest<HTMLElement>('[data-preview-viewport]')!;
      if (top !== undefined) viewport.scrollTop = top;
      return viewport.scrollTop;
    },
    { row, top },
  );

const LISTS = [
  { name: 'status', row: '[data-git-index]', text: LONG, show: () => open('git') },
  {
    name: 'history',
    row: '[data-git-log-index]',
    text: 'Initial',
    show: async () => {
      await open('git');
      await page.keyboard.press('o');
      await page.locator('[data-git-log-index]').first().waitFor();
      await settled(page);
    },
  },
  { name: 'files', row: '[data-index]', text: `zz-${LONG}`, show: () => open('files') },
];

try {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/${encodeURIComponent(session.name)}`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return !!useStore.getState().config;
  });

  await step('desktop hints stay in one row and unfold above it', async () => {
    await open('git');
    const l = await layout(page, '[data-git-index]');
    assert(l.row && l.row.height < 40, 'desktop rows stay compact');
    assert.equal(l.wrap, 'nowrap');
    assert(!l.scrollable && l.footer && l.footer.height < 48);
    const toggle = page.getByRole('button', { name: '?: all keys' });
    const help = page.locator(`[id="${await toggle.getAttribute('aria-controls')}"]`);
    const before = await toggle.boundingBox();
    await page.keyboard.press('?');
    await settled(page);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await help.getByRole('heading').allTextContents(), ['Move', 'Changes', 'Repository', 'View']);
    assert.deepEqual(await toggle.boundingBox(), before);
    assert((await layout(page, '[data-git-index]')).viewport!.height < l.viewport!.height);
    await toggle.click();
    await settled(page);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(await toggle.boundingBox(), before);
  });

  for (const viewport of [
    { width: 568, height: 320 },
    { width: 320, height: 540 },
  ]) {
    const size = `${viewport.width}x${viewport.height}`;
    await page.setViewportSize(viewport);

    await step(`${size} git status keeps the last long path visible`, async () => {
      await open('git');
      await page.keyboard.press('G');
      await settled(page);
      await expectListVisible(`${size} status`, '[data-git-index]', LONG);
      // A confirmation shows its question and keys.
      await page.keyboard.press('d');
      const prompt = page.getByText('Discard changes to', { exact: false });
      await prompt.waitFor();
      for (const key of ['y: confirm', 'n: cancel']) {
        const box = (await page.getByRole('button', { name: key }).boundingBox())!;
        assert(box.x >= 0 && box.x + box.width <= viewport.width + 0.5, `${size} ${key} visible`);
      }
      await page.keyboard.press('n');
      await prompt.waitFor({ state: 'detached' });
    });

    await step(`${size} git history keeps the last commit visible`, async () => {
      await page.keyboard.press('o');
      await page.locator('[data-git-log-index]').first().waitFor();
      await page.keyboard.press('G');
      await settled(page);
      await expectListVisible(`${size} history`, '[data-git-log-index]', 'Initial', 2);
    });

    await step(`${size} files keep the last long name visible and renamable`, async () => {
      await open('files');
      await page.getByText(`zz-${LONG}`).first().waitFor();
      await page.keyboard.press('G');
      await settled(page);
      await expectListVisible(`${size} files`, '[data-index]', `zz-${LONG}`);
      const visible = await page.locator('[data-file-hints]').getByRole('button').evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute('aria-label')),
      );
      const priority = ['enter: open/cd', 'space: select', '/: filter', 'f: search', 's: search', 'y: copy', 'r: rename', 'a: add'];
      assert.deepEqual(visible.slice(-3), ['?: all keys', 'esc: close', 'q: close']);
      const left = visible.slice(0, -3);
      assert(left.length && left.length < priority.length);
      assert.deepEqual(left, priority.slice(0, left.length));
      const toggle = page.getByRole('button', { name: '?: all keys' });
      const before = await toggle.boundingBox();
      await toggle.click();
      const help = page.locator(`[id="${await toggle.getAttribute('aria-controls')}"]`);
      await page.keyboard.press('PageDown');
      await poll(() => help.evaluate((el) => el.scrollTop > 0));
      await page.keyboard.press('PageUp');
      await poll(() => help.evaluate((el) => el.scrollTop === 0));
      await expectRowInView('paging through help', '[data-index]', `zz-${LONG}`);
      assert.deepEqual(await help.getByRole('heading').allTextContents(), ['Move', 'File', 'Find', 'View']);
      assert(await help.evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
      assert.deepEqual(await toggle.boundingBox(), before);
      await page.keyboard.press('?');
      await page.keyboard.press('r');
      const input = page.getByRole('textbox', { name: 'Rename' });
      await input.waitFor();
      await page.keyboard.press('?');
      assert((await input.inputValue()).includes('?'));
      const box = (await input.boundingBox())!;
      assert(
        box.width >= 180 && box.y + box.height <= viewport.height,
        `${size} rename input visible: ${JSON.stringify(box)}`,
      );
      await input.press('Escape');
      await input.waitFor({ state: 'detached' });
      await page.keyboard.press('j');
      await settled(page);
      await expectRowInView('after Escape', '[data-index]', 'nested');
    });
  }
  for (const list of LISTS) {
    await step(`${list.name} keeps the selected last row in view across resizes`, async () => {
      await page.setViewportSize({ width: 320, height: 540 });
      await list.show();
      await page.keyboard.press('G');
      await settled(page);
      await expectRowInView(`${list.name} 320x540`, list.row, list.text);
      // No further input: the list reflows and the row stays visible.
      await page.setViewportSize({ width: 568, height: 320 });
      await settled(page);
      await expectRowInView(`${list.name} 568x320`, list.row, list.text);

      // Scrolling away by hand survives a resize.
      await scrollTop(list.row, 0);
      await settled(page);
      await page.setViewportSize({ width: 640, height: 300 });
      await settled(page);
      assert.equal(await scrollTop(list.row), 0, `${list.name}: manual scroll kept`);
      const l = await layout(page, list.row);
      assert(l.row!.top >= l.viewport!.bottom, `${list.name}: row stays out of view`);

      if (list.name === 'files') {
        await page.keyboard.press('d');
        const prompt = page.getByText('Move to trash', { exact: false });
        await prompt.waitFor();
        await page.keyboard.press('n');
        await prompt.waitFor({ state: 'hidden' });
        await settled(page);
        assert.equal(await scrollTop(list.row), 0, 'canceling trash preserves manual scrolling');
      }

      // Scrolling back into view restores tracking for later resizes.
      await scrollTop(list.row, Number.MAX_SAFE_INTEGER);
      await settled(page);
      await expectRowInView(list.name, list.row, list.text);
      await page.setViewportSize({ width: 640, height: 260 });
      await settled(page);
      await expectRowInView(`${list.name} after scrolling back`, list.row, list.text);
      await scrollTop(list.row, 0);
      await settled(page);

      // Explicit navigation reveals it again, even without moving.
      await page.keyboard.press('G');
      await settled(page);
      await expectRowInView(`${list.name} G again`, list.row, list.text);
      await page.keyboard.press('k');
      await page.keyboard.press('j');
      await settled(page);
      await expectRowInView(`${list.name} k j`, list.row, list.text);
    });

    await step(`${list.name} reveals the row after a fullscreen preview hid the list`, async () => {
      await page.setViewportSize({ width: 900, height: 420 });
      await list.show();
      await page.keyboard.press('G');
      await settled(page);
      await expectRowInView(`${list.name} 900x420`, list.row, list.text);
      await page.keyboard.press('m');
      await page.locator(list.row).first().waitFor({ state: 'hidden' });
      await page.setViewportSize({ width: 1000, height: 300 });
      await settled(page);
      await page.keyboard.press('m');
      await page.locator(list.row).first().waitFor();
      await settled(page);
      await expectRowInView(`${list.name} after fullscreen`, list.row, list.text);
    });
  }

  await step('files keep the row through an empty filter result', async () => {
    await page.setViewportSize({ width: 568, height: 320 });
    await open('files');
    await page.keyboard.press('G');
    await page.keyboard.press('/');
    await page.keyboard.type('qqq');
    await page.getByText('No files match “qqq”.').waitFor();
    await page.setViewportSize({ width: 320, height: 540 });
    await settled(page);
    await page.keyboard.press('Escape');
    await page.getByText('No files match “qqq”.').waitFor({ state: 'detached' });
    await settled(page);
    await expectRowInView('files after empty filter', '[data-index]', `zz-${LONG}`);
  });

  await step('dragging out of rename keeps the draft, clicking outside cancels', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open('files');
    await page.keyboard.press('r');
    const rename = page.getByRole('textbox', { name: 'Rename' });
    await rename.fill('cancel-me');
    const { x, y, height } = (await rename.boundingBox())!;
    await page.mouse.move(x + 12, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + 100, y - 60, { steps: 5 });
    await page.mouse.up();
    await settled(page);
    assert(await rename.isVisible(), 'dragging to select text keeps rename open');
    assert.equal(await rename.inputValue(), 'cancel-me');
    await page.locator('[data-index="1"]').click();
    await rename.waitFor({ state: 'detached' });
    await page.keyboard.press('j');
    await settled(page);
    await expectRowInView('after clicking outside', '[data-index]', 'file-01.txt');
  });

  const touch = await browser.newPage({
    hasTouch: true,
    storageState: await context.storageState(),
  });
  touch.on('pageerror', (error) => errors.push(error.message));
  await touch.goto(page.url());
  await waitForAsync(touch, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return !!useStore.getState().config;
  });
  const dialog = touch.locator('dialog[open]');
  const action = (name: string) => dialog.getByRole('button', { name, exact: true });
  const selected = (row: string) => dialog.locator(`${row}[aria-current="true"]`);
  const checkActions = async (...names: string[]) => {
    await settled(touch);
    for (const name of names) {
      const button = action(name);
      await button.waitFor();
      const box = await button.evaluate((el) => {
        const { x, y, height, width } = el.getBoundingClientRect();
        return {
          x,
          y,
          height,
          width,
          hit: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
          fits:
            x >= 0 &&
            x + width <= innerWidth &&
            y >= 0 &&
            y + height <= innerHeight &&
            el.scrollWidth <= el.clientWidth &&
            [...el.querySelectorAll('*')].every(
              (child) => !child.clientWidth || child.scrollWidth <= child.clientWidth + 1,
            ),
        };
      });
      assert(box.hit && box.fits && box.height >= 40, `${name}: ${JSON.stringify(box)}`);
    }
    assert(
      await dialog.locator('[data-file-actions], [data-file-hints]').evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
  };

  await step('single-file Unstage requires HEAD on desktop and touch', async () => {
    const dir = unborn;
    git('init', '--initial-branch=topic', dir);
    const clean = 'folder-'.repeat(24);
    mkdirSync(path.join(dir, clean));
    await openBrowser(page, 'files', dir);
    await page.getByText('No commits yet', { exact: true }).waitFor();
    await page.getByText(`No changes in ${clean}/`, { exact: true }).waitFor();
    assert.equal(await page.getByText(/detached/).count(), 0);
    const file = path.join(dir, LONG);
    writeFileSync(file, 'index version');
    git('-C', dir, 'add', LONG);
    writeFileSync(file, 'working version');
    await touch.setViewportSize({ width: 390, height: 844 });
    await openBrowser(touch, 'git', path.join(dir, clean), 0);
    const message = touch.getByText(`No changes in ${clean}/`, { exact: true });
    await message.waitFor();
    assert(await message.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return box.x >= 0 && box.right <= innerWidth && box.height > 0;
    }), 'the full clean folder name wraps inside the phone');
    const reason = 'Unstaging one file requires a first commit.';
    for (const client of [page, touch]) {
      await openBrowser(client, 'git', dir, 1);
      await client.keyboard.press('j');
      const explanation = client.getByText(reason, { exact: true });
      await explanation.waitFor();
      await settled(client);
      const box = (await explanation.boundingBox())!;
      const viewport = client.viewportSize()!;
      assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height);
      console.log(`Unstage explanation at ${viewport.width}×${viewport.height}: ${box.width}×${box.height}`);
      if (client === touch) {
        await checkActions('Open', 'Commit', 'More');
        await action('More').tap();
        assert.equal(await action('Unstage').count(), 0);
        assert.equal(await action('Fetch').count(), 0);
        assert.equal(await action('Pull').count(), 0);
        assert.equal(await action('Push').count(), 0);
        await action('Unstage all').waitFor();
        await action('Less').tap();
      } else {
        await page.getByRole('button', { name: '?: all keys' }).click();
        assert(await page.getByRole('button', { name: 'u: unstage', exact: true }).isDisabled());
      }
      await client.keyboard.press('u');
      await settled(client);
      assert.equal(git('-C', dir, 'show', ':' + LONG), 'index version');
      assert.equal(readFileSync(file, 'utf8'), 'working version');
    }
    git('-C', dir, 'commit', '-m', 'First');
    git('-C', dir, 'add', LONG);
    await openBrowser(touch, 'git', dir, 0);
    await touch.keyboard.press('j');
    await checkActions('Open', 'Unstage', 'Commit');
    await action('Unstage').tap();
    await action('Stage').waitFor();
    assert.equal(git('-C', dir, 'show', ':' + LONG), 'index version');
    assert.equal(readFileSync(file, 'utf8'), 'working version');
  });

  await step('Pull from a local upstream on desktop and touch', async () => {
    git('-C', unborn, 'branch', 'base');
    git('-C', unborn, 'branch', '--set-upstream-to=base');
    assert.equal(git('-C', unborn, 'remote'), '');
    for (const client of [page, touch]) {
      await openBrowser(client, 'git', unborn, 1);
      if (client === touch) {
        await action('More').tap();
        await checkActions('Pull');
        assert.equal(await action('Fetch').count(), 0);
        assert.equal(await action('Push').count(), 0);
        await action('Pull').tap();
      } else {
        const hints = page.locator('[data-file-hints]');
        await hints.getByRole('button', { name: '?: all keys' }).click();
        const repository = page.getByRole('region', { name: 'Repository', exact: true });
        assert(await repository.getByRole('button', { name: 'F: pull' }).isEnabled());
        for (const name of ['f: fetch', 'P: push']) assert(await repository.getByRole('button', { name }).isDisabled());
        await page.keyboard.press('F');
      }
      const pull = client.getByRole('dialog', { name: 'Pull', exact: true });
      await pull.getByText('base', { exact: true }).waitFor();
      assert(await pull.getByRole('button', { name: /From upstream/ }).isEnabled());
      await client.keyboard.press('Escape');
      await pull.waitFor({ state: 'hidden' });
    }
  });

  await step('file markers follow a symlink into a literal [id] folder', async () => {
    const dir = path.join(unborn, '[id]');
    mkdirSync(path.join(dir, 'nested'), { recursive: true });
    writeFileSync(path.join(dir, 'page.txt'), 'initial\n');
    git('-C', unborn, '--literal-pathspecs', 'add', '--', '[id]/page.txt');
    git('-C', unborn, 'commit', '-m', 'Page');
    writeFileSync(path.join(dir, 'page.txt'), 'edited\n');
    writeFileSync(path.join(dir, 'nested', 'page.txt'), 'untracked\n');
    const link = path.join(unborn, 'alias');
    symlinkSync(dir, link, 'dir');
    await openBrowser(page, 'files', link);
    const row = page.locator('[data-index]').filter({ has: page.getByTitle('page.txt', { exact: true }) });
    await row.locator('[aria-label="1 changed"]').waitFor();
    assert.equal(
      await page.evaluate(async () => {
        const { useFileStore } = await import('/src/state/fileStore.ts' as string);
        return useFileStore.getState().currentPath;
      }),
      link,
    );
    writeFileSync(path.join(dir, LONG), 'staged');
    git('-C', dir, 'add', '--', LONG);
    writeFileSync(path.join(dir, LONG), 'working');
    for (const client of [page, touch]) {
      await openBrowser(client, 'files', link);
      const longRow = client.locator('[data-index]').filter({ hasText: LONG });
      const markers = longRow.locator('[aria-label="1 staged, 1 changed"]');
      await markers.waitFor();
      assert.equal(await markers.textContent(), '+~');
      assert(
        await markers.evaluate((el) => {
          const name = el.closest('[data-index]')!.querySelector('[title]')!.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return name.width > 80 && name.right <= box.left && box.right <= innerWidth;
        }),
      );
      if (client === touch) await longRow.tap();
      else await longRow.click();
      const preview = client.locator('.file-preview-content');
      await preview.getByText('working', { exact: true }).waitFor();
      await checkFilename(preview, LONG);
      assert.equal(await preview.locator('[data-file-path]').getAttribute('title'), path.join(link, LONG));
      if (client === touch) {
        await action('Back to list').tap();
        await selected('[data-index]').filter({ hasText: LONG }).waitFor();
        await dialog.getByText('alias', { exact: true }).waitFor();
      }
    }
    git('-C', dir, 'rm', '-f', '--', LONG);
    await openBrowser(page, 'git', dir, 1);
    await page.keyboard.press('j');
    await page.getByText('edited', { exact: true }).first().waitFor();
  });

  await step('Unstage keeps changes in a sibling that matches the filename as a glob', async () => {
    const dir = path.join(unborn, '[id]');
    mkdirSync(path.join(unborn, 'i'));
    writeFileSync(path.join(unborn, 'i/page.txt'), 'sibling\n');
    git('-C', unborn, '--literal-pathspecs', 'add', '--', '[id]/page.txt', 'i/page.txt');
    await openBrowser(page, 'git', dir, 0);
    await page.keyboard.press('j');
    await page.getByRole('button', { name: 'u: unstage', exact: true }).click();
    await page.getByText('UNSTAGED CHANGES', { exact: true }).waitFor();
    assert.equal(git('-C', unborn, 'diff', '--cached', '--name-only'), 'i/page.txt\n');
    assert.equal(readFileSync(path.join(dir, 'page.txt'), 'utf8'), 'edited\n');
  });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    const size = `${viewport.width}x${viewport.height}`;
    await touch.setViewportSize(viewport);
    await touch.emulateMedia({ colorScheme: viewport.width === 390 ? 'dark' : 'light' });

    await step(`${size} Browse enters the filtered folder in Files`, async () => {
      await openBrowser(touch, 'files');
      await action('Filter').tap();
      const filter = dialog.getByRole('textbox', { name: 'Filter' });
      await filter.fill('nested');
      await dialog.locator('[data-index]').filter({ hasText: 'file-01' }).waitFor({ state: 'detached' });
      await checkActions('Browse', 'Insert path', 'Close filter');
      await action('Browse').tap();
      await filter.waitFor({ state: 'detached' });
      await selected('[data-index]').filter({ hasText: 'directory' }).waitFor();
    });

    await step(`${size} touch file actions and keyboard recovery`, async () => {
      await openBrowser(touch, 'files');
      await touch.keyboard.press('G');
      const files = selected('[data-index]');
      await files.filter({ hasText: LONG }).waitFor();
      assert((await files.boundingBox())!.height >= 40);
      await checkActions('Filter', 'Search', 'Open', 'Rename', 'Trash', 'More');
      await action('Filter').tap();
      await checkActions('Close filter', 'Insert path');
      await action('Close filter').tap();
      await action('Rename').tap();
      const input = dialog.getByRole('textbox', { name: 'Rename' });
      await input.waitFor();
      assert.equal(await input.inputValue(), `zz-${LONG}`);
      await checkActions('Cancel', 'Rename');
      await action('Cancel').tap();
      await action('Rename').tap();
      await input.fill('zz-should-not-exist.txt');
      await touch.keyboard.press('Tab');
      assert(await action('Cancel').evaluate((el) => document.activeElement === el));
      await touch.keyboard.press('Enter');
      await input.waitFor({ state: 'detached' });
      assert(!existsSync(path.join(repo, 'zz-should-not-exist.txt')));
      assert(existsSync(path.join(repo, `zz-${LONG}`)));
      await touch.keyboard.press('j');
      await files.filter({ hasText: 'nested' }).waitFor();
      await action('Actions for nested').tap();
      await checkActions('Rename', 'Trash', 'Insert path');
      await touch.keyboard.press('Escape');
      await touch.keyboard.press('k');
      await action('Trash').tap();
      await dialog.getByText(`Move to trash zz-${LONG}?`, { exact: true }).waitFor();
      await checkActions('Cancel', 'Move to trash');
      await action('Cancel').tap();
      await touch.keyboard.press('k');
      await files.filter({ hasText: 'file-11' }).waitFor();
      await action('More').tap();
      await checkActions('Insert path', 'Copy path', 'Delete');
      await action('Delete').tap();
      await dialog.getByText('Permanently delete file-11.txt?', { exact: true }).waitFor();
      await checkActions('Cancel', 'Delete');
      await touch.keyboard.press('Escape');
      await touch.keyboard.press('j');
      await files.filter({ hasText: LONG }).waitFor();
    });

    await step(`${size} Git actions match the selected change`, async () => {
      await openBrowser(touch, 'git');
      await checkActions('Filter', 'Stage section', 'Log', 'More');
      assert.equal(await action('Discard').count(), 0);
      await touch.keyboard.press('G');
      const changes = selected('[data-git-index]');
      await changes.filter({ hasText: LONG }).waitFor();
      await checkActions('Stage', 'Discard', 'Open', 'More');
      await action('Discard').tap();
      await dialog.getByText(`Discard changes to nested/directory/path/${LONG}?`, { exact: true }).waitFor();
      await checkActions('Cancel', 'Discard');
      await action('Cancel').tap();
      await touch.keyboard.press('k');
      await changes.filter({ hasText: 'file-11' }).waitFor();
      assert((await changes.boundingBox())!.height >= 40);
      await action('More').tap();
      await action('Discard all').tap();
      await dialog.getByText('Discard all unstaged changes to 13 files?', { exact: true }).waitFor();
      await checkActions('Cancel', 'Discard');
      await touch.keyboard.press('Escape');
      await touch.keyboard.press('j');
      await changes.filter({ hasText: LONG }).waitFor();
    });
  }

  await touch.setViewportSize({ width: 390, height: 844 });
  await step('closing a query leaves the next browser ready for actions', async () => {
    await openBrowser(touch, 'files');
    await action('Search').tap();
    await dialog.getByRole('textbox', { name: 'Search files' }).fill('file');
    await action('Close file browser').tap();
    await openBrowser(touch, 'git');
    await checkActions('Filter', 'Stage section', 'Log', 'More');
    await action('Filter').tap();
    await dialog.getByRole('textbox', { name: 'Filter' }).fill('file-03');
    await action('Close file browser').tap();
    await openBrowser(touch, 'files');
    await checkActions('Filter', 'Search', 'Browse');
  });

  await step('touch buttons keep native keyboard activation and tab order', async () => {
    await openBrowser(touch, 'files');
    await touch.keyboard.press('j');
    await action('More').focus();
    await touch.keyboard.press('Enter');
    await action('Copy path').focus();
    await touch.keyboard.press('Tab');
    assert(await action('Insert path').evaluate((el) => document.activeElement === el));
    await touch.keyboard.press('Shift+Tab');
    assert(await action('Copy path').evaluate((el) => document.activeElement === el));
    await touch.keyboard.press('Escape');
    await action('Trash').focus();
    await touch.keyboard.press('Space');
    await dialog.getByText('Move to trash file-00.txt?', { exact: true }).waitFor();
    await action('Move to trash').focus();
    await touch.keyboard.press('Shift+Tab');
    assert(await action('Cancel').evaluate((el) => document.activeElement === el));
    await touch.keyboard.press('Enter');
    await touch.keyboard.press('j');
    await selected('[data-index]').filter({ hasText: 'file-01.txt' }).waitFor();
    await action('More').focus();
    await touch.keyboard.press('d');
    await action('Cancel').waitFor();
    await touch.keyboard.press('n');
    await action('Cancel').waitFor({ state: 'detached' });
  });

  await step('copying a selection leaves the current directory visible', async () => {
    await openBrowser(touch, 'files');
    await touch.keyboard.press('j');
    await action('More').tap();
    await action('Select').tap();
    await action('Copy').tap();
    await dialog.getByText('1 selected', { exact: true }).waitFor();
    await dialog.getByText('1 to copy', { exact: true }).waitFor();
    const directory = dialog.getByRole('navigation', { name: 'Current directory' });
    for (const width of [320, 390]) {
      await touch.setViewportSize({ width, height: 844 });
      await checkActions('Filter', 'Search', 'Close file browser', 'More');
      const available = await directory.evaluate((el) => el.parentElement!.clientWidth);
      assert(available >= 80, `directory has only ${available}px at ${width}px`);
    }
    await touch.keyboard.press('Escape');
    await touch.keyboard.press('Escape');
  });

  const back = action('Back to list');
  await step('discarding a change from its preview returns to the list', async () => {
    await openBrowser(touch, 'git');
    const change = dialog.locator('[data-git-index]', { hasText: 'file-07.txt' });
    await change.tap();
    await back.waitFor();
    await action('Discard').tap();
    await dialog.getByText('Discard changes to file-07.txt?', { exact: true }).waitFor();
    await action('Discard').tap();
    await change.waitFor({ state: 'detached' });
    await dialog.locator('[data-git-index]', { hasText: 'file-08.txt' }).waitFor();
    assert(!(await back.isVisible()));
    assert.equal(readFileSync(path.join(repo, 'file-07.txt'), 'utf8'), 'one\n');
  });

  await step('deleting a file from its preview returns to the list', async () => {
    await openBrowser(touch, 'files');
    const file = dialog.locator('[data-index]', { hasText: 'file-05.txt' });
    await file.tap();
    await back.waitFor();
    await action('More').tap();
    await action('Delete').tap();
    await dialog.getByText('Permanently delete file-05.txt?', { exact: true }).waitFor();
    await action('Delete').tap();
    await file.waitFor({ state: 'detached' });
    await selected('[data-index]').filter({ hasText: 'nested' }).waitFor();
    assert(!(await back.isVisible()));
    assert(!existsSync(path.join(repo, 'file-05.txt')));
  });

  await step('touch rename keeps the new name selected and restores navigation', async () => {
    await openBrowser(touch, 'files');
    await touch.keyboard.press('G');
    await action('Rename').tap();
    await dialog.getByRole('textbox', { name: 'Rename' }).fill('zz-renamed.txt');
    await action('Rename').tap();
    const files = selected('[data-index]');
    await files.filter({ hasText: 'zz-renamed.txt' }).waitFor();
    await touch.keyboard.press('j');
    await files.filter({ hasText: 'nested' }).waitFor();
  });
  // The stub opener (test-bin/open) logs each launch.
  mkdirSync(opener, { recursive: true });
  const control = (name: 'hold' | 'fail', on: boolean) => {
    if (on) writeFileSync(path.join(opener, name), '');
    else rmSync(path.join(opener, name), { force: true });
  };
  const launches = () => {
    const log = path.join(opener, 'log');
    return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  };
  const blob = path.join(binaries, 'blob.bin');
  const status = (client: Page, text: string) => client.locator('[data-launch-status]').getByText(text);
  const asked =
    'Asked the server to open blob.bin. Its opener accepted the request, but oodi can’t tell whether a window appeared.';
  const failure = (name: string) =>
    new RegExp(
      '^Couldn’t open ' +
        name.replaceAll('.', '\\.') +
        '\\. (xdg-)?open failed \\(.+\\)\\. The server may have no desktop or no app for this file\\.$',
    );
  const failed = failure('blob.bin');
  /** Waits for a whole outcome in view, then dismisses it. */
  const outcome = async (client: Page, text: string | RegExp) => {
    const line = client.locator('[data-launch-status]').getByText(text);
    await line.waitFor();
    await settled(client);
    assert(
      await line.evaluate((el) => {
        const region = el.closest('[data-launch-status]')!;
        const box = el.getBoundingClientRect();
        const actions = region.parentElement!.querySelector('[data-file-actions]')?.getBoundingClientRect();
        const preview = region.parentElement!.querySelector('.file-preview-content')?.getBoundingClientRect();
        return (
          region.scrollHeight <= region.clientHeight &&
          el.scrollWidth <= el.clientWidth + 1 &&
          box.left >= 0 &&
          box.right <= innerWidth &&
          box.top >= (preview?.bottom ?? 0) - 0.5 &&
          box.bottom <= (actions?.top ?? innerHeight) + 0.5
        );
      }),
      `${text} is cut off`,
    );
    await client.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await line.waitFor({ state: 'detached' });
  };
  /** Selects the row named `name`, as `j` would. */
  const select = async (client: Page, name: string) => {
    const row = client.locator('[data-index], [data-git-index]').filter({ hasText: name });
    await client.keyboard.press('g');
    for (let i = 0; i < 10; i++) {
      await settled(client);
      if ((await row.getAttribute('aria-current')) === 'true') return;
      await client.keyboard.press('j');
    }
    assert.fail(`${name} not selected`);
  };
  const note = 'Open on server uses the default app on the machine running oodi, not on this device.';
  const isOpen = (client: Page) => client.getByRole('button', { name: 'Close file browser' }).isVisible();
  /** Nothing changed since `before` launches, and no feedback shows. */
  const expectNoLaunch = async (client: Page, before: number) => {
    await settled(client);
    assert.equal(launches().length, before);
    assert.equal(await client.locator('[data-launch-status]:not(:empty), [data-toast-id]').count(), 0);
  };

  mkdirSync(path.join(binaries, 'a-folder'));
  writeFileSync(blob, Buffer.from([0, 1, 2, 3]));
  writeFileSync(path.join(binaries, 'huge.dat'), Buffer.alloc(11 * 1024 * 1024));
  writeFileSync(path.join(binaries, 'notes.txt'), 'plain notes\n');
  // A media name alone doesn't make a file binary.
  writeFileSync(path.join(binaries, 'text.pdf'), 'not really a PDF\n');
  const hint = (label: string) => page.locator('[data-file-hints]').getByRole('button', { name: label, exact: true });

  await step('desktop labels only files that the server opens', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openBrowser(page, 'files', binaries);
    const before = launches().length;
    for (const [name, label] of [
      ['a-folder', 'enter: open/cd'],
      ['blob.bin', 'enter: open on server'],
      ['notes.txt', 'enter: open/cd'],
      ['huge.dat', 'enter: open on server'],
      ['text.pdf', 'enter: open/cd'],
    ]) {
      await select(page, name);
      await hint(label).waitFor();
      const count = await page.locator('[data-file-hints]').getByRole('button', { name: /^enter: / }).count();
      assert.equal(count, 1);
      if (label.endsWith('server')) await page.getByText(note).waitFor();
      else assert.equal(await page.getByText(note).count(), 0);
    }
    // Previewing, a retry and a new listing never launch.
    await select(page, 'huge.dat');
    await page.keyboard.press('l');
    await page.keyboard.press('.');
    await expectNoLaunch(page, before);
  });

  await step('Enter reports what the opener did and keeps the browser open', async () => {
    const before = launches().length;
    await select(page, 'blob.bin');
    await hint('enter: open on server').waitFor();
    await page.keyboard.press('Enter');
    await status(page, asked).waitFor();
    assert.deepEqual(launches().slice(before), [blob]);
    assert(await isOpen(page));
    await page.keyboard.press('j');
    await settled(page);
    await expectRowInView('after a launch', '[data-index]', 'huge.dat');
    // Enter on Dismiss doesn't open the selected file.
    await page.getByRole('button', { name: 'Dismiss', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expectNoLaunch(page, before + 1);

    control('fail', true);
    await select(page, 'blob.bin');
    await page.keyboard.press('Enter');
    await outcome(page, failed);
    control('fail', false);
    assert(await isOpen(page));
    assert.equal(launches().length, before + 2);
  });

  await step('a pending launch keeps its own file as the selection moves', async () => {
    const before = launches().length;
    await select(page, 'blob.bin');
    control('hold', true);
    await page.keyboard.down('Enter');
    const pending = status(page, 'Opening blob.bin on the server…');
    await pending.waitFor();
    // A held key and a second press join the pending request.
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.keyboard.press('Enter');
    await select(page, 'notes.txt');
    await page.getByText('plain notes').waitFor();
    // The opener outlives the server's two-second wait.
    await status(page, asked.replace('accepted the request', 'is still running')).waitFor();
    assert.equal(await pending.count(), 0);
    assert.deepEqual(launches().slice(before), [blob]);
    await expectRowInView('while a launch runs', '[data-index]', 'notes.txt');
    await hint('enter: open/cd').waitFor();

    await select(page, 'blob.bin');
    await page.keyboard.press('Enter');
    await pending.waitFor();
    await page.getByRole('button', { name: 'Close file browser' }).click();
    const unanswered = page.locator('[data-toast-id]').filter({ hasText: 'No answer about opening blob.bin' });
    await unanswered.getByRole('button', { name: /dismiss/i }).click();
    await unanswered.waitFor({ state: 'detached' });
    control('hold', false);
  });

  await step('two launches report separately and Dismiss waits for both', async () => {
    await openBrowser(page, 'files', binaries);
    const before = launches().length;
    control('hold', true);
    for (const name of ['blob.bin', 'huge.dat']) {
      await select(page, name);
      await hint('enter: open on server').waitFor();
      await page.keyboard.press('Enter');
      await status(page, `Opening ${name} on the server…`).waitFor();
    }
    assert.equal(await status(page, /^Opening /).count(), 2);
    assert.equal(await page.getByRole('button', { name: 'Dismiss', exact: true }).count(), 0);
    control('hold', false);
    await status(page, 'Asked the server to open huge.dat.').waitFor();
    await status(page, 'Asked the server to open blob.bin.').waitFor();
    assert.deepEqual(launches().slice(before).sort(), [blob, path.join(binaries, 'huge.dat')]);
    await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expectNoLaunch(page, before + 2);
  });

  await step('a launch without an answer says that it may still open', async () => {
    const offline = await context.newPage();
    offline.on('pageerror', (error) => errors.push(error.message));
    let labels = true;
    let drop: (() => void) | undefined;
    // Never reaches the server, so nothing launches.
    await offline.routeWebSocket(/\/ws\/files/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        const { type } = JSON.parse(message.toString());
        if (type === 'open_if_binary') drop = () => void socket.close();
        else if (type !== 'opens_on_server' || labels) server.send(message);
      });
    });
    await offline.goto(page.url());
    await waitForAsync(offline, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return !!useStore.getState().config;
    });
    const press = async (name: string) => {
      await openBrowser(offline, 'files', binaries);
      await select(offline, name);
      const label = labels && name === 'blob.bin' ? 'enter: open on server' : 'enter: open/cd';
      await offline.locator('[data-file-hints]').getByRole('button', { name: label, exact: true }).waitFor();
      drop = undefined;
      await offline.keyboard.press('Enter');
      const lost = await poll(() => drop);
      await settled(offline);
      return lost;
    };
    // The same before and after the server has said what Open does.
    for (labels of [true, false]) {
      (await press('blob.bin'))();
      await outcome(
        offline,
        'Couldn’t open blob.bin. Connection lost before the server answered. It may still open there.',
      );
      assert(await isOpen(offline));
      await press('blob.bin');
      await offline.getByRole('button', { name: 'Close file browser' }).click();
      const unanswered = offline.locator('[data-toast-id]').filter({ hasText: 'No answer about opening blob.bin' });
      await unanswered.getByRole('button', { name: /dismiss/i }).click();
      await unanswered.waitFor({ state: 'detached' });
    }
    labels = true;
    (await press('notes.txt'))();
    await outcome(offline, 'Couldn’t open notes.txt. Connection lost before the server answered. Try again.');
    await offline.close();
  });

  await step('filter and search label and launch the same way', async () => {
    await openBrowser(page, 'files', binaries);
    const before = launches().length;
    await page.keyboard.press('/');
    await page.keyboard.type('blob');
    await hint('enter: open on server').waitFor();
    await page.keyboard.press('Enter');
    await outcome(page, asked);
    await page.getByText(/^Filter: /).waitFor({ state: 'detached' });
    await expectRowInView('after a filtered launch', '[data-index]', 'blob.bin');
    await page.keyboard.press('f');
    await page.getByPlaceholder('Search files…').fill('blob');
    await hint('enter: open on server').waitFor();
    await page.keyboard.press('Enter');
    await outcome(page, asked);
    assert.equal(await page.getByPlaceholder('Search files…').inputValue(), 'blob');
    assert.deepEqual(launches().slice(before), [blob, blob]);
    await page.getByPlaceholder('Search files…').fill('notes');
    await hint('enter: open').waitFor();
    await page.keyboard.press('Escape');
    await select(page, 'notes.txt');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Close file browser' }).waitFor({ state: 'detached' });
    await expectNoLaunch(page, before + 2);
  });

  const deep = path.join(binaries, 'a-folder', 'nested', 'directory', 'path');
  mkdirSync(deep, { recursive: true });
  const wide = 'important資料検索画面設定表';
  writeFileSync(path.join(deep, wide), 'wide name');
  await openBrowser(page, 'files', deep);
  await page.locator('[data-index]').filter({ hasText: wide }).click();
  await page.locator('.file-preview-content').getByText('wide name').waitFor();
  await checkFilename(page.locator('.file-preview-content'), wide);
  const binary = LONG.replace('.txt', '.bin');
  writeFileSync(path.join(deep, binary), Buffer.from([0, 1]));
  writeFileSync(path.join(deep, 'huge.dat'), Buffer.alloc(11 * 1024 * 1024));
  for (const width of [320, 390]) {
    await step(`${width}px preview follows selection during a held launch`, async () => {
      await touch.emulateMedia({ colorScheme: width === 320 ? 'light' : 'dark' });
      await touch.setViewportSize({ width, height: 844 });
      await openBrowser(touch, 'files', deep);
      const preview = dialog.locator('.file-preview-content');
      await dialog.locator('[data-index]').filter({ hasText: binary }).tap();
      await preview.getByText(note).waitFor();
      await checkFilename(preview, binary);
      await checkActions('Back to list', 'Open on server');
      control('hold', true);
      control('fail', true);
      try {
        await action('Open on server').tap();
        await status(touch, `Opening ${binary} on the server…`).waitFor();
        await touch.keyboard.press('j');
        await preview.getByText(/Can’t preview this file/).waitFor();
        await checkFilename(preview, 'huge.dat');
        await checkActions('Back to list', 'Open on server');
        assert(
          await preview.getByText(note).evaluate((el) => {
            const probe = document.createElement('span');
            probe.style.color = 'var(--color-text-secondary)';
            el.append(probe);
            const same = getComputedStyle(probe).color === getComputedStyle(el).color;
            probe.remove();
            return same;
          }),
        );
        control('hold', false);
        await outcome(touch, failure(binary));
        await action('Back to list').tap();
        await selected('[data-index]').filter({ hasText: 'huge.dat' }).waitFor();
      } finally {
        control('hold', false);
        control('fail', false);
      }
    });
  }

  for (const width of [320, 390]) {
    await step(`${width}px touch opens on the server and keeps Back to list`, async () => {
      await touch.setViewportSize({ width, height: 844 });
      await openBrowser(touch, 'files', binaries);
      const before = launches().length;
      const row = (name: string) => dialog.locator('[data-index]').filter({ hasText: name });
      const tall = async (...names: string[]) => {
        await checkActions(...names);
        for (const name of names) assert((await action(name).boundingBox())!.height >= 44, name);
      };
      await row('blob.bin').tap();
      await dialog.getByText(note).waitFor();
      await tall('Back to list', 'Open on server', 'Rename', 'More');
      console.log(`${width}px`, 'Open on server', await action('Open on server').boundingBox());
      await action('Open on server').tap();
      await outcome(touch, asked);
      await tall('Back to list', 'Open on server');
      control('fail', true);
      await action('Open on server').tap();
      await outcome(touch, failed);
      control('fail', false);
      await action('Back to list').tap();
      await touch.keyboard.press('g');
      await selected('[data-index]').filter({ hasText: 'a-folder' }).waitFor();

      // Browse stays in Files. Go here changes the shell's directory.
      await tall('Browse', 'Rename', 'Trash', 'More');
      assert.equal(await action('Open on server').count(), 0);
      await action('More').tap();
      await tall('Go here in shell');
      await action('Less').tap();

      // Moving to a binary replaces the focused button.
      await action('Browse').focus();
      await touch.keyboard.press('j');
      await tall('Open on server');
      await touch.keyboard.press('g');
      await selected('[data-index]').filter({ hasText: 'a-folder' }).waitFor();

      await action('Filter').tap();
      await dialog.getByRole('textbox', { name: 'Filter' }).fill('blob');
      await tall('Open on server', 'Close filter', 'More');
      await row('blob.bin').tap();
      await action('Open on server').tap();
      await outcome(touch, asked);
      await tall('Back to list', 'Close filter');
      await action('Back to list').tap();
      await action('Close filter').tap();

      await action('Search').tap();
      await dialog.getByRole('textbox', { name: 'Search files' }).fill('blob');
      await tall('Open on server', 'Exit search', 'More');
      await action('Open on server').tap();
      await outcome(touch, asked);
      await action('Exit search').tap();
      assert.deepEqual(launches().slice(before), [blob, blob, blob, blob]);
      await row('notes.txt').tap();
      await dialog.getByText('plain notes').waitFor();
      await tall('Open', 'Rename', 'Trash', 'More');
      await expectNoLaunch(touch, before + 4);
    });
  }

  await step('closing Files during a launch leaves one readable warning at 320px', async () => {
    await touch.setViewportSize({ width: 320, height: 568 });
    await openBrowser(touch, 'files', binaries);
    await select(touch, 'blob.bin');
    const before = launches().length;
    control('hold', true);
    try {
      await action('Open on server').tap();
      await status(touch, 'Opening blob.bin on the server…').waitFor();
      await poll(() => launches().length > before);
      await touch.getByRole('button', { name: 'Close file browser' }).tap();
      await dialog.waitFor({ state: 'hidden' });
    } finally {
      control('hold', false);
    }
    // Closing the file socket leaves the outcome unknown, even if the opener succeeds.
    const card = touch.locator('[data-toast-id]');
    await card.getByText('No answer about opening blob.bin').waitFor();
    await card.getByText('Files closed first. The file may still open on the server.').waitFor();
    await settled(touch);
    assert.deepEqual(launches().slice(before), [blob]);
    assert.equal(await card.count(), 1);
    const center = await card.evaluate((el) => {
      const body = el.querySelector('[data-btm-toast]')!;
      const button = el.querySelector('button')!;
      const r = button.getBoundingClientRect();
      const x = r.left + r.width / 2,
        y = r.top + r.height / 2;
      const box = el.getBoundingClientRect();
      return box.left >= 0 &&
        box.right <= innerWidth &&
        box.top >= 0 &&
        box.bottom <= innerHeight &&
        body.scrollHeight <= body.clientHeight &&
        body.scrollWidth <= body.clientWidth &&
        button.contains(document.elementFromPoint(x, y))
        ? { x, y }
        : null;
    });
    assert(center);
    await touch.touchscreen.tap(center.x, center.y);
    await card.waitFor({ state: 'detached' });
    await expectNoLaunch(touch, before + 1);
  });
  await step('Enter on the focused touch button launches once, with the outcome in view in landscape', async () => {
    await touch.setViewportSize({ width: 844, height: 390 });
    await openBrowser(touch, 'files', binaries);
    const before = launches().length;
    await select(touch, 'blob.bin');
    await checkActions('Open on server', 'Rename', 'Trash', 'More');
    await action('Open on server').focus();
    await touch.keyboard.down('Enter');
    await touch.keyboard.down('Enter');
    await touch.keyboard.up('Enter');
    await outcome(touch, asked);
    assert.deepEqual(launches().slice(before), [blob]);
    await touch.keyboard.press('j');
    await selected('[data-index]').filter({ hasText: 'huge.dat' }).waitFor();
    await touch.setViewportSize({ width: 390, height: 844 });
  });

  await step('Git labels Open only for binary files that still exist', async () => {
    git('init', '--initial-branch=main', binaries);
    git('-C', binaries, 'add', 'blob.bin', 'notes.txt');
    git('-C', binaries, 'commit', '-m', 'Binaries');
    writeFileSync(blob, Buffer.from([0, 9, 9]));
    writeFileSync(path.join(binaries, 'notes.txt'), 'edited notes\n');
    await openBrowser(page, 'git', binaries, 2);
    await openBrowser(touch, 'git', binaries, 2);
    const before = launches().length;
    await select(page, 'notes.txt');
    await hint('enter: open').waitFor();
    await select(page, 'blob.bin');
    await hint('enter: open on server').waitFor();
    await page.getByText(note).waitFor();
    await page.keyboard.press('Enter');
    await outcome(page, asked);
    assert(await isOpen(page));
    await select(touch, 'blob.bin');
    await checkActions('Open on server', 'Stage', 'More');
    await action('Open on server').tap();
    await outcome(touch, asked);
    assert.deepEqual(launches().slice(before), [blob, blob]);

    git('-C', binaries, 'add', 'blob.bin');
    rmSync(blob);
    for (const client of [page, touch]) {
      await openBrowser(client, 'git', binaries, 2);
      await client.keyboard.press('j');
      await client.getByRole('button', { name: client === page ? 'u: unstage' : 'Unstage', exact: true }).waitFor();
      await settled(client);
      if (client === page) {
        assert.equal(await hint('enter: open').count(), 0);
        await hint('?: all keys').click();
        assert(await page.getByRole('button', { name: 'enter: open' }).isDisabled());
      }
      else assert.equal(await action('Open').count(), 0);
      assert.equal(await client.getByText(/open on server/i).count(), 0);
      await client.keyboard.press('Enter');
      await expectNoLaunch(client, before + 2);
    }
  });

  await step('a failed trash operation keeps the same preview', async () => {
    // Never send a test file to the host's Trash.
    await touch.routeWebSocket(/\/ws\/files/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        const { type, id } = JSON.parse(message.toString());
        if (type === 'trash_file') {
          socket.send(JSON.stringify({ type: 'error', id, payload: { message: 'Trash unavailable' } }));
        } else server.send(message);
      });
    });
    await openBrowser(touch, 'files');
    await dialog.locator('[data-index]', { hasText: 'file-06.txt' }).tap();
    await back.waitFor();
    await action('Trash').tap();
    await action('Move to trash').tap();
    await touch.getByText('Trash unavailable', { exact: true }).first().waitFor();
    await settled(touch);
    assert(await back.isVisible());
    await action('Trash').tap();
    await dialog.getByText('Move to trash file-06.txt?', { exact: true }).waitFor();
    await action('Cancel').tap();
  });
  assert.deepEqual(errors, []);
  console.log('PASS file and Git actions fit small windows and restore keyboard navigation');
} finally {
  await browser.close();
  await fetch(`${url}/api/sessions/${session.id}`, { method: 'DELETE', headers }).catch(() => {});
  rmSync(binaries, { recursive: true, force: true });
  rmSync(unborn, { recursive: true, force: true });
  rmSync(repo, { recursive: true, force: true });
}
