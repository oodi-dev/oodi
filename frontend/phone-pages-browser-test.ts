/**
 * A phone's pages of a task and an epic: answer, merge, accept, start, and read.
 * `OODI_PAGES_SCREENSHOTS` saves each page at that path prefix.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Browser, Locator, Page } from 'playwright';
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
import type { ChatSnapshot } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const shots = process.env.OODI_PAGES_SCREENSHOTS;
const { OODI_AUTH_TOKEN, OODI_TEST_AGENTS: agents, OODI_TEST_GH: gh } = process.env;
assert(OODI_AUTH_TOKEN && agents && gh, 'run through browser-test-stack.ts');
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

// The fake `gh` serves its pull request.
const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-phone-pages-')));
const origin = path.join(temp, 'web.git');
const originUrl = 'https://github.com/test/web.git';
const repo = path.join(temp, 'web');
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
mkdirSync(origin);
git(origin, 'init', '-q', '--bare', '-b', 'main');
mkdirSync(repo);
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.name', 'Test');
git(repo, 'config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Web\n');
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'Initial');
git(repo, 'remote', 'add', 'origin', originUrl);
git(repo, 'config', `url.${origin}.insteadOf`, originUrl);
git(repo, 'push', '-q', 'origin', 'main');
mkdirSync(agents, { recursive: true });
const REPORT = [
  '# What people type',
  '',
  'The **notification settings** lose text in three places, all of them while a request is on its way.',
  '',
  '- The filter, as it renders again.',
  '- The address, as its check answers.',
  '- The name, when saving fails: `reload()` runs anyway.',
  '',
  '| Field | Lost |',
  '| --- | --- |',
  '| Filter | Always |',
  '',
  ...Array.from({ length: 20 }, (_, i) => `${i + 1}. Keep field ${i + 1} until its request is answered.\n`),
  'The end.',
].join('\n');
writeFileSync(path.join(agents, 'research.md'), REPORT);

type Task = {
  id: number;
  phase: string;
  readiness: string | null;
  accepted: boolean;
  workspace: number;
  implementer_pane: string | null;
  merge_requested_at: number | null;
};
const claude = { cli: 'claude', model: null, effort: null };
const task = (title: string, more: object = {}) =>
  post<{ id: number }>('/tasks', { title, body: 'What to do.', repo, implementer: claude, stages: [], ...more });
const report = { outcome: { type: 'report', accept: 'manual' } };
const taskOf = (id: number) => get<Task>(`/tasks/${id}`);
const readiness = (id: number, wanted: string) =>
  poll(async () => (await taskOf(id)).readiness === wanted, { timeout: 60_000, message: `T${id} isn't ${wanted}` });
const paneOf = (id: number) =>
  poll(async () => (await taskOf(id)).implementer_pane, { timeout: 60_000, message: `T${id} never started` });

const bar = (page: Page) => page.locator('[data-screen-bar]:visible');
const place = (page: Page) => page.locator('[data-place]:visible');
const card = (page: Page) => page.locator('[data-request-card]:visible');
async function checkOutcome(page: Page, title: string, shape: 'success' | 'info', region = page.getByRole('status')) {
  const outcome = region.filter({ hasText: title });
  await outcome.waitFor();
  assert.equal(await outcome.innerText(), title);
  const mark = outcome.locator('[data-state-shape]');
  assert.equal(await mark.getAttribute('data-state-shape'), shape);
  assert.equal(await mark.getAttribute('aria-hidden'), 'true');
}
const press = (page: Page, name: string | RegExp) =>
  page.locator('[data-phone-page]').getByRole('button', { name, exact: true }).tap();
const action = (page: Page, name: string | RegExp) => bar(page).getByRole('button', { name, exact: true });
const at = async (page: Page, pathname: string) => {
  await poll(() => page.url() === url + pathname, { message: () => `at ${page.url()}, not ${pathname}` });
  await settled(page);
};
const go = async (page: Page, pathname: string) => {
  await page.evaluate(async (pathname) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(pathname);
  }, pathname);
  await at(page, pathname);
};
const blocked = (page: Page, pane: string) =>
  waitForAsync(
    page,
    async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore
        .getState()
        .allSessions.some((session: { windows: { panes: { id: string; agent_status: { state: string } }[] }[] }) =>
          session.windows.some((window) =>
            window.panes.some((item) => item.id === pane && item.agent_status.state === 'blocked'),
          ),
        );
    },
    pane,
  );

/** Nothing is cut off but what says so (`line-clamp`), nothing scrolls sideways, and controls take a 44px press. */
async function checkPage(page: Page, where: string) {
  await settled(page);
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) out.push('scrolls sideways');
    const root = document.querySelector('[data-phone-page]')!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement!;
      if (!node.textContent?.trim() || !parent.checkVisibility() || parent.closest('.sr-only, [class*="line-clamp"]'))
        continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      if (!text.width) continue;
      for (let el: Element | null = parent; el && el !== root; el = el.parentElement) {
        const { left, right } = el.getBoundingClientRect();
        const { overflowX } = getComputedStyle(el);
        if (overflowX === 'auto' && el.scrollWidth > el.clientWidth) break;
        if (overflowX !== 'visible' && (text.left < left - 1 || text.right > right + 1)) {
          out.push(`cut off: ${node.textContent}`);
          break;
        }
      }
      if (text.right > innerWidth + 1) out.push(`off the screen: ${node.textContent}`);
    }
    return out;
  });
  assert.deepEqual(problems, [], where);
  assert.deepEqual(
    await touchMisses(page.locator('[data-phone-page]').getByRole('button'), { wide: true }),
    [],
    where,
  );
}

