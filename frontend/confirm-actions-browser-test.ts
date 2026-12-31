/** Confirmations name their action in the title and the button. Run through browser-test-stack.ts. */
// browser-test-stack: surface-stubs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser, poll, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'run through browser-test-stack.ts');
const surfaces = process.env.OODI_TEST_SURFACES;
assert(surfaces, 'run through browser-test-stack.ts');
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
  // Records shutdowns sent.
  await context.addInitScript(() => {
    const shutDowns: string[] = [];
    (window as unknown as { shutDowns: string[] }).shutDowns = shutDowns;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"shut_down_editor"')) shutDowns.push(data);
      send.call(this, data);
    };
  });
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

  const palette = async (label: string) => {
    await page.getByRole('button', { name: 'Commands', exact: true }).click();
    await page.locator('dialog[open] input').fill(label);
    await page.locator('dialog[open]').getByText(label, { exact: true }).waitFor();
    await page.keyboard.press('Enter');
  };
  /** Opens session `name` in this tab, without a reload. */
  const open = async (name: string) => {
    // The app sends a session it doesn't know back to the last one.
    await waitForAsync(
      page,
      async (name) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().allSessions.some((session: { name: string }) => session.name === name);
      },
      name,
    );
    await page.evaluate(async (name) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(`/s/${name}`);
    }, name);
    await waitForAsync(
      page,
      async (name) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        const session = state.allSessions.find((session: { name: string }) => session.name === name);
        const pane = session && state.getActivePaneId(session.id);
        return location.pathname.startsWith(`/s/${name}`) && !!pane && state.terminals.has(pane);
      },
      name,
    );
  };
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().controlSendFn({ type: 'update_config', update: { keys: { 'kill-session': 'K' } } });
  });
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore
      .getState()
      .config?.binds.some((bind: { key: string; action: string }) => bind.key === 'K' && bind.action === 'kill-session');
  });
  const { id: scratchId } = await api('/api/sessions', 'POST', { name: 'scratch', cwd: repo });
  const scratch: Session = await api(`/api/sessions/${scratchId}`);
  await open('scratch');
  const title = 'Kill session "scratch"?';
  const killScratch = page.getByRole('alertdialog', { name: title, exact: true });
  await ask('K', title, 'Kill session', 'Its window and pane close, and anything running in them stops.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await closed();
  await api(`/api/sessions/${scratch.id}/windows`, 'POST', { name: 'logs' });
  await api(`/api/panes/${scratch.windows[0].panes[0].id}/split`, 'POST', { direction: 'right' });
  await waitForAsync(
    page,
    async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const windows = useStore.getState().getSession(id)?.windows ?? [];
      return windows.flatMap((window: { panes: unknown[] }) => window.panes).length === 3;
    },
    scratch.id,
  );
  await palette('Kill session');
  await killScratch
    .getByText('Its 2 windows and 3 panes close, and anything running in them stops.', { exact: true })
    .waitFor();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await closed();
  assert((await sessionNames()).includes('scratch'), 'Cancel keeps the session');
  await palette('Kill session');
  await killScratch.waitFor();
  await open('work');
  await dialog.getByRole('button', { name: 'Kill session' }).click();
  await closed();
  await poll(async () => !(await sessionNames()).includes('scratch'), { message: 'the session is still there' });
  assert((await sessionNames()).includes('work'), 'kills the session it named');
  await api('/api/sessions', 'POST', { name: 'spare', cwd: repo });
  await open('spare');
  await ask(
    'K',
    'Kill session "spare"?',
    'Kill session',
    'Its window and pane close, and anything running in them stops.',
  );
  await page.keyboard.press('y');
  await closed();
  await poll(async () => !(await sessionNames()).includes('spare'), { message: 'the session is still there' });
  await open('work');
  console.log('PASS killing a session from a key and the palette, though no longer the one shown');

  await palette('clear sessions');
  const clear = page.getByRole('alertdialog', { name: 'Clear sessions?', exact: true });
  await clear.getByText(/^All sessions are killed/).waitFor();
  await clear.getByRole('button', { name: 'Clear sessions', exact: true }).click();
  await closed();
  await poll(async () => (await sessionNames()).join() === '0', { message: 'sessions were left' });
  console.log('PASS a command names itself in its confirmation');

  await open('0');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('K');
  await page
    .getByRole('region', { name: 'Notifications' })
    .getByText('Cannot kill the last session', { exact: true })
    .waitFor();
  assert.equal(await dialog.count(), 0, 'no confirmation for the last session');
  assert.deepEqual(await sessionNames(), ['0']);
  console.log('PASS the last session is refused without asking');

  // The stack's `code` is a stub, so `/api/editors` says VS Code runs while `running` is set.
  let running = false;
  await page.route('**/api/editors', (route) =>
    route.fulfill({ json: { running: running ? ['vscode'] : [] } }),
  );
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().controlSendFn({
      type: 'update_config',
      update: { editor: 'vscode', keys: { 'shut-down-vscode': 'V' } },
    });
  });
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const config = useStore.getState().config;
    return (
      config?.editor === 'vscode' &&
      config.editors.includes('vscode') &&
      config.binds.some((bind: { key: string; action: string }) => bind.key === 'V' && bind.action === 'shut-down-vscode')
    );
  });
  const shutDowns = () =>
    page.evaluate(() => (window as unknown as { shutDowns: string[] }).shutDowns.filter((m) => m.includes('"vscode"')));
  const notRunning = page
    .getByRole('region', { name: 'Notifications' })
    .getByText("VS Code isn't running", { exact: true });
  const vscodeTitle = 'Shut down VS Code?';
  const vscodeDescription =
    'It closes for everyone connected. Its terminals close, and anything running in them stops. ' +
    'Unsaved edits come back at its next start, only in the browser where they were made.';
  const fromPalette = async () => {
    await palette('Shut down VS Code');
    const named = page.getByRole('alertdialog', { name: vscodeTitle, exact: true });
    await named.getByText(vscodeDescription, { exact: true }).waitFor();
    await named.getByRole('button', { name: 'Shut down VS Code', exact: true }).waitFor();
    // The closing palette doesn't take focus back.
    await page.waitForFunction(() => document.activeElement?.textContent === 'Cancel');
  };

  await page.keyboard.press('Control+a');
  await page.keyboard.press('V');
  await notRunning.waitFor();
  assert.equal(await dialog.count(), 0, 'no confirmation while VS Code is stopped');
  assert.equal((await shutDowns()).length, 1, 'sent at once');
  running = true;
  await ask('V', vscodeTitle, 'Shut down VS Code', vscodeDescription);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await closed();
  await palette('Shut down VS Code');
  await page.getByRole('alertdialog', { name: vscodeTitle, exact: true }).waitFor();
  await page.keyboard.press('n');
  await closed();
  assert.equal((await shutDowns()).length, 1, 'Cancel and n send nothing');
  await ask('V', vscodeTitle, 'Shut down VS Code', vscodeDescription);
  await dialog.getByRole('button', { name: 'Shut down VS Code' }).click();
  await closed();
  await poll(async () => (await shutDowns()).length === 2, { message: 'no shutdown was sent' });
  console.log('PASS shut-down-vscode asks while VS Code runs, and only then');

  await fromPalette();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await closed();
  assert.equal((await shutDowns()).length, 2, 'Cancel sends nothing');
  await fromPalette();
  await page.keyboard.press('y');
  await closed();
  await poll(async () => (await shutDowns()).length === 3, { message: 'no shutdown was sent' });
  const ran = existsSync(surfaces) ? readFileSync(surfaces, 'utf8') : '';
  assert.doesNotMatch(ran, /^(code|openvscode-server) /m, 'nothing ran VS Code');
  console.log("PASS the status bar's Shut down asks first");

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
