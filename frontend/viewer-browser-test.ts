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
          let updateSnapshot!: () => void;
          const ipv6 = '2001:0db8:85a3:0000:0000:8a2e:0370:7334';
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
            const stats = {
              uncounted_panes: [],
              cpu_count: 4,
              mem_total: 1 << 30,
              mem_used: 1 << 28,
              load_average: [0, 0, 0],
            };
            socket.send(
              JSON.stringify({
                ...stats,
                type: 'snapshot',
                seq: 1,
                sampled_at: 61,
                processes,
                ports,
                ports_error: null,
              }),
            );
            updateSnapshot = () => {
              socket.send(
                JSON.stringify({
                  ...stats,
                  type: 'delta',
                  seq: 2,
                  sampled_at: 62,
                  removed: [],
                  added: [],
                  changed: processes.map(({ pid, start_time }) => ({
                    pid,
                    start_time,
                    cpu: 1,
                    memory: 1024,
                    disk_read: 100_000_000,
                    disk_write: 100_000_000,
                  })),
                  ports: {
                    removed: [],
                    added: [
                      [2, { ...ports[1], local_address: '192.168.178.24' }],
                      [4, { ...ports[2], local_address: ipv6 }],
                    ],
                    error: null,
                  },
                }),
              );
            };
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
          const expectViewerFocus = async (name: string) =>
            assert(await dialog.evaluate((el) => el.contains(document.activeElement)), name);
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
          await open('process');
          await page.locator('[data-process-pid="1000"]').waitFor();
          await capture('processes');
          if (touch) {
            await page.locator('[data-process-pid="1000"]').tap();
            await dialog.getByRole('group', { name: 'Process details' }).waitFor();
            await checkContrast(dialog, 'process details');
            await back.tap();
            await page.locator('[data-process-pid="1000"]').waitFor();
            await page.keyboard.press('/');
            const filter = page.getByRole('textbox', { name: 'Filter' });
            await dialog
              .locator('[data-field]')
              .filter({ has: filter })
              .tap({ position: { x: 4, y: 22 } });
            assert(await filter.evaluate((el) => el === document.activeElement), 'filter padding focuses the input');
            await page.keyboard.press('Escape');
            await filter.waitFor({ state: 'hidden' });
          } else {
            await dialog.getByRole('group', { name: 'Process details' }).getByText('Command', { exact: true }).click();
            await page.keyboard.press('/');
            await page.keyboard.press('z');
            await dialog.getByText('Select a process').waitFor();
            await expectViewerFocus('empty process filter keeps navigation');
            const list = dialog.getByRole('group', { name: 'Process list' });
            const emptyOffset = await list.getByText('No processes', { exact: true }).evaluate((el) => {
              const area = el.closest('[role="group"]')!.getBoundingClientRect();
              const box = el.getBoundingClientRect();
              return (box.top + box.bottom - area.top - area.bottom) / 2;
            });
            // The column headers take the first line.
            assert(emptyOffset >= 0 && emptyOffset < 30, `empty process list offset by ${emptyOffset}px`);
            await page.keyboard.press('Escape');
            await page.locator('[data-process-pid="1000"]').waitFor();

            // On a narrow desktop these panels are hidden in place, including the focused control.
            await page.setViewportSize({ width: 600, height: 800 });
            const details = dialog.getByRole('group', { name: 'Process details' });
            const row = list.locator('[data-process-pid="1000"]');
            await details.waitFor({ state: 'hidden' });
            await row.click();
            await details.waitFor();
            await expectViewerFocus('opening details keeps navigation');
            await page.keyboard.press('Escape');
            await row.waitFor();
            await row.click();
            await back.click();
            await row.waitFor();
            await expectViewerFocus('Back to list keeps navigation');
            await list.click();
            await page.keyboard.press('Tab');
            await dialog.getByRole('treegrid', { name: 'Pane usage' }).waitFor();
            await expectViewerFocus('switching to pane usage keeps navigation');
            await dialog.getByRole('group', { name: 'Pane usage list' }).click();
            await page.keyboard.press('Tab');
            await row.waitFor();
            await expectViewerFocus('switching back to processes keeps navigation');
            await page.setViewportSize({ width: 1440, height: 900 });
            await details.waitFor();
          }
          const usage = dialog.getByRole('treegrid', { name: 'Pane usage' });
          const columns = () =>
            usage
              .getByRole('columnheader')
              .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().left));
          await page.keyboard.press('p');
          await page.locator('[data-port-list]').waitFor();
          await capture('ports');
          const ports = dialog.getByRole('table', { name: 'Ports', exact: true });
          if (touch) await page.keyboard.press('Tab');
          await usage.getByText('144.0%', { exact: true }).waitFor();
          const before = await columns();
          updateSnapshot();
          await usage.getByText('8.00%', { exact: true }).waitFor();
          assert.deepEqual(await columns(), before, 'pane usage columns stay put across snapshots');
          if (touch) await page.keyboard.press('Tab');
          await ports.getByText(ipv6, { exact: true }).waitFor();
          for (const [port, addresses] of [
            [4000, ['127.0.0.1']],
            [4001, ['127.0.0.1', '192.168.178.24']],
            [4002, ['127.0.0.1', ipv6]],
          ] as const) {
            const row = ports.getByRole('row').filter({ has: page.getByText(String(port), { exact: true }) });
            for (const address of addresses) {
              const line = row.getByText(address, { exact: true });
              assert(
                await line.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth),
                `cut off ${address}`,
              );
            }
          }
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
          await dialog.getByRole('button', { name: 'Close process viewer' }).press('Enter');
          await dialog.waitFor({ state: 'hidden' });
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
