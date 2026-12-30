/** OODI_OVERVIEW_SCREENSHOTS saves each size and scheme in that directory. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkWork } from './phone-work-checks';
import type { Locator, Page } from 'playwright';
import type { SessionSnapshot, TaskView } from './src/generated/protocol';
import {
  checkContrast,
  engines,
  launchBrowser,
  poll,
  schemes,
  setColorScheme,
  settled,
  signIn,
  step,
  touchMisses,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const shots = process.env.OODI_OVERVIEW_SCREENSHOTS;
const sizes = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  { width: 844, height: 390 },
];
const headers = { Authorization: `Bearer ${process.env.OODI_AUTH_TOKEN}`, 'Content-Type': 'application/json' };
async function post(route: string, data: object) {
  const response = await fetch(`${url}/api/${route}`, { method: 'POST', headers, body: JSON.stringify(data) });
  const text = await response.text();
  assert(response.ok, text);
  return text ? JSON.parse(text) : {};
}
const root = (page: Page) => page.locator('[data-phone-page]');
const list = (page: Page, name: string | RegExp) => root(page).getByRole('list', { name });
const heading = (page: Page) => root(page).getByRole('heading', { level: 1 });
const ready = (page: Page) =>
  waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const s = useStore.getState();
    return s.tasksLoaded && s.epicsLoaded && s.allSessions.length && s.workspacesLoaded;
  });

/** A 30-task epic, a second one and a question in an inactive pane. */
async function show(page: Page, mode: 'busy' | 'quiet' | 'news', draft: number) {
  await ready(page);
  await page.evaluate(
    async ({ mode, draft }) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { tasks, epics, allSessions } = useStore.getState();
      const source = window as Window & { overviewDraft?: TaskView; overviewSessions?: SessionSnapshot[] };
      const base = (source.overviewDraft ??= tasks.find((t: TaskView) => t.id === draft));
      source.overviewSessions ??= allSessions;
      const now = Math.floor(Date.now() / 1000);
      const task = (id: number, title: string, phase: string, more: object = {}) => ({
        ...base,
        id,
        title,
        phase,
        request: phase === 'draft' ? base!.request : null,
        outcome: { type: 'pull_request', merge: 'manual' },
        created_at: now - id * 60,
        epic: 44,
        ...more,
      });
      const accepted = task(42, 'Compare the two ways of following a chat', 'done', {
        accepted: true,
        outcome: { type: 'report', accept: 'manual' },
        finished_at: now - 60,
      });
      const merged = task(43, 'Keep the desktop terminal size on phones', 'done', {
        pr: { status: 'merged' },
        finished_at: now - 90,
      });
      const first = { ...epics[0], id: 44, title: 'oodi · Design system and the new phone UI' };
      const other = { ...epics[0], id: 41, title: 'Team server and shared tasks' };
      const all = structuredClone(source.overviewSessions!);
      const win = all.find((s) => s.name === 'homelab')!.windows[0];
      const pane = win.panes[0];
      if (mode === 'busy') {
        pane.owner = 'member';
        win.name = 'sh';
        Object.assign(pane.agent_status, { agent: 'codex', state: 'blocked', message: 'May I update the DNS plan?' });
      } else if (mode === 'quiet') {
        Object.assign(pane.agent_status, { agent: 'codex', state: 'working' });
      }
      const history = Array.from({ length: 25 }, (_, i) =>
        task(100 + i, `Finished change ${i}`, 'done', { accepted: true, finished_at: now - 90000 }),
      );
      const rest =
        mode === 'busy'
          ? [
              task(39, 'Find out why the chat loses scroll steps in WebKit', 'running', {
                attention: { reason: 'question', since: now - 720 },
              }),
              task(40, 'Move the settings to the new form fields', 'ready', { readiness: 'mergeable' }),
              task(41, 'Keep the keyboard above the home indicator', 'running'),
              task(45, 'Show the audit log for each team member', 'ready', { readiness: 'checks_running', epic: 41 }),
              task(46, 'Review the roles on the team server', 'draft', { epic: 41 }),
              task(47, 'Rotate the development logs', 'draft', { epic: null }),
            ]
          : [
              { ...base, epic: 44 },
              task(40, 'Check filenames in NotificationPreferencesPanel.tsx', 'draft'),
              task(41, 'Wait for the settings work', 'draft', { dependencies: [{ task: 40, on_cancel: 'cancel' }] }),
              task(45, 'Document the new roles', 'draft', { epic: null }),
            ];
      useStore.setState({
        allSessions: all,
        agentPanes: new Set(mode === 'news' ? [] : [pane.id]),
        memberNames: new Map([['member', 'Ada']]),
        epics: [first, other],
        tasks:
          mode === 'news'
            ? [accepted, merged, base]
            : [...history, ...(mode === 'busy' ? [accepted, merged] : []), ...rest],
      });
    },
    { mode, draft },
  );
  if (mode === 'quiet') await root(page).getByRole('button', { name: 'Browse Work' }).waitFor();
  else await list(page, /Finished since/).waitFor();
  await settled(page);
}

