/** Run with `bun browser-test-stack.ts epics-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright';
import { pageHints, expectActionKeys, expectPageHints, expectEpicScrollClear, expectNoSectionRing, focusMatches, focusName, hasFocus, launchBrowser, poll, pressKey, setColorScheme, settled, step, waitForAsync, writeConfig } from './browser-test-utils';
import { checkChipTravel, checkTallTip, checkFoldAndReorder, checkTaps, expectNoTip, expectTip, numberContrast, rowLayout } from './epic-chip-checks';
import { checkPendingDelete, checkTrashRefusal, deletionFixture, expectMoved } from './epic-delete-checks';
import type { EpicView, SessionSnapshot, TaskView, Workspace } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
const agents = process.env.OODI_TEST_AGENTS;
assert(token, 'OODI_AUTH_TOKEN is required');
assert(agents, 'OODI_TEST_AGENTS is required (run through browser-test-stack.ts)');
const headers = { Authorization: `Bearer ${token}` };

// A repository with no remote, so tasks open no pull request.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-epic-test-')));
const repo = path.join(parent, 'proj');
mkdirSync(repo);
mkdirSync(agents, { recursive: true });
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
git('add', '.');
git('commit', '-qm', 'Initial');
// The implementer holds before it reports, so its task stays unfinished.
writeFileSync(path.join(agents, 'hold-implementer'), '');
// Its prompt is its last argument.
// An editor command bound to a key.
writeConfig('[tasks]\ninterface = "tui"\n\n[keys]\neditor-quick-open = "P"\n');

const DECISION = 'Decided: keep the docs in SQLite.';
const LONG = `# design\n\n${'A long story of how we got here. '.repeat(60)}\n\n${DECISION}\n`;
const COMPACTED = '# design\n\nCompacted.\n';
const MEANWHILE = '\nAdded while it compacted.\n';

const store = <T>(page: Page, pick: 'epics' | 'tasks') =>
  page.evaluate(async (pick) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState()[pick];
  }, pick) as Promise<T>;
const epic = async (page: Page) => (await store<EpicView[]>(page, 'epics')).find((e) => e.id === 1);
const history = async () => {
  const response = await fetch(`${url}/api/epics/1/history`, { headers });
  assert.equal(response.status, 200);
  return ((await response.json()) as { commits: { id: string; summary: string }[] }).commits;
};
/** test-bin/claude creates .home after it finishes writing .args. */
const prompts = () =>
  readdirSync(agents)
    .filter((file) => file.endsWith('.home'))
    .map((file) => readFileSync(path.join(agents, file.replace(/\.home$/, '.args')), 'utf8'));
const go = (page: Page, route: string) =>
  page.evaluate(async (route) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(route);
  }, route);

