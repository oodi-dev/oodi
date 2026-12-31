/** Run with `bun browser-test-stack.ts viewer-browser-test.ts`. */
import { webkit } from 'playwright';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  checkContrast,
  setColorScheme,
  launchBrowser,
  settled,
  signIn,
  step,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-viewer-')));
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=oodi', '-c', 'user.email=oodi@example.invalid', ...args], {
    cwd: repo,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).toString();
const write = (name: string, text: string) => writeFileSync(path.join(repo, name), text);
git('init', '--initial-branch=main');
git('commit', '--allow-empty', '-m', 'Initial');
mkdirSync(path.join(repo, 'src'));
write('src/main.ts', 'export const port = 8044;\nconst host = "localhost";\nconsole.log(host);\n');
git('add', '.');
git('commit', '-m', 'Add lines');
git('tag', 'v1.0');
git('update-ref', 'refs/remotes/origin/main', 'HEAD');

write('src/main.ts', 'export const port = 8044;\nconst host = "127.0.0.1";\nconsole.log(host, port);\n');
write('README.md', 'new\nlines\n');

const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const response = await fetch(`${url}/api/sessions`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ name: 'demo', cwd: repo }),
});
assert(response.ok);
const session = await response.json();

const shots = process.env.OODI_VIEWER_SCREENSHOTS;
try {
  for (const touch of [false, true]) {
    const browser = await launchBrowser(touch ? webkit : undefined);
    try {
      for (const scheme of ['light', 'dark'] as const)
        await step(`${touch ? 'phone' : 'desktop'} ${scheme}`, async () => {
          const page = await browser.newPage({
            hasTouch: touch,
            viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 },
            colorScheme: scheme,
          });
          const errors: string[] = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await signIn(page, `${url}/s/demo`);
          await waitForAsync(
            page,
            async (pane) => {
              const { useStore } = await import('/src/state/store.tsx' as string);
              return !!useStore.getState().config && useStore.getState().terminals.has(pane);
            },
            session.pane_id,
          );
          await setColorScheme(page, scheme);
          const open = (mode: string) =>
            page.evaluate(
              async ({ mode, pane, repo }) => {
                const { useStore } = await import('/src/state/store.tsx' as string);
                useStore.getState().setFileBrowserOpen(true, repo, pane, mode);
              },
              { mode, pane: session.pane_id, repo },
            );
          const dialog = page.getByRole('dialog');
          const capture = async (name: string) => {
            await settled(page);
            await page.evaluate(() => document.fonts.ready);
            if (shots)
              await dialog.screenshot({ path: `${shots}-${touch ? 'phone' : 'desktop'}-${scheme}-${name}.png` });
            await checkContrast(dialog, name);
          };
          const expectViewerFocus = async (name: string) =>
            assert(await dialog.evaluate((el) => el.contains(document.activeElement)), name);
          const close = async () => {
            await page.getByRole('button', { name: 'Close file browser' }).click();
            await dialog.waitFor({ state: 'hidden' });
          };
          await open('files');
          await page.locator('[data-index]').filter({ hasText: 'README.md' }).waitFor();
          await dialog.getByText('main.ts', { exact: true }).first().waitFor({ state: 'attached' });
          await capture('files');
          const back = dialog.getByRole('button', { name: 'Back to list' });
          const files = dialog.getByRole('group', { name: 'Files', exact: true });
          if (touch) await files.getByText('src', { exact: true }).tap();
          else await files.getByText('src', { exact: true }).click();
          const source = files.getByText('main.ts', { exact: true });
          await source.waitFor();
          if (touch) await source.tap();
          else await expectViewerFocus('folder click keeps navigation');
          await dialog.locator('code.language-typescript').waitFor();
          await checkContrast(dialog, 'source');
          if (touch) {
            await back.tap();
            await source.waitFor();
          } else {
            await page.keyboard.press('h');
            await files.getByText('README.md').click();
            await dialog.getByRole('group', { name: 'File preview' }).getByText('new lines').click();
            await page.keyboard.press('k');
            await dialog.getByText('main.ts', { exact: true }).waitFor();
            await expectViewerFocus('file preview change keeps navigation');
            await page.keyboard.press('j');
            await files.locator('[aria-current="true"]').filter({ hasText: 'README.md' }).waitFor();
            await page.keyboard.press('a');
            const create = page.getByRole('dialog', { name: 'New file or folder' });
            await create.getByRole('textbox', { name: 'Name' }).fill('cancelled.txt');
            await page.keyboard.press('Tab');
            assert(
              await create.getByRole('button', { name: 'Cancel' }).evaluate((el) => el === document.activeElement),
            );
            await page.keyboard.press('Enter');
            await create.waitFor({ state: 'hidden' });
            assert(!existsSync(path.join(repo, 'cancelled.txt')), 'Enter on Cancel must not create a file');
          }
          await close();
          await open('git');
          const file = page.locator('[data-git-index="1"]');
          await file.waitFor();
          if (touch) await capture('status');
          if (touch) await file.tap();
          else await file.click();
          await dialog.getByText('console.log(host, port);', { exact: true }).waitFor();
          await capture('diff');
          if (!touch) {
            await dialog.getByText('console.log(host, port);', { exact: true }).click();
            await page.keyboard.press('j');
            await dialog.getByText('Select a file to view diff').waitFor();
            await expectViewerFocus('status diff change keeps navigation');
            await page.keyboard.press('k');
            await dialog.getByText('console.log(host, port);', { exact: true }).waitFor();
            // Leave the keyboard cursor on a section with no file to open.
            await page.keyboard.press('k');
            const compare = dialog.getByRole('button', { name: 'Branch changes', exact: true });
            await compare.press('Enter');
            await dialog.getByRole('button', { name: 'Status', exact: true }).press('Space');
            await compare.waitFor();
          }
          await close();
          assert.deepEqual(errors, []);
          await page.close();
        });
    } finally {
      await browser.close();
    }
  }
} finally {
  rmSync(repo, { recursive: true, force: true });
}
