/**
 * A phone's Find, More, and what is under them: usage, settings, a workspace, and what only a computer has.
 * `OODI_FIND_SCREENSHOTS` saves each at that path prefix.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright';
import {
  checkContrast,
  engines,
  launchBrowser,
  poll,
  schemes,
  setColorScheme,
  settled,
  step,
  strayTaps,
  touchMisses,
  waitForAsync,
} from './browser-test-utils';
import { expectStack } from './toast-stack-checks';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const shots = process.env.OODI_FIND_SCREENSHOTS;
const { OODI_AUTH_TOKEN, OODI_TEST_AGENTS: agents } = process.env;
assert(OODI_AUTH_TOKEN && agents, 'run through browser-test-stack.ts');
const headers = { Authorization: `Bearer ${OODI_AUTH_TOKEN}`, 'Content-Type': 'application/json' };
const post = async <T>(route: string, body: object): Promise<T> => {
  const response = await fetch(`${url}/api${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await response.text();
  assert(response.ok, `${route}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
};
const get = async <T>(route: string) => (await (await fetch(`${url}/api${route}`, { headers })).json()) as T;

const PORTRAIT = { width: 390, height: 844 };
const SMALL = { width: 320, height: 568 };
const SIDEWAYS = { width: 844, height: 390 };
const SIZES = [PORTRAIT, SMALL, SIDEWAYS];

const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-phone-find-')));
const repo = path.join(temp, 'web');
const makeRepo = (dir: string) => {
  mkdirSync(dir);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args]);
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), '# Web\n');
  git('add', '.');
  git('commit', '-qm', 'Initial');
};
makeRepo(repo);
// Each has a session of its name, for its task.
const alone = ['alpha', 'alpine'].map((name) => path.join(temp, name));
alone.forEach(makeRepo);

const EPIC = 'Rebuild the settings on the new design system, page by page';
const TASK = 'Move the notification settings to the new form fields';

type Workspace = { id: number; phase: string; window_id: string | null; agent: { pane_id: string | null } | null };
const now = Math.floor(Date.now() / 60_000) * 60;
const attr = (key: string, value: string | number) => ({
  key,
  value: typeof value === 'string' ? { stringValue: value } : { doubleValue: value },
});
const reportUsage = (pane: string) =>
  post(`/panes/${pane}/telemetry/v1/logs`, {
    resourceLogs: [
      {
        scopeLogs: [
          {
            logRecords: Array.from({ length: 10 }, (_, i) => ({
              timeUnixNano: String(BigInt(now - (9 - i) * 3600) * 1_000_000_000n),
              body: { stringValue: 'usage' },
              attributes: [
                attr('event.name', 'codex.sse_event'),
                attr('event.kind', 'response.completed'),
                attr('model', i % 3 ? 'codex-test' : 'codex-test-mini'),
                attr('input_token_count', 123_456),
                attr('output_token_count', 1000),
                attr('cached_token_count', 500),
              ],
            })),
          },
        ],
      },
    ],
  });
const LIMITS = [
  {
    cli: 'claude',
    agent: 'Claude Code',
    plan: 'max',
    limits: [
      { label: 'Current session', percent: 20, resets_at: now + 3600, severity: 'normal' },
      { label: 'Current week', percent: 85, resets_at: now + 5 * 86400, severity: 'warning' },
    ],
  },
  {
    cli: 'codex',
    agent: 'Codex',
    plan: 'pro',
    limits: [{ label: 'Weekly', percent: 8, resets_at: now + 1800, severity: 'normal' }],
  },
];

const bar = (page: Page) => page.locator('[data-screen-bar]:visible').last();
const place = (page: Page) => page.locator('[data-place]:visible').last();
const title = (page: Page) => page.locator('[data-place-title]:visible').last();
const back = (page: Page) => bar(page).getByRole('button', { name: /^Back to / });
const field = (page: Page) => bar(page).getByRole('textbox', { name: 'Find by number, title, or name' });
const row = (page: Page, name: string | RegExp) => page.locator('[data-phone-page]').getByRole('button', { name });
/** On its side, the bar is at the bottom of the place's column. */
const under = async (page: Page) => {
  const [name, buttons] = [(await place(page).boundingBox())!, (await bar(page).boundingBox())!];
  return (
    buttons.x === name.x && buttons.width === name.width && Math.abs(buttons.y + buttons.height - SIDEWAYS.height) < 1
  );
};
const titled = (page: Page, text: string) => title(page).getByText(text, { exact: true }).waitFor();
const at = async (page: Page, pathname: string) => {
  await poll(() => page.url() === url + pathname, { message: () => `at ${page.url()}, not ${pathname}` });
  await settled(page);
};
const go = async (page: Page, pathname: string, to = pathname) => {
  await page.evaluate(async (pathname) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(pathname);
  }, pathname);
  await at(page, to);
};

/** Nothing is cut off but what says so (`line-clamp`), nothing scrolls sideways, and controls take a 44px press. */
async function checkPage(page: Page, root: string, where: string) {
  // Signed out, there is no connection to settle.
  if (!where.startsWith('sign-in')) await settled(page);
  const problems = await page.evaluate((selector) => {
    const out: string[] = [];
    // A progress bar has some for VoiceOver.
    const HIDDEN = '.sr-only, [role="presentation"], [class*="line-clamp"]';
    if (document.documentElement.scrollWidth > innerWidth) out.push('scrolls sideways');
    const root = [...document.querySelectorAll(selector)].filter((el) => el.checkVisibility()).pop()!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement!;
      if (!node.textContent?.trim() || !parent.checkVisibility() || parent.closest(HIDDEN)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      if (!text.width) continue;
      for (let el: Element | null = parent; el && el !== root; el = el.parentElement) {
        const { left, right } = el.getBoundingClientRect();
        const { overflowX, position } = getComputedStyle(el);
        // Nothing around it clips it.
        if (position === 'fixed') break;
        if (overflowX === 'auto' && el.scrollWidth > el.clientWidth) break;
        if (overflowX !== 'visible' && (text.left < left - 1 || text.right > right + 1)) {
          out.push(`cut off: ${node.textContent}`);
          break;
        }
      }
      if (text.right > innerWidth + 1) out.push(`off the screen: ${node.textContent}`);
    }
    return out;
  }, root);
  assert.deepEqual(problems, [], where);
  const shown = page.locator(root).last();
  for (const controls of [shown.getByRole('button'), shown.getByRole('switch')])
    assert.deepEqual(await touchMisses(controls, { wide: true }), [], where);
}

