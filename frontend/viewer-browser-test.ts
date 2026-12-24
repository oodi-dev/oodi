/** Run with `bun browser-test-stack.ts viewer-browser-test.ts`. */
import { webkit } from 'playwright';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
          await page.routeWebSocket(/\/ws\/processes$/, (socket) => {
            const processes = ['node', 'cargo', 'bun', 'fish', 'git', 'vite', 'sh', 'rg'].map((name, i) => ({
              pid: 1000 + i,
              parent_pid: null,
              name,
              command: name,
              binary: name,
              cpu: 32 - i * 4,
              memory: (16 - i) << 20,
              virtual_memory: 1 << 26,
              status: 'Run',
              user: 'demo',
              start_time: 1,
              run_time: 60,
              disk_read: 1024,
              disk_write: 0,
              pane_id: session.pane_id,
            }));
            const ports = processes.slice(0, 3).map(({ pid }, i) => ({
              pid,
              protocol: 'TCP',
              local_address: '127.0.0.1',
              local_port: 4000 + i,
              remote_address: null,
              state: 'LISTEN',
            }));
            socket.send(
              JSON.stringify({
                type: 'snapshot',
                processes,
                ports,
                ports_error: null,
                uncounted_panes: [],
                cpu_count: 4,
                mem_total: 1 << 30,
                mem_used: 1 << 28,
                load_average: [0, 0, 0],
              }),
            );
          });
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
          const close = async () => {
            await page.getByRole('button', { name: /^Close (file browser|process viewer)$/ }).click();
            await dialog.waitFor({ state: 'hidden' });
          };
          await open('files');
          await page.locator('[data-index]').filter({ hasText: 'README.md' }).waitFor();
          await dialog.getByText('main.ts', { exact: true }).first().waitFor({ state: 'attached' });
          await capture('files');
          const back = dialog.getByRole('button', { name: 'Back to list' });
          const files = dialog.getByRole('group', { name: 'Files', exact: true });
          if (touch) await files.getByText('src', { exact: true }).tap();
          else await page.keyboard.press('l');
          const source = files.getByText('main.ts', { exact: true });
          await source.waitFor();
          if (touch) await source.tap();
          await dialog.locator('code.language-typescript').waitFor();
          await checkContrast(dialog, 'source');
          if (touch) {
            await back.tap();
            await source.waitFor();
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
          await close();
          await open('process');
          await page.locator('[data-process-pid="1000"]').waitFor();
          await capture('processes');
          if (touch) {
            await page.locator('[data-process-pid="1000"]').tap();
            await dialog.getByRole('group', { name: 'Process details' }).waitFor();
            await checkContrast(dialog, 'process details');
            await back.tap();
            await page.locator('[data-process-pid="1000"]').waitFor();
          }
          await page.keyboard.press('p');
          await page.locator('[data-port-list]').waitFor();
          await capture('ports');
          const sort = dialog.getByRole('button', { name: 'Sort by port', exact: true });
          if (touch) await sort.tap();
          else await sort.click();
          const column = dialog
            .getByRole('columnheader')
            .filter({ has: page.getByRole('button', { name: 'Sort by port', exact: true }) });
          assert.equal(await column.getAttribute('aria-sort'), 'ascending');
          if (touch) await sort.tap();
          else await sort.click();
          assert.equal(await column.getAttribute('aria-sort'), 'descending');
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
