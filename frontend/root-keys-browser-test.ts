/** `[root-keys]`: keys without the prefix (`rootBindFor` in `useKeybindings.ts`), and `[agents-keys]`. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { command, launchBrowser, poll, settled, step, waitForAsync, writeConfig } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}` };
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oodi-root-keys-')));
const file = join(dir, 'root.txt');
writeFileSync(file, 'root keys\n');

writeConfig('[root-keys]\nnavigate-left = "C-h"\nnavigate-down = "C-j"\nnavigate-up = "C-k"\nnavigate-right = "C-l"\n');

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    return state.terminals.size > 0 && state.config?.root_binds.length === 4;
  });

  const ui = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      const window = session.windows[session.active_window];
      return {
        session: session.id as string,
        panes: window.panes.map((pane: { id: string }) => pane.id) as string[],
        pane: window.panes[window.active_pane].id as string,
      };
    });
  const terminal = (pane: string) => page.locator(`[data-pane-id="${pane}"] [data-pane-terminal]`).first();

  const start = await ui();
  const left = start.pane;
  await command(page, { type: 'split', session_id: start.session, pane_id: left, direction: 'v' });
  const split = await ui();
  const right = split.panes.find((pane) => pane !== left)!;
  assert.equal(split.pane, right);
  await terminal(right).waitFor();
  await settled(page);

  await step('a root key navigates without the prefix', async () => {
    await terminal(right).click();
    await page.keyboard.press('Control+h');
    await settled(page);
    assert.equal((await ui()).pane, left);
    await page.keyboard.press('Control+l');
    await settled(page);
    assert.equal((await ui()).pane, right);
    // With Caps Lock, Ctrl+H's key is "H" without Shift.
    await terminal(right)
      .getByRole('textbox')
      .evaluate((input) =>
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', ctrlKey: true, bubbles: true, cancelable: true }),
        ),
      );
    await settled(page);
    assert.equal((await ui()).pane, left);
    await page.keyboard.press('Control+l');
    await settled(page);
    assert.equal((await ui()).pane, right);
  });

  await step('key help lists root keys', async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.type('?');
    const help = page.getByRole('dialog', { name: 'Key bindings' });
    await help.getByRole('tab', { name: 'No prefix' }).click();
    const panel = help.getByRole('tabpanel', { name: 'No prefix' });
    await panel.getByText('Navigate left', { exact: false }).waitFor();
    // A modal owns its keys: C-h doesn't navigate under it.
    await page.keyboard.press('Control+h');
    await settled(page);
    assert.equal((await ui()).pane, right);
    await page.keyboard.press('Escape');
    await help.waitFor({ state: 'detached' });
  });

  await step('an unbound Ctrl key reaches the shell', async () => {
    await terminal(right).click();
    await page.keyboard.type('cat -v');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+b');
    await page.keyboard.press('Enter');
    await poll(async () => {
      const output = await (await fetch(`${url}/api/panes/${right}/output`, { headers })).text();
      return output.includes('^B');
    });
    await page.keyboard.press('Control+c');
    assert.equal((await ui()).pane, right);
  });

  await step('a focused native editor keeps a bound key', async () => {
    await command(page, { type: 'editor_view', pane_id: right, op: { kind: 'open', path: file, line: null } });
    const line = page.locator(`[data-native-editor][data-pane-id="${right}"] .cm-line`, { hasText: 'root keys' });
    await line.click();
    await page.keyboard.press('Control+h');
    // absence: the editor keeps it, so the selection doesn't move.
    await settled(page);
    assert.equal((await ui()).pane, right);
    // So do its tabs.
    const tab = page.locator(`[data-editor-pane="${right}"] [role="tab"]`).first();
    await tab.focus();
    await page.keyboard.press('Control+h');
    // absence: the tab keeps it.
    await settled(page);
    assert.equal((await ui()).pane, right);
    // And a menu open over it.
    await tab.click({ button: 'right' });
    const menu = page.getByRole('menu');
    await menu.waitFor();
    await page.getByRole('menuitem').first().focus();
    await page.keyboard.press('Control+h');
    // absence: the menu keeps it.
    await settled(page);
    assert.equal((await ui()).pane, right);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await command(page, { type: 'editor_view', pane_id: right, op: { kind: 'hide' } });
    // In the terminal again, it navigates.
    await terminal(right).click();
    await page.keyboard.press('Control+h');
    await settled(page);
    assert.equal((await ui()).pane, left);
  });

  const windows = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      return {
        active: state.allSessions[0].active_window as number,
        paneNumbers: state.paneNumbersVisible as boolean,
        fileBrowser: state.fileBrowserOpen as boolean,
      };
    });
  const rootConfig = async (toml: string, count: number) => {
    writeConfig(`[root-keys]\n${toml}`);
    await waitForAsync(
      page,
      async (count) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().config?.root_binds.length === count;
      },
      count,
    );
  };

  await step('Shift makes another key', async () => {
    await rootConfig('display-panes = "C-g"\n', 1);
    await terminal(left).click();
    // VS Code's Ctrl+Shift+G still opens Git mode.
    await page.keyboard.press('Control+Shift+G');
    await poll(async () => (await windows()).fileBrowser);
    assert.equal((await windows()).paneNumbers, false);
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setFileBrowserOpen(false);
    });
    await terminal(left).click();
    await page.keyboard.press('Control+g');
    await poll(async () => (await windows()).paneNumbers);
    await page.keyboard.press('Escape');
    await poll(async () => !(await windows()).paneNumbers);
  });

  await step('an armed prefix takes a root digit', async () => {
    // Three windows, so prev-window from 0 (to 2) isn't selecting window 1.
    await rootConfig('prev-window = "1"\n', 1);
    await command(page, { type: 'create_window', session_id: start.session });
    await command(page, { type: 'create_window', session_id: start.session });
    await command(page, { type: 'switch_window', session_id: start.session, index: 0 });
    await terminal(left).click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('1');
    await settled(page);
    assert.equal((await windows()).active, 1);
    // Alone, it runs its action.
    await page.keyboard.press('1');
    await settled(page);
    assert.equal((await windows()).active, 0);
  });

  const path = () => page.evaluate(() => location.pathname);
  const prefixKey = async (key: string) => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press(key);
    await settled(page);
  };
  /** The first two tabs, by accessible name. */
  const firstTabs = async (scope: ReturnType<typeof page.getByRole>) => {
    const names = [];
    for (const name of ['Agents', 'Panes']) {
      const index = await scope
        .getByRole('tab', { name, exact: true })
        .evaluate((tab) => [...tab.parentElement!.querySelectorAll('[role="tab"]')].indexOf(tab));
      names[index] = name;
    }
    return names;
  };
  const editorsShown = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      const panes = state.allSessions.flatMap((s: any) => s.windows.flatMap((w: any) => w.panes));
      return panes.some((pane: any) => pane.editor?.shown) || state.nvimOpen || state.vscodeOpen;
    });

  await step('the Agents view has its own prefix keys', async () => {
    writeConfig('');
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().config?.root_binds.length === 0;
    });
    await terminal(left).click();
    await prefixKey('a');
    await poll(async () => (await path()).startsWith('/agents'));
    await prefixKey('t');
    assert.equal(await path(), '/agents/tasks');
    await prefixKey('Shift+T');
    const form = page.getByRole('dialog', { name: 'New task' });
    await form.waitFor();
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'detached' });
    // Panes' editor key goes to Epics here, and opens no editor.
    await prefixKey('e');
    assert.equal(await path(), '/agents/epics');
    assert.equal(await editorsShown(), false);
    // A Panes key bound nowhere here stays in Agents.
    await prefixKey('f');
    assert.equal(await path(), '/agents/epics');
    assert.equal((await windows()).fileBrowser, false);
    // So does a digit.
    await prefixKey('1');
    assert.equal(await path(), '/agents/epics');
    // And a VS Code chord after the prefix: the armed prefix takes it.
    await prefixKey('Control+Shift+G');
    assert.equal(await path(), '/agents/epics');
    await page
      .getByRole('region', { name: 'Notifications' })
      .getByText('C-a C-G isn’t bound in the Agents view')
      .waitFor();
    assert.equal((await windows()).fileBrowser, false);
    assert.equal(
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().prefixActive;
      }),
      false,
    );
    // Key help opens on this view's keys, Panes' a tab away.
    await prefixKey('?');
    const help = page.getByRole('dialog', { name: 'Key bindings' });
    assert.deepEqual(await firstTabs(help), ['Agents', 'Panes']);
    const agentsKeys = help.getByRole('tabpanel', { name: 'Agents' });
    await agentsKeys
      .locator('[data-key-group="own"] li', { hasText: 'Tasks page' })
      .locator('kbd', { hasText: /^t$/ })
      .waitFor();
    await agentsKeys.locator('[data-key-group="shared"] li', { hasText: 'Command palette' }).waitFor();
    // The view toggle is under Views, not Other.
    const sharedViews = agentsKeys.locator('[data-key-group="shared"] [data-key-section="Views"]');
    await sharedViews.locator('li', { hasText: 'Agents' }).locator('kbd', { hasText: /^a$/ }).waitFor();
    assert.equal(await agentsKeys.getByRole('heading', { name: 'Other' }).count(), 0);
    for (const action of ['Zoom pane', 'Split vertical', 'Editor', 'File browser'])
      assert.equal(await agentsKeys.getByText(action, { exact: true }).count(), 0, action);
    await help.getByRole('tab', { name: 'Panes' }).click();
    const panesKeys = help.getByRole('tabpanel', { name: 'Panes' });
    await panesKeys.locator('[data-key-group="own"] li', { hasText: 'Zoom pane' }).waitFor();
    assert.equal(await panesKeys.getByText('Tasks page', { exact: true }).count(), 0);
    await page.keyboard.press('Escape');
    await help.waitFor({ state: 'detached' });
    // The palette shows this view's keys: none for a Panes action.
    await prefixKey(':');
    const palette = page.locator('dialog:modal');
    const query = palette.locator('input').first();
    await query.fill('Tasks page');
    await palette.getByText('C-a, then t').waitFor();
    await query.fill('Zoom pane');
    await palette.getByText('Zoom pane', { exact: true }).waitFor();
    assert.equal(await palette.getByText('C-a, then z').count(), 0);
    await page.keyboard.press('Escape');
    await palette.waitFor({ state: 'detached' });
    // The shared key goes back to Panes.
    await prefixKey('a');
    assert(!(await path()).startsWith('/agents'), await path());
    // There, key help opens on Panes.
    await prefixKey('?');
    assert.deepEqual(await firstTabs(help), ['Panes', 'Agents']);
    await help.getByRole('tabpanel', { name: 'Panes' }).waitFor();
    await page.keyboard.press('Escape');
    await help.waitFor({ state: 'detached' });
  });

  await step('overrides apply in their views', async () => {
    writeConfig(
      '[keys]\nagents-epics = "e"\nagents-tasks = "F2"\n\n[agents-keys]\nnew-epic = "T"\nnew-task = "Space"\nnew-workspace = "C-a"\n',
    );
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore
        .getState()
        .config?.agents_binds.some((bind: any) => bind.key === 'T' && bind.action === 'new-epic');
    });
    await terminal(left).click();
    // A shared action set in [keys] takes its key from the Panes default (the editor).
    await prefixKey('e');
    assert.equal(await path(), '/agents/epics');
    assert.equal(await editorsShown(), false);
    // A named key from either view.
    await prefixKey('F2');
    assert.equal(await path(), '/agents/tasks');
    await prefixKey('u');
    assert.equal(await path(), '/agents/usage');
    // An [agents-keys] override, on Space, opens over the page.
    await prefixKey('Space');
    const taskForm = page.getByRole('dialog', { name: 'New task' });
    await taskForm.waitFor();
    assert.equal(await path(), '/agents/usage');
    await page.keyboard.press('Escape');
    await taskForm.waitFor({ state: 'detached' });
    await prefixKey('Shift+T');
    const epicForm = page.getByRole('dialog', { name: 'New epic' });
    await epicForm.waitFor();
    await page.keyboard.press('Escape');
    await epicForm.waitFor({ state: 'detached' });
    // New task lost its default key, but stays an Agents action: the palette runs it over Usage.
    await page.keyboard.press('Control+a');
    await page.keyboard.press(':');
    await page.keyboard.type('New task');
    // Space by name.
    await page.locator('dialog:modal').getByText('C-a, then Space', { exact: true }).waitFor();
    await page.keyboard.press('Enter');
    await taskForm.waitFor();
    assert.equal(await path(), '/agents/usage');
    await page.keyboard.press('Escape');
    await taskForm.waitFor({ state: 'detached' });
    // A key that is the prefix can't be pressed after it, so key help and the palette leave it out.
    await prefixKey('?');
    const help = page.getByRole('dialog', { name: 'Key bindings' });
    const agentsKeys = help.getByRole('tabpanel', { name: 'Agents' });
    await agentsKeys.locator('li', { hasText: 'New task' }).locator('kbd', { hasText: 'Space' }).waitFor();
    assert.equal(await agentsKeys.locator('li', { hasText: 'New workspace' }).count(), 0);
    await page.keyboard.press('Escape');
    await help.waitFor({ state: 'detached' });
    await prefixKey(':');
    const palette = page.locator('dialog:modal');
    await palette.locator('input').first().fill('New workspace');
    await palette.getByText('New workspace', { exact: true }).waitFor();
    assert.equal(await palette.getByText(/C-a, then/).count(), 0);
    await page.keyboard.press('Escape');
    await palette.waitFor({ state: 'detached' });
    await prefixKey('a');
    assert(!(await path()).startsWith('/agents'), await path());
    await terminal(left).click();
    await prefixKey('F2');
    assert.equal(await path(), '/agents/tasks');
    await prefixKey('a');
    assert(!(await path()).startsWith('/agents'), await path());
  });

  await step('Settings edits [agents-keys]', async () => {
    writeConfig('');
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const config = useStore.getState().config;
      return !!config && Object.keys(config.keys).length === 0 && Object.keys(config.agents_keys).length === 0;
    });
    const press = async (key: string) => {
      await page.keyboard.press(key);
      await settled(page);
    };
    await prefixKey(':');
    await page.keyboard.type('config: open settings');
    await settled(page);
    await press('Enter');
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.waitFor();
    // A typed character goes to the search, which finds the Agents group's create actions.
    await page.keyboard.type('agents-keys new');
    await settled(page);
    const agents = settings.getByRole('group', { name: 'Agents', exact: true });
    const newTask = agents.getByRole('button', { name: /^(Change|Press a) key for New task$/ });
    await newTask.filter({ hasText: 'T' }).waitFor();
    // Down goes to the first result (New chat), Tab to New task.
    await press('ArrowDown');
    await press('Tab');
    await press('Tab');
    assert.equal(await newTask.evaluate((button) => button === document.activeElement), true);
    // A key another action has drops it there, which its row says.
    await press('Enter');
    await press('Shift+E');
    await agents
      .getByRole('button', { name: 'Change key for New epic', exact: true })
      .getByText('E runs New task instead', { exact: true })
      .waitFor();
    assert.equal(await newTask.evaluate((button) => button === document.activeElement), true);
    // A chord keeps its modifier, so it leaves the Tasks page's bare t alone.
    await press('Enter');
    await press('Control+t');
    await newTask.locator('kbd', { hasText: /^t$/ }).waitFor();
    assert.match(await newTask.innerText(), /Ctrl|⌃/);
    assert.equal(await agents.getByText('E runs New task instead').count(), 0);
    // Tab to Save.
    for (let i = 0; i < 20; i++) {
      if (await page.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText.trim() === 'Save')) break;
      await press('Tab');
    }
    await press('Enter');
    await settings.waitFor({ state: 'detached' });
    const configFile = join(process.env.OODI_TEST_CONFIG_HOME!, 'oodi', 'config.toml');
    await poll(() => readFileSync(configFile, 'utf8').includes('[agents-keys]\nnew-task = "C-t"\n'), {
      message: 'config.toml must hold [agents-keys]',
    });
    assert(!/^\[keys\]/m.test(readFileSync(configFile, 'utf8')), readFileSync(configFile, 'utf8'));
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const config = useStore.getState().config;
      // Panes keeps its own key, and Agents its Tasks page key.
      return (
        config?.agents_binds.some((b: any) => b.key === 'C-t' && b.action === 'new-task') &&
        config.agents_binds.some((b: any) => b.key === 't' && b.action === 'agents-tasks') &&
        config.binds.some((b: any) => b.key === 'T' && b.action === 'new-task')
      );
    });
    // The new key works in Agents, and t still goes to Tasks.
    await prefixKey('a');
    await poll(async () => (await path()).startsWith('/agents'));
    await prefixKey('u');
    await prefixKey('Control+t');
    const form = page.getByRole('dialog', { name: 'New task' });
    await form.waitFor();
    await press('Escape');
    await form.waitFor({ state: 'detached' });
    await prefixKey('t');
    assert.equal(await path(), '/agents/tasks');
    await prefixKey('a');
    assert(!(await path()).startsWith('/agents'), await path());
  });

  await step('a VS Code chord alone still runs in Agents', async () => {
    await prefixKey('a');
    await poll(async () => (await path()).startsWith('/agents'));
    await page.keyboard.press('Control+Shift+G');
    await poll(async () => (await windows()).fileBrowser);
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
