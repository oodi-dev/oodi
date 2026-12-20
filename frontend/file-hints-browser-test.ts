/** Run with `bun browser-test-stack.ts file-hints-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchBrowser, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-hints-')));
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

const open = async (mode: 'files' | 'git') => {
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
    { pane, repo, mode },
  );
  if (mode === 'git')
    await waitForAsync(page, async () => {
      const { useFileStore } = await import('/src/state/fileStore.ts' as string);
      return useFileStore.getState().gitStatus?.unstaged.length === 13;
    });
  else await page.locator('[data-index]').first().waitFor();
  await page
    .getByRole('button', { name: 'Close file browser' })
    .evaluate((button) => (button.closest('[tabindex="-1"]') as HTMLElement).focus());
  await settled(page);
};

/** The visible list's viewport and the selected row in it, and the hints footer. */
const layout = (page: Page, row: string) =>
  page.evaluate((row) => {
    const selected = [...document.querySelectorAll<HTMLElement>(row)].find((el) =>
      el.className.includes('bg-accent-bg'),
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
      overflowX: style.overflowX,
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
  assert.equal(l.overflowX, 'auto', `${label}: hints scroll`);
  assert(l.scrollable, `${label}: hints overflow into a scroll`);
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
        el.className.includes('bg-accent-bg'),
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

  await step('desktop hints wrap', async () => {
    await open('git');
    const l = await layout(page, '[data-git-index]');
    assert.equal(l.wrap, 'wrap');
    assert.notEqual(l.overflowX, 'auto');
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
      await page.keyboard.press('r');
      const input = page.getByRole('textbox', { name: 'Rename' });
      await input.waitFor();
      const box = (await input.boundingBox())!;
      assert(box.width >= 180 && box.y + box.height <= viewport.height, `${size} rename input visible: ${JSON.stringify(box)}`);
      await input.press('Escape');
      await input.waitFor({ state: 'detached' });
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

  assert.deepEqual(errors, []);
  console.log('PASS file and Git lists stay visible above one row of hints in small windows');
} finally {
  await browser.close();
  await fetch(`${url}/api/sessions/${session.id}`, { method: 'DELETE', headers }).catch(() => {});
  rmSync(repo, { recursive: true, force: true });
}
