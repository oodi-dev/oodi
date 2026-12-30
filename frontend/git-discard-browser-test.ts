/** Run with `bun browser-test-stack.ts git-discard-browser-test.ts`. */
import { checkFilterCommits, checkRapidFilter, rapidKeys } from './rapid-filter-checks';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser, poll, settled, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-discard-')));
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=oodi', '-c', 'user.email=oodi@example.invalid', ...args], {
    cwd: repo,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).toString();
const write = (name: string, text: string) => writeFileSync(path.join(repo, name), text);
const read = (name: string) => readFileSync(path.join(repo, name), 'utf8');
/** Waits for a discard. `git restore` removes the file before writing it again. */
const discardLeaves = (name: string, text: string) =>
  poll(() => {
    try {
      return read(name) === text;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  });
git('init', '--initial-branch=main');
write('a.txt', 'one\n');
write('b.txt', 'one\n');
mkdirSync(path.join(repo, 'src'));
write('src/c.txt', 'one\n');
write('t.txt', 'one\n');
git('add', '.');
git('commit', '-m', 'Initial');
write('a.txt', 'changed\n');
write('b.txt', 'staged\n');
git('add', 'b.txt');
write('b.txt', 'unstaged\n');
write('new.txt', 'new\n');

const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const response = await fetch(`${url}/api/sessions`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ name: `discard-${Date.now()}` }),
});
assert(response.ok);
const session = await response.json();
const pane = (await (await fetch(`${url}/api/sessions/${session.id}`, { headers })).json()).windows[0].panes[0]
  .id as string;