const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-overview-')));
const repo = path.join(temp, 'demo');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args]);
git('init', '-q', '-b', 'main');
git('commit', '--allow-empty', '-qm', 'Initial');
try {
  const { pane_id } = await post('sessions', { name: 'homelab' });
  await post(`panes/${pane_id}/split`, { direction: 'right' });
  await post('epics', { title: 'Design system', repo });
  for (const engine of engines) {
    const browser = await launchBrowser(engine);
    const name = engine.name();
    try {
      const { id } = await post('tasks', {
        title: 'Build the frame of the new phone UI',
        repo,
        body: 'Test',
        draft: true,
        interface: 'tui',
        outcome: { type: 'report', accept: 'manual' },
        implementer: { cli: 'claude', model: null, effort: null },
      });
      const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: sizes[0] });
      const errors: string[] = [];
      context.on('page', (p) => p.on('pageerror', (err) => errors.push(err.message)));
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      await signIn(page, url + '/');
      await ready(page);
      await checkWork(page, name, id);
      await page.setViewportSize(sizes[0]);
      await page.goto(url + '/');
      await ready(page);
      await page.evaluate(() =>
        localStorage.setItem(
          'oodi-phone-look',
          JSON.stringify({ at: Date.now() / 1000 - 3600, finished: Array.from({ length: 25 }, (_, i) => 100 + i) }),
        ),
      );
      await page.reload();
      await ready(page);
      await step(`${name}: Now and its quiet state at both widths and on the side`, async () => {
        for (const scheme of schemes) {
          await setColorScheme(page, scheme);
          for (const mode of ['busy', 'quiet'] as const) {
            await show(page, mode, id);
            if (mode === 'busy') {
              assert.match(await heading(page).innerText(), /3 things need you/);
              await page.getByRole('button', { name: 'Now, 3 things need you' }).waitFor();
              assert.match(await root(page).innerText(), /2 tasks running, 2 finished since/);
              const lists = await root(page).getByRole('list').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
              assert.deepEqual(lists.slice(0, 2), ['Needs you', 'Running']);
              assert.match(lists[2]!, /^Finished since /);
              assert.equal(lists.length, 3);
              assert.equal(await list(page, 'Needs you').getByRole('button').count(), 3);
              const outside = list(page, 'Needs you').getByRole('button', { name: /DNS plan/ });
              assert.match(await outside.innerText(), /Session homelab, window sh, pane 0/);
              assert.match(await outside.innerText(), /Ada/);
            } else {
              assert.match(await heading(page).innerText(), /Nothing needs you/);
              await page.getByRole('button', { name: 'Now', exact: true }).waitFor();
              assert.match(await root(page).innerText(), /No tasks running/);
              assert.equal(await root(page).getByRole('list').count(), 0);
            }
            for (const size of sizes) {
              await page.setViewportSize(size);
              await settled(page);
              const where = `${mode}-${name}-${size.width}-${scheme}`;
              const container = root(page);
              await container.locator('[data-keep-scroll]').evaluate((el) => (el.scrollTop = 0));
              await checkContrast(container, where);
              if (shots) {
                await page.screenshot({ path: path.join(shots, where + '.png') });
                if (mode === 'busy' && size.width === 390) {
                  await list(page, /Finished since/).evaluate((el) => el.scrollIntoView({ block: 'center' }));
                  await page.screenshot({ path: path.join(shots, `finished-${name}-${scheme}.png`) });
                }
              }
              const controls = container.getByRole('button');
              assert.deepEqual(
                await controls.evaluateAll((all) =>
                  all
                    .filter((el) => {
                      const rect = el.getBoundingClientRect();
                      return rect.width < 44 || rect.height < 44 || el.scrollWidth > el.clientWidth + 1;
                    })
                    .map((el) => el.textContent),
                ),
                [],
                where,
              );
              assert.deepEqual(await touchMisses(controls, { wide: true }), [], where);
              assert(
                await container.locator('[data-keep-scroll]').evaluate((el) => el.scrollWidth <= el.clientWidth),
                where,
              );
            }
          }
        }
      });
      await page.setViewportSize(sizes[0]);
      await step(`${name}: a split names its agent and Now still counts the request`, async () => {
        await show(page, 'busy', id);
        await page.getByRole('button', { name: 'Terminals', exact: true }).tap();
        await page.getByRole('button', { name: /homelab Codex, needs you · 2 panes/ }).waitFor();
        await page.getByRole('button', { name: '2 panes in sh' }).tap();
        const map = page.getByRole('menu', { name: 'Panes in sh' });
        await map.getByRole('menuitem', { name: /Pane 0.*Needs you/ }).waitFor();
        await page.getByRole('button', { name: 'Close', exact: true }).tap();
        await page.getByRole('button', { name: 'Now, 3 things need you' }).tap();
        await heading(page).waitFor();
      });
      await step(`${name}: reconnecting explains an unsent pane choice once`, async () => {
        await show(page, 'busy', id);
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setControlConnectionState('reconnecting', { resumed: true, failures: 0, blocking: false });
        });
        await list(page, 'Needs you').getByRole('button', { name: /DNS plan/ }).tap();
        const toast = page.locator('[data-toast-id]').filter({ hasText: 'Reconnecting… The command was not sent.' });
        await toast.waitFor();
        await settled(page);
        assert.equal(await toast.count(), 1);
        assert.equal(new URL(page.url()).pathname, '/');
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setControlConnectionState('connected', null);
          (await import('/src/lib/notifications.ts' as string)).dismissAllNotifications();
        });
      });
      await step(`${name}: a live update cannot move the row during a press`, async () => {
        await show(page, 'busy', id);
        const target = list(page, 'Needs you').getByRole('button', { name: /Move the settings/ });
        await target.scrollIntoViewIfNeeded();
        const before = await target.boundingBox();
        await target.dispatchEvent('pointerdown', { pointerType: 'touch' });
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { tasks } = useStore.getState();
          useStore.setState({ tasks: tasks.filter((t: TaskView) => t.id !== 39) });
        });
        await settled(page);
        assert.deepEqual(await target.boundingBox(), before);
        await target.dispatchEvent('pointerup', { pointerType: 'touch' });
        await root(page)
          .getByRole('heading', { name: /2 things need you/ })
          .waitFor();
        await list(page, 'Needs you')
          .getByRole('button', { name: /DNS plan/ })
          .tap();
        await page.waitForURL(/\/s\/homelab\/w\//);
        await waitForAsync(
          page,
          async (pane) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            const s = useStore.getState();
            return (
              s.getShownPaneId(s.allSessions.find((session: SessionSnapshot) => session.name === 'homelab').id) === pane
            );
          },
          pane_id,
        );
        await page.goBack();
        await heading(page).waitFor();
      });
      await step(`${name}: a touch in Find opens the original task when its neighbors change state`, async () => {
        await show(page, 'quiet', id);
        await root(page).getByRole('button', { name: 'Find' }).tap();
        await root(page).getByRole('group', { name: 'Kind' }).getByRole('button', { name: 'Tasks' }).tap();
        const rows = list(page, 'All').getByRole('listitem');
        const order = () => rows.evaluateAll((els) => els.slice(0, 3).map((el) => el.getAttribute('data-phone-task')));
        await rows.nth(1).waitFor();
        assert.deepEqual(await order(), ['45', '41', '40']);
        await rows.nth(1).evaluate(async (el) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          el.addEventListener('pointerdown', () => {
            const tasks = useStore.getState().tasks.map((task: TaskView) =>
              task.id === 40 || task.id === 45 ? { ...task, phase: 'running', request: null } : task,
            );
            useStore.setState({ tasks });
          }, { once: true });
        });
        await rows.nth(1).tap();
        await page.waitForURL(/\/tasks\/\d+$/);
        assert.equal(new URL(page.url()).pathname, '/tasks/41');
        await page.goBack();
        await rows.nth(1).waitFor();
        assert.deepEqual(await order(), ['45', '40', '41']);
        await root(page).getByRole('button', { name: /^Now/ }).tap();
        await page.waitForURL(url + '/');
      });
      await step(`${name}: the same decision and cleanup error in Now and the epic`, async () => {
        await page.reload();
        await show(page, 'busy', id);
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { tasks } = useStore.getState();
          useStore.setState({ tasks: tasks.map((task: TaskView) => task.id === 43
            ? { ...task, phase: 'merged', attention: { reason: 'error', since: task.finished_at } }
            : task) });
        });
        const check = async (needs: Locator) => {
          const shapes = [];
          for (const [text, shape] of [[/T39 · Waiting for an answer/, 'attention'], [/T43 · Error/, 'error'], [/T40 · Ready to merge/, 'ready']] as const) {
            const button = needs.getByRole('button', { name: text });
            const dot = button.locator('[data-state-shape]');
            await dot.waitFor();
            assert.equal(await dot.getAttribute('data-state-shape'), shape);
            assert.equal(await dot.getAttribute('aria-hidden'), 'true');
            shapes.push(await dot.innerHTML());
          }
          assert.equal(new Set(shapes).size, 3);
        };
        await check(list(page, 'Needs you'));
        await root(page).getByRole('button', { name: 'Find', exact: true }).tap();
        await root(page).getByRole('group', { name: 'Kind' }).getByRole('button', { name: 'Tasks' }).tap();
        await check(list(page, 'All'));
        await root(page).getByRole('button', { name: /^Now/ }).tap();
        await list(page, /Finished since/).getByRole('button', { name: /T43 · Merged/ }).locator('[data-state-shape="done"]').waitFor();
        await root(page).getByRole('button', { name: 'Work', exact: true }).tap();
        await list(page, 'Open epics').getByRole('button', { name: /E44 · 27 of 30 finished/ }).tap();
        await check(page.getByRole('region', { name: 'Needs you' }));
        assert.match(await page.locator('[data-phone-progress]').innerText(), /3 need you \(1 after merging\)/);
        await page.goBack();
        await root(page).getByRole('button', { name: /^Now/ }).tap();
        await page.waitForURL(url + '/');
      });
      await step(`${name}: cleanup and a planner request leave the task shares alone`, async () => {
        await page.reload();
        await show(page, 'busy', id);
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { tasks, epics, allSessions } = useStore.getState();
          const win = allSessions.find((s: SessionSnapshot) => s.name === 'homelab').windows[0];
          const merged = tasks.find((t: TaskView) => t.id === 43);
          const draft = tasks.find((t: TaskView) => t.id === 46);
          useStore.setState({
            tasks: [
              { ...merged, phase: 'merged', attention: { reason: 'error', since: merged.finished_at } },
              { ...draft, epic: 44 },
            ],
            epics: [{ ...epics[0], planner_pane: win.panes[0].id }],
            workspaces: [{ id: 1, owner: { epic: 44 }, phase: 'ready', window_id: win.id }],
          });
        });
        await root(page).getByRole('button', { name: 'Work', exact: true }).tap();
        const row = list(page, 'Open epics').getByRole('button', {
          name: /E44 · 1 of 2 finished · 1 remaining · 1 needs you after merging · planner needs you$/,
        });
        await row.waitFor();
        const shares = async (summary: Locator) => {
          const plot = summary.locator('svg[aria-hidden="true"]');
          assert.deepEqual(await plot.locator('path').evaluateAll((paths) => paths.map((p) => p.dataset.group)), ['finished', 'remaining']);
          const widths = await plot.locator('path').evaluateAll((paths) => paths.map((p) => p.getBoundingClientRect().width));
          assert(Math.abs(widths[0] - widths[1]) < 4);
          assert.equal(await summary.getByRole('progressbar').count(), 0);
        };
        await shares(row);
        await row.tap();
        const header = page.locator('[data-phone-progress]');
        await header.getByText('1 of 2 tasks finished · 1 needs you after merging · 1 remaining · planner needs you', { exact: true }).waitFor();
        await shares(header);
        await page.goBack();
        await root(page).getByRole('button', { name: /^Now/ }).tap();
        await page.waitForURL(url + '/');
      });
      const read = (): Promise<number[]> => page.evaluate(() => JSON.parse(localStorage.getItem('oodi-phone-look')!).finished);
      await step(`${name}: a long list keeps unread news below the fold`, async () => {
        await page.clock.install();
        await page.evaluate(() =>
          localStorage.setItem('oodi-phone-look', JSON.stringify({ at: Date.now() / 1000 - 3600, finished: [] })),
        );
        await page.reload();
        await show(page, 'busy', id);
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { tasks } = useStore.getState();
          useStore.setState({
            tasks: tasks.map((t: TaskView) =>
              t.id >= 100 ? { ...t, phase: 'running', accepted: false, finished_at: null } : t,
            ),
          });
        });
        await settled(page);
        assert.equal(await list(page, 'Running').getByRole('button').count(), 27);
        await page.clock.fastForward(6000);
        assert.deepEqual(await read(), []);
        const news = list(page, /Finished since/);
        // Let the browser deliver intersections before jumping across a dwell deadline.
        const visible = () =>
          news.evaluate(
            (el) =>
              new Promise<boolean>((resolve) => {
                const observer = new IntersectionObserver(([entry]) => {
                  observer.disconnect();
                  resolve(entry.isIntersecting);
                });
                observer.observe(el);
              }),
          );
        await news.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await settled(page);
        assert(await visible());
        await page.clock.fastForward(250);
        await root(page)
          .locator('[data-keep-scroll]')
          .evaluate((el) => (el.scrollTop = 0));
        await settled(page);
        assert(!(await visible()));
        await page.clock.fastForward(1500);
        assert.deepEqual(await read(), [], 'flicking past the rows should leave them unread');
        await news.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await poll(async () => (await read()).length === 2);
      });
      await step(`${name}: read a long title on a small phone on its side`, async () => {
        await page.setViewportSize({ width: 568, height: 320 });
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { tasks } = useStore.getState();
          const merged = tasks.find((task: TaskView) => task.id === 43);
          useStore.setState({
            tasks: [
              {
                ...merged,
                id: 49,
                phase: 'merged',
                finished_at: null,
                title: 'WWWWWW '.repeat(28).trim(),
                attention: { reason: 'error', since: Math.floor(Date.now() / 1000) },
              },
            ],
          });
        });
        const row = list(page, /Finished since/).getByRole('button', { name: /T49 · Merged/ });
        await row.waitFor();
        await list(page, 'Needs you')
          .getByRole('button', { name: /T49 · Error/ })
          .waitFor();
        await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await settled(page);
        const height = await row.evaluate((el) => el.clientHeight);
        const available = await root(page)
          .locator('[data-keep-scroll]')
          .evaluate((el) => el.clientHeight);
        assert(height > 2 * available, 'half the row would never fit');
        await page.clock.fastForward(6000);
        // The intersection report can start the row's one-second timer after the jump.
        await poll(async () => (await read()).includes(49));
        assert.deepEqual(await read(), [49]);
        await page.setViewportSize(sizes[0]);
      });
      const away = async (ms: number) => {
        await page.evaluate(() => {
          Object.defineProperty(document, 'hidden', { configurable: true, value: true });
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await page.clock.setSystemTime(new Date((await page.evaluate(() => Date.now())) + ms));
        await page.evaluate(() => {
          delete (document as { hidden?: unknown }).hidden;
          delete (document as { visibilityState?: unknown }).visibilityState;
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await settled(page);
      };
      await step(`${name}: unread news on a first visit survives a day away`, async () => {
        await page.evaluate(() => {
          localStorage.removeItem('oodi-phone-look');
          localStorage.removeItem('oodi-phone-first');
        });
        await page.reload();
        await show(page, 'news', id);
        await away(25 * 60 * 60 * 1000);
        assert.equal(await page.evaluate(() => localStorage.getItem('oodi-phone-look')), null);
        assert.equal(
          await list(page, /Finished since/)
            .getByRole('button')
            .count(),
          2,
        );
      });
      await step(`${name}: only a read overview advances the next visit, Back keeps this one`, async () => {
        await page.evaluate(() =>
          localStorage.setItem('oodi-phone-look', JSON.stringify({ at: Date.now() / 1000 - 3600, finished: [] })),
        );
        await page.reload();
        await show(page, 'news', id);
        assert.deepEqual(await read(), []);
        await list(page, /Finished since/)
          .getByRole('button', { name: /Compare the two/ })
          .tap();
        await page.waitForURL(/\/tasks\/42$/);
        assert.deepEqual(await read(), []);
        await page.goBack();
        const news = list(page, /Finished since/);
        await news.scrollIntoViewIfNeeded();
        await poll(async () => (await read()).length === 2, { timeout: 12000 });
        assert.equal(await news.getByRole('button').count(), 2);
        await news.getByRole('button', { name: /Compare the two/ }).tap();
        await page.waitForURL(/\/tasks\/42$/);
        await page.goBack();
        await news.waitFor();
        assert.equal(await news.getByRole('button').count(), 2);
        await away(10000);
        assert.equal(await news.getByRole('button').count(), 2);
        await news.getByRole('button', { name: /Compare the two/ }).tap();
        await page.waitForURL(/\/tasks\/42$/);
        await away(20 * 60 * 60 * 1000);
        await page.goBack();
        await heading(page).waitFor();
        await news.waitFor({ state: 'hidden' });
        await root(page).getByRole('button', { name: 'Browse Work' }).waitFor();
        await page.reload();
        await ready(page);
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const [base] = useStore.getState().tasks;
          useStore.setState({
            tasks: [42, 43, 44].map((id) => ({
              ...base,
              id,
              title: `Delivery ${id}`,
              phase: 'done',
              accepted: true,
              finished_at: Math.floor(Date.now() / 1000),
            })),
          });
        });
        await list(page, /Finished since/).waitFor();
        assert.equal(
          await list(page, /Finished since/)
            .getByRole('button')
            .count(),
          1,
        );
        assert.match(await list(page, /Finished since/).innerText(), /Delivery 44/);
        await news.scrollIntoViewIfNeeded();
        await poll(async () => (await read()).includes(44), { timeout: 12000 });
        await away(61000);
        await news.waitFor({ state: 'hidden' });
      });
      await step(`${name}: quiet Now opens Work and remembers its last list`, async () => {
        await page.reload();
        await show(page, 'quiet', id);
        const browse = root(page).getByRole('button', { name: 'Browse Work' });
        await browse.tap();
        await list(page, 'Open epics').waitFor();
        await root(page).getByRole('radio', { name: 'Tasks' }).tap();
        const offers = list(page, 'Not started').getByRole('button', { name: /^Start T/ });
        await poll(async () => (await offers.count()) === 3);
        await root(page).getByRole('button', { name: 'Now', exact: true }).tap();
        await browse.tap();
        await page.waitForURL(url + '/tasks');
        assert.equal(await offers.count(), 3);
        assert.equal(await page.evaluate(() => history.state.idx), 0);
      });
      await step(`${name}: Start runs the draft and accepting the report adds it to Finished`, async () => {
        await page.reload();
        await ready(page);
        mkdirSync(process.env.OODI_TEST_AGENTS!, { recursive: true });
        writeFileSync(path.join(process.env.OODI_TEST_AGENTS!, 'hold-implementer'), '');
        const { id: first } = await post('tasks', {
          title: 'Hold the first launch',
          repo,
          draft: true,
          body: 'Test',
          interface: 'tui',
          implementer: { cli: 'claude', model: null, effort: null },
        });
        await list(page, 'Not started')
          .getByRole('button', { name: `Start T${first}` })
          .tap();
        await list(page, 'Running')
          .getByRole('button', { name: /Hold the first/ })
          .waitFor();
        await list(page, 'Not started')
          .getByRole('button', { name: `Start T${id}` })
          .tap();
        await root(page).getByRole('button', { name: /^Now/ }).tap();
        await page.waitForURL(url + '/');
        const row = list(page, 'Needs you').getByRole('button', { name: /Ready to accept/ });
        await row.waitFor({ timeout: 30000 });
        await row.tap();
        await page.waitForURL(`${url}/tasks/${id}`);
        await post(`tasks/${id}/action`, { type: 'accept', force: false });
        await post(`tasks/${first}/action`, { type: 'cancel' });
        await page.goBack();
        await list(page, /Finished since/)
          .getByRole('button', { name: new RegExp(`T${id} · Accepted`) })
          .waitFor();
      });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