const pressOn = pressKey;
const hintsOn = pageHints;
/** Whether the focused element is in the epic page's section `name`. */
const focusIn = (page: Page, name: string, selector = '*') =>
  page.evaluate(
    ([name, selector]) =>
      !!document.activeElement?.closest(`[data-page-section="${name}"]`) && document.activeElement!.matches(selector),
    [name, selector],
  );

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
try {
  const errors: string[] = [];
  const closes: boolean[] = [];
  const deletes: number[] = [];
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/ws/control') return;
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('epic_action')) return;
      const msg = JSON.parse(payload);
      if (msg.type === 'epic_action' && msg.action.type === 'close') closes.push(msg.action.cancel_tasks);
      if (msg.type === 'epic_action' && msg.action.type === 'delete') deletes.push(msg.id);
    });
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { config, allSessions } = useStore.getState();
    return config?.task_interface === 'tui' && allSessions.length > 0;
  });
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    assert(response.ok, text);
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  };
  const dir = () => epic(page).then((e) => e!.dir!);
  const page1 = page.locator('[data-epic-page="1"]');
  /** The epic's system session, where compaction agents run and its docs window is. */
  const systemSession = async (epicId = 1) => {
    const sessions = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions;
    });
    return (sessions as SessionSnapshot[]).find((s) => s.owner?.type === 'epic' && s.owner.id === epicId) ?? null;
  };
  const expectDetached = async (ids: number[]) => {
    const tasks = await store<TaskView[]>(page, 'tasks');
    assert.equal(ids.length, 2);
    for (const id of ids) {
      const task = tasks.find((t) => t.id === id);
      assert.equal(task?.phase, 'canceled');
      assert.equal(task?.epic, null);
    }
  };
  const docsWindow = async () => (await systemSession())?.windows.find((w) => w.tag === 'docs');
  const pageEditor = page1.locator('[data-page-editor] .cm-content[data-native-editor]');
  /** Kills the docs window's pane, which closes it, and its session with it if it's the last. */
  const killDocsWindow = async () => {
    const pane = (await docsWindow())!.panes[0].id;
    const killed = await fetch(`${url}/api/panes/${pane}`, { method: 'DELETE', headers });
    assert.equal(killed.status, 204, await killed.text());
  };
  /** Closes the editor on the epic's page, by its Close button's key. */
  const closeEditor = async () => {
    await page1.locator('[data-epic-editor-close]').focus();
    await settled(page);
    const keys = await hintsOn(page);
    assert(keys.includes('esc: close editor') && keys.includes('g: docs window'), `${keys}`);
    await expectActionKeys(page);
    await pressOn(page, 'Escape');
    await page1.locator('[data-page-editor]').waitFor({ state: 'detached' });
  };

  await step('new-epic creates an epic with the active pane’s repository', async () => {
    await page.locator('[data-pane-terminal]').first().click();
    await page.keyboard.type(`cd ${repo}\n`);
    await waitForAsync(
      page,
      async (repo) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        const pane = state.getActivePaneId(state.allSessions[0].id);
        return state.allSessions[0].windows.some(
          (w: { panes: { id: string; git: { worktree_root: string } | null }[] }) =>
            w.panes.some((p) => p.id === pane && p.git?.worktree_root === repo),
        );
      },
      repo,
    );
    // Unbound: the palette runs it.
    await page.keyboard.press('Control+a');
    await page.keyboard.press(':');
    await page.keyboard.type('New epic');
    await page.keyboard.press('Enter');
    const form = page.getByRole('dialog', { name: 'New epic' });
    await form.waitFor();
    assert.match(page.url(), /\/epics$/);
    assert.equal(await form.getByRole('textbox', { name: 'Primary repository' }).inputValue(), repo);
    await form.getByRole('textbox', { name: 'Title' }).fill('Storage');
    await form.getByRole('textbox', { name: 'Goal' }).fill('Move the docs to [the design](design.md).');
    await form.getByRole('button', { name: 'Create epic' }).click();
    await form.waitFor({ state: 'hidden' });
    await page.waitForURL(/\/epics\/1$/);
    await page1.waitFor();
    assert.equal((await epic(page))?.repo, repo);
    await page1.locator('[data-epic-progress]').getByText('Idle · No tasks yet').waitFor();
    assert.equal(await page.getByRole('group', { name: 'Epic progress' }).count(), 0);
    await page.locator('[data-epic-row="1"] [data-epic-row-progress]').getByText('Idle · No tasks yet').waitFor();
    // Idle is a ring, beside the state's name.
    for (const where of ['[data-epic-page="1"] [data-epic-status="idle"]', '[data-epic-row="1"] [data-epic-row-status="idle"]'])
      await page.locator(`${where} [data-state-shape="done"]`).waitFor();
    // Ordinary states and counts are plain text.
    assert.equal(await page.locator('[data-epic-page="1"] [data-badge], [data-epic-row="1"] [data-badge]').count(), 0);
    // The Epics page lists it, selected, and the nav keeps it as recent.
    await page.locator('[data-epic-list] [data-epic-row="1"] [aria-current="true"]').waitFor();
    await page.locator('[data-epic-row="1"]').getByText('Storage').waitFor();
    assert.equal(
      await page.locator('[data-nav-page][aria-current="page"]').getAttribute('data-nav-page'),
      'epics',
    );
    await page.waitForFunction(() => {
      const first = JSON.parse(localStorage.getItem('oodi-recent') ?? '[]')[0];
      return first?.kind === 'epic' && first.id === 1;
    });
  });

  await step('a new doc opens in the native editor on the epic page, whose edits reach the folder', async () => {
    // By keys: 2 shows the docs, on their first doc, and n names a new one.
    await page.locator('[data-pages-view]').focus();
    await pressOn(page, '2');
    await page1.getByRole('tab', { name: /Docs/, selected: true }).waitFor();
    assert(await focusIn(page, 'docs', '[data-epic-doc="index.md"] button:focus-visible'), 'the first doc has focus');
    const keys = await hintsOn(page);
    for (const key of [
      'tab: next section',
      'up: select doc',
      'enter: open in editor',
      'n: new doc',
      'i: by reference',
      'z: compact doc',
      'Z: compact all',
    ])
      assert(keys.includes(key), `${key} in ${keys}`);
    assert(!keys.includes('n: new epic') && !keys.includes('up: select epic'), `${keys}`);
    assert(
      (await expectActionKeys(page)).includes('epic-doc-new'),
      'the docs section has keys for its buttons',
    );
    await pressOn(page, 'n');
    const form = page.getByRole('dialog', { name: 'New doc' });
    await form.getByRole('textbox', { name: 'Path' }).waitFor();
    await page.keyboard.type('design');
    await pressOn(page, 'Enter');
    // On the page, over the epic's docs window, in its folder.
    const editor = pageEditor;
    await editor.getByText('# design').waitFor();
    assert.match(new URL(page.url()).pathname, /^\/epics\/1$/);
    const docs = (await docsWindow())!;
    assert.equal(docs.name, 'docs');
    assert.equal(docs.panes.length, 1);
    assert.equal(docs.panes[0].cwd, await dir());
    assert.equal(await page1.locator('[data-page-editor]').getAttribute('data-page-editor'), docs.panes[0].id);
    await page.locator('[data-location-actions]').getByRole('button', { name: 'New epic' }).waitFor();
    assert.equal(await page1.locator('[data-epic-actions]').count(), 0);
    // The tab's one editor of the pane is the page's.
    assert.equal(await page.locator('[data-native-editor][data-pane-id]').count(), 1);
    const before = await history();
    assert.deepEqual(
      before.map((c) => c.summary),
      ['Add design.md', 'Create the epic'],
    );
    // The editor has the keyboard once it opens.
    await waitForAsync(page, () => !!document.activeElement?.closest('[data-page-editor]'));
    await pressOn(page, 'ControlOrMeta+End');
    await page.keyboard.type(`\n${DECISION}\n`);
    // The editor takes the keys, so the footer offers none of the page's: they hide, keeping its height.
    await settled(page);
    assert(!(await page.locator('[data-pages-view] [data-page-hints]').isVisible()), 'hints hidden');
    assert.equal(await page.locator('[data-pages-view] [data-page-hints-hidden]').count(), 1);
    await page.keyboard.type('s');
    await settled(page);
    await pressOn(page, 'Backspace');
    await pressOn(page, 'ControlOrMeta+s');
    const file = path.join(await dir(), 'design.md');
    const saved = `# design\n\n${DECISION}\n`;
    await poll(() => readFileSync(file, 'utf8') === saved, { message: 'design.md was never saved' });
    // The watcher may already have committed by the time Save settles. watch.rs tests the quiet period.
    const updated = await poll(
      async () => {
        const view = await epic(page);
        return view?.head && view.head !== before[0].id ? view : null;
      },
      { timeout: 30_000, message: 'the edit was never committed and broadcast' },
    );
    assert(updated);
    const after = await history();
    assert.deepEqual(
      after.map((c) => c.summary),
      ['Edit design.md', 'Add design.md', 'Create the epic'],
    );
    assert.equal(after[0].id, updated.head);
    assert.equal(updated.docs.find((d) => d.path === 'design.md')?.tokens, Math.ceil(Buffer.byteLength(saved) / 4));
    assert.match(new URL(page.url()).pathname, /^\/epics\/1$/);
  });

  await step('p from the list opens the planner dialog over the docs editor', async () => {
    await page.locator('[data-epic-row="1"] button').first().focus();
    await pressOn(page, 'p');
    const planner = page.getByRole('dialog', { name: 'Start planner' });
    await planner.getByRole('combobox', { name: 'Planner agent' }).waitFor();
    assert(await pageEditor.isVisible());
    await pressOn(page, 'Escape');
    await planner.waitFor({ state: 'hidden' });
    assert(await focusMatches(page, '[data-epic-row="1"] button'));
  });

  await step("quick open lists the epic's docs", async () => {
    await pageEditor.click();
    await page.keyboard.press('ControlOrMeta+p');
    const editorPanel = page1.locator('[data-page-editor]');
    const goToFile = editorPanel.getByRole('combobox', { name: 'Go to file' });
    await goToFile.waitFor();
    await page.keyboard.type('.md');
    // Searched in the epic's folder, the pane's workspace folder.
    await editorPanel.getByRole('option', { name: /^index\.md/ }).waitFor();
    await editorPanel.getByRole('option', { name: /^log\.md/ }).waitFor();
    assert.equal(await editorPanel.getByRole('option', { name: /README/ }).count(), 0);
    await page.keyboard.press('Escape');
    await goToFile.waitFor({ state: 'detached' });
    // Esc twice hides the editor, which closes it on the page.
    await pageEditor.click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page1.locator('[data-page-editor]').waitFor({ state: 'detached' });
    await page1.locator('[data-epic-docs]').waitFor();
    // The keyboard comes back to the docs, on the doc it showed, whose keys the footer lists again.
    await settled(page);
    assert(
      await focusIn(page, 'docs', '[data-epic-doc="design.md"] button'),
      'focus goes back to the doc in the docs section',
    );
    assert(await page.locator('[data-pages-view] [data-page-hints]').isVisible(), 'hints shown');
    assert((await hintsOn(page)).includes('enter: open in editor'));
  });

  await step('a split left in the docs window never takes over its editor', async () => {
    await page1.locator('[data-epic-doc="index.md"] [data-page-action="epic-doc-open"]').click();
    await pageEditor.getByText('# Storage').waitFor();
    const docs = (await docsWindow())!;
    const first = docs.panes[0].id;
    // The user splits it, in another folder, and closes the docs pane.
    const split = await fetch(`${url}/api/panes/${first}/split`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'right', cwd: repo, select: false }),
    });
    assert.equal(split.status, 200, await split.text());
    const kept = (await docsWindow())!.panes.find((p) => p.id !== first)!.id;
    const killed = await fetch(`${url}/api/panes/${first}`, { method: 'DELETE', headers });
    assert.equal(killed.status, 204, await killed.text());
    await page1.locator('[data-page-editor]').waitFor({ state: 'detached' });
    // A new docs pane joins the split in its window.
    await page1.locator('[data-epic-doc="index.md"] [data-page-action="epic-doc-open"]').click();
    await pageEditor.getByText('# Storage').waitFor();
    const after = (await docsWindow())!;
    assert.equal(after.id, docs.id);
    const replaced = after.panes.find((p) => p.tag === 'docs')!;
    assert(replaced && replaced.id !== first && replaced.id !== kept, JSON.stringify(after.panes));
    assert.equal(await page1.locator('[data-page-editor]').getAttribute('data-page-editor'), replaced.id);
    const editorPanel = page1.locator('[data-page-editor]');
    const goToFile = editorPanel.getByRole('combobox', { name: 'Go to file' });
    /** Quick open searches the epic's folder, never the split's. */
    const searchesTheFolder = async () => {
      await goToFile.waitFor();
      await page.keyboard.type('.md');
      await editorPanel.getByRole('option', { name: /^index\.md/ }).waitFor();
      assert.equal(await editorPanel.getByRole('option', { name: /README/ }).count(), 0);
      assert.match(new URL(page.url()).pathname, /^\/epics\/1$/);
      await page.keyboard.press('Escape');
      await goToFile.waitFor({ state: 'detached' });
    };
    // From the command palette, it runs in the page's editor, staying in the pages.
    await pageEditor.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press(':');
    await page.keyboard.type('editor quick open');
    await page.keyboard.press('Enter');
    await searchesTheFolder();
    // And from its key binding.
    await pageEditor.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Shift+P');
    await searchesTheFolder();
    // Only while the editor has focus: elsewhere on the page, [keys]' Panes binds don't apply.
    await page.evaluate(() => (document.querySelector('[data-pages-view]') as HTMLElement).focus());
    assert(await page.evaluate(() => !document.activeElement?.closest('[data-page-editor]')));
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Shift+P');
    await settled(page);
    assert.equal(await goToFile.count(), 0);
    assert.match(new URL(page.url()).pathname, /^\/epics\/1$/);
    await closeEditor();
    const gone = await fetch(`${url}/api/panes/${kept}`, { method: 'DELETE', headers });
    assert.equal(gone.status, 204, await gone.text());
  });

  await step('a closed docs window is made again', async () => {
    const before = (await docsWindow())!;
    await killDocsWindow();
    await poll(async () => !(await docsWindow()), { message: 'the docs window stayed' });
    await page1.locator('[data-epic-doc="index.md"] [data-page-action="epic-doc-open"]').click();
    await pageEditor.getByText('# Storage').waitFor();
    const after = (await docsWindow())!;
    assert.notEqual(after.id, before.id);
    assert.equal(await page1.locator('[data-page-editor]').getAttribute('data-page-editor'), after.panes[0].id);
    // Shown over the docs window in its window, with the same files: g from its button.
    await page1.locator('[data-epic-docs-window]').focus();
    await pressOn(page, 'g');
    await page.waitForURL(/\/s\//);
    const editor = page.locator(`[data-editor-pane="${after.panes[0].id}"] .cm-content[data-native-editor]`);
    await editor.getByText('# Storage').waitFor();
    // Leaves things as compactions expect: no system session until they make one.
    await killDocsWindow();
    await poll(async () => !(await systemSession()), { message: 'the system session stayed' });
    await go(page, '/epics/1');
    await page1.waitFor();
  });

  await step('i includes a doc or lists it by reference, changing the count', async () => {
    await page.locator('[data-pages-view]').focus();
    await pressOn(page, '2');
    await page1.getByRole('tab', { name: /Docs/, selected: true }).waitFor();
    const design = (await epic(page))!.docs.find((d) => d.path === 'design.md')!;
    const total = (await epic(page))!.tokens;
    const tokens = page1.locator('[data-epic-tokens]').first();
    assert.equal(Number(await tokens.getAttribute('data-epic-tokens')), total);
    // The count is a badge only past the warning.
    const warnAt = (tokens: number) =>
      page.evaluate(async (tokens) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const config = useStore.getState().config;
        useStore.setState({ config: { ...config, epic_context_warn_tokens: tokens } });
        return config.epic_context_warn_tokens as number;
      }, tokens);
    assert.equal(await tokens.getAttribute('data-epic-token-level'), 'normal');
    assert.equal(await tokens.locator('[data-badge]').count(), 0);
    const warn = await warnAt(total - 1);
    await tokens.locator('[data-badge="warning"]').waitFor();
    await warnAt(1);
    await tokens.locator('[data-badge="error"]').waitFor();
    await warnAt(warn);
    await tokens.locator('[data-badge]').waitFor({ state: 'detached' });
    // Included docs come in link order: the index first, then what it links to.
    const included = page1.locator('[data-epic-docs-included] [data-epic-doc]');
    assert.deepEqual(await included.evaluateAll((rows) => rows.map((r) => r.getAttribute('data-epic-doc'))), [
      'index.md',
      'design.md',
    ]);
    // New epics list the log by reference, described by its entries.
    await page1
      .locator('[data-epic-docs-referenced] [data-epic-doc="log.md"]')
      .getByText(/^what finished tasks did and reported, /)
      .waitFor();
    // Only a doc's name opens it: the row isn't a control, so none nests in another.
    const indexRow = page1.locator('[data-epic-doc="index.md"]');
    const nested = await indexRow.evaluate((row) => {
      const controls = 'button, a[href], input, [role="button"], [role="switch"], [tabindex="0"]';
      if (row.closest(controls)) return ['the row'];
      return [...row.querySelectorAll(controls)]
        .filter((el) => row.contains(el.parentElement?.closest(controls) ?? null))
        .map((el) => el.outerHTML.slice(0, 80));
    });
    assert.deepEqual(nested, [], 'controls nest in a doc row');
    assert.equal(await indexRow.getByRole('button').first().innerText(), 'index.md');
    // Clicks beside the name open nothing.
    await indexRow.locator('[data-epic-doc-tokens]').click();
    await page1.locator('[data-epic-doc="log.md"]').getByText(/^what finished tasks/).click();
    await settled(page);
    assert.equal(await page1.locator('[data-page-editor]').count(), 0, 'a click beside the name opened the doc');
    await page.locator('[data-pages-view]').focus();
    await pressOn(page, '2');
    // k to the first doc, then j to design.md.
    for (let i = 0; i < 4; i++) await pressOn(page, 'k');
    assert(await focusIn(page, 'docs', '[data-epic-doc="index.md"] button'), 'k reaches the first doc');
    await pressOn(page, 'j');
    assert(await focusIn(page, 'docs', '[data-epic-doc="design.md"] button'), 'j selects the next doc');
    await page1.locator('[data-epic-doc="design.md"]').getByRole('switch', { name: 'Included' }).focus();
    await pressOn(page, 'Escape');
    assert(await focusIn(page, 'docs', '[data-epic-doc="design.md"] button'), 'Escape leaves the Included switch');
    assert((await hintsOn(page)).includes('i: by reference'));
    await expectActionKeys(page);
    await pressOn(page, 'i');
    await page1.locator('[data-epic-docs-referenced] [data-epic-doc="design.md"]').waitFor();
    await page1
      .locator(`[data-epic-tokens="${total - design.tokens}"]`)
      .first()
      .waitFor();
    await settled(page);
    // It stays selected where it moved, with focus.
    await waitForAsync(
      page,
      () => !!document.activeElement?.matches('[data-epic-docs-referenced] [data-epic-doc="design.md"] button'),
    );
    assert((await hintsOn(page)).includes('i: include'));
    await expectActionKeys(page);
    await pressOn(page, 'i');
    await page1.locator('[data-epic-docs-included] [data-epic-doc="design.md"]').waitFor();
    await page1.locator(`[data-epic-tokens="${total}"]`).first().waitFor();
  });

  await step('a doc named with backslashes opens at the path the server created', async () => {
    await page1.getByRole('button', { name: 'New doc' }).click();
    const form = page.getByRole('dialog', { name: 'New doc' });
    await form.getByRole('textbox', { name: 'Path' }).fill('notes\\plan');
    await form.getByRole('textbox', { name: 'Path' }).press('Enter');
    const file = path.join(await dir(), 'notes', 'plan.md');
    await pageEditor.getByText('# plan').waitFor();
    // The editor names files with symlinks resolved.
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore
        .getState()
        .allSessions.some((s: { windows: { panes: { editor: { active: string | null } }[] }[] }) =>
          s.windows.some((w) => w.panes.some((p) => p.editor.active?.endsWith('/notes/plan.md'))),
        );
    });
    assert.equal(readFileSync(file, 'utf8'), '# plan\n');
    await closeEditor();
    // Again with no system session for compactions.
    await killDocsWindow();
    await poll(async () => !(await systemSession()), { message: 'the system session stayed' });
  });

  await step('only the epic page’s New task presets the epic', async () => {
    // The Tasks tab's header has New task, not New epic.
    await go(page, '/tasks');
    await page.locator('[data-pages-view]').getByRole('button', { name: 'New task', exact: true }).first().waitFor();
    assert.equal(await page.getByRole('button', { name: 'New epic' }).count(), 0);
    // The header's comes before the empty list's.
    await page.getByRole('button', { name: 'New task', exact: true }).first().click();
    let form = page.getByRole('dialog', { name: 'New task' });
    await form.waitFor();
    await form.getByRole('combobox', { name: 'Epic' }).getByText('None').waitFor();
    await form.getByRole('textbox', { name: 'Title' }).fill('Left behind');
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'hidden' });
    // The Epics nav item returns to the epic it showed last.
    await page.locator('a[data-nav-page="epics"]').click();
    await page.waitForURL(/\/epics\/1$/);
    await page.getByRole('group', { name: 'Epic actions' }).getByRole('button', { name: 'New task' }).click();
    form = page.getByRole('dialog', { name: 'New task' });
    await form.waitFor();
    // The unfinished task had no epic: the page's is a choice, which keeps the title.
    const conflict = form.locator('[data-preset-conflict]');
    await conflict.getByRole('button', { name: 'Keep no epic' }).waitFor();
    assert.equal(await form.getByRole('textbox', { name: 'Title' }).inputValue(), 'Left behind');
    assert(await form.getByRole('button', { name: 'Create task' }).isDisabled());
    await conflict.getByRole('button', { name: 'Move to E1' }).click();
    await form.getByRole('combobox', { name: 'Epic' }).getByText('E1 Storage').waitFor();
    assert.equal(await form.getByRole('textbox', { name: 'Title' }).inputValue(), 'Left behind');
    // Discarded, it starts over in the page's epic.
    await form.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
    await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
    assert.equal(await form.getByRole('textbox', { name: 'Title' }).inputValue(), '');
    await form.getByRole('combobox', { name: 'Epic' }).getByText('E1 Storage').waitFor();
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'hidden' });
  });

  await step('a task in the epic quotes the edited doc', async () => {
    await page.getByRole('group', { name: 'Epic actions' }).getByRole('button', { name: 'New task' }).click();
    const form = page.getByRole('dialog', { name: 'New task' });
    await form.waitFor();
    await form.getByRole('combobox', { name: 'Epic' }).getByText('E1 Storage').waitFor();
    await form.getByRole('textbox', { name: 'Title' }).fill('Write the schema');
    await form.getByRole('textbox', { name: 'Repository' }).fill(repo);
    await form.getByRole('button', { name: 'Create task' }).click();
    await form.waitFor({ state: 'hidden' });
    const prompt = await poll(() => prompts().find((text) => text.includes('Write the schema')), {
      timeout: 60_000,
      message: 'the implementer never started',
    });
    assert(prompt.includes('This task is part of epic E1: Storage.'), prompt);
    assert(prompt.includes('<doc path="design.md">'), prompt);
    assert(prompt.includes(DECISION), prompt);
    const task = (await store<TaskView[]>(page, 'tasks')).find((t) => t.title === 'Write the schema')!;
    assert.equal(task.epic, 1);
    // The epic's row counts it; its page's row opens it in the Tasks tab.
    await page.locator('[data-epic-row="1"] [data-epic-row-progress]').getByText('Open · 1 running').waitFor();
    await page.locator('[data-epic-row="1"] [data-epic-row-status="open"] [data-state-shape="working"]').waitFor();
    const pageRow = page1.locator(`[data-task-row="${task.id}"]`);
    await pageRow.getByText('Write the schema').waitFor();
    // The page already names its epic.
    assert.equal(await pageRow.locator('[data-task-epic-badge]').count(), 0, 'the epic page badges its own epic');
    await pageRow.getByText('Write the schema').click();
    await page.waitForURL(new RegExp(`/tasks/${task.id}$`));
    // The Tasks tab lists it in its group, with its epic's badge.
    const row = page.locator(`[data-task-group] [data-task-row="${task.id}"]`);
    await row.locator('[data-task-epic-badge="1"]').getByText('E1').waitFor();
    // The filter matches its epic.
    const filter = page.getByRole('searchbox', { name: 'Filter tasks' });
    await filter.fill('E1');
    await row.waitFor();
    await filter.fill('E2');
    await row.waitFor({ state: 'detached' });
    await page.getByRole('heading', { name: 'No tasks match the filter.' }).waitFor();
    await filter.fill('');
    await row.waitFor();
    // The badge opens the epic in the Epics tab.
    await row.locator('[data-task-epic-badge="1"]').click();
    await page.waitForURL(/\/epics\/1$/);
    await page1.waitFor();
    // The timeline's row has it too.
    await go(page, '/tasks');
    await page.getByRole('radio', { name: 'Timeline', exact: true }).click();
    await page.locator(`[data-timeline-row="${task.id}"] [data-task-epic-badge="1"]`).click();
    await page.waitForURL(/\/epics\/1$/);
    await page1.waitFor();
    await go(page, '/tasks');
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    await go(page, `/tasks/${task.id}`);
    // Its detail links its epic and the tokens its step launched with.
    const detail = page.locator(`[data-task-detail="${task.id}"]`);
    await detail.locator('[data-task-step-tokens]').waitFor();
    const launched = (await store<TaskView[]>(page, 'tasks')).find((t) => t.id === task.id)!;
    assert(!('quoted' in launched.steps.find((s) => s.launched)!));
    assert.equal(await detail.locator('[data-task-step-tokens]').getAttribute('data-task-step-tokens'), String((await epic(page))!.tokens));
    await detail.locator('[data-task-epic-link]').click();
    await page.waitForURL(/\/epics\/1$/);
  });

  await step("the epic page's chips jump to each task's window and panes", async () => {
    /** The active pane of a window, which needn't be its session's active one. */
    const activePane = (window: string) =>
      page.evaluate(async (window) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        for (const session of useStore.getState().allSessions as SessionSnapshot[])
          for (const win of session.windows) if (win.id === window) return win.panes[win.active_pane]?.id ?? null;
        return null;
      }, window);
    /** A task's workspace window and its pane `key` (implementer or shell). */
    const windowOf = (id: number, key: 'implementer_pane' | 'shell_pane') =>
      waitForAsync(
        page,
        async ([id, key]) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { tasks, workspaces, allSessions } = useStore.getState();
          const task = tasks.find((t: TaskView) => t.id === id);
          const ws = workspaces.find((w: { id: number }) => w.id === task?.workspace);
          const pane = key === 'shell_pane' ? ws?.shell_pane : task?.implementer_pane;
          for (const session of allSessions as SessionSnapshot[])
            for (const win of session.windows)
              if (win.id === ws?.window_id && win.panes.some((p) => p.id === pane))
                return {
                  ws: ws.id as number,
                  session: session.id,
                  sessionName: session.name,
                  window: win.id,
                  windowName: win.name,
                  pane: pane as string,
                };
          return null;
        },
        [id, key] as const,
      ).then((found) => found!);
    const running = (await store<TaskView[]>(page, 'tasks')).find((t) => t.title === 'Write the schema')!;
    const where = await windowOf(running.id, 'implementer_pane');
    const windowUrl = (name: string) => new RegExp(`/s/[^/]+/w/${encodeURIComponent(name)}$`);
    // A split the user made, in a folder with a long name, active.
    const folder = path.join(parent, 'a-folder-with-a-rather-long-name-for-its-pane');
    mkdirSync(folder, { recursive: true });
    const splitPane = (await post(`/api/panes/${where.pane}/split`, { direction: 'right', cwd: folder }))
      .pane_id as string;
    await poll(async () => (await activePane(where.window)) === splitPane, { message: 'the split never got active' });
    const draftId = (await post('/api/tasks', {
      title: 'Not yet',
      body: '',
      repo,
      implementer: { cli: 'claude', model: null, effort: null },
      draft: true,
      epic: 1,
    }).then((body) => body.id)) as number;
    // A task that needs you, above the running one, with two panes once its implementer's is closed.
    const stuckId = (await post('/api/tasks', {
      title: 'Lost its agent',
      body: '',
      repo,
      implementer: { cli: 'claude', model: null, effort: null },
      epic: 1,
    }).then((body) => body.id)) as number;
    const stuck = await windowOf(stuckId, 'implementer_pane');
    const closed = await fetch(`${url}/api/panes/${stuck.pane}`, { method: 'DELETE', headers });
    assert.equal(closed.status, 204, await closed.text());
    await poll(async () => !!(await store<TaskView[]>(page, 'tasks')).find((t) => t.id === stuckId)?.attention, {
      timeout: 60_000,
      message: 'the task never needed attention',
    });
    const stuckShell = await windowOf(stuckId, 'shell_pane');
    await post(`/api/panes/${stuckShell.pane}/split`, { direction: 'right', cwd: repo });

    await go(page, '/epics/1');
    await page1.getByRole('tab', { name: /Tasks/ }).click();
    const row = page1.locator(`[data-task-row="${running.id}"]`);
    const stuckRow = page1.locator(`[data-task-group="attention"] [data-task-row="${stuckId}"]`);
    await stuckRow.waitFor();
    // A workspace's chip names its window; a working task's panes show too.
    const chip = row.locator(`[data-epic-chip="W${where.ws}"]`);
    const windowName = `${where.sessionName}:${where.windowName}`;
    await chip.getByText(windowName).waitFor();
    assert.equal(await chip.textContent(), `W${where.ws} ${windowName}`);
    const paneChip = row.locator(`[data-epic-panes] [data-epic-chip]`).filter({ hasText: 'Implementer' });
    await paneChip.waitFor();
    const implementer = Number(await paneChip.locator('[data-epic-chip-number]').textContent());
    const paneNames = (state: string) => `Switch to pane ${implementer} — Implementer (${state})`;
    assert.match((await paneChip.getAttribute('aria-label'))!, /^Switch to pane \d — Implementer \(\w+\)$/);
    assert(implementer > 0, 'the shell comes first');
    const shellChip = row.locator('[data-epic-panes] [data-epic-chip]').first();
    assert.equal(await shellChip.locator('[data-epic-chip-number]').textContent(), '0');
    // Its agent's state as a gray shape (amber only while blocked).
    const agentState = (await paneChip.getAttribute('data-epic-chip-agent'))!;
    const shapes = { blocked: 'attention', working: 'working', waiting: 'pending', done: 'done', idle: 'done' };
    await paneChip.locator(`[data-state-shape="${shapes[agentState as keyof typeof shapes]}"]`).waitFor();
    assert.equal(await page1.locator(`[data-task-row="${draftId}"] [data-epic-chips]`).count(), 0);

    // Hovering says where each goes, and as what: the shell, a renamed pane and an agent as its state changes.
    const windowTip = `Open workspace W${where.ws} — ${windowName}`;
    await chip.hover();
    await expectTip(page, chip, windowTip);
    assert.notEqual(await chip.evaluate((el) => getComputedStyle(el).backgroundImage), 'none');
    await shellChip.hover();
    assert.equal(await chip.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    await expectTip(page, shellChip, 'Switch to pane 0 — Shell');
    // The workspace stays reachable.
    await chip.hover();
    await expectTip(page, chip, windowTip);
    const setAgent = async (state: string) => {
      await post(`/api/panes/${where.pane}/agent-status`, { state, message: 'Which one?' });
      await paneChip.and(page.locator(`[data-epic-chip-agent="${state}"]`)).waitFor();
    };
    await setAgent('working');
    await paneChip.hover();
    await expectTip(page, paneChip, paneNames('working'));
    assert.equal(await paneChip.locator('[data-epic-chip-state]').innerText(), '');
    await paneChip.locator('[data-state-shape="working"]').waitFor();
    await setAgent('waiting');
    await expectTip(page, paneChip, paneNames('waiting'));
    const progress = page1.getByRole('group', { name: 'Epic progress' });
    assert.deepEqual(await progress.getByText(/^\d+ /).allTextContents(), ['0 finished', '1 running', '1 needs you', '1 remaining']);
    assert.equal(await paneChip.locator('[data-epic-chip-state]').innerText(), 'waiting');
    // Blocked, its row moves to Needs you, so an open tooltip goes with it.
    await setAgent('blocked');
    await progress.getByText('2 need you').waitFor();
    await progress.getByText('0 running').waitFor();
    await page1.locator(`[data-task-group="attention"] [data-task-row="${running.id}"]`).waitFor();
    await paneChip.locator('[data-state-shape="attention"]').waitFor();
    await page.mouse.move(0, 0);
    await expectNoTip(page);
    await paneChip.hover();
    await expectTip(page, paneChip, paneNames('blocked'));
    await setAgent('working');
    await page1.locator(`[data-task-group="running"] [data-task-row="${running.id}"]`).waitFor();
    const renamed = 'release notes';
    await post(`/api/panes/${splitPane}/input`, { text: `printf '\\033]2;${renamed}\\007'`, keys: ['Enter'] });
    const splitChip = row.locator('[data-epic-panes] [data-epic-chip]').filter({ hasText: renamed });
    await splitChip.hover();
    await expectTip(page, splitChip, `Switch to pane ${await splitChip.locator('[data-epic-chip-number]').textContent()} — ${renamed}`);
    await page.mouse.move(0, 0);
    await expectNoTip(page);
    // A modified click opens the window in a tab of its own.
    const [tab] = await Promise.all([context.waitForEvent('page'), chip.click({ modifiers: ['ControlOrMeta'] })]);
    await tab.waitForURL(windowUrl(where.windowName));
    await tab.close();
    assert.match(page.url(), /\/epics\/1$/);

    // The selected task's panes show whether or not its section has focus, so one click on a chip below lands.
    await page.locator('[data-pages-view]').focus();
    await pressOn(page, '1');
    for (let i = 0; i < 5 && !(await focusIn(page, 'tasks', `[data-task-row="${stuckId}"] button`)); i++)
      await pressOn(page, 'k');
    assert(await focusIn(page, 'tasks', `[data-task-row="${stuckId}"] button`), 'k selects the task that needs you');
    await stuckRow.locator('[data-epic-panes] [data-epic-chip]').nth(1).waitFor();
    await page.locator('[data-pages-view]').focus();
    await settled(page);
    await stuckRow.locator('[data-epic-panes] [data-epic-chip]').nth(1).waitFor();
    await chip.click();
    await page.waitForURL(windowUrl(where.windowName));
    await expectNoTip(page);

    // Keys: right walks the selected row's chips, Enter presses one.
    // The pointer rests clear, since a button under it keeps its own tooltip.
    await page.mouse.move(0, 0);
    await go(page, '/epics/1');
    await chip.waitFor();
    await page.locator('[data-pages-view]').focus();
    await pressOn(page, '1');
    const own = `[data-task-row="${running.id}"] button:not([data-epic-chip])`;
    for (let i = 0; i < 5 && !(await focusMatches(page, own)); i++) await pressOn(page, 'j');
    assert(await focusMatches(page, own), 'j reaches the running task');
    assert((await hintsOn(page)).includes('left: window and panes'), `${await hintsOn(page)}`);
    await pressOn(page, 'ArrowRight');
    assert(await focusMatches(page, `[data-epic-chip="W${where.ws}"]`), 'right focuses the window chip');
    await expectTip(page, chip, windowTip);
    assert(await chip.evaluate((el) => parseFloat(getComputedStyle(el).outlineWidth) > 0));
    let keys = await hintsOn(page);
    assert(keys.includes('enter: go there') && !keys.includes('enter: open task'), `${keys}`);
    await expectActionKeys(page);
    await pressOn(page, 'ArrowLeft');
    assert(await focusMatches(page, own), 'left goes back to the row');
    await pressOn(page, 'ArrowRight');
    const paneLabel = await paneChip.getAttribute('data-epic-chip');
    for (let i = 0; i < 5 && !(await focusMatches(page, `[data-epic-chip="${paneLabel}"]`)); i++)
      await pressOn(page, 'ArrowRight');
    keys = await hintsOn(page);
    assert(keys.includes('enter: go there'), `${keys}`);
    await expectTip(page, paneChip, paneNames('working'));
    // Its row moving to another group closes the tooltip and focuses the row, which Enter then opens.
    for (const [state, group] of [['blocked', 'attention'], ['working', 'running']] as const) {
      await setAgent(state);
      await page1.locator(`[data-task-group="${group}"] [data-task-row="${running.id}"]`).waitFor();
      await settled(page);
      await expectNoTip(page);
      assert(await focusMatches(page, own), `${state}: focus left the row`);
      assert((await hintsOn(page)).includes('enter: open task'), `${await hintsOn(page)}`);
      for (let i = 0; i < 5 && !(await hasFocus(paneChip)); i++) await pressOn(page, 'ArrowRight');
      await expectTip(page, paneChip, paneNames(state));
    }
    // Keep the keyboard target on a wrapped row through arrival and expiry.
    // Leave no earlier queued alert to expire under the later pointer checks.
    await page.evaluate(async () => (await import('/src/lib/notifications.ts' as string)).dismissAllNotifications());
    await page.setViewportSize({ width: 800, height: 900 });
    await settled(page);
    const wrapped = await rowLayout(row, draftId);
    assert(wrapped.chips.top >= wrapped.name.bottom);
    const target = async () => {
      assert(await hasFocus(paneChip));
      assert.equal(await paneChip.getAttribute('aria-label'), paneNames('working'));
      assert.equal(await chip.getAttribute('aria-label'), windowTip);
      assert.match((await chip.getAttribute('href'))!, windowUrl(where.windowName));
    };
    await target();
    await page.evaluate(async () => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      showNotification({ message: 'Pane ready', level: 'info' });
    });
    const notice = page.locator('[data-toast-id]').filter({ hasText: 'Pane ready' });
    await notice.waitFor();
    await target();
    await notice.waitFor({ state: 'detached', timeout: 10_000 });
    await settled(page);
    await target();
    // Selects that pane in its window, though the split is active.
    assert.equal(await activePane(where.window), splitPane);
    await pressOn(page, 'Enter');
    await page.waitForURL(windowUrl(where.windowName));
    await poll(async () => (await activePane(where.window)) === where.pane, { message: 'the pane never got selected' });

    // Long names truncate within the row, which keeps the task's name readable: beside it on wide rows, on a
    // line of their own below 768px or in a narrow detail column. Their names stay whole.
    const longSession = 'my-application-repository';
    const longWindow = '280-epic-page-chips-with-a-long-name';
    await post(`/api/sessions/${where.session}/rename`, { name: longSession });
    await post(`/api/windows/${where.window}/rename`, { name: longWindow });
    await go(page, '/epics/1');
    await chip.getByText(`${longSession}:${longWindow}`).waitFor();
    assert.equal(await chip.getAttribute('aria-label'), `Open workspace W${where.ws} — ${longSession}:${longWindow}`);
    const tallTitle = 'long-pane-'.repeat(180) + 'end';
    await post(`/api/panes/${splitPane}/input`, { text: `printf '\\033]2;${tallTitle}\\007'`, keys: ['Enter'] });
    await checkTallTip(page, row, tallTitle);
    const longTitle = 'a-folder-with-a-rather-long-name-for-its-pane';
    await post(`/api/panes/${splitPane}/input`, { text: `printf '\\033]2;${longTitle}\\007'`, keys: ['Enter'] });
    const longPane = row.locator('[data-epic-chip]').filter({ hasText: longTitle });
    await longPane.waitFor();
    for (const [width, wrapped] of [
      [1400, false],
      [800, true],
      [768, true],
      [390, true],
      [320, true],
    ] as const) for (const scheme of ['dark', 'light'] as const) {
      await page.setViewportSize({ width, height: 800 });
      await setColorScheme(page, scheme);
      await chip.waitFor();
      const { box, name, ownBox, age, plain, chips, buttons } = await rowLayout(row, draftId);
      assert.deepEqual(
        buttons.map(({ label, number }) => [label, number?.text]),
        [[`W${where.ws}`, undefined], ...[0, 1, 2].map((index) => [`:${longWindow}.${index}`, `${index}`])],
        `${width}px: expected the workspace, implementer, split and shell chips`,
      );
      assert(ownBox.width >= 150 && name.width >= 80, `${width}px: button width ${ownBox.width}, title width ${name.width}`);
      const layout = wrapped ? 'below' : 'beside';
      assert.equal(chips.top >= name.bottom, wrapped, `${width}px: expected chips ${layout} title, chips at ${chips.top}, title ends ${name.bottom}`);
      const workspace = buttons[0].at;
      if (wrapped) assert(Math.abs(workspace.left - box.left) <= 1);
      else {
        assert(Math.abs(workspace.top + workspace.bottom - name.top - name.bottom) <= 4);
        assert.equal(workspace.right, chips.right);
      }
      // The age ends its title's line, as in a row without chips.
      const ages = [{ box, name, age }, plain].map((r) => [r.box.right - r.age.right, r.age.top - r.name.top]);
      assert(
        ages[0].every((offset, i) => Math.abs(offset - ages[1][i]) <= 0.5) && name.right <= age.left && age.left < width,
        `${width}px: age offsets ${JSON.stringify(ages)}, title ends ${name.right}, age starts ${age.left}`,
      );
      assert(wrapped ? chips.top >= age.bottom : chips.right <= age.left, `${width}px: chips overlap the age`);
      for (const [i, { label, at, number }] of buttons.entries()) {
        assert(
          at.left >= box.left - 0.5 && at.right <= box.right + 0.5 && at.right <= width,
          `${width}px: ${label} spans ${at.left}–${at.right}, the row ${box.left}–${box.right}`,
        );
        if (!wrapped)
          assert(at.left >= ownBox.right - 0.5, `${width}px: ${label} starts at ${at.left}, button ends ${ownBox.right}`);
        if (number)
          assert(number.at.width > 0 && number.at.left >= at.left && number.at.right < at.right, `${width}px: ${label}'s number is cut`);
        for (const { label: other, at: b } of buttons.slice(i + 1))
          assert(
            at.right <= b.left + 0.5 || b.right <= at.left + 0.5 || at.bottom <= b.top + 0.5 || b.bottom <= at.top + 0.5,
            `${width}px: ${label} overlaps ${other}`,
          );
      }
      const contrast = await numberContrast(row);
      assert(contrast.length === 3 && contrast.every((c) => c >= 4.5), `${scheme}: pane number contrast ${contrast}`);
    }
    // At 320px, stack two live workspaces under the same task.
    const original = await page.evaluate(async ({ from, to }) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { workspaces, setWorkspaces } = useStore.getState();
      setWorkspaces(workspaces.map((w: Workspace) => w.owner && 'task' in w.owner && w.owner.task === from
        ? { ...w, owner: { task: to } } : w));
      return workspaces as Workspace[];
    }, { from: stuckId, to: running.id });
    await settled(page);
    const stacked = await rowLayout(row, draftId);
    const windows = stacked.buttons.filter((b) => !b.number);
    assert.equal(windows.length, 2);
    assert.equal(windows[0].at.left, windows[1].at.left);
    for (const { at } of stacked.buttons)
      assert(at.left >= stacked.box.left && at.right <= stacked.box.right && at.bottom <= stacked.box.bottom);
    await page.evaluate(async (workspaces) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setWorkspaces(workspaces);
    }, original);
    await settled(page);
    const shell = await windowOf(running.id, 'shell_pane');
    for (const zoom of [1, 2]) {
      await checkChipTravel(page, row, chip, longPane, zoom);
      await page.waitForURL(windowUrl(longWindow));
      const expected = zoom === 1 ? shell.pane : splitPane;
      await poll(async () => (await activePane(where.window)) === expected, { message: `wrong pane at ${zoom}x` });
      await page.mouse.move(0, 0);
      await go(page, '/epics/1');
      await longPane.waitFor();
    }
    await page.evaluate(() => document.documentElement.style.removeProperty('zoom'));
    await page.setViewportSize({ width: 320, height: 800 });
    await settled(page);
    // Cut short, its focus shows one tooltip with its full name.
    const longTip = `Switch to pane ${await longPane.locator('[data-epic-chip-number]').textContent()} — ${longTitle}`;
    assert(await longPane.getByText(longTitle).evaluate((name) => name.scrollWidth > name.clientWidth), 'the long name fits');
    await page.locator('[data-pages-view]').focus();
    await pressOn(page, '1');
    for (let i = 0; i < 5 && !(await focusMatches(page, own)); i++) await pressOn(page, 'j');
    for (let i = 0; i < 5 && !(await hasFocus(longPane)); i++) await pressOn(page, 'ArrowRight');
    await expectTip(page, longPane, longTip);
    await page.setViewportSize({ width: 1400, height: 900 });
    await post(`/api/sessions/${where.session}/rename`, { name: where.sessionName });
    await post(`/api/windows/${where.window}/rename`, { name: where.windowName });

    // After the expanded layouts: folding, a live reorder, and first taps.
    const stuckWindow = await windowOf(stuckId, 'shell_pane');
    const lastPane = () =>
      page.evaluate(async (window) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { paneIdsInOrder } = await import('/src/state/layout.ts' as string);
        for (const session of useStore.getState().allSessions as SessionSnapshot[])
          for (const win of session.windows) if (win.id === window) return paneIdsInOrder(win.layout).at(-1) as string;
        return null;
      }, stuckWindow.window);
    await checkFoldAndReorder(page, {
      first: running.id,
      second: stuckId,
      open: async () => {
        await go(page, '/epics/1');
        await chip.waitFor();
        await settled(page);
      },
    });
    await page.waitForURL(windowUrl(stuckWindow.windowName));
    await poll(async () => (await activePane(stuckWindow.window)) === (await lastPane()), { message: 'the wrong pane' });
    const onTablet = (tablet: Page) => tablet.locator(`[data-epic-page="1"] [data-task-row="${running.id}"] [data-epic-chip]`);
    const arrivedAt = (pane: string) => async (tablet: Page) => {
      await tablet.waitForURL(windowUrl(where.windowName));
      await poll(async () => (await activePane(where.window)) === pane, { message: 'the tap selected another pane' });
    };
    await checkTaps(browser, page, url, [
      { chip: (tablet) => onTablet(tablet).filter({ hasText: longTitle }), arrived: arrivedAt(splitPane) },
      { chip: (tablet) => onTablet(tablet).filter({ hasText: 'Implementer' }), arrived: arrivedAt(where.pane) },
      { chip: (tablet) => onTablet(tablet).first(), arrived: arrivedAt(where.pane) },
    ]);
    await go(page, '/epics/1');
    await chip.waitFor();

    const killed = await fetch(`${url}/api/panes/${splitPane}`, { method: 'DELETE', headers });
    assert.equal(killed.status, 204, await killed.text());
    await post(`/api/tasks/${stuckId}/action`, { type: 'cancel' });
    await poll(async () => (await store<TaskView[]>(page, 'tasks')).find((t) => t.id === stuckId)?.phase === 'canceled', {
      message: 'never canceled',
    });
    await page1.locator('[data-epic-progress]').getByText('Open · 3 tasks · 1 ended without delivery').waitFor();
    await page1.getByRole('tab', { name: 'Tasks (3)' }).waitFor();
    assert.deepEqual(await progress.getByText(/^\d+ /).allTextContents(), ['0 finished', '1 running', '0 need you', '1 remaining']);
    await post(`/api/tasks/${stuckId}/action`, { type: 'clean_up', force: true, keep_branch: false });
    for (const id of [stuckId, draftId]) {
      await post(`/api/tasks/${id}/action`, { type: 'delete' });
      await page1.locator(`[data-task-row="${id}"]`).waitFor({ state: 'detached' });
    }
    await chip.getByText(windowName).waitFor();
  });

  await step('a revert from history undoes an edit, by keys', async () => {
    await page.locator('[data-pages-view]').focus();
    await pressOn(page, '3');
    await page1.getByRole('tab', { name: 'History', selected: true }).waitFor();
    const edit = (await history()).find((c) => c.summary === 'Edit design.md')!;
    const row = `[data-epic-commit="${edit.id}"] button`;
    await page1.locator(`[data-epic-commit="${edit.id}"]`).waitFor();
    // j moves down the commits to the edit.
    for (let i = 0; i < 10 && !(await focusIn(page, 'history', row)); i++) await pressOn(page, 'j');
    assert(await focusIn(page, 'history', `${row}:focus-visible`), 'j reaches the edit');
    const keys = await hintsOn(page);
    for (const key of ['up: select commit', 'enter: show diff', 'R: revert'])
      assert(keys.includes(key), `${key} in ${keys}`);
    await pressOn(page, 'Enter');
    await page1.locator(`[data-epic-diff="${edit.id}"]`).getByText(DECISION).waitFor();
    assert((await hintsOn(page)).includes('enter: hide diff'));
    await expectActionKeys(page);
    // R asks first; n refuses, giving focus back to the commit.
    const confirm = page.getByRole('alertdialog', { name: /Revert/ });
    await pressOn(page, 'R');
    await confirm.waitFor();
    await pressOn(page, 'n');
    await confirm.waitFor({ state: 'hidden' });
    assert(await focusIn(page, 'history', row), 'refusing gives focus back to the commit');
    assert.notEqual((await history())[0].summary, 'Revert "Edit design.md"');
    await pressOn(page, 'R');
    await confirm.waitFor();
    await pressOn(page, 'y');
    await poll(async () => (await history())[0].summary === 'Revert "Edit design.md"', {
      message: 'no revert commit',
    });
    assert.equal(readFileSync(path.join(await dir(), 'design.md'), 'utf8'), '# design\n');
    await page1.locator('[data-epic-commit]').first().getByText('Revert "Edit design.md"').waitFor();
  });

  const compactionWindows = async () => (await systemSession())?.windows.map((w) => w.name) ?? [];
  let compactCommit = '';

  await step('compacting a doc shows its diff and counts, and accepting keeps edits made meanwhile', async () => {
    const design = path.join(await dir(), 'design.md');
    const index = path.join(await dir(), 'index.md');
    writeFileSync(design, LONG);
    await page1.getByRole('tab', { name: /Docs/ }).click();
    await page1.locator('[data-epic-doc="design.md"]').getByRole('button', { name: 'Compact', exact: true }).click();
    // It starts from the edit, committed first, and the page shows it in History.
    const card = page1.locator('[data-epic-compaction="1"]');
    await card.waitFor();
    await page1.locator('[data-epic-compaction-link]').waitFor();
    const started = (await epic(page))!.compaction!;
    assert.deepEqual(started.docs, ['design.md']);
    assert.equal((await history())[0].summary, 'Edit design.md');
    // Edited while it compacts.
    writeFileSync(index, readFileSync(index, 'utf8') + MEANWHILE);
    await page1.locator('[data-epic-compaction="1"][data-compaction-phase="review"]').waitFor({ timeout: 60_000 });
    await card.locator('[data-badge="warning"]', { hasText: 'Ready to review' }).waitFor();
    // Also beside the header's button and in the list.
    assert.equal((await page1.locator('[data-epic-compaction-link]').innerText()).trim(), 'Compaction');
    const headerBadge = page1.locator('[data-epic-compaction-badge]');
    assert.equal(await headerBadge.innerText(), 'Ready to review');
    const rowBadge = page.locator('[data-epic-row="1"] [data-epic-row-compaction]');
    assert.equal(await rowBadge.innerText(), 'Compaction ready to review');
    for (const badge of [headerBadge, rowBadge]) assert.equal(await badge.getAttribute('data-badge'), 'warning');
    assert.equal(await headerBadge.evaluate((el) => !!el.closest('button, a')), false, 'the badge is clickable');
    assert.deepEqual(await compactionWindows(), ['E1 compact-1']);
    const review = (await epic(page))!.compaction!;
    const counted = review.counts.find((d) => d.path === 'design.md')!;
    assert(counted.after! < counted.before!, JSON.stringify(review.counts));
    const totals = card.locator('[data-compaction-total-before]');
    assert.equal(Number(await totals.getAttribute('data-compaction-total-before')), counted.before);
    assert.equal(Number(await totals.getAttribute('data-compaction-total-after')), counted.after);
    await card.locator('[data-compaction-doc="design.md"]').waitFor();
    await card.locator('[data-epic-diff="compact-1"]').getByText('Compacted.').waitFor();
    // Nothing reaches the folder, or a prompt, before it's accepted.
    assert.equal(readFileSync(design, 'utf8'), LONG);
    await card.getByRole('button', { name: 'Accept' }).click();
    await poll(async () => (await epic(page))!.compaction === null, { message: 'never accepted' });
    assert.equal(readFileSync(design, 'utf8'), COMPACTED);
    assert(readFileSync(index, 'utf8').endsWith(MEANWHILE), 'the edit made meanwhile was lost');
    const top = (await history())[0];
    assert.equal(top.summary, 'Compact design.md (compact-1)');
    compactCommit = top.id;
    assert(!existsSync(review.worktree), 'the worktree stayed');
    assert.equal(git('-C', await dir(), 'branch', '--list', 'compact-1'), '');
    await poll(async () => (await compactionWindows()).length === 0, { message: 'its window stayed' });
    await page1.locator('[data-epic-compaction-link]').waitFor({ state: 'detached' });
    await page.locator('[data-epic-row-compaction]').waitFor({ state: 'detached' });
    await page1
      .locator(`[data-epic-tokens="${(await epic(page))!.tokens}"]`)
      .first()
      .waitFor();
  });

  await step('a revert from history undoes the compaction', async () => {
    const row = page1.locator(`[data-epic-commit="${compactCommit}"]`);
    await row.getByRole('button', { name: 'Revert' }).click();
    const confirm = page.getByRole('alertdialog', { name: /Revert/ });
    await confirm.getByRole('button', { name: 'Revert' }).click();
    await poll(async () => (await history())[0].summary === 'Revert "Compact design.md (compact-1)"', {
      message: 'no revert commit',
    });
    assert.equal(readFileSync(path.join(await dir(), 'design.md'), 'utf8'), LONG);
    assert(readFileSync(path.join(await dir(), 'index.md'), 'utf8').endsWith(MEANWHILE));
  });

  let head = '';
  await step("a compaction runs in the epic's system session, grouped apart and skipped by cycling", async () => {
    // A user session with its name is never the epic's.
    const created = await fetch(`${url}/api/sessions`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'E1' }),
    });
    assert.equal(created.status, 200, await created.text());
    head = (await history())[0].id;
    await page1.getByRole('tab', { name: /Docs/ }).click();
    await page1.getByRole('button', { name: 'Compact all' }).click();
    const confirm = page.getByRole('alertdialog', { name: "Compact E1's docs?" });
    await confirm.getByText('docs people wrote too').waitFor();
    await confirm.getByRole('button', { name: 'Compact' }).click();
    const card = page1.locator('[data-epic-compaction="2"][data-compaction-phase="review"]');
    await card.waitFor({ timeout: 60_000 });
    const compaction = (await epic(page))!.compaction!;
    assert.deepEqual(compaction.docs, ['index.md', 'design.md', 'notes/plan.md']);
    // One at a time.
    await page1.getByRole('tab', { name: /Docs/ }).click();
    assert(await page1.getByRole('button', { name: 'Compact all' }).isDisabled());
    const system = (await systemSession())!;
    assert.equal(system.name, 'E1-2');
    assert.deepEqual(
      system.windows.map((w) => w.name),
      ['E1 compact-2'],
    );

    await go(page, '/s/0');
    await settled(page);
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setGoToOpen(true);
    });
    const goTo = page.getByRole('dialog', { name: 'Go to', exact: true });
    await goTo.getByRole('combobox', { name: 'Go to' }).fill('s ');
    // The user's sessions, then the system one, which says so.
    const sessions = goTo.locator('[data-go-to-row^="session:"]');
    await sessions.filter({ hasText: 'E1-2' }).waitFor();
    const listed = await sessions.evaluateAll((els) =>
      els.map((el) => [el.querySelector('[data-go-to-title]')!.textContent, el.querySelector('[data-go-to-path]')!.textContent]),
    );
    assert.deepEqual(listed.at(-1), ['E1-2', 'session · 1 window · system'], JSON.stringify(listed));
    assert(listed.slice(0, -1).every(([, path]) => !path?.endsWith('system')), JSON.stringify(listed));
    await page.keyboard.press('Escape');
    await goTo.waitFor({ state: 'hidden' });

    // Cycling passes every user session, never the system one.
    const users = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const sessions: { name: string; owner: unknown }[] = useStore.getState().allSessions;
      return sessions.filter((s) => !s.owner).map((s) => s.name);
    });
    assert(users.includes('E1') && users.length >= 2, JSON.stringify(users));
    const at = (name: string) =>
      page.waitForURL((u) => {
        const route = `/s/${encodeURIComponent(name)}`;
        return u.pathname === route || u.pathname.startsWith(`${route}/`);
      });
    const start = users.indexOf('0');
    for (let i = 1; i <= users.length; i++) {
      await page.keyboard.press('Control+a');
      await page.keyboard.press(')');
      await at(users[(start + i) % users.length]);
    }
    await page.keyboard.press('Control+a');
    await page.keyboard.press('(');
    await at(users[(start - 1 + users.length) % users.length]);
    // Navigating to it works as for any session, and the location bar marks it.
    await go(page, `/s/${encodeURIComponent(system.name)}`);
    const marker = page.locator('[data-location-bar]').getByText('system', { exact: true });
    await marker.waitFor();
    for (const scheme of ['dark', 'light'] as const) {
      await setColorScheme(page, scheme);
      // Its dots have the regular text color, without a category's.
      await poll(() =>
        marker.evaluate((el) => {
          const canvas = el.closest('[data-dot-display]')!.querySelector('canvas')!;
          const context = canvas.getContext('2d')!;
          const [outer, inner] = [canvas, el.closest('[data-dot-part]')!].map((e) => e.getBoundingClientRect());
          const scale = canvas.width / outer.width;
          const { data } = context.getImageData((inner.x - outer.x) * scale, 0, inner.width * scale, canvas.height);
          const probe = new OffscreenCanvas(1, 1).getContext('2d')!;
          probe.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--color-text-primary');
          probe.fillRect(0, 0, 1, 1);
          const text = probe.getImageData(0, 0, 1, 1).data;
          let lit = 0;
          for (let at = 0; at < data.length; at += 4) {
            // Unlit dots and soft edges are translucent.
            if (data[at + 3] < 250) continue;
            if ([0, 1, 2].some((i) => Math.abs(data[at + i] - text[i]) > 3)) return false;
            lit++;
          }
          return lit > 0;
        }),
      );
    }
    // Narrow, the status bar marks it, as an icon.
    await page.setViewportSize({ width: 700, height: 900 });
    await waitForAsync(page, async () => {
      const token = document.querySelector('[data-status-bar] [data-color]');
      const label = token?.querySelector('span');
      return !!token?.querySelector('svg') && label?.textContent === 'system' && label.getBoundingClientRect().width <= 1;
    });
    await page.setViewportSize({ width: 1400, height: 900 });
    await go(page, '/epics/1');
    await page1.waitFor();
  });

  /** Right after a compaction ends, without refocusing: History has the keyboard, and Enter shows a diff. */
  const historyKeysWork = async () => {
    await page1.locator('[data-epic-commit]').first().waitFor();
    await settled(page);
    assert(await focusIn(page, 'history'), 'focus is in History');
    const keys = await hintsOn(page);
    assert(keys.includes('up: select commit') && keys.includes('enter: show diff'), `${keys}`);
    await expectActionKeys(page);
    await pressOn(page, 'Enter');
    await page1.locator('[data-epic-commit-expanded]').waitFor();
    await pressOn(page, 'Enter');
    await page1.locator('[data-epic-commit-expanded]').waitFor({ state: 'detached' });
  };

  await step('discarding a compaction leaves the docs as they were', async () => {
    const card = page1.locator('[data-epic-compaction="2"][data-compaction-phase="review"]');
    const compaction = (await epic(page))!.compaction!;
    // 1–4 reach the sections, the fourth the compaction while there is one.
    await page.locator('[data-pages-view]').focus();
    await page.keyboard.press('2');
    await settled(page);
    await page1.getByRole('tab', { name: /Docs/, selected: true }).waitFor();
    const hinted = await page
      .locator('[data-pages-view] [data-page-hints] button')
      .evaluateAll((keys) => keys.map((key) => key.getAttribute('aria-label')));
    assert(hinted.includes('1: sections') && hinted.includes('4: sections'), `${hinted}`);
    await page.keyboard.press('4');
    await settled(page);
    await page1.getByRole('tab', { name: 'Compaction', selected: true }).waitFor();
    assert(
      await page.evaluate(() => document.activeElement?.matches('[data-page-section="compaction"]:focus-visible')),
      'the compaction section has focus',
    );
    await expectNoSectionRing(page, 'compaction');
    assert((await expectActionKeys(page)).includes('epic-compaction-discard'));
    const keys = await hintsOn(page);
    for (const key of ['a: accept', 'd: discard', 'o: open window'])
      assert(keys.includes(key), `${key} in ${keys}`);
    assert(!keys.includes('d: delete'), `${keys}`);
    await pressOn(page, 'd');
    await page.getByRole('alertdialog', { name: 'Discard compact-2?' }).waitFor();
    await pressOn(page, 'y');
    await poll(async () => (await epic(page))!.compaction === null, { message: 'never discarded' });
    assert.equal((await history())[0].id, head);
    assert.equal(readFileSync(path.join(await dir(), 'design.md'), 'utf8'), LONG);
    assert(!existsSync(compaction.worktree), 'the worktree stayed');
    await poll(async () => (await compactionWindows()).length === 0, { message: 'its window stayed' });
    // Its section goes, leaving History, whose keys work at once.
    await page1.getByRole('tab', { name: 'History', selected: true }).waitFor();
    assert.equal(await page1.getByRole('tab', { name: 'Compaction' }).count(), 0);
    await historyKeysWork();
  });

  await step('a compaction with conflicts is accepted by keys, with sides chosen by keys', async () => {
    const design = path.join(await dir(), 'design.md');
    const index = path.join(await dir(), 'index.md');
    assert.equal(readFileSync(design, 'utf8'), LONG);
    await page.locator('[data-pages-view]').focus();
    await pressOn(page, '2');
    await page1.getByRole('tab', { name: /Docs/, selected: true }).waitFor();
    // Z compacts every included doc, after asking, and focus follows to its section.
    await pressOn(page, 'Z');
    await page.getByRole('alertdialog', { name: "Compact E1's docs?" }).waitFor();
    await pressOn(page, 'y');
    const card = page1.locator('[data-epic-compaction="3"]');
    await card.waitFor();
    await page1.getByRole('tab', { name: 'Compaction', selected: true }).waitFor();
    await waitForAsync(page, () => !!document.activeElement?.matches('[data-page-section="compaction"]'));
    // Edited meanwhile, on lines it rewrites: two conflicts.
    writeFileSync(design, LONG.replace('A long story', 'A longer story'));
    const lines = readFileSync(index, 'utf8').split('\n');
    const at = lines.findIndex((line, i) => i > 0 && line.trim() !== '');
    lines[at] += ' Edited meanwhile.';
    const edited = lines.join('\n');
    writeFileSync(index, edited);
    await page1.locator('[data-epic-compaction="3"][data-compaction-phase="review"]').waitFor({ timeout: 60_000 });
    await card.locator('[data-epic-diff="compact-3"]').waitFor();
    await settled(page);
    await expectActionKeys(page);
    // a tries to accept, which finds the conflicts.
    await pressOn(page, 'a');
    await card.locator('[data-compaction-conflict="design.md"]').waitFor();
    await card.locator('[data-compaction-conflict="index.md"]').waitFor();
    await card.locator('[data-epic-diff="meanwhile"]').waitFor();
    await settled(page);
    let keys = await hintsOn(page);
    assert(keys.includes('up: select conflict') && keys.includes('left: keep current / use compacted'), `${keys}`);
    assert(!keys.includes('a: accept'), `no side chosen yet: ${keys}`);
    await expectActionKeys(page);
    const order = await card
      .locator('[data-compaction-conflict]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-compaction-conflict')!));
    const side = (doc: string) => card.locator(`[data-compaction-conflict="${doc}"]`).getAttribute('data-compaction-side');
    // The first is selected: Left keeps the current doc, Right takes the compacted one.
    await pressOn(page, 'ArrowLeft');
    assert.equal(await side(order[0]), 'current');
    await pressOn(page, 'ArrowRight');
    assert.equal(await side(order[0]), 'compacted');
    // Up and Down from a side move between conflicts without changing the resolution.
    const conflict = (doc: string) => card.locator(`[data-compaction-conflict="${doc}"]`);
    await conflict(order[0]).getByRole('radio', { checked: true }).focus();
    await pressOn(page, 'ArrowDown');
    assert.equal(await conflict(order[1]).getAttribute('aria-current'), 'true');
    assert.equal(await side(order[0]), 'compacted');
    await conflict(order[1]).getByRole('radio').first().focus();
    await pressOn(page, 'ArrowUp');
    assert.equal(await conflict(order[0]).getAttribute('aria-current'), 'true');
    assert.equal(await side(order[1]), null);
    // With focus on the first's side (a click), j hands the keyboard back to the section for the second.
    await card.locator(`[data-compaction-conflict="${order[0]}"] [role="radio"]`).first().focus();
    await pressOn(page, 'j');
    assert(
      await page.evaluate(() => !!document.activeElement?.matches('[data-page-section="compaction"]')),
      'j leaves the first conflict’s side',
    );
    // Focus stays on the panel. The row still needs a marker without its tint.
    await page.emulateMedia({ forcedColors: 'active' });
    const outline = (doc: string) => conflict(doc).evaluate((el) => getComputedStyle(el).outlineStyle);
    assert.equal(await outline(order[0]), 'none');
    assert.equal(await outline(order[1]), 'solid');
    await page.emulateMedia({ forcedColors: 'none' });
    await pressOn(page, 'ArrowLeft');
    assert.equal(await side(order[1]), 'current');
    assert.equal(await side(order[0]), 'compacted');
    // k goes back to the first.
    await pressOn(page, 'k');
    await pressOn(page, 'ArrowRight');
    assert.equal(await side(order[0]), 'compacted');
    assert.equal(await side(order[1]), 'current');
    // design.md compacted, index.md as edited.
    if (order[0] !== 'design.md') {
      await pressOn(page, 'ArrowLeft');
      await pressOn(page, 'j');
      await pressOn(page, 'ArrowRight');
    }
    keys = await hintsOn(page);
    assert(keys.includes('a: accept'), `${keys}`);
    await expectActionKeys(page);
    await pressOn(page, 'a');
    await poll(async () => (await epic(page))!.compaction === null, { message: 'never accepted' });
    assert.equal(readFileSync(design, 'utf8'), COMPACTED);
    assert.equal(readFileSync(index, 'utf8'), edited);
    assert.match((await history())[0].summary, /\(compact-3\)$/);
    await page1.getByRole('tab', { name: 'History', selected: true }).waitFor();
    await historyKeysWork();
  });

  /** The ids of the epic page's tasks in `group`, in the order shown, and its count. */
  const epicGroup = async (group: string) => {
    const list = page1.locator(`[data-epic-tasks] [data-task-group="${group}"]`);
    const ids = await list
      .locator('[data-task-row]')
      .evaluateAll((rows) => rows.map((row) => Number(row.getAttribute('data-task-row'))));
    const count = await page1.locator(`[data-epic-tasks] [data-task-group-count="${group}"]`).textContent();
    return { ids, count: Number(count) };
  };
  const drafts: number[] = [];

  await step("the epic page groups its tasks by status, in plan order within a group", async () => {
    for (const title of ['Draft one', 'Draft two']) {
      const response = await fetch(`${url}/api/tasks`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          body: '',
          repo,
          implementer: { cli: 'claude', model: null, effort: null },
          draft: true,
          epic: 1,
        }),
      });
      const text = await response.text();
      assert(response.ok, text);
      drafts.push((JSON.parse(text) as { id: number }).id);
    }
    const running = (await store<TaskView[]>(page, 'tasks')).find((t) => t.title === 'Write the schema')!;
    await page1.getByRole('tab', { name: /Tasks/ }).click();
    await page1.locator(`[data-epic-tasks] [data-task-group="draft"] [data-task-row="${drafts[1]}"]`).waitFor();
    // Groups in the Tasks page's order.
    const groups = await page1
      .locator('[data-epic-tasks] [data-task-group]')
      .evaluateAll((lists) => lists.map((list) => list.getAttribute('data-task-group')));
    assert.deepEqual(groups, ['running', 'draft']);
    assert.deepEqual(await epicGroup('draft'), { ids: drafts, count: 2 });
    assert.deepEqual(await epicGroup('running'), { ids: [running.id], count: 1 });
    const toggle = (group: string) => `[data-task-group-toggle="${group}"]`;
    const press = (key: string) => pressKey(page, key);
    await press('1');
    await press('Shift+ArrowUp');
    assert(await focusMatches(page, toggle('running') + ':focus-visible'));
    await press('Shift+ArrowDown');
    assert(await focusMatches(page, toggle('draft') + ':focus-visible'));
    await press('Enter');
    assert.deepEqual(await epicGroup('draft'), { ids: [], count: 2 });
    assert.deepEqual(await epicGroup('running'), { ids: [running.id], count: 1 });
    await press('j');
    assert(await focusIn(page, 'tasks', `[data-task-row="${running.id}"] button`));
    await press('k');
    assert(await focusIn(page, 'tasks', `[data-task-row="${running.id}"] button`));
    await page1.locator(toggle('running')).click();
    assert(await focusMatches(page, toggle('running')));
    await press('2');
    await press('1');
    assert(await focusMatches(page, toggle('running')));
    assert.equal(await page1.locator('[data-task-row]').count(), 0);
    assert(!(await pageHints(page)).some((hint) => /select task|open task|window and panes|go there/.test(hint)));
    await press('Shift+ArrowDown');
    assert(await focusMatches(page, toggle('draft')));
    await press('Shift+ArrowUp');
    assert(await focusMatches(page, toggle('running')));
    await press('Space');
    assert.deepEqual(await epicGroup('running'), { ids: [running.id], count: 1 });
    await press('1');
    // Move the focused row into a folded group, then remove the group.
    const original = await store<TaskView[]>(page, 'tasks');
    const replace = async (tasks: TaskView[]) => {
      await page.evaluate(async (tasks) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setTasks(tasks);
      }, tasks);
      await settled(page);
    };
    await replace(original.map((t) => t.id === drafts[0] ? { ...t, phase: 'blocked' } : t));
    await page1.locator(toggle('blocked')).click();
    await press('1');
    assert(await focusIn(page, 'tasks', `[data-task-row="${running.id}"] button`));
    await replace(original.map((t) => t.id === running.id || t.id === drafts[0] ? { ...t, phase: 'blocked' } : t));
    assert.deepEqual(await epicGroup('blocked'), { ids: [], count: 2 });
    assert(await focusMatches(page, toggle('blocked')));
    await press('Shift+ArrowDown');
    assert(await focusMatches(page, toggle('draft')));
    await press('Shift+ArrowUp');
    assert(await focusMatches(page, toggle('blocked')));
    await replace(original);
    assert(await focusIn(page, 'tasks', `[data-task-row="${running.id}"] button`));
    await page1.locator(toggle('draft')).click();
    assert.deepEqual(await epicGroup('draft'), { ids: drafts, count: 2 });
    await press('Space');
    await page1.locator(toggle('running')).click();
    assert.equal(await page1.locator('[data-task-row]').count(), 0);
    assert(!(await pageHints(page)).includes('d: delete'));
    await press('d');
    assert.equal(await page.getByRole('alertdialog').count(), 0, 'folded tasks still block Delete');
    assert.equal(await page.locator('[data-epic-actions], [data-epic-row]').getByText('Deleting').count(), 0);
    assert.deepEqual(deletes, []);
    const tablet = await browser.newPage({
      hasTouch: true, viewport: { width: 768, height: 1024 }, colorScheme: 'dark',
      storageState: await context.storageState(),
    });
    await tablet.goto(`${url}/epics/1`);
    for (const width of [768, 820]) {
      await tablet.setViewportSize({ width, height: 1024 });
      await tablet.emulateMedia({ colorScheme: width === 768 ? 'dark' : 'light' });
      const group = tablet.locator('[data-epic-actions]');
      await group.getByText(/including 2 drafts/).waitFor();
      for (const name of ['draft', 'running']) {
        const heading = tablet.locator(toggle(name));
        if (width === 820) await heading.tap();
        assert.equal(await heading.getAttribute('aria-expanded'), 'true');
        await heading.tap();
        await settled(tablet);
        assert.equal(await heading.getAttribute('aria-expanded'), 'false');
        const bounds = await heading.boundingBox();
        assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
      }
      assert.equal(await tablet.locator('[data-epic-tasks] [data-task-row]').count(), 0);
      await group.getByRole('button', { name: 'Close', exact: true }).tap();
      const prompt = tablet.getByRole('alertdialog', { name: 'Close E1?' });
      const agree = prompt.getByRole('checkbox', { name: 'Cancel 3 unfinished tasks' });
      await agree.tap();
      await settled(tablet);
      const submit = prompt.getByRole('button', { name: 'Close epic' });
      assert(await submit.isEnabled());
      const box = await submit.boundingBox();
      assert(box && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 1024, JSON.stringify(box));
      console.log('Close epic', width, box);
      await prompt.getByRole('button', { name: 'Back' }).tap();
      await prompt.waitFor({ state: 'hidden' });
    }
    await tablet.close();

    const actions = page1.locator('[data-epic-actions]');
    await actions.getByText(/To delete this epic, finish or cancel its 3 unfinished tasks, including 2 drafts/).waitFor();
    const close = actions.getByRole('button', { name: 'Close', exact: true });
    await close.click();
    const dialog = page.getByRole('alertdialog', { name: 'Close E1?' });
    await dialog.getByText(/3 unfinished tasks .1 started, 2 drafts/).waitFor();
    const submit = dialog.getByRole('button', { name: 'Close epic' });
    assert(await submit.isDisabled());
    await pressKey(page, 'y');
    assert(await dialog.isVisible());
    assert.deepEqual(closes, []);
    await dialog.getByRole('checkbox', { name: 'Cancel 3 unfinished tasks' }).click();
    assert(await submit.isEnabled());
    await page.mouse.move(0, 0);
    // Even a replacement that leaves every count unchanged requires fresh consent.
    for (const id of [running.id, drafts[0]]) {
      await replace(original.map((t) => t.id === id ? { ...t, id: 10000 + id } : t));
      await dialog.waitFor({ state: 'hidden' });
      assert.deepEqual(closes, []);
      await replace(original);
      await close.click();
      assert(await submit.isDisabled());
      await dialog.getByRole('checkbox', { name: 'Cancel 3 unfinished tasks' }).click();
      assert(await submit.isEnabled());
    }
    // Removing drafts invalidates the consent.
    for (const id of drafts) {
      const response = await fetch(`${url}/api/tasks/${id}/action`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'delete' }),
      });
      assert(response.ok, await response.text());
    }
    await page1.locator('[data-epic-tasks] [data-task-group="draft"]').waitFor({ state: 'detached' });
    await dialog.waitFor({ state: 'hidden' });
    await settled(page);
    assert(await close.evaluate((el) => el === document.activeElement));
    assert.deepEqual(closes, []);
  });

  await step('Close checks consent on the keyboard and reports a stale snapshot once', async () => {
    const actions = page1.locator('[data-epic-actions]');
    const dialog = page.getByRole('alertdialog', { name: 'Close E1?' });
    const submit = dialog.getByRole('button', { name: 'Close epic' });
    const cancel = dialog.getByRole('checkbox', { name: 'Cancel 1 unfinished task' });
    await pressKey(page, 'x');
    await dialog.waitFor();
    assert(await dialog.getByRole('button', { name: 'Back' }).evaluate((el) => el === document.activeElement));
    assert(!(await cancel.isChecked()));
    await cancel.focus();
    await pressKey(page, 'Space');
    assert(await submit.isEnabled());
    await pressKey(page, 'Space');
    await pressKey(page, 'y');
    assert(await submit.isDisabled());
    await pressKey(page, 'Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(closes, []);

    // Simulate a client that hasn't seen the running task. The server still has it.
    const tasks = await store<TaskView[]>(page, 'tasks');
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { dismissAllNotifications } = await import('/src/lib/notifications.ts' as string);
      dismissAllNotifications();
      const state = useStore.getState();
      for (let i = 0; i < 7; i++) state.showToast('Queued ' + i, 'info', { persistent: true });
      state.setTasks(state.tasks.filter((t: TaskView) => t.epic !== 1));
    });
    await actions.getByRole('button', { name: 'Delete' }).waitFor();
    await settled(page);
    const more = page.locator('[data-more-toasts]');
    const queued = await more.innerText();
    await pressKey(page, 'x');
    await submit.waitFor();
    assert.equal(await dialog.getByRole('checkbox').count(), 0);
    await pressKey(page, 'y');
    const refusal = page.locator('[data-toast-id]').filter({ hasText: /\(E1\)/ });
    const running = tasks.find((task) => task.title === 'Write the schema')!;
    await refusal.getByText(`Unfinished tasks (T${running.id}).`, { exact: false }).waitFor();
    assert.doesNotMatch(await refusal.innerText(), /--/);
    assert.equal(await refusal.count(), 1);
    // Newest on top, ahead of those queued.
    assert.match(await page.locator('[data-toast-id]').first().innerText(), /\(E1\)/);
    assert.equal(queued, '+4 more');
    assert.equal(await more.innerText(), '+5 more');
    assert.equal((await epic(page))!.state, 'open');
    assert.deepEqual(closes, [false]);

    // The same snapshot makes Delete look available until tasks catch up.
    await pressKey(page, 'd');
    const deleting = page.getByRole('alertdialog', { name: 'Delete E1?' });
    await deleting.waitFor();
    await page.evaluate(async (tasks) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setTasks(tasks);
    }, tasks);
    await deleting.waitFor({ state: 'hidden' });
    assert.deepEqual(deletes, []);
    await actions.getByText(/finish or cancel its 1 unfinished task/).waitFor();
    await actions.getByRole('button', { name: 'Close', exact: true }).click();
    await cancel.click();
    await submit.click();
    await poll(async () => (await epic(page))!.state === 'closed', { message: 'never closed' });
    await refusal.waitFor({ state: 'detached' });
    assert.deepEqual(closes, [false, true]);
    await page1.locator('[data-epic-progress]').getByText('Closed · 1 canceled').waitFor();
    assert.equal(await page.getByRole('group', { name: 'Epic progress' }).count(), 0);
    await page1.locator('[data-epic-status="closed"] [data-state-shape="done"]').waitFor();
    // The canceled task moves to Finished, keeping its workspace's chip till that's cleaned up.
    const canceled = (await store<TaskView[]>(page, 'tasks')).find((t) => t.title === 'Write the schema')!;
    const canceledRow = page1.locator(`[data-epic-tasks] [data-task-group="finished"] [data-task-row="${canceled.id}"]`);
    await canceledRow.locator(`[data-epic-chip="W${canceled.workspace}"]`).waitFor();
    const cleaned = await fetch(`${url}/api/tasks/${canceled.id}/action`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'clean_up', force: true, keep_branch: false }),
    });
    assert(cleaned.ok, await cleaned.text());
    await canceledRow.locator('[data-epic-chips]').waitFor({ state: 'detached' });
    assert.deepEqual(await epicGroup('finished'), { ids: [canceled.id], count: 1 });
    assert.equal(await page1.locator('[data-epic-tasks] [data-task-group="running"]').count(), 0);
    await actions.getByRole('button', { name: 'Reopen' }).waitFor();
    // No toast left to cover the view's controls.
    await settled(page);
    await page.evaluate(async () => {
      const { dismissAllNotifications } = await import('/src/lib/notifications.ts' as string);
      dismissAllNotifications();
    });
    await page.waitForFunction(() => !document.querySelector('[data-toast-id]'));
  });

  await step('the Epics tab lists Open and Closed sections, Closed collapsible, and keys move through both', async () => {
    const created = await fetch(`${url}/api/epics`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Search' }),
    });
    assert.equal(created.status, 200, await created.text());
    await go(page, '/epics');
    const open = page.locator('[data-epic-list="open"]');
    const closed = page.locator('[data-epic-list="closed"]');
    const section = page.locator('[data-epic-section="closed"]');
    const toggle = section.locator('button[aria-expanded]');
    // The first open epic shows until one is selected.
    await page.locator('[data-epic-page="2"]').waitFor();
    // Closed starts expanded.
    await open.locator('[data-epic-row="2"]').waitFor();
    await closed.locator('[data-epic-row="1"]').waitFor();
    assert.equal(await open.locator('[data-epic-row="1"]').count(), 0);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    // Collapsed, it keeps its count, and the choice outlives a reload.
    await toggle.click();
    await page.locator('[data-epic-row="1"]').waitFor({ state: 'hidden' });
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await section.locator('[data-epic-section-count]').textContent(), '1');
    await page.reload();
    await page.locator('[data-epic-page="2"]').waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('[data-epic-row="1"]').isVisible(), false);
    // The choice is this tab's: another keeps its own, across reloads.
    const other = await context.newPage();
    await other.goto(`${url}/epics`);
    const otherToggle = other.locator('[data-epic-section="closed"] button[aria-expanded]');
    await other.locator('[data-epic-list="closed"] [data-epic-row="1"]').waitFor();
    assert.equal(await otherToggle.getAttribute('aria-expanded'), 'true');
    await other.reload();
    await other.locator('[data-epic-list="closed"] [data-epic-row="1"]').waitFor();
    assert.equal(await otherToggle.getAttribute('aria-expanded'), 'true');
    await other.close();
    // A filter expands it.
    const filter = page.getByRole('searchbox', { name: 'Filter epics' });
    await filter.fill('stor');
    await closed.locator('[data-epic-row="1"]').waitFor();
    assert.equal(await toggle.isDisabled(), true);
    await filter.fill('');
    await page.locator('[data-epic-row="1"]').waitFor({ state: 'hidden' });
    // So does a selected closed epic, which stays selected and listed.
    await go(page, '/epics/1');
    await page1.waitFor();
    await closed.locator('[data-epic-row="1"]').waitFor();
    assert.equal(await toggle.isDisabled(), true);
    await toggle.click({ force: true });
    await settled(page);
    assert.match(page.url(), /\/epics\/1$/);
    await page1.waitFor();
    assert.equal(await closed.locator('[data-epic-row="1"]').isVisible(), true);
    const actions = page.getByRole('group', { name: 'Epic actions' });
    assert.equal(await actions.getByRole('button', { name: 'New task' }).count(), 0);
    const info = page1.getByRole('button', { name: 'About the planner' });
    await info.focus();
    await pressKey(page, 'Tab');
    assert(await focusMatches(page, '[data-epic-page="1"] [role="tab"]'));
    await pressKey(page, 'Shift+Tab');
    assert(await info.evaluate((button) => button === document.activeElement));
    await pressKey(page, 'Shift+Tab');
    assert(await focusMatches(page, '[data-epic-actions] [data-page-action="epic-delete"]'));
    // Selecting an open epic collapses it again, and keys skip its epics.
    await open.locator('[data-epic-row="2"]').getByText('Search').click();
    await page.waitForURL(/\/epics\/2$/);
    await page.locator('[data-epic-row="1"]').waitFor({ state: 'hidden' });
    await page.keyboard.press('ArrowDown');
    await settled(page);
    assert.match(page.url(), /\/epics\/2$/);
    await page.locator('[data-epic-page="2"]').waitFor();
    // A click on plain planner text leaves Tab at the start of the detail controls.
    await page.locator('[data-epic-planner]').getByText('Planner', { exact: true }).click();
    await pressKey(page, 'Tab');
    assert(await focusMatches(page, '[data-epic-actions] [data-page-action="epic-new-task"]'));
    await actions.getByRole('button', { name: 'New task' }).click();
    const form = page.getByRole('dialog', { name: 'New task' });
    await form.getByRole('combobox', { name: 'Epic' }).getByText('E2 Search').waitFor();
    await pressKey(page, 'Escape');
    // Expanded again, keys walk open epics, then closed ones.
    await toggle.click();
    await closed.locator('[data-epic-row="1"]').waitFor();
    await page.keyboard.press('ArrowDown');
    await page.waitForURL(/\/epics\/1$/);
    await page1.waitFor();
    await page.keyboard.press('k');
    await page.waitForURL(/\/epics\/2$/);
    await page.locator('[data-epic-page="2"]').waitFor();
    await page.keyboard.press('ArrowDown');
    await page.waitForURL(/\/epics\/1$/);
    await page1.waitFor();
    // The filter matches titles and numbers.
    await filter.fill('E2');
    await page.locator('[data-epic-row="1"]').waitFor({ state: 'detached' });
    await open.locator('[data-epic-row="2"]').waitFor();
    assert.equal(await section.count(), 0);
    await filter.fill('stor');
    await closed.locator('[data-epic-row="1"]').waitFor();
    await page.locator('[data-epic-row="2"]').waitFor({ state: 'detached' });
    await filter.fill('');
  });

  await step('keys run the Epics list and the selected epic, as its buttons do', async () => {
    const created = await fetch(`${url}/api/epics`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Keys' }),
    });
    assert.equal(created.status, 200, await created.text());
    const draft = async (title: string) => {
      const response = await fetch(`${url}/api/tasks`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          body: '',
          repo,
          implementer: { cli: 'claude', model: null, effort: null },
          draft: true,
          epic: 3,
        }),
      });
      assert(response.ok, await response.text());
    };
    await draft('Key one');
    await draft('Key two');
    await go(page, '/epics/2');
    await page.locator('[data-epic-page="2"]').waitFor();
    await page.locator('[data-pages-view]').focus();
    const press = (key: string) => pressKey(page, key);
    const page3 = page.locator('[data-epic-page="3"]');
    const hints = page.locator('[data-pages-view] [data-page-hints]');
    const hinted = () => pageHints(page);
    const focused = (selector: string) => focusMatches(page, selector);
    const epic3 = async () => (await store<EpicView[]>(page, 'epics')).find((e) => e.id === 3);
    const epic3Tasks = async () => (await store<TaskView[]>(page, 'tasks')).filter((t) => t.epic === 3);
    const confirm = page.getByRole('alertdialog');

    // Up selects the newest open epic, with focus on its row.
    await press('k');
    await page.waitForURL(/\/epics\/3$/);
    await page3.waitFor();
    assert(await focused('[data-epic-row="3"] button'), 'focus follows the selection');
    // Drafts: start all and cancel all, not delete.
    let keys = await hinted();
    for (const key of [
      'up: select epic',
      'enter: open',
      'n: new epic',
      '/: filter',
      'v: hide closed',
      's: start all',
      'c: cancel all',
      'x: close',
    ])
      assert(keys.includes(key), `${key} in ${keys}`);
    assert(!keys.some((key) => key?.startsWith('d:')), `no delete with drafts: ${keys}`);
    assert.deepEqual((await expectActionKeys(page)).sort(), [
      'epic-cancel-all',
      'epic-close',
      'epic-new-task',
      'epic-open',
      'epic-section-docs',
      'epic-section-history',
      'epic-section-tasks',
      'epic-start-all',
      'epic-start-planner',
      'epic-task-open',
      'epics-toggle-closed',
      'tasks-fold',
    ]);

    // Tab goes from the list to the detail, Shift+Tab back to the row.
    await press('Tab');
    assert(await focused('[data-page-section="detail"]:focus-visible'), 'Tab focuses the detail, visibly');
    await expectEpicScrollClear(page);
    await page.setViewportSize({ width: 500, height: 700 });
    await expectEpicScrollClear(page);
    await page.setViewportSize({ width: 1400, height: 900 });
    await settled(page);
    assert((await hinted()).includes('tab: next control'));
    await press('Shift+Tab');
    assert(await focused('[data-epic-row="3"] button'), 'Shift+Tab goes back to the row');
    assert((await hinted()).includes('tab: next section'));
    // Tapping the Tab hint does the same, from the section that has focus, and then moves between the detail's controls.
    await hints.getByRole('button', { name: 'tab: next section' }).click();
    await settled(page);
    assert(await focused('[data-page-section="detail"]'), 'the hint moves to the detail');
    assert.match(page.url(), /\/epics\/3$/);
    await hints.getByRole('button', { name: 'tab: next control' }).click();
    await settled(page);
    assert(await focused('[data-page-section="detail"] button'), 'the hint moves to the detail’s first control');
    await press('Shift+Tab');
    assert(await focused('[data-epic-row="3"] button'), 'Shift+Tab from the first control goes to the row');

    await page3.locator('[data-task-group-toggle="draft"]').click();
    assert.equal(await page3.locator('[data-task-row]').count(), 0);
    await page.locator('[data-epic-row="3"] button').first().focus();
    await page3.getByText(/To delete this epic, cancel or delete its 2 drafts first/).waitFor();
    await press('x');
    const optional = confirm.getByRole('checkbox', { name: 'Cancel 2 drafts' });
    assert(!(await optional.isChecked()));
    assert(await confirm.getByRole('button', { name: 'Close epic' }).isEnabled());
    await press('y');
    await page3.getByRole('button', { name: 'Reopen' }).waitFor();
    assert.deepEqual((await epic3Tasks()).map((task) => task.phase), ['draft', 'draft']);
    assert(!(await hinted()).includes('d: delete'));
    assert(await focused('[data-epic-row="3"] button'), 'focus follows the closed epic');
    await press('x');
    await page3.locator('[data-page-action="epic-close"]').waitFor();
    await settled(page);

    assert(await focused('[data-epic-row="3"] button'), 'focus follows the reopened epic');
    // s starts every draft.
    await press('s');
    await poll(async () => (await epic3Tasks()).every((t) => t.phase !== 'draft'), {
      timeout: 30_000,
      message: 'start all',
    });
    // c asks first; n and Escape refuse, as does Enter, on the safe choice.
    for (const refuse of ['n', 'Escape', 'Enter']) {
      await press('c');
      await confirm.getByText("Cancel E3's tasks?").waitFor();
      // Its explanation is its description.
      assert.match(
        await confirm.evaluate((dialog) => {
          const id = dialog.getAttribute('aria-describedby');
          return (id && document.getElementById(id)?.textContent) ?? '';
        }),
        /^Cancels its 2 unfinished tasks/,
      );
      await press(refuse);
      await confirm.waitFor({ state: 'hidden' });
      assert(await focused('[data-epic-row="3"] button'), `${refuse} gives focus back to the row`);
    }
    assert(
      (await epic3Tasks()).every((t) => t.phase !== 'canceled'),
      'nothing canceled',
    );
    await press('c');
    await confirm.waitFor();
    await press('y');
    await poll(async () => (await epic3Tasks()).every((t) => t.phase === 'canceled'), {
      timeout: 30_000,
      message: 'cancel all',
    });
    await settled(page);
    keys = await hinted();
    assert(keys.includes('d: delete') && !keys.includes('s: start all') && !keys.includes('c: cancel all'), `${keys}`);

    // Escape returns to the section that opened the dialog.
    await press('Tab');
    assert(await focused('[data-page-section="detail"]'));
    await press('p');
    assert(await focused('dialog[open] input'), 'p focuses the repository');
    await page.keyboard.type(repo);
    await press('Escape');
    assert(await focused('[data-page-section="detail"]'));
    assert((await hinted()).includes('p: start planner'));

    // x closes (after asking) and reopens. Refused, focus goes back to the detail it came from.
    await press('x');
    await confirm.getByText('Close E3?').waitFor();
    await press('Escape');
    await confirm.waitFor({ state: 'hidden' });
    assert(await focused('[data-page-section="detail"]'), 'Escape gives focus back to the detail');
    await press('x');
    await confirm.getByText('Close E3?').waitFor();
    await press('y');
    await poll(async () => (await epic3())?.state === 'closed', { message: 'never closed' });
    await settled(page);
    assert((await hinted()).includes('x: reopen'));
    await expectActionKeys(page);
    await press('x');
    await poll(async () => (await epic3())?.state === 'open', { message: 'never reopened' });
    await settled(page);

    // v shows and hides closed epics.
    const toggle = page.locator('[data-epic-section="closed"] button[aria-expanded]');
    await press('v');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert((await hinted()).includes('v: show closed'));
    await press('v');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');

    // / filters; Down goes into the results with the query kept, and Enter opens the match.
    const search = page.getByRole('searchbox', { name: 'Filter epics' });
    await press('/');
    assert(await focused('[data-page-filter] input'));
    await page.keyboard.type('E2');
    await settled(page);
    await page.locator('[data-epic-row="3"]').waitFor({ state: 'detached' });
    assert((await hinted()).includes('down: results'));
    await expectActionKeys(page);
    await press('ArrowDown');
    await page.waitForURL(/\/epics\/2$/);
    assert(await focused('[data-epic-row="2"] button'), 'Down goes to the match');
    assert.equal(await search.inputValue(), 'E2');
    await press('Enter');
    assert(await focused('[data-page-section="detail"]'), 'Enter opens the match');
    assert.equal(await search.inputValue(), 'E2');
    // Tab, too, goes from the filter to the results; Escape clears it from there.
    await press('/');
    await press('Tab');
    assert(await focused('[data-epic-row="2"] button'), 'Tab goes to the match');
    assert((await hinted()).includes('esc: clear filter'));
    await press('Escape');
    await page.locator('[data-epic-row="3"]').waitFor();
    // In the filter, Escape clears it, then goes to the list.
    await press('/');
    await page.keyboard.type('Keys');
    await press('Escape');
    assert.equal(await search.inputValue(), '');
    await press('Escape');
    assert(await focused('[data-epic-row="2"] button'), 'Escape goes from the empty filter to the list');

    // Enter opens the selected epic: its detail takes the keys.
    await press('Enter');
    assert(await focused('[data-page-section="detail"]'));
    await press('Shift+Tab');
    assert(await focused('[data-epic-row="2"] button'));
    // Shift+Tab from the list, and Tab from the view, move between pages.
    await press('Shift+Tab');
    await page.waitForURL(/\/needs-you$/);
    await press('Tab');
    await page.waitForURL(/\/epics\/2$/);

    // n opens the New dialog on an epic.
    assert((await hinted()).includes('n: new epic'));
    await press('n');
    const form = page.getByRole('dialog', { name: 'New epic' });
    await form.waitFor();
    await press('Escape');
    await form.waitFor({ state: 'hidden' });

    // d deletes after asking; selection and focus go to the neighbor.
    await press('k');
    await page.waitForURL(/\/epics\/3$/);
    const folder = deletionFixture((await epic3())!);
    const canceled = (await epic3Tasks()).map((t) => t.id);
    await press('d');
    await confirm.getByText('Delete E3?').waitFor();
    await press('y');
    await poll(async () => !(await epic3()), { message: 'never deleted' });
    await page.waitForURL(/\/epics\/2$/);
    await settled(page);
    await page.locator('[data-epic-page="2"]').waitFor();
    await poll(() => focused('[data-epic-row="2"] button'), { message: 'focus never went to the neighbor' });
    assert.deepEqual(deletes, [3]);
    expectMoved(folder);
    await expectDetached(canceled);
    await expectActionKeys(page);

    // p starts the planner once it has a repository, and g goes to its pane.
    const planned = await fetch(`${url}/api/epics`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Planned' }),
    });
    assert.equal(planned.status, 200, await planned.text());
    const page4 = page.locator('[data-epic-page="4"]');
    await page.locator('[data-epic-row="4"]').waitFor();
    await press('k');
    await page.waitForURL(/\/epics\/4$/);
    await page4.waitFor();
    assert((await hinted()).includes('p: start planner'));
    await press('p');
    assert(await focused('dialog[open] input'), 'p focuses the repository');
    await page.keyboard.type(repo);
    await press('ControlOrMeta+Enter');
    await page4.locator('[data-epic-planner="running"]').waitFor({ timeout: 60_000 });
    await settled(page);
    assert((await hinted()).includes("g: planner's pane"));
    assert((await expectActionKeys(page)).includes('epic-planner-pane'));
    const plannerPane = await page4.locator('[data-epic-planner-pane]').getAttribute('data-epic-planner-pane');
    await press('g');
    await page.waitForURL(/\/s\//);
    await waitForAsync(
      page,
      async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        return state.allSessions.some((s: SessionSnapshot) => state.getActivePaneId(s.id) === pane);
      },
      plannerPane,
    );
  });

  await step("keys run the epic page's sections, its tasks, and the epic", async () => {
    const created = await fetch(`${url}/api/epics`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Page keys' }),
    });
    const body = await created.text();
    assert.equal(created.status, 200, body);
    const id = (JSON.parse(body) as { id: number }).id;
    const ids: number[] = [];
    for (const title of ['Page one', 'Page two']) {
      const response = await fetch(`${url}/api/tasks`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          body: '',
          repo,
          implementer: { cli: 'claude', model: null, effort: null },
          draft: true,
          epic: id,
        }),
      });
      const text = await response.text();
      assert(response.ok, text);
      ids.push((JSON.parse(text) as { id: number }).id);
    }
    const shown = page.locator(`[data-epic-page="${id}"]`);
    await go(page, `/epics/${id}`);
    await shown.locator(`[data-task-row="${ids[1]}"]`).waitFor();
    await page.locator('[data-pages-view]').focus();
    const press = (key: string) => pressKey(page, key);
    const hinted = () => pageHints(page);
    const focused = (selector: string) => focusMatches(page, selector);
    const row = (task: number) => `[data-page-section="tasks"] [data-task-row="${task}"] button`;
    const selectedTab = (name: string | RegExp) => shown.getByRole('tab', { name, selected: true }).waitFor();
    const thisEpic = async () => (await store<EpicView[]>(page, 'epics')).find((e) => e.id === id);
    const itsTasks = async () => (await store<TaskView[]>(page, 'tasks')).filter((t) => t.epic === id);
    const confirm = page.getByRole('alertdialog');

    // 1 focuses the tasks section on its first task, visibly; its keys win over the page's.
    await press('1');
    await selectedTab(/Tasks/);
    assert(await focused(`${row(ids[0])}:focus-visible`), '1 focuses the first task');
    let keys = await hinted();
    for (const key of [
      'tab: next section',
      '1: sections',
      '3: sections',
      'up: select task',
      'enter: open task',
      'n: new task',
      'esc: back to list',
      's: start all',
      'c: cancel all',
      'x: close',
      'p: start planner',
    ])
      assert(keys.includes(key), `${key} in ${keys}`);
    assert(!keys.includes('up: select epic') && !keys.includes('n: new epic'), `${keys}`);
    assert(!keys.includes('4: sections'), `no compaction: ${keys}`);
    assert.deepEqual((await expectActionKeys(page)).sort(), [
      'epic-cancel-all',
      'epic-close',
      'epic-new-task',
      'epic-open',
      'epic-section-docs',
      'epic-section-history',
      'epic-section-tasks',
      'epic-start-all',
      'epic-start-planner',
      'epic-task-open',
      'epics-toggle-closed',
      'tasks-fold',
    ]);
    // j and k move through its tasks, not the epics.
    await press('j');
    assert(await focused(row(ids[1])), 'j selects the next task');
    assert.match(page.url(), new RegExp(`/epics/${id}$`));
    await press('ArrowDown');
    assert(await focused(row(ids[1])), 'the last task stays selected');
    await press('k');
    assert(await focused(row(ids[0])), 'k selects the previous task');

    // n opens the New task form in this epic.
    await press('n');
    const form = page.getByRole('dialog', { name: 'New task' });
    await form.waitFor();
    await form.getByRole('combobox', { name: 'Epic' }).getByText(`E${id} Page keys`).waitFor();
    await press('Escape');
    await form.waitFor({ state: 'hidden' });
    // Closed, it gives the keyboard back to the task, whose section's keys still work.
    await waitForAsync(page, (selector) => !!document.activeElement?.matches(selector), row(ids[0]));
    assert((await hinted()).includes('up: select task'));
    await press('j');
    assert(await focused(row(ids[1])), 'j still selects tasks');
    await press('k');
    // Enter on New task presses it rather than opening the selected task.
    await page.getByRole('group', { name: 'Epic actions' }).getByRole('button', { name: 'New task' }).focus();
    await press('Enter');
    await form.waitFor();
    await press('Escape');
    await form.waitFor({ state: 'hidden' });
    await waitForAsync(page, () => document.activeElement?.textContent === 'New task');
    await press('1');
    assert(await focused(row(ids[0])), '1 goes back to the selected task');

    // Tab and Shift+Tab walk the sections in order, showing each.
    await press('Tab');
    await selectedTab(/Docs/);
    assert(await focusIn(page, 'docs', '[data-epic-doc] button:focus-visible'), 'Tab focuses the docs');
    assert((await hinted()).includes('tab: next section'));
    await expectActionKeys(page);
    // n there names a new doc; closing gives the keyboard back to the docs.
    const newDoc = page.getByRole('dialog', { name: 'New doc' });
    await press('n');
    await newDoc.waitFor();
    await press('Escape');
    await newDoc.waitFor({ state: 'hidden' });
    await waitForAsync(page, () => !!document.activeElement?.closest('[data-page-section="docs"]'));
    await press('3');
    await selectedTab('History');
    assert(await focusIn(page, 'history'), '3 focuses the history');
    // Shift+Tab from a section goes to the one before.
    await press('Shift+Tab');
    await selectedTab(/Docs/);
    await press('Shift+Tab');
    await selectedTab(/Tasks/);
    assert(await focused(row(ids[0])), 'Shift+Tab goes back to the selected task');
    await press('Shift+Tab');
    assert(await focused('[data-page-section="detail"]'), 'Shift+Tab goes on to the epic');
    await press('3');
    await selectedTab('History');
    assert(await focusIn(page, 'history'), '3 focuses the history');
    await press('2');
    assert(await focusIn(page, 'docs'), '2 focuses the docs');

    // Escape goes back to the list, on the epic's row; Tab from there reaches the epic's controls, then its tasks.
    await press('Escape');
    assert(await focused(`[data-epic-row="${id}"] button`), 'Escape goes back to the list');
    await press('Tab');
    assert(await focused('[data-page-section="detail"]'));
    // The tab strip comes last; from it, Tab enters the section it shows.
    for (let i = 0; i < 20 && !(await focusIn(page, 'docs')); i++) await press('Tab');
    await selectedTab(/Docs/);
    assert(await focusIn(page, 'docs'), "Tab passes the epic's controls into its shown section");

    // Escape restores the section that opened the dialog.
    await press('p');
    assert(await focused('dialog[open] input'), 'p focuses the repository');
    await press('Escape');
    assert(await focusIn(page, 'docs'));

    // The epic's actions work from its sections: s starts every draft.
    await press('1');
    await press('s');
    await poll(async () => (await itsTasks()).every((t) => t.phase !== 'draft'), {
      timeout: 30_000,
      message: 'start all',
    });
    await settled(page);
    // c asks first, and refusing gives focus back to the task.
    await press('c');
    await confirm.getByText(`Cancel E${id}'s tasks?`).waitFor();
    await press('n');
    await confirm.waitFor({ state: 'hidden' });
    assert(await focused(row(ids[0])), 'refusing gives focus back to the task');
    await press('c');
    await confirm.waitFor();
    await press('y');
    await poll(async () => (await itsTasks()).every((t) => t.phase === 'canceled'), {
      timeout: 30_000,
      message: 'cancel all',
    });
    await settled(page);
    // x closes after asking, and reopens; a closed epic's tasks section makes no task.
    await press('x');
    await confirm.getByText(`Close E${id}?`).waitFor();
    await press('y');
    await poll(async () => (await thisEpic())?.state === 'closed', { message: 'never closed' });
    await settled(page);
    keys = await hinted();
    assert.equal(await shown.getByRole('button', { name: 'New task' }).count(), 0);
    await page.locator('[data-location-actions]').getByRole('button', { name: 'New epic' }).waitFor();
    assert(keys.includes('x: reopen') && keys.includes('d: delete') && !keys.includes('n: new task'), `${keys}`);
    await expectActionKeys(page);
    await press('x');
    await poll(async () => (await thisEpic())?.state === 'open', { message: 'never reopened' });
    await settled(page);

    // Enter opens the selected task.
    await press('1');
    await press('j');
    await press('Enter');
    await page.waitForURL(new RegExp(`/tasks/${ids[1]}$`));
    await go(page, `/epics/${id}`);
    await shown.waitFor();
    await page.locator('[data-pages-view]').focus();

    const folder = deletionFixture((await thisEpic())!);
    const opened = await fetch(`${url}/api/epics/${id}/action`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'open_doc', doc: 'index.md' }),
    });
    assert.equal(opened.status, 200, await opened.text());
    await settled(page);
    const owned = await systemSession(id);
    assert(owned);
    await checkTrashRefusal(page, id, folder, ids, repo);
    assert.equal((await systemSession(id))?.id, owned.id);

    // d deletes after asking, from a section too.
    await press('3');
    await selectedTab('History');
    assert(await focusIn(page, 'history'));
    await press('d');
    await confirm.getByText(`Delete E${id}?`).waitFor();
    await press('y');
    await poll(async () => !(await thisEpic()), { message: 'never deleted' });
    await shown.waitFor({ state: 'detached' });
    assert.deepEqual(deletes, [3, id]);
    expectMoved(folder);
    await expectDetached(ids);
    assert.equal(await systemSession(id), null);

    // Focus left on the list itself, as a dialog closing before the next epic shows does, goes to the neighbor too.
    const last = await fetch(`${url}/api/epics`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Leaves focus on the list' }),
    });
    const { id: lastId } = (await last.json()) as { id: number };
    await page.locator(`[data-epic-row="${lastId}"] button`).first().click();
    await page.waitForURL(new RegExp(`/epics/${lastId}$`));
    await settled(page);
    await page.locator('[data-page-section="list"]').focus();
    const deleted = await fetch(`${url}/api/epics/${lastId}/action`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'delete' }),
    });
    assert(deleted.ok, await deleted.text());
    await page.locator(`[data-epic-row="${lastId}"]`).waitFor({ state: 'detached' });
    await poll(() => focused('[data-epic-row][aria-current] button, [data-epic-row] button[aria-current]'), {
      message: 'focus stayed on the list',
    });
  });

  await step("g goes to the planner's pane, else to its workspace's window", async () => {
    const page4 = page.locator('[data-epic-page="4"]');
    const press = (key: string) => pressKey(page, key);
    const hinted = () => pageHints(page);
    const activePane = (pane: string, on = page) =>
      waitForAsync(
        on,
        async (pane) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const state = useStore.getState();
          return state.allSessions.some((s: SessionSnapshot) => state.getActivePaneId(s.id) === pane);
        },
        pane,
      );
    const open = async () => {
      await go(page, '/epics/4');
      await page4.waitFor();
      await page.locator('[data-pages-view]').focus();
      await press('1');
    };

    // From a section, with the planner running.
    await open();
    const plannerPane = (await page4.locator('[data-epic-planner-pane]').getAttribute('data-epic-planner-pane'))!;
    const ws = Number(await page4.locator('[data-epic-planner-workspace]').getAttribute('data-epic-planner-workspace'));
    assert((await hinted()).includes("g: planner's pane"));
    assert((await expectActionKeys(page)).includes('epic-planner-pane'));
    // Shown in its window since, its terminal offers to fit this screen: = does.
    const fit = page4.getByRole('button', { name: 'Fit to this screen' });
    await fit.waitFor();
    assert((await hinted()).includes('=: fit planner to this screen'));
    assert((await expectActionKeys(page)).includes('epic-planner-fit'));
    await press('=');
    await fit.waitFor({ state: 'detached' });
    // Fitted, the keyboard goes to the planner's terminal, which takes the keys: the footer lists none.
    assert(await page.evaluate(() => !!document.activeElement?.closest('[data-task-agent]')));
    assert(!(await page.locator('[data-pages-view] [data-page-hints]').isVisible()), 'hints hidden');
    await open();
    assert(!(await hinted()).includes('=: fit planner to this screen'));
    // o opens the planner's agent in its window, as its Open window button does.
    assert((await hinted()).includes('o: open planner window'));
    assert((await expectActionKeys(page)).includes('epic-planner-open'));
    await press('o');
    await page.waitForURL(/\/s\//);
    await activePane(plannerPane);
    await open();
    await press('g');
    await page.waitForURL(/\/s\//);
    await activePane(plannerPane);
    await open();
    await page4.locator('[data-epic-planner]').getByRole('button', { name: 'Go to pane' }).click();
    await page.waitForURL(/\/s\//);
    await activePane(plannerPane);

    // The docs and the planner's pane are reachable by pointer, touch, and keyboard at each width.
    const reach = await browser.newPage({ hasTouch: true, storageState: await context.storageState() });
    reach.on('pageerror', (error) => errors.push(error.message));
    const reached = reach.locator('[data-epic-page="4"]');
    const docsTab = reached.getByRole('tab', { name: /^Docs/ });
    const goToPane = reached.locator('[data-epic-planner]').getByRole('button', { name: 'Go to pane' });
    const activate = {
      pointer: (target: Locator) => target.click(),
      touch: (target: Locator) => target.tap(),
      keyboard: async (target: Locator) => {
        await reach.locator('[data-page-section="detail"]').focus();
        // Tab stops at the selected tab; arrows move along the strip.
        const strip = reached.getByRole('tablist');
        const stop = target === docsTab ? strip : target;
        for (let i = 0; i < 40 && !(await hasFocus(stop)); i++) await pressKey(reach, 'Tab');
        for (let i = 0; i < 4 && stop === strip && !(await hasFocus(target)); i++) await pressKey(reach, 'ArrowRight');
        assert(await hasFocus(target), `the keyboard never reached it: ${await focusName(reach)}`);
        await pressKey(reach, 'Enter');
      },
      // The page's own keys.
      shortcut: async (_: Locator, key: string) => {
        await reach.locator('[data-pages-view]').focus();
        await pressKey(reach, key);
      },
    };
    for (const width of [1400, 820, 768]) {
      await reach.setViewportSize({ width, height: 800 });
      for (const [how, use] of Object.entries(activate)) {
        await step(`the docs and the planner's pane by ${how} at ${width}px`, async () => {
          await reach.goto(`${url}/epics/4`);
          await goToPane.waitFor();
          await settled(reach);
          const names = await reached.locator('[data-epic-actions]').getByRole('button').allInnerTexts();
          assert(!names.some((name) => /^(Docs|Planner)$/.test(name.trim())), `${names}`);
          await use(docsTab, '2');
          await reached.getByRole('tab', { name: /^Docs/, selected: true }).waitFor();
          await reached.locator('[data-epic-doc="index.md"]').waitFor();
          await use(goToPane, 'g');
          await reach.waitForURL(/\/s\//);
          await activePane(plannerPane, reach);
        });
      }
    }
    await reach.close();

    // The docs editor's toolbar, reached from the editor by keys, has its own Esc and g, beside the list and a planner.
    await open();
    await press('2');
    await press('Enter');
    await waitForAsync(page, () => !!document.activeElement?.closest('[data-page-editor]'));
    // CodeMirror leaves Tab to the browser for one key after Escape; Shift+Tab then passes the editor's file tabs.
    await page.keyboard.press('Escape');
    await press('Shift+Tab');
    for (let i = 0; i < 5 && !(await focusMatches(page, '[data-epic-editor-close]')); i++) await press('Shift+Tab');
    assert(await focusMatches(page, '[data-epic-editor-close]'), `the toolbar has focus, not ${await focusName(page)}`);
    await expectPageHints(page, ['esc: close editor', 'g: docs window'], ['esc: back', "g: planner's", 'o:']);
    await expectActionKeys(page);
    await press('Escape');
    await page4.locator('[data-page-editor]').waitFor({ state: 'detached' });

    // Its window keeps a split after the planner's own panes close.
    const workspace = await page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return (useStore.getState().workspaces as { id: number; shell_pane: string | null; window_id: string }[]).find(
        (w) => w.id === id,
      )!;
    }, ws);
    const split = await fetch(`${url}/api/panes/${plannerPane}/split`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'right' }),
    });
    const splitBody = await split.text();
    assert(split.ok, splitBody);
    const left = (JSON.parse(splitBody) as { pane_id: string }).pane_id;
    for (const pane of new Set([plannerPane, workspace.shell_pane].filter((p): p is string => !!p))) {
      const killed = await fetch(`${url}/api/panes/${pane}`, { method: 'DELETE', headers });
      assert.equal(killed.status, 204, await killed.text());
    }
    await open();
    await page4.locator(`[data-epic-planner-window="${left}"]`).waitFor();
    assert((await hinted()).includes("g: planner's window"));
    assert((await expectActionKeys(page)).includes('epic-planner-pane'));
    await press('g');
    await page.waitForURL(/\/s\//);
    await activePane(left);
    await open();
    await page4.locator('[data-epic-planner]').getByRole('button', { name: 'Go to window' }).click();
    await page.waitForURL(/\/s\//);
    await activePane(left);
  });

  await step('an epic route naming no epic says so', async () => {
    await go(page, '/epics/99');
    await page.locator('[data-epic-missing]').getByRole('heading', { name: 'No epic E99', exact: true }).waitFor();
    assert.equal(await page.locator('[data-epic-page]').count(), 0);
    await page.locator('[data-epic-missing]').getByRole('button', { name: 'All epics' }).click();
    await page.waitForURL(/\/epics$/);
  });

  await step('a listed doc opens at its exact path', async () => {
    const epic2 = async () => (await store<EpicView[]>(page, 'epics')).find((e) => e.id === 2)!;
    const folder = (await epic2()).dir!;
    writeFileSync(path.join(folder, ' leading-space.md'), '# Leading\n');
    writeFileSync(path.join(folder, 'leading-space.md'), '# Decoy\n');
    // Listed once the folder is quiet and committed.
    await poll(async () => (await epic2()).docs.some((d) => d.path === ' leading-space.md'), {
      timeout: 30_000,
      message: 'the doc was never listed',
    });
    await go(page, '/epics/2');
    const page2 = page.locator('[data-epic-page="2"]');
    await page2.getByRole('tab', { name: /Docs/ }).click();
    await page2.locator('[data-epic-doc=" leading-space.md"] [data-page-action="epic-doc-open"]').click();
    await page2.locator('[data-page-editor] .cm-content[data-native-editor]').getByText('# Leading').waitFor();
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore
        .getState()
        .allSessions.some((s: SessionSnapshot) =>
          s.windows.some((w) => w.panes.some((p) => p.editor.active?.endsWith('/ leading-space.md'))),
        );
    });
  });

  await step('a pending Delete shows on its epic until the server answers', () => checkPendingDelete(browser, context));

  await step('the epic links its session, kills idle windows directly and preserves dirty docs after confirmation', async () => {
    const { id } = await post('/api/epics', { title: 'Session check', body: 'Original' });
    const detail = page.locator(`[data-epic-page="${id}"]`);
    await go(page, `/epics/${id}`);
    await detail.waitFor();
    const more = detail.getByRole('button', { name: 'More actions' });
    const link = detail.getByRole('link', { name: /^Session E/ });
    const kill = async () => {
      await more.click();
      await page.getByRole('menuitem', { name: 'Kill session' }).click();
    };
    const open = async () => {
      await detail.getByRole('tab', { name: /Docs/ }).click();
      await detail.locator('[data-epic-doc="index.md"] [data-page-action="epic-doc-open"]').click();
      await detail.locator('[data-page-editor]').waitFor();
    };
    const hide = async () => {
      await detail.locator('[data-epic-editor-close]').click();
      await detail.locator('[data-page-editor]').waitFor({ state: 'detached' });
    };
    assert.equal(await link.count(), 0);
    assert.equal(await more.count(), 0);
    await open();
    await hide();
    await detail.getByRole('link', { name: `Session E${id} · 1 window` }).waitFor();
    assert.equal(await link.getAttribute('href'), `/s/E${id}/w/docs`);
    const session = (await systemSession(Number(id)))!;
    await post(`/api/sessions/${session.id}/windows`, { name: 'extra' });
    await detail.getByRole('link', { name: `Session E${id} · 2 windows` }).waitFor();
    await pressOn(page, 'm');
    await page.getByRole('menuitem', { name: 'Kill session' }).click();
    await link.waitFor({ state: 'detached' });
    assert.equal(await more.count(), 0);

    await open();
    const editor = detail.locator('[data-page-editor] .cm-content[data-native-editor]');
    await editor.getByText('Original', { exact: false }).waitFor();
    await editor.click();
    await page.keyboard.insertText('unsaved marker');
    await poll(async () => {
      const response = await fetch(`${url}/api/epics/${id}/session`, { headers });
      return (await response.json()).unsaved.includes('index.md');
    }, { message: 'the server did not receive the edit' });
    await hide();
    await post(`/api/epics/${id}/action`, { type: 'close' });
    await detail.getByText(/Kept open by unsaved edits in index.md/).waitFor();
    const kept = (await systemSession(Number(id)))!;
    await post(`/api/sessions/${kept.id}/windows`, { name: 'worker', command: { exec: ['sleep', '90'] } });
    await detail.getByText(/Kept open by sleep 90 in worker and unsaved edits in index.md/).waitFor();
    await kill();
    const dialog = page.getByRole('alertdialog', { name: `Kill session E${id}?` });
    await dialog.getByText('worker: sleep 90').waitFor();
    await dialog.getByText('Unsaved edits in index.md').waitFor();
    await dialog.getByText('Unsaved edits stay on the server.').waitFor();
    await post(`/api/sessions/${kept.id}/windows`, { name: 'late', command: { exec: ['sleep', '80'] } });
    await dialog.getByRole('button', { name: 'Kill session' }).click();
    await dialog.getByText(/The session changed/).waitFor();
    await dialog.getByText('late: sleep 80').waitFor();
    assert.equal((await systemSession(Number(id)))?.id, kept.id);
    await dialog.getByRole('button', { name: 'Kill session' }).click();
    await link.waitFor({ state: 'detached' });
    await open();
    await editor.getByText(/unsaved marker/).waitFor();
  });

  assert.deepEqual(errors, []);
  console.log('PASS epics');
} finally {
  await browser.close();
}