const browser = await launchBrowser();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
try {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let holdStatus = false;
  let sendStatus: (() => void) | undefined;
  let holdScan = false;
  let failScan: (() => void) | undefined;
  const heldScan = async () => {
    const reject = await poll(() => failScan);
    failScan = undefined;
    return reject;
  };
  await page.routeWebSocket(/\/ws\/files$/, (socket) => {
    const server = socket.connectToServer();
    let heldId: string | undefined;
    socket.onMessage((message) => {
      if (!holdScan && !holdStatus) return server.send(message);
      const { id, type, payload } = JSON.parse(message.toString());
      if (holdStatus && type === 'git_status' && payload.path === repo) {
        holdStatus = false;
        sendStatus = () => server.send(message);
        return;
      }
      if (holdScan && type === 'git_status' && payload.root === repo && payload.path === 'src') {
        heldId = id;
        holdScan = false;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (heldId && JSON.parse(message.toString()).id === heldId) {
        const id = heldId;
        heldId = undefined;
        failScan = () => socket.send(JSON.stringify({ id, type: 'error', payload: { message: 'Scan failed' } }));
      } else socket.send(message);
    });
  });
  await page.goto(`${url}/s/${encodeURIComponent(session.name)}`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return !!useStore.getState().config;
  });
  const openGit = async (dir: string, unstaged: number) => {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { useFileStore } = await import('/src/state/fileStore.ts' as string);
      useStore.getState().setFileBrowserOpen(false);
      useFileStore.getState().setGitStatus(null);
    });
    await page.getByRole('button', { name: 'Close file browser' }).waitFor({ state: 'detached' });
    await page.evaluate(
      async ({ pane, dir }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateToPane(pane);
        useStore.getState().setFileBrowserOpen(true, dir, pane, 'git');
      },
      { pane, dir },
    );
    await waitForAsync(
      page,
      async (unstaged) => {
        const { useFileStore } = await import('/src/state/fileStore.ts' as string);
        return useFileStore.getState().gitStatus?.unstaged.length === unstaged;
      },
      unstaged,
    );
    await page
      .getByRole('button', { name: 'Close file browser' })
      .evaluate((button) => (button.closest('[tabindex="-1"]') as HTMLElement).focus());
  };
  await openGit(repo, 2);
  await page.getByText('new.txt', { exact: true }).first().waitFor();

  const keys = page.getByRole('group', { name: 'All keys', exact: true });
  const hint = (name: string) => keys.getByRole('button', { name, exact: true });
  const confirm = page.getByRole('button', { name: 'y: confirm', exact: true });
  await page.keyboard.press('?');
  await page.keyboard.press('B');
  await hint('s: status').waitFor();
  holdStatus = true;
  await page.keyboard.press('s');
  const resume = await poll(() => sendStatus);
  await settled(page);
  assert(await page.getByRole('button', { name: '?: all keys', expanded: true }).isVisible());
  assert(await page.getByRole('button', { name: 'esc: exit git' }).isVisible());
  assert(await keys.isVisible());
  assert(await hint('B: Branch changes').isDisabled());
  assert(await hint('b: branch').isDisabled());
  assert(await hint('j: navigate').isDisabled());
  await hint('/: filter').click();
  await page.keyboard.press('?');
  await page.getByText('Filter: ?', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  resume();
  await page.getByText('new.txt', { exact: true }).first().waitFor();
  assert(await hint('B: Branch changes').isEnabled());
  assert(await hint('d: discard').isDisabled(), 'header');
  await page.keyboard.press('j');
  await settled(page);
  assert(await hint('d: discard').isDisabled(), 'staged');
  assert(await hint('s: stage').isDisabled());
  assert(await hint('u: unstage').isEnabled());
  await page.keyboard.press('d');
  await settled(page);
  assert.equal(await confirm.count(), 0);
  await page.keyboard.press('j');
  await page.keyboard.press('j');
  await settled(page);
  assert(await hint('d: discard').isEnabled(), 'unstaged');
  assert(await hint('u: unstage').isDisabled());
  await page.keyboard.press('G');
  await hint('d: delete').waitFor();
  await rapidKeys(page, '/', 'd');
  assert.equal(await confirm.count(), 0);
  assert(await page.getByText('Filter: d', { exact: true }).isVisible());
  await rapidKeys(page, 'Backspace', 'a', '.', 't', 'ArrowDown', 'Enter', 'd');
  await page.getByText('Discard changes to a.txt?', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await checkFilterCommits(page, 'a.t', 'n');
  // The rapid filter starts on the last file, which it must filter out.
  await page.keyboard.press('G');
  await hint('d: delete').waitFor();
  await page.keyboard.press('/');
  await checkRapidFilter(page, 'a.t', 'changes');
  const selected = page.locator('[data-git-index][aria-current="true"]');
  assert.equal(await page.locator('[data-git-index]').count(), 2);
  assert.equal(await selected.getAttribute('data-git-index'), '0');
  await page.keyboard.press('ArrowDown');
  await settled(page);
  assert.match(await selected.innerText(), /a.txt/);
  await page.keyboard.press('Enter');
  await settled(page);
  assert.match(await selected.innerText(), /a.txt/);
  assert(await hint('d: discard').isEnabled());
  assert(await hint('u: unstage').isDisabled());
  await page.keyboard.press('d');
  await page.getByText('Discard changes to a.txt?', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await settled(page);
  await page.keyboard.press('G');
  await hint('d: delete').waitFor();
  await page.keyboard.press('g');
  await settled(page);

  await page.evaluate(async ({ pane, repo }) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().setFileBrowserOpen(true, repo, pane, 'files');
  }, { pane, repo });
  const row = (name: string) => page.locator('[data-index]').filter({ has: page.getByTitle(name, { exact: true }) });
  await row('b.txt').locator('[aria-label="1 staged, 1 changed"]').waitFor();
  await row('a.txt').locator('[aria-label="1 changed"]').waitFor();
  await row('new.txt').locator('[aria-label="1 untracked"]').waitFor();
  assert.equal(await row('t.txt').locator('[aria-label]').count(), 0);
  await page.getByText('No changes in src/', { exact: true }).waitFor();

  // A new listing scans folders again. Filtering keeps their status, even as the row leaves and returns.
  write('src/extra.txt', 'extra\n');
  await page.keyboard.press('l');
  await row('extra.txt').waitFor();
  // FileTree scans eight folders at a time. The ninth can only update after src settles.
  for (let i = 1; i <= 8; i++) mkdirSync(path.join(repo, 'sub' + i));
  write('sub8/one', 'one');
  await page.keyboard.press('h');
  const untracked = (folder: string, count: number) => row(folder).locator(`[aria-label="${count} untracked"]`);
  await untracked('src', 1).waitFor();
  await untracked('sub8', 1).waitFor();
  write('sub8/two', 'two');
  holdScan = true;
  await page.keyboard.press('/');
  const badges = await page.evaluate(async () => {
    const seen: boolean[] = [];
    // One task, so no reply can bring a cleared status back.
    for (const key of ['s', 'Backspace', 'n', 'Backspace']) {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      for (let i = 0; i < 10; i++) await Promise.resolve();
      const folder = document.querySelector('[data-index] [title="src"]')?.closest('[data-index]');
      seen.push(!!folder?.querySelector('[aria-label="1 untracked"]'));
    }
    return seen;
  });
  assert.deepEqual(badges, [true, true, false, true]);
  const rejectScan = await heldScan();
  assert(await untracked('src', 1).isVisible());
  assert(await untracked('sub8', 1).isVisible());
  rejectScan();
  await untracked('sub8', 2).waitFor();
  assert(await untracked('src', 1).isVisible(), 'failed rescan lost the known status');

  await page.keyboard.press('n');
  await row('src').waitFor({ state: 'detached' });
  write('src/second.txt', 'second');
  await page.keyboard.press('Backspace');
  await untracked('src', 2).waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('l');
  await row('second.txt').waitFor();
  rmSync(path.join(repo, 'src/extra.txt'));
  rmSync(path.join(repo, 'src/second.txt'));
  // A sibling's reply can clear an inherited marker before the held reply reaches the test.
  const firstRender = await page.evaluateHandle(() => {
    let marked: boolean | undefined;
    const observer = new MutationObserver(() => {
      const folder = document.querySelector('[data-index] [title="src"]')?.closest('[data-index]');
      if (!folder) return;
      marked = !!folder.querySelector('[aria-label]');
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => marked;
  });
  holdScan = true;
  await page.keyboard.press('h');
  const rejectNewScan = await heldScan();
  await row('src').waitFor();
  assert.equal(await firstRender.evaluate((marked) => marked()), false, 'new listing inherited the old status');
  await firstRender.dispose();
  assert.equal(await row('src').locator('[aria-label]').count(), 0);
  rejectNewScan();
  await untracked('sub8', 2).waitFor();
  assert.equal(await row('src').locator('[aria-label]').count(), 0);
  for (let i = 1; i <= 8; i++) rmSync(path.join(repo, 'sub' + i), { recursive: true });
  await openGit(path.join(repo, 'src'), 0);
  await page.getByText('No changes in src/', { exact: true }).waitFor();
  await page.keyboard.press('?');
  assert(await hint('S: stage tracked').isDisabled());
  assert(await hint('U: unstage all').isDisabled());
  assert(await hint('c: commit').isDisabled());
  await openGit(repo, 2);

  const prompt = page.getByText('Discard all unstaged changes to', { exact: false });
  // Chords stay with the browser.
  for (const chord of ['Meta+d', 'Alt+d', 'Meta+Shift+D', 'Alt+Shift+D']) {
    await page.keyboard.press(chord);
    await settled(page);
    assert.equal(await page.getByText(/^(Discard|Permanently delete)/).count(), 0, chord);
  }

  await page.keyboard.press('D');
  await prompt.waitFor();
  await page.getByText('2 files', { exact: true }).waitFor();
  await page.keyboard.press('n');
  await prompt.waitFor({ state: 'detached' });
  assert.equal(read('a.txt'), 'changed\n');

  await page.keyboard.press('D');
  await page.keyboard.press('y');
  await prompt.waitFor({ state: 'detached' });
  await discardLeaves('a.txt', 'one\n');
  await discardLeaves('b.txt', 'staged\n');
  assert.equal(read('a.txt'), 'one\n');
  assert.equal(read('b.txt'), 'staged\n', 'staged changes are kept');
  assert.equal(git('status', '--porcelain'), 'M  b.txt\n?? new.txt\n');
  // Once the view has the new status: nothing left to discard.
  await waitForAsync(page, async () => {
    const { useFileStore } = await import('/src/state/fileStore.ts' as string);
    return useFileStore.getState().gitStatus?.unstaged.length === 0;
  });
  await page.getByText('new.txt', { exact: true }).first().waitFor();
  await page.keyboard.press('D');
  await settled(page);
  assert.equal(await prompt.count(), 0);

  // Only the confirmed files under the browsed directory are discarded.
  write('a.txt', 'outside\n');
  write('src/c.txt', 'changed\n');
  await openGit(path.join(repo, 'src'), 1);
  await page.keyboard.press('D');
  await page.getByText('1 file', { exact: true }).waitFor();
  await page.keyboard.press('y');
  await prompt.waitFor({ state: 'detached' });
  await discardLeaves('src/c.txt', 'one\n');
  assert.equal(read('src/c.txt'), 'one\n');
  assert.equal(read('a.txt'), 'outside\n', 'changes outside the browsed directory are kept');

  // Untracked files where a tracked file belongs are never deleted.
  rmSync(path.join(repo, 't.txt'));
  mkdirSync(path.join(repo, 't.txt'));
  write('t.txt/keep.txt', 'keep\n');
  await openGit(repo, 2);
  await page.keyboard.press('D');
  await page.getByText('2 files', { exact: true }).waitFor();
  await page.keyboard.press('y');
  await page.getByText('Untracked files are in the way of t.txt').first().waitFor();
  assert.equal(read('t.txt/keep.txt'), 'keep\n');
  assert.equal(read('a.txt'), 'outside\n', 'a refused discard changes nothing');

  // `d` discards one file's unstaged changes, keeping its staged ones.
  write('b.txt', 'again\n');
  await openGit(repo, 3);
  await page.evaluate(async () => {
    const { useFileStore } = await import('/src/state/fileStore.ts' as string);
    const { computeGitItems } = await import('/src/components/files/GitStatus.tsx' as string);
    const { gitStatus, gitExpandedSections, setGitFocusedIndex } = useFileStore.getState();
    const items = computeGitItems(gitStatus, gitExpandedSections);
    setGitFocusedIndex(items.findIndex((item: any) => item.section === 'unstaged' && item.path === 'b.txt'));
  });
  await page.keyboard.press('d');
  await page.getByText('Discard changes to', { exact: false }).waitFor();
  await page.keyboard.press('y');
  await discardLeaves('b.txt', 'staged\n');
  assert.equal(read('b.txt'), 'staged\n');
  // The staged version still exists, but Open needs the working copy.
  write('src/c.txt', 'staged again\n');
  git('add', 'src/c.txt');
  rmSync(path.join(repo, 'src/c.txt'));
  await openGit(path.join(repo, 'src'), 1);
  await page.keyboard.press('j');
  await page.locator('[data-git-index="1"][aria-current="true"]').waitFor();
  await page.keyboard.press('?');
  assert(await hint('enter: open').isDisabled());
  assert(await hint('u: unstage').isEnabled());
  await page.keyboard.press('G');
  await page.keyboard.press('d');
  await confirm.click();
  await page.locator('[data-git-index="3"]').waitFor({ state: 'detached' });
  await page.locator('[data-git-index="1"][aria-current="true"]').waitFor();
  assert.equal(read('src/c.txt'), 'staged again\n');
  assert(await hint('enter: open').isEnabled());
  assert(await hint('d: discard').isDisabled());
  assert(await hint('j: navigate').isEnabled());
  assert.deepEqual(errors, []);
  console.log('PASS discards keep staged, untracked, and out-of-scope changes; chords stay with the browser');
} finally {
  await browser.close();
  await fetch(`${url}/api/sessions/${session.id}`, { method: 'DELETE', headers }).catch(() => {});
  rmSync(repo, { recursive: true, force: true });
}
