/** Confirmations name their action in the title and the button. Run through browser-test-stack.ts. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser, poll, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'run through browser-test-stack.ts');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const api = async (route: string, method = 'GET', body?: unknown) => {
  const response = await fetch(`${url}${route}`, { headers, method, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  assert(response.ok, `${route}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
};

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-confirm-')));
const repo = path.join(parent, 'proj');
const branch = `feature/${'a_long_branch_name_'.repeat(4)}end`;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=oodi', '-c', 'user.email=oodi@example.invalid', ...args], {
    cwd: parent,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
git('init', '-q', '--initial-branch=main', repo);
git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'Initial');

type Pane = { id: string; git: { branch: string | null } | null };
type Session = { id: string; name: string; windows: { name: string; panes: Pane[] }[] };
const work: Session = await api('/api/sessions', 'POST', { name: 'work', cwd: repo });
const read = (): Promise<Session> => api(`/api/sessions/${work.id}`);
const sessionNames = async () => ((await api('/api/sessions')) as Session[]).map((session) => session.name);

const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/work`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    return !!state.config && state.terminals.size > 0;
  });

  const dialog = page.getByRole('alertdialog');
  /** Waits until the tab shows `panes`, the pane count of each window. */
  const shows = (...panes: number[]) =>
    waitForAsync(
      page,
      async ({ id, panes }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const windows = useStore.getState().getSession(id)?.windows ?? [];
        return JSON.stringify(windows.map((window: { panes: unknown[] }) => window.panes.length)) === panes;
      },
      { id: work.id, panes: JSON.stringify(panes) },
    );
  /** Opens the confirmation with the prefix and `key`, and checks its words and initial focus. */
  const ask = async (key: string, title: string, action: string, description: string) => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press(key);
    const named = page.getByRole('alertdialog', { name: title, exact: true });
    await named.getByText(description, { exact: true }).waitFor();
    await named.getByRole('button', { name: action, exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === 'Cancel');
  };
  const closed = () => dialog.waitFor({ state: 'hidden' });
  const fits = async (what: string) => {
    const overflow = await dialog.evaluate((element) =>
      [element, ...element.querySelectorAll('*')].some(
        (part) => part.scrollWidth > part.clientWidth + 1 && part.clientWidth > 0,
      ),
    );
    assert(!overflow, `${what} fits`);
  };

  const first = (await read()).windows[0].panes[0].id;
  await api(`/api/panes/${first}/split`, 'POST', { direction: 'right' });
  await shows(2);
  await ask('x', 'Kill pane?', 'Kill pane', 'Anything running in it stops.');
  await page.keyboard.press('n');
  await closed();
  await ask('x', 'Kill pane?', 'Kill pane', 'Anything running in it stops.');
  await page.keyboard.press('Enter');
  await closed();
  assert.equal((await read()).windows[0].panes.length, 2, 'n and Enter cancel');
  await ask('x', 'Kill pane?', 'Kill pane', 'Anything running in it stops.');
  await page.keyboard.press('y');
  await closed();
  await shows(1);
  console.log('PASS killing a pane: y confirms, n and Enter cancel');

  const main = (await read()).windows[0].name;
  await page.setViewportSize({ width: 320, height: 640 });
  await ask(
    'x',
    `Kill pane, window "${main}", and session "work"?`,
    'Kill pane, window, and session',
    "This is the session's last pane. Anything running in it stops.",
  );
  await fits('the longest button at 320px');
  await page.keyboard.press('Escape');
  await closed();
  await page.setViewportSize({ width: 1200, height: 800 });
  await ask(
    '&',
    `Kill window "${main}" and session "work"?`,
    'Kill window and session',
    "This is the session's last window. Anything running in it stops.",
  );
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await closed();
  console.log('PASS the last pane and window name the session they take along');

  const addWindow = async (name: string) => {
    await api(`/api/sessions/${work.id}/windows`, 'POST', { name });
    await waitForAsync(
      page,
      async ({ id, name }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const session = useStore.getState().getSession(id);
        return session?.windows[session.active_window]?.name === name;
      },
      { id: work.id, name },
    );
  };
  await addWindow('logs');
  await ask(
    'x',
    'Kill pane and window "logs"?',
    'Kill pane and window',
    "This is the window's last pane. Anything running in it stops.",
  );
  await dialog.getByRole('button', { name: 'Kill pane and window' }).click();
  await closed();
  await shows(1);
  await addWindow('logs');
  const logs = (await read()).windows.find((window) => window.name === 'logs')!.panes[0].id;
  await api(`/api/panes/${logs}/split`, 'POST', { direction: 'right' });
  await shows(1, 2);
  await ask('&', 'Kill window "logs"?', 'Kill window', 'Its 2 panes close, and anything running in them stops.');
  // Another tab switches the session's window meanwhile.
  await api(`/api/sessions/${work.id}/windows/switch`, 'POST', { index: 0 });
  await waitForAsync(
    page,
    async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().getSession(id)?.active_window === 0;
    },
    work.id,
  );
  await dialog.getByRole('button', { name: 'Kill window' }).click();
  await closed();
  await shows(1);
  assert.equal((await read()).windows[0].name, main, 'kills the window it named');
  console.log('PASS killing a window, though no longer the active one, and a pane that is its last');

  const { path: worktree } = await api(`/api/panes/${first}/worktree`, 'POST', { branch, select: true });
  await waitForAsync(
    page,
    async ({ id, branch }) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().getSession(id);
      return session?.windows[session.active_window]?.panes[0].git?.branch === branch;
    },
    { id: work.id, branch },
  );
  for (const viewport of [
    { width: 360, height: 700 },
    { width: 1200, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await ask(
      'X',
      `Remove worktree "${branch}"?`,
      'Remove worktree',
      'Its folder is deleted and its pane closes. The branch stays.',
    );
    await fits(`a long name at ${viewport.width}px`);
    if (viewport.width === 360) await page.keyboard.press('n');
    else await dialog.getByRole('button', { name: 'Remove worktree' }).click();
    await closed();
  }
  await poll(() => !existsSync(worktree), { message: 'the worktree is still there' });
  assert.match(git('-C', repo, 'branch', '--list', branch).toString(), /feature/, 'the branch stays');
  await shows(1);
  console.log('PASS removing a worktree, with a long name on a narrow screen too');

  await page.getByRole('button', { name: 'Commands', exact: true }).click();
  await page.locator('dialog[open] input').fill('clear sessions');
  await page.locator('dialog[open]').getByText('clear sessions', { exact: true }).waitFor();
  await page.keyboard.press('Enter');
  const clear = page.getByRole('alertdialog', { name: 'Clear sessions?', exact: true });
  await clear.getByText(/^All sessions are killed/).waitFor();
  await clear.getByRole('button', { name: 'Clear sessions', exact: true }).click();
  await closed();
  await poll(async () => (await sessionNames()).join() === '0', { message: 'sessions were left' });
  console.log('PASS a command names itself in its confirmation');

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
