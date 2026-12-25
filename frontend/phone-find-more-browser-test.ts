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
  touchMisses,
  waitForAsync,
} from './browser-test-utils';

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
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args]);
git('init', '-q', '-b', 'main');
writeFileSync(path.join(repo, 'README.md'), '# Web\n');
git('add', '.');
git('commit', '-qm', 'Initial');

const EPIC = 'Rebuild the settings on the new design system, page by page';
const TASK = 'Move the notification settings to the new form fields';

type Workspace = { id: number; phase: string; owner: unknown };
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
    agent: 'Claude Code',
    plan: 'max',
    limits: [
      { label: 'Current session', percent: 20, resets_at: now + 3600, severity: 'normal' },
      { label: 'Current week', percent: 85, resets_at: now + 5 * 86400, severity: 'warning' },
    ],
  },
  {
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
  const controls = page.locator(root).last().getByRole('button');
  assert.deepEqual(await touchMisses(controls, { wide: true }), [], where);
}

async function look(page: Page, what: string, engine: string, root = '[data-phone-page]') {
  for (const scheme of schemes) {
    // Signed out, there is no config to wait for.
    if (what === 'sign-in') await page.emulateMedia({ colorScheme: scheme });
    else await setColorScheme(page, scheme);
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
  const drafts: number[] = [];
  for (let i = 1; i <= 25; i++) drafts.push((await task(`Draft ${i} of the pages after it`, { epic, draft: true })).id);
  await poll(async () => (await get<{ implementer_pane: string | null }>(`/tasks/${running}`)).implementer_pane, {
    timeout: 60_000,
    message: 'the task never started',
  });

  for (const engine of engines) {
    const name = engine.name();
    const { id: spike } = await post<Workspace>('/workspaces', { repo, title: 'Try the parser', interface: 'none' });
    await poll(async () => (await get<Workspace[]>('/workspaces')).find((ws) => ws.id === spike)?.phase === 'active', {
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

    await step(`${name}: a longer list, its words, and its place stay after Back`, async () => {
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
      assert.equal(await rows.count(), 25);
      await poll(async () => Math.abs((await last.boundingBox())!.y - top) < 2);
      await back(page).tap();
      await at(page, '/');
      await bar(page).getByRole('button', { name: 'Find' }).tap();
      await at(page, '/find');
      assert.equal(await field(page).inputValue(), '', 'a new search starts empty');
      await go(page, '/');
    });

    await step(`${name}: More starts work, and says what is on a computer`, async () => {
      await bar(page).getByRole('button', { name: 'More' }).tap();
      await at(page, '/more');
      await titled(page, 'More');
      await page
        .locator('[data-phone-computer]')
        .getByText(/^On a computer: editors/)
        .waitFor();
      assert.deepEqual(
        await page.locator('[data-phone-page]').getByRole('listitem').getByRole('button').allInnerTexts(),
        ['New task', 'New chat', 'Usage and limits', 'Settings', 'About oodi'],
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

    await step(`${name}: About is a place too`, async () => {
      await row(page, 'About oodi').tap();
      await titled(page, 'About oodi');
      await look(page, 'about', name, 'dialog[open]');
      await page.goBack();
      await dialog.waitFor({ state: 'detached' });
      await at(page, '/more');
    });

    await step(`${name}: a new task keeps what was typed as the phone turns, then is on the overview`, async () => {
      await row(page, 'New task').tap();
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
      await at(page, '/more');
    });

    await step(`${name}: a workspace that is no task's has a page`, async () => {
      await go(page, '/');
      await row(page, /Try the parser/).tap();
      await at(page, `/workspaces/${spike}`);
      await titled(page, 'Try the parser');
      await look(page, 'workspace', name);
      await bar(page).getByRole('button', { name: 'Open terminal' }).tap();
      await poll(() => new URL(page.url()).pathname.startsWith('/s/'));
      await settled(page);
      await back(page).tap();
      await at(page, `/workspaces/${spike}`);
      await row(page, 'More actions').tap();
      await page.getByRole('menuitem', { name: 'Clean up' }).tap();
      const confirm = page.getByRole('alertdialog');
      await confirm.getByText(`Clean up W${spike}?`).waitFor();
      assert.deepEqual((await confirm.getByRole('button').allInnerTexts()).filter(Boolean), ['Back', 'Clean up']);
      if (shots) await page.screenshot({ path: `${shots}clean-up-${name}.png` });
      await confirm.getByRole('button', { name: 'Clean up' }).tap();
      await place(page).getByText('Cleaned up').waitFor();
    });

    await step(`${name}: links to what phones don't have go to the closest thing`, async () => {
      await go(page, '/tasks', '/');
      await go(page, '/epics', '/');
      await go(page, '/workspaces', '/');
      await go(page, '/needs-you', '/');
      await go(page, `/needs-you/${running}`, `/tasks/${running}`);
      await go(page, `/tasks?filter=E${epic}`, `/epics/${epic}`);
      await go(page, '/tasks?filter=draft', '/find?words=draft');
      assert.equal(await field(page).inputValue(), 'draft');
      await go(page, '/live');
      await page.getByRole('heading', { name: 'This page is on a computer' }).waitFor();
      await look(page, 'live', name);
      await row(page, 'Open the overview').tap();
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
      await page.locator('[data-toast-id]').getByRole('button', { name: 'View pane' }).tap();
      await poll(() => new URL(page.url()).pathname.startsWith('/s/homelab'));
    });

    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  rmSync(temp, { recursive: true, force: true });
}