async function look(page: Page, what: string, engine: string, root = '[data-phone-page]') {
  for (const scheme of schemes) {
    // Signed out, there is no config to wait for.
    if (what === 'sign-in') {
      await page.emulateMedia({ colorScheme: scheme });
      // It takes its colors as it loads.
      await page.reload();
      await page.locator(root).waitFor();
    } else await setColorScheme(page, scheme);
    // Toasts of earlier steps would be over its controls.
    if (what !== 'sign-in')
      await page.evaluate(async () => (await import('/src/lib/notifications.ts' as string)).dismissAllNotifications());
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await checkPage(page, root, `${what} at ${size.width}px, ${scheme}`);
      if (!shots) continue;
      await page
        .locator(root)
        .last()
        .evaluate((el) => {
          for (const node of el.querySelectorAll('*')) node.scrollTop = 0;
        });
      await page.screenshot({ path: `${shots}${what}-${engine}-${size.width}-${scheme}.png` });
    }
    await page.setViewportSize(PORTRAIT);
    await checkContrast(page.locator(root).last(), `${what}, ${scheme}`);
  }
}

const browsers: Browser[] = [];
try {
  mkdirSync(agents, { recursive: true });
  writeFileSync(path.join(agents, 'hold-implementer'), '');
  const homelab = await post<{ id: string; pane_id: string }>('/sessions', { name: 'homelab' });
  await post(`/sessions/${homelab.id}/windows`, { name: 'logs', select: false });
  await reportUsage(homelab.pane_id);
  const { id: epic } = await post<{ id: number }>('/epics', { title: EPIC, repo });
  const agent = { cli: 'claude', model: null, effort: null };
  const task = (title: string, more: object) =>
    post<{ id: number }>('/tasks', { title, body: 'What to do.', repo, implementer: agent, ...more });
  const { id: running } = await task(TASK, { epic });
  for (const repo of alone) await task('Check the hinges', { repo });
  const drafts: number[] = [];
  for (let i = 1; i <= 25; i++) drafts.push((await task(`Draft ${i} of the pages after it`, { epic, draft: true })).id);
  await poll(async () => (await get<{ implementer_pane: string | null }>(`/tasks/${running}`)).implementer_pane, {
    timeout: 60_000,
    message: 'the task never started',
  });
  // The shell that each came with is closed.
  type PaneAt = { session_name: string; window_id: string };
  for (const repo of alone) {
    const plain = await poll(
      async () => {
        const windows = (await get<PaneAt[]>('/panes'))
          .filter(({ session_name }) => session_name === path.basename(repo))
          .map(({ window_id }) => window_id);
        const owned = (await get<Workspace[]>('/workspaces')).map(({ window_id }) => window_id);
        return windows.some((id) => owned.includes(id)) && windows.filter((id) => !owned.includes(id));
      },
      { timeout: 60_000, message: `no window of a task in ${repo}` },
    );
    for (const id of plain) await fetch(`${url}/api/windows/${id}`, { method: 'DELETE', headers });
  }

  for (const engine of engines) {
    const name = engine.name();
    const { id: spike } = await post<Workspace>('/workspaces', { repo, title: 'Try the parser', interface: 'none' });
    const { id: agents } = await post<Workspace>('/workspaces', {
      repo,
      title: 'Try the agent',
      interface: 'terminal',
      agent: 'claude',
    });
    const workspace = async (id: number) => (await get<Workspace[]>('/workspaces')).find((ws) => ws.id === id)!;
    await poll(async () => (await workspace(spike)).phase === 'active' && !!(await workspace(agents)).agent?.pane_id, {
      timeout: 30_000,
      message: 'the workspace never started',
    });
    const browser = await launchBrowser(engine);
    browsers.push(browser);
    const context = await browser.newContext({ viewport: PORTRAIT, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/agent-limits', (route) =>
      route.fulfill({ json: LIMITS.map((item) => ({ ...item, updated_at: Date.now() / 1000, refreshing: false })) }),
    );
    await page.goto(url);
    const token = page.getByLabel('Access token');
    await token.waitFor();
    await step(`${name}: signing in says to which address`, async () => {
      await titled(page, 'Connect to oodi');
      await place(page).getByText(new URL(url).host).waitFor();
      await look(page, 'sign-in', name, 'main');
    });
    await token.fill(OODI_AUTH_TOKEN);
    await page.getByRole('button', { name: 'Connect', exact: true }).tap();
    await page.addStyleTag({ content: '::-webkit-scrollbar { display: none }' });
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { allSessions, tasksLoaded, epicsLoaded, workspacesLoaded } = useStore.getState();
      return allSessions.length > 0 && tasksLoaded && epicsLoaded && workspacesLoaded;
    });
    const results = page.locator('[data-phone-find]');

    await step(`${name}: Find starts with what was opened last`, async () => {
      for (const [kind, id] of [
        ['task', running],
        ['epic', epic],
      ] as const) {
        await go(page, `/${kind}s/${id}`);
        // Passing through doesn't count.
        await waitForAsync(
          page,
          (visit) => {
            const last = JSON.parse(localStorage.getItem('oodi-recent') ?? '[]')[0];
            return last?.kind === visit.kind && last.id === visit.id;
          },
          { kind, id },
        );
      }
      await go(page, '/');
      await bar(page).getByRole('button', { name: 'Find' }).tap();
      await at(page, '/find');
      await titled(page, 'Find');
      await results.getByRole('region', { name: 'Recent' }).waitFor();
      assert.match(await results.getByRole('listitem').first().innerText(), new RegExp(`E${epic}`));
      assert.match(await results.getByRole('listitem').nth(1).innerText(), new RegExp(`T${running}`));
      assert(!(await field(page).evaluate((el) => el === document.activeElement)), 'the keyboard hides none of them');
      await look(page, 'find', name);
    });

    const kinds = bar(page).getByRole('group', { name: 'Kind' });
    const filter = (name: string) => kinds.getByRole('button', { name, exact: true });
    await step(`${name}: enlarged kind and tab labels stay inside their buttons`, async () => {
      const large = await page.addStyleTag({
        content: `:root {
          --scale-caption1: 2 !important;
          --scale-footnote: 2 !important;
          --scale-body: 2 !important;
          --scale-title3: 2 !important;
        }`,
      });
      for (const size of [SMALL, { width: 568, height: 320 }]) {
        await page.setViewportSize(size);
        await settled(page);
        assert((await place(page).boundingBox())!.height >= 44, 'room for the header action');
        const buttons = bar(page).getByRole('button');
        assert.deepEqual(await touchMisses(buttons, { wide: true }), []);
        const clipped = await buttons.evaluateAll((items) =>
          items.filter((button) => {
            const rect = button.getBoundingClientRect();
            const bar = button.closest('[data-screen-bar]')!.getBoundingClientRect();
            return rect.left < bar.left || rect.right > bar.right || rect.bottom > innerHeight ||
              button.scrollWidth > button.clientWidth;
          }).map((button) => button.textContent),
        );
        assert.deepEqual(clipped, []);
        await filter('Windows').tap();
        await results.getByText('Session homelab, window logs').waitFor();
        await filter('All').tap();
      }
      await large.evaluate((el) => el.remove());
      await page.setViewportSize(PORTRAIT);
      await settled(page);
    });
    await step(`${name}: browse by kind before typing and narrow a search`, async () => {
      assert.deepEqual(await kinds.getByRole('button').allInnerTexts(), ['All', 'Epics', 'Tasks', 'Workspaces', 'Windows']);
      for (const [label, title] of [['Epics', EPIC], ['Tasks', TASK], ['Workspaces', `W${spike}`], ['Windows', 'Session homelab, window logs']]) {
        await filter(label).tap();
        await results.getByRole('list', { name: 'All' }).getByText(title, { exact: true }).waitFor();
        assert.equal(await filter(label).getAttribute('aria-pressed'), 'true');
      }
      await field(page).fill('homelab');
      await results.getByText('Session homelab, window logs').waitFor();
      await look(page, 'windows', name);
      await filter('Epics').tap();
      await results.getByRole('heading', { name: 'Nothing found for “homelab”' }).waitFor();
      await field(page).fill('');
      await filter('All').tap();
      await results.getByRole('region', { name: 'Recent' }).waitFor();
    });

    await step(`${name}: a number, a title, and a name find what they name`, async () => {
      const first = async (words: string, wanted: string | RegExp) => {
        await field(page).fill(words);
        await results.getByRole('listitem').first().getByText(wanted).first().waitFor();
      };
      await first(`T${running}`, TASK);
      // Both an epic and a workspace may have it too.
      for (const words of [String(running), `#${running}`]) {
        await field(page).fill(words);
        await poll(async () =>
          (await results.getByRole('listitem').allInnerTexts()).slice(0, 3).some((text) => text.includes(TASK)),
        );
      }
      await first(`E${epic}`, EPIC);
      await first('parser', 'Try the parser');
      await first('logs', 'Session homelab, window logs');
      await first('design system', EPIC);
      await field(page).fill('nothing like this');
      await results.getByRole('heading', { name: 'Nothing found for “nothing like this”' }).waitFor();
      await look(page, 'nothing', name);
    });

    await step(`${name}: sessions with windows of tasks only have their names`, async () => {
      await waitForAsync(page, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { allSessions, workspaces } = useStore.getState();
        return ['alpha', 'alpine'].every((name) =>
          allSessions
            .find((session: { name: string }) => session.name === name)
            ?.windows.every(({ id }: { id: string }) =>
              workspaces.some((ws: { window_id: string }) => ws.window_id === id),
            ),
        );
      });
      await field(page).fill('alp');
      const rows = results.getByRole('listitem').filter({ hasText: 'Session' });
      await poll(async () => (await rows.count()) === 2);
      assert.deepEqual((await rows.allInnerTexts()).map((text) => text.split('\n')).sort(), [
        ['Session alpha', '1 window'],
        ['Session alpine', '1 window'],
      ]);
      await look(page, 'sessions', name);
      // As a shared link may have it.
      await go(page, '/find/?words=alpha', '/find?words=alpha');
      assert.equal(await field(page).inputValue(), 'alpha');
      await bar(page).getByRole('button', { name: 'Terminals' }).tap();
      await bar(page).getByRole('button', { name: 'Find' }).tap();
      await at(page, '/find');
      assert.equal(await field(page).inputValue(), 'alpha');
      await go(page, '/more/', '/more');
      await titled(page, 'More');
      await go(page, '/');
      await bar(page).getByRole('button', { name: 'Find' }).tap();
      await at(page, '/find');
    });

    await step(`${name}: a longer list, its words, and its place stay after Back`, async () => {
      await filter('Tasks').tap();
      await field(page).fill('draft');
      const rows = results.getByRole('listitem');
      await poll(async () => (await rows.count()) === 20);
      await look(page, 'found', name);
      await results.getByRole('button', { name: 'Show more' }).tap();
      await poll(async () => (await rows.count()) === 25);
      const last = rows.nth(23).getByRole('button');
      await last.scrollIntoViewIfNeeded();
      const top = (await last.boundingBox())!.y;
      await last.tap();
      await poll(() => /\/tasks\/\d+$/.test(page.url()));
      await back(page).tap();
      await at(page, '/find');
      assert.equal(await field(page).inputValue(), 'draft');
      assert.equal(await filter('Tasks').getAttribute('aria-pressed'), 'true');
      assert.equal(await rows.count(), 25);
      await poll(async () => Math.abs((await last.boundingBox())!.y - top) < 2);
      await bar(page).getByRole('button', { name: /^Now/ }).tap();
      await at(page, '/');
      await bar(page).getByRole('button', { name: 'Find' }).tap();
      await at(page, '/find');
      assert.equal(await field(page).inputValue(), 'draft', 'Find keeps its words between tabs');
      assert.equal(await filter('Tasks').getAttribute('aria-pressed'), 'true');
      await filter('All').tap();
      await poll(async () => (await rows.count()) === 20);
      await go(page, '/');
    });

    await step(`${name}: More lists app and account controls`, async () => {
      await place(page).getByRole('button', { name: 'More' }).tap();
      await at(page, '/more');
      await titled(page, 'More');
      await page
        .locator('[data-phone-computer]')
        .getByText(/^Use a computer or tablet .*splitting or closing panes/)
        .waitFor();
      assert.deepEqual(
        await page.locator('[data-phone-page]').getByRole('listitem').getByRole('button').allInnerTexts(),
        ['Usage and limits', 'Settings', 'About oodi'],
      );
      await look(page, 'more', name);
    });

    await step(`${name}: Usage shows the plan limits and a day`, async () => {
      await row(page, 'Usage and limits').tap();
      await at(page, '/usage');
      await page.locator('[data-agent-limit="Current week"]').waitFor();
      await page.locator('[data-usage-model="codex-test"]').waitFor();
      await look(page, 'usage', name);
      if (shots) {
        await page.locator('[data-usage-model]').last().scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${shots}usage-below-${name}.png` });
      }
      await back(page).tap();
      await at(page, '/more');
    });

    const dialog = page.locator('dialog[open]');
    await step(`${name}: Settings says which page it is, and goes back to it and to More`, async () => {
      await row(page, 'Settings').tap();
      await titled(page, 'Settings');
      await look(page, 'settings', name, 'dialog[open]');
      assert.equal(await dialog.getByRole('button', { name: 'Close', exact: true }).count(), 0);
      await dialog.getByText('Key binds and the settings of editors and panes are on a computer.').waitFor();
      assert.equal(await dialog.getByRole('button', { name: /^Key binds/ }).count(), 0);
      await dialog.getByRole('button', { name: /^Notifications/ }).tap();
      await titled(page, 'Notifications');
      await look(page, 'settings-section', name, 'dialog[open]');
      // A change adds its buttons.
      await dialog.getByRole('switch').first().tap();
      await bar(page).getByRole('button', { name: 'Save', exact: true }).waitFor();
      await look(page, 'settings-changed', name, 'dialog[open]');
      await page.setViewportSize(SIDEWAYS);
      await settled(page);
      assert(await under(page), 'its bar is under its name');
      await page.setViewportSize(PORTRAIT);
      await dialog.getByRole('switch').first().tap();
      await bar(page).getByRole('button', { name: 'Back to Settings' }).tap();
      await titled(page, 'Settings');
      await bar(page).getByRole('button', { name: 'Back to More' }).tap();
      await dialog.waitFor({ state: 'detached' });
      await at(page, '/more');
    });

    await step(`${name}: a tap at the edge of a setting stays with it`, async () => {
      await row(page, 'Settings').tap();
      await titled(page, 'Settings');
      const sections = dialog.getByRole('navigation', { name: 'Settings sections' }).getByRole('button');
      const names = await sections.allInnerTexts();
      assert(names.length > 3);
      const strays: string[] = [];
      for (const [i, section] of names.entries()) {
        await sections.nth(i).tap();
        await bar(page).getByRole('button', { name: 'Back to Settings' }).waitFor();
        await settled(page);
        // The file has no fields, and its copy button is over it.
        if (section !== 'Config file') strays.push(...(await strayTaps(dialog.locator('[data-tab-panel]'))));
        await bar(page).getByRole('button', { name: 'Back to Settings' }).tap();
        await titled(page, 'Settings');
      }
      const search = dialog.getByRole('textbox', { name: 'Search settings' });
      for (const words of ['chat', 'notif']) {
        await search.fill(words);
        const found = dialog.getByRole('region', { name: 'Search results' });
        await found.waitFor();
        await settled(page);
        strays.push(...(await strayTaps(found)));
      }
      assert.deepEqual(strays, []);
      await search.fill('');
      await bar(page).getByRole('button', { name: 'Back to More' }).tap();
      await dialog.waitFor({ state: 'detached' });
      await at(page, '/more');
    });

    await step(`${name}: About is a place too`, async () => {
      await row(page, 'About oodi').tap();
      await titled(page, 'About oodi');
      await look(page, 'about', name, 'dialog[open]');
      await page.goBack();
      await dialog.waitFor({ state: 'detached' });
      await at(page, '/more');
    });

    const newTask = async () => {
      await place(page).getByRole('button', { name: 'New', exact: true }).tap();
      await page.getByRole('menuitem', { name: 'New task', exact: true }).tap();
    };
    await back(page).tap();
    await at(page, '/');
    await step(`${name}: a new task keeps what was typed as the phone turns`, async () => {
      await newTask();
      await titled(page, 'New task');
      await look(page, 'new-task', name, 'dialog[open]');
      const text = dialog.getByRole('textbox', { name: /^Title/ });
      await text.fill('Say where the reports are');
      await page.setViewportSize(SIDEWAYS);
      await settled(page);
      assert(await under(page), 'its bar is under its name');
      await page.setViewportSize(PORTRAIT);
      await settled(page);
      assert.equal(await text.inputValue(), 'Say where the reports are');
      await back(page).tap();
      await dialog.waitFor({ state: 'detached' });
      await at(page, '/');
    });

    const kind = (what: string) => dialog.getByRole('tab', { name: what });
    const form = (what: string) => dialog.locator(`[data-new-form="${what}"]`);
    const typed = (what: string, label: RegExp) => form(what).getByRole('textbox', { name: label });
    const makes = (what: string) => bar(page).getByRole('button', { name: `Create ${what}`, exact: true });
    await step(`${name}: Back answers the question before it leaves the form`, async () => {
      await newTask();
      await titled(page, 'New task');
      await kind('Epic').tap();
      await typed('epic', /^Title/).fill(`Ship it with ${name}`);
      await form('epic').getByRole('button', { name: 'Discard' }).tap();
      const question = page.getByRole('alertdialog');
      await question.waitFor();
      await settled(page);
      await page.goBack();
      await question.waitFor({ state: 'hidden' });
      await settled(page);
      await titled(page, 'New epic');
      assert.equal(await typed('epic', /^Title/).inputValue(), `Ship it with ${name}`);
    });

    await step(`${name}: Back waits for what is being created, which then opens`, async () => {
      for (const what of ['epic', 'workspace']) {
        let answer = () => {};
        const held = new Promise<void>((resolve) => (answer = resolve));
        let asked = false;
        await page.route(`**/api/${what}s`, async (route) => {
          if (route.request().method() !== 'POST') return route.continue();
          asked = true;
          await held;
          await route.continue();
        });
        await makes(what).tap();
        await poll(() => asked);
        await page.goBack();
        await settled(page);
        await page.goBack();
        await settled(page);
        await titled(page, `New ${what}`);
        assert(await form(what).getByRole('button', { name: 'Discard' }).isDisabled(), 'its input stays');
        answer();
        await dialog.waitFor({ state: 'detached' });
        await poll(() => new RegExp(`/${what}s/\\d+$`).test(page.url()));
        await titled(page, what === 'epic' ? `Ship it with ${name}` : `Look around with ${name}`);
        await page.unroute(`**/api/${what}s`);
        await settled(page);
        await back(page).tap();
        await at(page, '/');
        if (what === 'workspace') break;
        await newTask();
        await kind('Workspace').tap();
        await form('workspace').getByRole('textbox', { name: /^Repository/ }).fill(repo);
        await form('workspace').getByRole('combobox', { name: 'Start' }).tap();
        await page.getByRole('option', { name: 'No agent' }).tap();
        await typed('workspace', /^Title/).fill(`Look around with ${name}`);
        await settled(page);
      }
    });

    await step(`${name}: a new task is on Now`, async () => {
      await newTask();
      await kind('Task').tap();
      await typed('task', /^Title/).fill(`Say where the reports are, ${name}`);
      await form('task').getByRole('textbox', { name: /^Repository/ }).fill(repo);
      await settled(page);
      await makes('task').tap();
      await dialog.waitFor({ state: 'detached' });
      await at(page, '/');
      await row(page, new RegExp(`Say where the reports are, ${name}`)).waitFor();
    });

    await step(`${name}: Back waits for a draft that is being saved`, async () => {
      const draft = drafts[engines.indexOf(engine)];
      await go(page, `/tasks/${draft}`);
      await row(page, 'More actions').tap();
      await page.getByRole('menuitem', { name: 'Edit draft' }).tap();
      await titled(page, `Draft T${draft}`);
      const text = `Draft saved with ${name}`;
      await dialog.getByRole('textbox', { name: /^Title/ }).fill(text);
      type Held = { sends: (() => void)[]; send: WebSocket['send'] };
      await page.evaluate(() => {
        const { send } = WebSocket.prototype;
        const held: Held = { sends: [], send };
        Object.assign(window, { held });
        WebSocket.prototype.send = function (data) {
          if (typeof data === 'string' && data.includes('Draft saved with')) held.sends.push(() => send.call(this, data));
          else send.call(this, data);
        };
      });
      await dialog.getByRole('button', { name: 'Save draft' }).tap();
      await poll(() => page.evaluate(() => (window as unknown as { held: Held }).held.sends.length === 1));
      await page.goBack();
      await settled(page);
      await titled(page, `Draft T${draft}`);
      await page.evaluate(() => {
        const { held } = window as unknown as { held: Held };
        WebSocket.prototype.send = held.send;
        for (const send of held.sends) send();
      });
      await dialog.waitFor({ state: 'detached' });
      await titled(page, text);
      await at(page, `/tasks/${draft}`);
      await go(page, '/');
    });

    await step(`${name}: a closed workspace of an agent opens again`, async () => {
      const { window_id } = await workspace(agents);
      const closed = await fetch(`${url}/api/windows/${window_id}`, { method: 'DELETE', headers });
      assert(closed.ok, await closed.text());
      await go(page, `/workspaces/${agents}`);
      await poll(async () => (await page.locator('[data-phone-page]').getByText('Window', { exact: true }).count()) === 0);
      // Twice: its agent's pane is gone for good.
      for (const again of [false, true]) {
        await bar(page).getByRole('button', { name: 'Open terminal' }).tap();
        await poll(() => new URL(page.url()).pathname.startsWith('/s/'), { message: `opened${again ? ' again' : ''}` });
        await settled(page);
        await back(page).tap();
        await at(page, `/workspaces/${agents}`);
      }
    });

    await step(`${name}: a workspace that is no task's has a page`, async () => {
      await go(page, '/workspaces');
      await row(page, /Try the parser/).tap();
      await at(page, `/workspaces/${spike}`);
      await titled(page, 'Try the parser');
      await look(page, 'workspace', name);
      const sheet = page.getByRole('dialog', { name: 'Go to' });
      const goTo = bar(page).getByRole('button', { name: 'Go to' });
      await goTo.tap();
      await sheet
        .getByRole('list', { name: 'Other workspaces' })
        .getByRole('button', { name: `Try the agent W${agents} ·` })
        .tap();
      await at(page, `/workspaces/${agents}`);
      await back(page).tap();
      await at(page, `/workspaces/${spike}`);
      await bar(page).getByRole('button', { name: 'Open terminal' }).tap();
      await poll(() => new URL(page.url()).pathname.startsWith('/s/'));
      await settled(page);
      const terminal = page.url();
      await goTo.tap();
      await sheet.getByRole('list', { name: 'Above this' }).getByRole('button', { name: /Try the parser/ }).tap();
      await at(page, `/workspaces/${spike}`);
      await back(page).tap();
      await page.waitForURL(terminal);
      await back(page).tap();
      await at(page, `/workspaces/${spike}`);
      await row(page, 'More actions').tap();
      await page.getByRole('menuitem', { name: 'Clean up' }).tap();
      const confirm = page.getByRole('alertdialog');
      await confirm.getByText(`Clean up W${spike}?`).waitFor();
      // Toasts show in it too.
      const buttons = confirm.locator('button:not(.btm-toasts *)');
      assert.deepEqual((await buttons.allInnerTexts()).filter(Boolean), ['Back', 'Clean up']);
      if (shots) await page.screenshot({ path: `${shots}clean-up-${name}.png` });
      await confirm.getByRole('button', { name: 'Clean up' }).tap();
      await place(page).getByText('Cleaned up').waitFor();
    });

    await step(`${name}: links to what phones don't have go to the closest thing`, async () => {
      for (const kind of ['Tasks', 'Epics', 'Workspaces']) {
        await go(page, '/' + kind.toLowerCase());
        await page.getByRole('radio', { name: kind, checked: true }).waitFor();
        await look(page, kind, name);
      }
      await go(page, '/needs-you', '/');
      await go(page, `/needs-you/${running}`, `/tasks/${running}`);
      await go(page, `/tasks?filter=E${epic}`, `/epics/${epic}`);
      await go(page, '/tasks?filter=draft', '/find?words=draft');
      assert.equal(await field(page).inputValue(), 'draft');
      await row(page, /Draft \d+ of/).first().waitFor();
      await go(page, '/epics?filter=design+system', '/find?words=design+system');
      await row(page, EPIC).waitFor();
      await go(page, '/workspaces?filter=agent', '/find?words=agent');
      await row(page, 'Try the agent').first().waitFor();
      await go(page, `/workspaces?filter=W${spike}`, `/find?words=W${spike}`);
      await row(page, 'Try the parser').tap();
      await at(page, `/workspaces/${spike}`);
      await place(page).getByText('Cleaned up').waitFor();
      await back(page).tap();
      await at(page, `/find?words=W${spike}`);
      await row(page, 'Try the parser').waitFor();
      await go(page, '/tasks?filter=alpha+hinges', '/find?words=alpha+hinges');
      await results.locator('[data-phone-task]').getByText('Check the hinges').waitFor();
      await go(page, '/live');
      await page.getByRole('heading', { name: 'Agents', exact: true }).waitFor();
      await look(page, 'agents', name);
      await bar(page).getByRole('button', { name: /^Now/ }).tap();
      await at(page, '/');
    });

    await step(`${name}: a command that opens files says they are on a computer`, async () => {
      for (const [mode, what] of [
        ['files', 'Files are on a computer'],
        ['git', 'Git is on a computer'],
        ['process', 'Processes are on a computer'],
      ] as const) {
        await post(`/panes/${homelab.pane_id}/open-file-browser`, { path: repo, mode });
        const toast = page.locator('[data-toast-id]').filter({ hasText: what });
        await toast.waitFor();
        await settled(page);
        const name = (await place(page).boundingBox())!;
        assert((await toast.boundingBox())!.y >= name.y + name.height, 'where it is stays in view');
      }
      await at(page, '/');
      if (shots) await page.screenshot({ path: `${shots}toast-${name}.png` });
      // It follows the place, as when a name takes another line, without a loop of the observers.
      const last = page.locator('[data-toast-id]').first();
      for (const more of ['60px', '']) {
        await place(page).evaluate((el, more) => (el.style.paddingBottom = more), more);
        let gap = 0;
        await poll(
          async () => {
            const name = (await place(page).boundingBox())!;
            gap = (await last.boundingBox())!.y - name.y - name.height;
            return Math.abs(gap - 8) < 1;
          },
          { timeout: 3000, message: () => `the stack is ${gap}px off` },
        );
      }
      // The smallest on its side: beside the place, not over it.
      for (const size of [...SIZES, { width: 568, height: 320 }]) {
        await page.setViewportSize(size);
        await expectStack(page, await page.locator('[data-toast-id]').count(), `toasts at ${size.width}px`);
        const buttons = page.locator('[data-toast-id] button');
        assert.deepEqual(await touchMisses(buttons, { wide: true }), [], `toasts at ${size.width}px`);
      }
      if (shots) await page.screenshot({ path: `${shots}toast-side-${name}.png` });
      await page.locator('[data-toast-id]').getByRole('button', { name: 'View pane' }).tap();
      await poll(() => new URL(page.url()).pathname.startsWith('/s/homelab'));
    });

    await step(`${name}: a command that opens the editor leaves the task that shows`, async () => {
      await page.setViewportSize(PORTRAIT);
      await go(page, `/tasks/${running}`);
      await post(`/panes/${homelab.pane_id}/open-editor`, {
        path: path.join(repo, 'README.md'),
        line: 1,
        editor: 'native',
      });
      await page.locator('[data-toast-id]').filter({ hasText: 'The editor is on a computer' }).waitFor();
      await settled(page);
      await at(page, `/tasks/${running}`);
    });

    const tabs = bar(page).getByRole('navigation', { name: 'Pages' });
    const tab = (name: RegExp) => tabs.getByRole('button', { name });
    const sessions = page.getByRole('list', { name: 'Sessions', exact: true });
    const owned = page.getByRole('list', { name: 'Of tasks and workspaces' });
    const toggle = row(page, /^Of tasks and workspaces \d+$/);
    const scroll = page.locator('[data-phone-page] [data-keep-scroll="page"]');
    const top = () => scroll.evaluate((el) => el.scrollTop);
    const terminalBack = bar(page).getByRole('button', { name: 'Back to Terminals' });

    await step(`${name}: Terminals waits for window ownership on load and reconnect`, async () => {
      const linked = await context.newPage();
      linked.on('pageerror', (error) => errors.push(error.message));
      const first = Promise.withResolvers<void>();
      const next = Promise.withResolvers<void>();
      let disconnect: (() => Promise<void>) | undefined;
      await linked.routeWebSocket(/\/ws\/control/, (socket) => {
        // A plain session at first. Only a task's session when the phone reconnects.
        const reconnect = !!disconnect;
        disconnect = () => socket.close();
        const server = socket.connectToServer();
        server.onMessage(async (message) => {
          if (message.toString().startsWith('{"type":"workspaces"')) {
            await (reconnect ? next : first).promise;
            if (!reconnect) return socket.send(JSON.stringify({ ...JSON.parse(message.toString()), workspaces: [] }));
          }
          if (message.toString().startsWith('{"type":"state"')) {
            const state = JSON.parse(message.toString());
            const include = (session: { name: string }) => session.name === (reconnect ? 'alpha' : 'homelab');
            state.sessions = state.sessions.filter(include);
            state.all_sessions = state.all_sessions.filter(include);
            return socket.send(JSON.stringify(state));
          }
          socket.send(message);
        });
      });
      await linked.goto(url + '/terminals');
      await settled(linked);
      await titled(linked, 'Loading terminals…');
      assert.equal(await linked.getByRole('list').count(), 0);
      first.resolve();
      const plain = linked.getByRole('heading', { name: 'homelab' });
      await plain.waitFor();
      await disconnect!();
      await waitForAsync(linked, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().allSessions[0]?.name === 'alpha';
      });
      await settled(linked);
      assert(await plain.isVisible(), 'keep the last complete list while waiting for the new window owners');
      assert.equal(await row(linked, /^alpha/).count(), 0);
      next.resolve();
      await linked.getByRole('heading', { name: 'No sessions outside tasks and workspaces' }).waitFor();
      assert.doesNotMatch(await place(linked).innerText(), /last used first/);
      const section = row(linked, /^Of tasks and workspaces 1$/);
      assert.equal(await section.getAttribute('aria-expanded'), 'false');
      await section.tap();
      await row(linked, /^alpha ›/).waitFor();
      await linked.close();
    });

    await step(`${name}: reconnect keeps the window strip until its new owners arrive`, async () => {
      const linked = await context.newPage();
      linked.on('pageerror', (error) => errors.push(error.message));
      const owners = Promise.withResolvers<void>();
      let disconnect: (() => Promise<void>) | undefined;
      await linked.routeWebSocket(/\/ws\/control/, (socket) => {
        const reconnect = !!disconnect;
        disconnect = () => socket.close();
        const server = socket.connectToServer();
        server.onMessage(async (message) => {
          if (reconnect && message.toString().startsWith('{"type":"workspaces"')) await owners.promise;
          socket.send(message);
        });
      });
      await linked.goto(url + '/s/homelab/w/logs');
      const strip = place(linked).getByRole('group', { name: 'Windows of homelab' });
      await strip.waitFor();
      await settled(linked);
      const before = await strip.boundingBox();
      const labels = await strip.getByRole('button').allInnerTexts();
      await disconnect!();
      await waitForAsync(linked, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return !useStore.getState().workspacesLoaded;
      });
      await settled(linked);
      assert.deepEqual(await strip.getByRole('button').allInnerTexts(), labels);
      assert.deepEqual(await strip.boundingBox(), before);
      await strip.getByRole('button').first().tap();
      await at(linked, '/s/homelab/w/logs');
      owners.resolve();
      await waitForAsync(linked, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().workspacesLoaded;
      });
      assert.deepEqual(await strip.boundingBox(), before);
      await linked.close();
    });

    await step(`${name}: tabs replace one root and reload without seeding Back`, async () => {
      await page.goto(url + '/terminals');
      await sessions.waitFor();
      const length = await page.evaluate(() => history.length);
      for (const [label, route] of [
        [/^Agents$/, '/live'],
        [/^Find$/, '/find'],
        [/^Work$/, '/epics'],
        [/^Now/, '/'],
        [/^Terminals$/, '/terminals'],
      ] as const) {
        await tab(label).tap();
        await at(page, route);
        await page.reload();
        await tab(label).waitFor();
        await settled(page);
        assert.equal(await tab(label).getAttribute('aria-current'), 'page');
        assert.equal(await tabs.getByRole('button').count(), 5);
        assert.equal(await back(page).count(), 0);
        assert.equal(await page.evaluate(() => history.state.idx), 0);
        assert.equal(await page.evaluate(() => history.length), length);
        assert.equal(page.url(), url + route);
      }
      await sessions.getByRole('heading', { name: 'homelab' }).waitFor();
      await sessions.getByRole('button', { name: /^logs/ }).tap();
      await at(page, '/s/homelab/w/logs');
      await terminalBack.waitFor();
      await page.reload();
      await terminalBack.waitFor();
      await page.goBack();
      await at(page, '/terminals');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await owned.count(), 0);
      await toggle.tap();
      await owned.getByRole('button', { name: /^alpha ›/ }).waitFor();
      assert.equal(await sessions.getByText('alpha', { exact: true }).count(), 0);
      const windows = owned.getByRole('button').and(page.locator(':not([aria-haspopup])'));
      assert.equal(await toggle.textContent(), `Of tasks and workspaces ${await windows.count()}`);
      await tab(/^Now/).tap();
      await tab(/^Terminals/).tap();
      await owned.waitFor();
      await toggle.tap();
    });

    const many: { id: string; pane_id: string }[] = [];
    const longName = 'lab-' + 'development'.repeat(5);
    for (let i = 1; i <= 30; i++) {
      const name = i === 2 ? longName : `lab-${i}`;
      many.push(await post<{ id: string; pane_id: string }>('/sessions', { name, window_name: 'main' }));
    }
    await step(`${name}: a long list, a split, and live changes during a press`, async () => {
      await post(`/panes/${many[0].pane_id}/split`, { direction: 'right' });
      const labs = sessions.getByRole('button', { name: /^lab-/ });
      await poll(async () => (await labs.count()) === 30);
      const first = sessions.getByRole('button', { name: /^lab-1 .*2 panes/ });
      await first.waitFor();
      const layout = sessions.getByRole('button', { name: '2 panes in main', exact: true });
      assert.equal(await layout.locator('svg rect').count(), 2);
      await sessions.getByRole('button', { name: `${longName} Shell`, exact: true }).waitFor();
      await toggle.tap();
      await owned.waitFor();
      await look(page, 'terminals', name);
      await toggle.tap();
      await owned.waitFor({ state: 'hidden' });
      await first.dispatchEvent('pointerdown');
      await post(`/sessions/${many[0].id}/rename`, { name: 'renamed' });
      await settled(page);
      assert(await first.isVisible(), 'the row holds its name through the press');
      await first.dispatchEvent('pointerup');
      await first.dispatchEvent('click');
      await at(page, '/s/renamed/w/main');
      await terminalBack.tap();
      await at(page, '/terminals');
      const renamed = sessions.getByRole('button', { name: /^renamed / });
      await renamed.waitFor();
      assert.match(await sessions.getByRole('button').first().innerText(), /^renamed/);
      const closed = await fetch(`${url}/api/sessions/${many[0].id}`, { method: 'DELETE', headers });
      assert(closed.ok, await closed.text());
      await renamed.waitFor({ state: 'detached' });

      const last = sessions.getByRole('button', { name: /^lab-29 / });
      await last.scrollIntoViewIfNeeded();
      const before = await top();
      assert(before > 0);
      await last.tap();
      await at(page, '/s/lab-29/w/main');
      await terminalBack.tap();
      await at(page, '/terminals');
      assert.equal(await top(), before);
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await settled(page);
        const position = await top();
        assert(position > 0);
        await tab(/^Find/).tap();
        await tab(/^Terminals/).tap();
        await at(page, '/terminals');
        assert.equal(await top(), position);
      }
      await page.setViewportSize(PORTRAIT);
    });

    await step(`${name}: a session closing returns to the same spot in Terminals`, async () => {
      const middle = sessions.getByRole('button', { name: 'lab-15 Shell', exact: true });
      await middle.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      const before = await top();
      assert(before > 0);
      await middle.tap();
      await at(page, '/s/lab-15/w/main');
      const [session] = many.splice(14, 1);
      const closed = await fetch(`${url}/api/sessions/${session.id}`, { method: 'DELETE', headers });
      assert(closed.ok, await closed.text());
      await at(page, '/terminals');
      await sessions.waitFor();
      assert.equal(await middle.count(), 0);
      assert.equal(await page.evaluate(() => history.state.idx), 0);
      assert.equal(await top(), before);
    });

    await step(`${name}: New opens a window in the chosen session`, async () => {
      const menu = page.getByRole('menu', { name: 'New' });
      const add = place(page).getByRole('button', { name: 'New' });
      await add.tap();
      await menu.waitFor();
      assert.deepEqual((await menu.getByRole('menuitem').allInnerTexts()).slice(0, 3), [
        'New session',
        'New task',
        'New workspace',
      ]);
      const groups = menu.getByRole('group');
      await groups.first().getByText('New chat', { exact: true }).waitFor();
      await groups.last().getByText('New window in', { exact: true }).waitFor();
      await menu.getByRole('menuitem', { name: 'lab-29', exact: true }).tap();
      await poll(() => page.url().startsWith(url + '/s/lab-29/w/') && !page.url().endsWith('/main'));
      await terminalBack.tap();
      await at(page, '/terminals');
      await sessions.getByRole('heading', { name: 'lab-29' }).waitFor();
      for (const { id } of many.slice(1)) {
        const closed = await fetch(`${url}/api/sessions/${id}`, { method: 'DELETE', headers });
        assert(closed.ok, await closed.text());
      }
    });

    await step(`${name}: New stays busy until the session appears`, async () => {
      const linked = await context.newPage();
      linked.on('pageerror', (error) => errors.push(error.message));
      let hold = false;
      let release = () => {};
      const snapshots = new Promise<void>((resolve) => (release = resolve));
      await linked.routeWebSocket(/\/ws\/control/, (socket) => {
        const server = socket.connectToServer();
        server.onMessage(async (message) => {
          if (hold && message.toString().startsWith('{"type":"state"')) await snapshots;
          socket.send(message);
        });
      });
      await linked.goto(url + '/terminals');
      const add = place(linked).getByRole('button', { name: 'New' });
      await add.tap();
      hold = true;
      const created = linked.waitForResponse((r) => r.request().method() === 'POST' && r.url() === url + '/api/sessions');
      await linked.getByRole('menuitem', { name: 'New session' }).tap();
      const session = await (await created).json();
      await settled(linked);
      assert.equal(await add.getAttribute('aria-busy'), 'true');
      assert.equal(await add.getAttribute('aria-disabled'), 'true');
      release();
      await poll(() => linked.url().startsWith(`${url}/s/${session.name}/w/`));
      await bar(linked).getByRole('button', { name: 'Back to Terminals' }).tap();
      await at(linked, '/terminals');
      const closed = await fetch(`${url}/api/sessions/${session.id}`, { method: 'DELETE', headers });
      assert(closed.ok, await closed.text());
      await linked.close();
    });

    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  rmSync(temp, { recursive: true, force: true });
}