async function look(page: Page, what: string, engine: string) {
  for (const scheme of schemes) {
    await setColorScheme(page, scheme);
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await checkPage(page, `${what} at ${size.width}px, ${scheme}`);
      if (!shots) continue;
      await page.locator('[data-phone-page]').evaluate((el) => {
        for (let node: Element | null = el; node; node = node.parentElement) node.scrollTop = 0;
        for (const node of el.querySelectorAll('*')) node.scrollTop = 0;
      });
      await page.screenshot({ path: `${shots}${what}-${engine}-${size.width}-${scheme}.png` });
    }
    await page.setViewportSize(PORTRAIT);
    await checkContrast(page.locator('[data-phone-page]'), `${what}, ${scheme}`);
  }
}
// A new card takes no press for a moment.
const answerable = (page: Page) =>
  poll(() => card(page).getByRole('button', { name: 'Patch the existing one' }).isEnabled());
const inView = (target: Locator) =>
  target.evaluate((el) => {
    const { top, bottom, left, right } = el.getBoundingClientRect();
    return el.scrollWidth <= el.clientWidth + 1 && left >= 0 && right <= innerWidth && bottom > top;
  });

const browsers: Browser[] = [];
try {
  await post('/sessions', { name: 'homelab' });
  for (const engine of engines) {
    const name = engine.name();
    rmSync(path.join(gh, 'pr'), { recursive: true, force: true });
    mkdirSync(path.join(gh, 'pr'), { recursive: true });
    writeFileSync(path.join(gh, 'pr', 'pass'), '');

    const { id: epic } = await post<{ id: number }>('/epics', {
      title: 'Rebuild the settings on the new design system, page by page',
      repo,
    });
    const { dir } = await get<{ dir: string }>(`/epics/${epic}`);
    mkdirSync(path.join(dir, 'notes'), { recursive: true });
    writeFileSync(path.join(dir, 'index.md'), '# The settings\n\nSee [the fields](notes/fields.md).\n');
    writeFileSync(path.join(dir, 'notes', 'fields.md'), '# The fields\n\nBack to [the start](../index.md).\n');

    rmSync(path.join(agents, 'hold-implementer'), { force: true });
    const pullRequest = { epic, outcome: { type: 'pull_request', merge: 'manual' } };
    const { id: merging } = await task('Move the notification settings to the new fields', pullRequest);
    const { id: reported } = await task('What people type', { ...report, epic });
    const past: number[] = [];
    for (let i = 1; i <= 5; i++) past.push((await task(`Finished ${i}`, { ...report, epic })).id);
    await readiness(merging, 'mergeable');
    for (const id of [reported, ...past]) await readiness(id, 'report');
    for (const id of past) {
      await post(`/tasks/${id}/action`, { type: 'accept', force: true });
      await poll(async () => (await taskOf(id)).accepted, { timeout: 30_000, message: `T${id} wasn't accepted` });
    }
    writeFileSync(path.join(agents, 'hold-implementer'), '');
    const asks = { body: 'Find each field.\n\nAsk before working.', epic };
    const { id: asking } = await task('Find where the notification settings lose what people typed', asks);
    const { id: denied } = await task('Delete what the old settings left behind', { ...report, ...asks });
    const askingPane = await paneOf(asking);
    const deniedPane = await paneOf(denied);
    const drafts: number[] = [];
    for (let i = 1; i <= 7; i++)
      drafts.push((await task(`Draft ${i} of the pages after it`, { epic, draft: true })).id);
    const { id: after } = await task('Remove the old fields once nothing uses them', {
      epic,
      draft: true,
      dependencies: [{ task: drafts[0], on_cancel: 'cancel' }],
    });

    const browser = await launchBrowser(engine);
    browsers.push(browser);
    const context = await browser.newContext({ viewport: PORTRAIT, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // Let live updates overtake the merge or retry reply.
    let holdReply: Promise<void> | null = null;
    await page.routeWebSocket(/\/ws\/control/, (socket) => {
      const server = socket.connectToServer();
      let heldId: string | undefined;
      socket.onMessage((message) => {
        if (!holdReply) return server.send(message);
        const { type, action, request_id } = JSON.parse(String(message));
        if (type === 'task_action' && ['merge', 'retry'].includes(action.type)) heldId = request_id;
        server.send(message);
      });
      server.onMessage(async (message) => {
        if (!heldId) return socket.send(message);
        const { type, request_id } = JSON.parse(String(message));
        if (type === 'command_result' && request_id === heldId) {
          heldId = undefined;
          await holdReply;
        }
        socket.send(message);
      });
    });
    const fetched: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (/^\/api\/tasks\/\d+$/.test(path)) fetched.push(path);
    });
    await signIn(page, `${url}/`);
    // WebKit's scrollbar takes presses at the edge, which an iPhone's doesn't. A toast shows if a merge takes longer.
    await page.addStyleTag({
      content: '[data-keep-scroll] { scrollbar-width: none } ::-webkit-scrollbar, [data-toast-id] { display: none }',
    });
    for (const pane of [askingPane, deniedPane]) await blocked(page, pane);
    const confirm = page.getByRole('alertdialog');

    await step(`${name}: an epic sorts its tasks by what they need`, async () => {
      await go(page, `/epics/${epic}`);
      const names = await page.locator('[data-phone-page] section').evaluateAll((all) => all.map((el) => el.ariaLabel));
      assert.deepEqual(names, ['Needs you', 'Running', 'Can start', 'Waiting for others', 'Finished', 'Details'].filter((title) => title !== 'Running'));
      const needs = page.getByRole('region', { name: 'Needs you' }).locator('[data-phone-task]');
      assert.deepEqual(
        await needs.evaluateAll((all) => all.map((el) => Number((el as HTMLElement).dataset.phoneTask))),
        [asking, denied, merging, reported],
      );
      await page.locator('[data-phone-progress]').getByText('5 of 17 tasks finished · 4 need you · 8 remaining').waitFor();
      await look(page, 'epic', name);
    });

    await step(`${name}: a longer list stays unfolded after Back`, async () => {
      const finished = page.getByRole('region', { name: 'Finished' }).locator('[data-phone-task]');
      assert.equal(await finished.count(), 3);
      await press(page, 'Show 2 more: Finished');
      await poll(async () => (await finished.count()) === 5);
      await finished.last().getByRole('button').tap();
      await at(page, `/tasks/${past[0]}`);
      await place(page).getByText('Accepted').waitFor();
      await look(page, 'finished', name);
      await action(page, /^Back to/).tap();
      await at(page, `/epics/${epic}`);
      assert.equal(await finished.count(), 5);
      assert(await finished.last().evaluate((el) => el.getBoundingClientRect().top < innerHeight));
    });

    await step(`${name}: its docs link to each other`, async () => {
      await page.locator('[data-phone-docs]').getByRole('button').tap();
      await at(page, `/epics/${epic}?docs`);
      await look(page, 'docs', name);
      await press(page, /index\.md/);
      await page.locator('[data-phone-doc]').getByRole('link', { name: 'the fields' }).tap();
      const doc = page.locator('[data-phone-doc]');
      await doc.getByRole('heading', { name: 'The fields' }).waitFor();
      await look(page, 'doc', name);
      await action(page, 'Back to index.md').tap();
      await doc.getByRole('heading', { name: 'The settings' }).waitFor();
      await action(page, 'Back to Docs').tap();
      await action(page, `Back to E${epic}`).tap();
      await at(page, `/epics/${epic}`);
    });

    await step(`${name}: a permission shows its whole command and each choice`, async () => {
      await page.locator(`[data-phone-task="${asking}"]`).getByRole('button').tap();
      await at(page, `/tasks/${asking}`);
      const text = card(page).locator('[data-request-detail]');
      await text.getByText('rm -rf /tmp/reports/notification-settings/old').waitFor();
      assert(await inView(text));
      assert.equal(await bar(page).getByRole('button').count(), 2, 'only Back and Go to while it asks');
      await look(page, 'permission', name);
      await card(page).getByRole('button', { name: 'Allow once' }).tap();
      await card(page).waitFor({ state: 'hidden' });
      await checkOutcome(page, 'Answered.', 'success');
      await look(page, 'answered', name);
    });

    await step(`${name}: Next goes round what needs the user, by its order`, async () => {
      await action(page, `Next: T${denied}`).tap();
      await at(page, `/tasks/${denied}`);
      await card(page).getByRole('button', { name: 'Answer in words' }).tap();
      await card(page).getByRole('textbox').fill('Keep the reports');
      if (shots) await page.screenshot({ path: `${shots}words-${name}.png` });
      await card(page).getByRole('button', { name: 'Deny and send' }).tap();
      // It stops without a report then, so it still needs the user.
      await card(page).getByText('The agent stopped without reporting').waitFor();
      await card(page).getByText('You said: Keep the reports').waitFor();
      await look(page, 'stopped', name);
      await card(page).getByRole('button', { name: 'Remind to report' }).tap();
      await page.locator('[data-phone-report]').getByRole('button').waitFor();
      await action(page, 'Accept').tap();
      await confirm.getByText('removes its worktree, window, and branch').waitFor();
      if (shots) await page.screenshot({ path: `${shots}accept-${name}.png` });
      await confirm.getByRole('button', { name: 'Accept' }).tap();
      await action(page, `Next: T${merging}`).tap();
      await at(page, `/tasks/${merging}`);
      await page.locator('[data-phone-step="merge"]').getByRole('img', { name: 'Ready', exact: true }).waitFor();
      await look(page, 'merge', name);
    });

    await step(`${name}: a task's changes and reports can be read`, async () => {
      await page.locator('[data-phone-changes]').getByRole('button').tap();
      await at(page, `/tasks/${merging}?changes`);
      await page.getByText('1 file changed').waitFor();
      await look(page, 'changes', name);
      await action(page, `Back to T${merging}`).tap();
      await page.locator('[data-phone-step="implement"]').getByRole('button').tap();
      await at(page, `/tasks/${merging}?report=0`);
      await page.locator('[data-phone-report-text]').getByText('Adds hello.txt.').waitFor();
      await action(page, `Back to T${merging}`).tap();
      await at(page, `/tasks/${merging}`);
    });

    const queue = path.join(gh, 'pr', 'queue');
    const mergeStep = page.locator('[data-phone-step="merge"]');
    const checkMergeStep = async (text: string, shape: 'done' | 'error') => {
      await mergeStep.getByText(text, { exact: true }).waitFor({ timeout: 30_000 });
      const mark = mergeStep.getByRole('img', { name: shape === 'done' ? 'Done' : 'Failed', exact: true });
      await mark.waitFor();
      assert.equal(await mark.getAttribute('data-state-shape'), shape);
    };
    const retry = async () => {
      await card(page).getByRole('button', { name: 'Retry' }).tap();
      await confirm.getByRole('button', { name: 'Retry' }).tap();
    };
    const blockCleanup = async (id: number) => {
      const { worktree } = await get<{ worktree: string }>(`/workspaces/${(await taskOf(id)).workspace}`);
      const notes = path.join(worktree, 'notes.txt');
      writeFileSync(notes, 'mine');
      return { notes, worktree };
    };
    const completeQueuedMerge = async (id: number) => {
      writeFileSync(path.join(gh, 'pr', 'state'), 'MERGED\n');
      await poll(async () => (await taskOf(id)).phase === 'done', { timeout: 30_000, message: `T${id} didn't finish` });
      rmSync(path.join(gh, 'pr', 'queued'));
      rmSync(queue);
    };
    const confirmMerge = async () => {
      await action(page, 'Merge').tap();
      await confirm.getByRole('button', { name: 'Merge' }).tap();
    };
    const checkMerged = async (id: number, changes = false) => {
      const result = changes
        ? page.getByRole('heading', { name: 'No changes to show' })
        : place(page).getByText('Merged', { exact: true });
      await result.waitFor({ timeout: 30_000 });
      await at(page, `/tasks/${id}${changes ? '?changes' : ''}`);
      assert.equal(await page.getByText('Asked to merge.').count(), 0);
      assert.equal(await page.locator('[data-phone-outcome], [data-phone-page] [data-status="info"]').count(), 0);
    };
    await step(`${name}: merging asks first and retires the receipt when the queue clears`, async () => {
      // The next one asks once more after its report.
      const reportedPane = await paneOf(reported);
      await post(`/panes/${reportedPane}/prompt`, { prompt: 'four choices', wait: false });
      await blocked(page, reportedPane!);
      await action(page, 'Merge').tap();
      await confirm.getByText('Asks GitHub to merge it').waitFor();
      await confirm.getByRole('button', { name: 'Back' }).tap();
      assert.equal((await taskOf(merging)).merge_requested_at, null);
      writeFileSync(queue, '');
      await confirmMerge();
      await place(page).getByText('Merging', { exact: true }).waitFor();
      await page.locator('[data-phone-step="merge"]').getByText(/^Requested ·/).waitFor();
      await checkOutcome(page, 'Asked to merge.', 'info');
      await look(page, 'task-queued', name);
      rmSync(path.join(gh, 'pr', 'queued'));
      await card(page).getByText(/GitHub dropped the merge/).waitFor({ timeout: 30_000 });
      const retryReply = Promise.withResolvers<void>();
      holdReply = retryReply.promise;
      await retry();
      await readiness(merging, 'mergeable');
      const checkManualMerge = async () => {
        await action(page, 'Merge').waitFor();
        await mergeStep.getByText('Waiting for you to merge').waitFor();
        await at(page, `/tasks/${merging}`);
        assert.equal(await page.getByText(/Retrying/).count(), 0);
      };
      await checkManualMerge();
      assert.equal(await page.locator('[data-phone-outcome]').count(), 0, 'the dropped request stays gone');
      retryReply.resolve();
      holdReply = null;
      await checkManualMerge();
      await page.locator('[data-phone-step="implement"]').getByRole('button').tap();
      await action(page, `Back to T${merging}`).tap();
      await checkManualMerge();
      const mergeReply = Promise.withResolvers<void>();
      holdReply = mergeReply.promise;
      await confirmMerge();
      await mergeStep.getByText(/^Requested ·/).waitFor();
      await at(page, `/tasks/${merging}`);
      assert.equal(await page.locator('[data-phone-outcome]').count(), 0, 'a new merge cannot revive Retry');
      mergeReply.resolve();
      holdReply = null;
      await checkOutcome(page, 'Asked to merge.', 'info');
      const { notes, worktree } = await blockCleanup(merging);
      writeFileSync(path.join(gh, 'pr', 'state'), 'MERGED\n');
      await checkMergeStep('Merged · cleanup blocked', 'done');
      await card(page).getByText(/uncommitted changes/).waitFor();
      await page.getByText(worktree, { exact: true }).waitFor();
      assert.equal(await page.getByText('Asked to merge.').count(), 0);
      await look(page, 'cleanup-blocked', name);
      rmSync(path.join(gh, 'pr', 'queued'));
      rmSync(queue);
      rmSync(notes);
      const release = Promise.withResolvers<void>();
      holdReply = release.promise;
      await retry();
      await checkMergeStep('Merged', 'done');
      await card(page).waitFor({ state: 'hidden' });
      release.resolve();
      await action(page, `Next: T${reported}`).waitFor();
      holdReply = null;
      await checkMerged(merging);
      await page.locator('[data-phone-step="implement"]').getByRole('button').tap();
      await action(page, `Back to T${merging}`).tap();
      await checkMerged(merging);
      await look(page, 'task-merged', name);
      await action(page, `Next: T${reported}`).tap();
      await at(page, `/tasks/${reported}`);
    });

    await step(`${name}: a question is answered in words, and its report read and accepted`, async () => {
      await card(page).getByText('Which approach?').waitFor();
      await answerable(page);
      await look(page, 'question', name);
      await card(page).getByRole('button', { name: 'Answer in words' }).tap();
      await card(page).getByRole('textbox', { name: 'Your answer' }).fill('Whatever reads best');
      await card(page).getByRole('button', { name: 'Send', exact: true }).tap();
      await card(page).waitFor({ state: 'hidden' });
      await page.locator('[data-phone-agent]').getByText('You picked Whatever reads best.').waitFor();
      await look(page, 'accept', name);
      await page.locator('[data-phone-report]').getByRole('button').tap();
      await at(page, `/tasks/${reported}?report`);
      await page.locator('[data-phone-report-text]').getByText('The end.').waitFor();
      await look(page, 'report', name);
    });

    await step(`${name}: an open report survives a failed refresh and follows a replacement`, async () => {
      const text = page.locator('[data-phone-report-text]');
      const path = `**/api/tasks/${reported}`;
      const refresh = (version: string, reportId?: string) => page.evaluate(async ({ id, version, reportId }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const task = useStore.getState().tasks.find(t => t.id === id);
        const previous = task.steps[task.report_step].report_id;
        useStore.setState(({ tasks }) => ({
          tasks: tasks.map(t => t.id !== id ? t : {
            ...t, detail_version: version,
            steps: t.steps.map((s, i) => reportId && i === t.report_step ? { ...s, report_id: reportId } : s),
          }),
        }));
        return previous;
      }, { id: reported, version, reportId });
      await page.route(path, route => route.fulfill({ status: 503 }), { times: 1 });
      const original = await refresh('refresh');
      const retry = page.getByRole('button', { name: 'Retry loading details' });
      await retry.waitFor();
      assert(await text.getByText('The end.').isVisible());
      assert(await action(page, 'Accept').isVisible());
      const retried = page.waitForResponse(path);
      await retry.tap();
      assert((await retried).ok());
      await retry.waitFor({ state: 'hidden' });
      const release = Promise.withResolvers<void>();
      await page.route(path, async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.steps[0].report.summary = 'Replacement report.';
        await release.promise;
        await route.fulfill({ response, json: data });
      }, { times: 1 });
      await refresh('replacement', 'new');
      await page.getByText('Updating reports…').waitFor();
      assert.equal(await text.count(), 0);
      assert.equal(await action(page, 'Accept').count(), 0);
      release.resolve();
      await text.getByText('Replacement report.').waitFor();
      await action(page, 'Accept').waitFor();
      await refresh('restored', original);
      await text.getByText('The end.').waitFor();
      await action(page, 'Accept').tap();
      await confirm.getByRole('button', { name: 'Accept' }).tap();
      await checkOutcome(page, 'Accepted. Nothing else needs you.', 'success');
      // The round has replaced its own places.
      await action(page, `Back to T${reported}`).tap();
      await action(page, `Back to E${epic}`).tap();
      await at(page, `/epics/${epic}`);
    });

    await step(`${name}: a chat and the terminal are a tap away`, async () => {
      await go(page, `/tasks/${asking}`);
      await page.locator('[data-phone-shell]').getByText('$').waitFor();
      await action(page, 'Message agent').tap();
      await page.locator(`[data-chat-pane="${askingPane}"]:visible`).waitFor();
      await settled(page);
      await action(page, `Back to T${asking}`).tap();
      await page.locator('[data-phone-shell]').getByRole('button').tap();
      await page.locator('[data-pane-terminal]:visible').waitFor();
      // The window can still show its chat, with a bar of its own.
      await action(page, 'Type').waitFor();
      await action(page, `Back to T${asking}`).tap();
      await at(page, `/tasks/${asking}`);
    });

    await step(`${name}: having oodi merge asks first`, async () => {
      const merge = async () => (await get<{ outcome: { merge: string } }>(`/tasks/${asking}`)).outcome.merge;
      const choose = async () => {
        await press(page, 'More actions');
        await settled(page);
        await page.getByRole('menuitemradio', { name: 'Merge without waiting for checks' }).tap();
        await confirm.getByText('Checks may fail after the merge').waitFor();
      };
      await choose();
      await confirm.getByRole('button', { name: 'Back' }).tap();
      await confirm.waitFor({ state: 'hidden' });
      assert.equal(await merge(), 'manual');
      await choose();
      await confirm.getByRole('button', { name: 'Merge without checks' }).tap();
      await poll(async () => (await merge()) === 'auto_unchecked');
    });

    await step(`${name}: canceling is out of the way and asks first`, async () => {
      await press(page, 'More actions');
      await settled(page);
      if (shots) {
        // absence: WebKit paints the sheet's rows late, and nothing says when. Only for the picture.
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${shots}more-${name}.png` });
      }
      await page.getByRole('menuitem', { name: 'Cancel task' }).tap();
      await confirm.getByText('Stops its agents.').waitFor();
      await confirm.getByRole('button', { name: 'Cancel task' }).tap();
      await poll(async () => (await taskOf(asking)).phase === 'canceled');
      await place(page).getByText('Canceled').waitFor();
      await go(page, `/tasks/${merging}`);
      await place(page).getByText('Merged').waitFor({ timeout: 30_000 });
    });

    await step(`${name}: a draft starts from its epic or its page`, async () => {
      assert(!fetched.includes(`/api/tasks/${after}`), 'lists did not fetch draft text');
      await go(page, `/tasks/${after}`);
      await page.getByText('What to do.', { exact: true }).waitFor();
      await post(`/tasks/${after}/action`, {
        type: 'update_draft',
        request: { title: 'Remove the old fields once nothing uses them', body: 'Updated description.', repo, implementer: claude, stages: [] },
      });
      await page.getByText('Updated description.', { exact: true }).waitFor();
      await page.getByRole('region', { name: 'Waits for' }).getByText('Draft 1 of the pages after it').waitFor();
      await look(page, 'draft', name);
      await go(page, `/epics/${epic}`);
      await press(page, `Start T${drafts[1]}`);
      await poll(async () => (await taskOf(drafts[1])).phase !== 'draft');
      await go(page, `/tasks/${drafts[0]}`);
      await action(page, 'Start').tap();
      await poll(async () => (await taskOf(drafts[0])).phase !== 'draft');
      await action(page, 'Message agent').waitFor({ timeout: 30_000 });
      await look(page, 'running', name);
    });

    await step(`${name}: the epic session is in Details and Kill session is under More`, async () => {
      await go(page, `/epics/${epic}`);
      await page.setViewportSize(SMALL);
      await post(`/epics/${epic}/action`, { type: 'open_doc', doc: 'index.md' });
      const link = page.getByRole('button', { name: `Session E${epic} 1 window` });
      await link.waitFor();
      await press(page, 'More actions');
      await page.getByRole('menuitem', { name: 'Kill session' }).tap();
      await link.waitFor({ state: 'detached' });
      await page.setViewportSize(PORTRAIT);
    });

    await step(`${name}: closing an epic asks first, in reach on a small phone`, async () => {
      await go(page, `/epics/${epic}`);
      await page.setViewportSize(SMALL);
      await press(page, 'More actions');
      await page.getByRole('menuitem', { name: 'Close epic' }).tap();
      const close = confirm.getByRole('button', { name: 'Close epic' });
      assert(await close.isDisabled(), 'its tasks are still open');
      await confirm.getByRole('checkbox', { name: /^Cancel \d+ unfinished tasks$/ }).tap();
      await settled(page);
      assert(await close.isEnabled());
      const box = (await close.boundingBox())!;
      assert(box.x >= 0 && box.x + box.width <= SMALL.width && box.y + box.height <= SMALL.height, JSON.stringify(box));
      await confirm.getByRole('button', { name: 'Back' }).tap();
      await confirm.waitFor({ state: 'hidden' });
      assert.equal((await get<{ state: string }>(`/epics/${epic}`)).state, 'open');
      await page.setViewportSize(PORTRAIT);
      // Else they need the user in the next engine's round.
      for (const id of drafts.slice(0, 2)) await post(`/tasks/${id}/action`, { type: 'cancel', force: true });
    });

    await step(`${name}: a planner's last words show, and its question is answered`, async () => {
      const { id: planned } = await post<{ id: number }>('/epics', {
        title: 'Move the terminals over',
        repo,
        planner: true,
        agent: 'claude',
      });
      await go(page, `/epics/${planned}`);
      const words = page.locator('[data-phone-planner]');
      await words.waitFor({ timeout: 30_000 });
      const pane = await poll(async () => (await get<{ planner_pane: string | null }>(`/epics/${planned}`)).planner_pane);
      // The pane can appear before its chat host attaches. Wait for the planner's first turn.
      await poll(
        async () => {
          const response = await fetch(`${url}/api/panes/${pane}/chat`, { headers });
          if (response.status === 409) return false;
          assert(response.ok, `E${planned} planner chat: HTTP ${response.status}`);
          const { live, state } = (await response.json()) as ChatSnapshot;
          assert(!state.start_failure, state.start_failure?.message);
          if (!state.last_turn) return false;
          assert.equal(state.last_turn.reason, 'done', state.last_turn.message ?? undefined);
          return live && !state.running;
        },
        { timeout: 30_000, message: `E${planned} planner chat in ${pane} never became ready` },
      );
      await post(`/panes/${pane}/prompt`, { prompt: 'Say something', wait: false });
      await words.getByText('Say something').waitFor();
      await look(page, 'planner', name);
      await action(page, 'Message planner').tap();
      await page.locator('[data-chat-pane]:visible').waitFor();
      await action(page, `Back to E${planned}`).tap();
      await at(page, `/epics/${planned}`);
      await post(`/panes/${pane}/prompt`, { prompt: 'four choices', wait: false });
      await card(page).getByText('Which approach?').waitFor();
      await answerable(page);
      await look(page, 'planner-asks', name);
      await card(page).getByRole('button', { name: 'Patch the existing one' }).tap();
      await words.getByText('You picked Patch the existing one.').waitFor();
      await checkOutcome(page, 'Answered. Nothing else needs you.', 'success');
    });

    rmSync(path.join(agents, 'hold-implementer'), { force: true });
    const { id: next } = await task('Review the new fields', report);
    await readiness(next, 'report');
    await step(`${name}: Changes clears the queued banner and keeps Next`, async () => {
      const { id } = await task('Update the notification fields', pullRequest);
      await readiness(id, 'mergeable');
      await go(page, `/tasks/${id}?changes`);
      await page.getByText('1 file changed').waitFor();
      writeFileSync(queue, '');
      await confirmMerge();
      await checkOutcome(page, 'Asked to merge.', 'info', page.locator('[data-phone-page] [data-status="info"]'));
      await look(page, 'changes-queued', name);
      await completeQueuedMerge(id);
      await checkMerged(id, true);
      await action(page, `Next: T${next}`).waitFor();
      await look(page, 'changes-merged', name);
    });

    for (const changes of [false, true]) {
      await step(`${name}: a late reply after an immediate merge on ${changes ? 'Changes' : 'Task'}`, async () => {
        const { id } = await task('Save the new fields', pullRequest);
        await readiness(id, 'mergeable');
        await go(page, `/tasks/${id}${changes ? '?changes' : ''}`);
        const release = Promise.withResolvers<void>();
        holdReply = release.promise;
        await confirmMerge();
        await checkMerged(id, changes);
        assert.equal(await action(page, `Next: T${next}`).count(), 0);
        release.resolve();
        await action(page, `Next: T${next}`).waitFor();
        holdReply = null;
        await checkMerged(id, changes);
      });
    }
    await post(`/tasks/${next}/action`, { type: 'accept', force: true });
    await step(`${name}: a refused merge fails, then cleanup retry finishes without a receipt`, async () => {
      const refusal = path.join(gh, 'pr', 'refuse');
      writeFileSync(refusal, '');
      const { id } = await task('Finish the settings', { epic, outcome: { type: 'pull_request', merge: 'auto_unchecked' } });
      await readiness(id, 'merge_failed');
      await go(page, `/tasks/${id}`);
      await checkMergeStep('Waiting for you', 'error');
      await card(page).getByText(/base branch policy prohibits/).waitFor();
      const { notes } = await blockCleanup(id);
      rmSync(refusal);
      await retry();
      await checkMergeStep('Merged · cleanup blocked', 'done');
      assert.equal(await page.getByText(/Retrying/).count(), 0);
      rmSync(notes);
      await retry();
      await checkMergeStep('Merged', 'done');
      await checkMerged(id);
      assert.equal(await page.getByText(/Retrying/).count(), 0);
    });
    await page.close();
    assert.deepEqual(errors, []);
  }
  console.log('PASS phone pages');
} catch (error) {
  const pages = shots ? browsers.flatMap((browser) => browser.contexts().flatMap((context) => context.pages())) : [];
  for (const [i, page] of pages.entries()) await page.screenshot({ path: `${shots}failed-${browsers[0].browserType().name()}-${i}.png` }).catch(() => {});
  throw error;
} finally {
  await Promise.allSettled(browsers.map((browser) => browser.close()));
  rmSync(temp, { recursive: true, force: true });
}
