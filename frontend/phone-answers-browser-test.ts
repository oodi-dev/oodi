/** What a phone's epic and task pages do when agents, tasks, and connections change under the user's finger. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright';
import { engines, launchBrowser, poll, settled, signIn, step, waitForAsync } from './browser-test-utils';
import { checkAgents } from './phone-agent-checks';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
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

const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-phone-answers-')));
const repo = path.join(temp, 'web');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args]);
git('init', '-q', '-b', 'main');
git('commit', '--allow-empty', '-qm', 'Initial');
mkdirSync(agents, { recursive: true });
writeFileSync(path.join(agents, 'research.md'), '# Complete research\n\nAll of it.\n');

type Task = {
  phase: string;
  readiness: string | null;
  accepted: boolean;
  workspace: number;
  outcome: { accept?: string };
  steps: { pane_id: string | null; report: object | null }[];
};
const claude = { cli: 'claude', model: null, effort: null };
const task = async (title: string, more: object = {}) =>
  (
    await post<{ id: number }>('/tasks', {
      title,
      body: 'What to do.',
      repo,
      implementer: claude,
      stages: [],
      outcome: { type: 'report', accept: 'manual' },
      ...more,
    })
  ).id;
const taskOf = (id: number) => get<Task>(`/tasks/${id}`);
const act = (id: number, action: object) => post(`/tasks/${id}/action`, action);
const prompt = (pane: string, words: string) => post(`/panes/${pane}/prompt`, { prompt: words, wait: false });

const bar = (page: Page) => page.locator('[data-screen-bar]:visible');
const action = (page: Page, name: string | RegExp) => bar(page).getByRole('button', { name, exact: true });
const place = (page: Page) => page.locator('[data-place]:visible');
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
const more = async (page: Page, item: string) => {
  await page.locator('[data-phone-page]').getByRole('button', { name: 'More actions' }).tap();
  await settled(page);
  await page
    .getByRole('menuitem', { name: item })
    .or(page.getByRole('menuitemradio', { name: item }))
    .tap();
};
/** Waits until the page knows of these tasks as `phase`, or of none for null. */
const knows = (page: Page, id: number, phase: string | null) =>
  waitForAsync(
    page,
    async ([id, phase]) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const task = useStore.getState().tasks.find((item: { id: number }) => item.id === id);
      return (task?.phase ?? null) === phase;
    },
    [id, phase] as const,
  );
const finger = (page: Page, type: 'pointerdown' | 'pointerup') =>
  page.evaluate((type) => void window.dispatchEvent(new PointerEvent(type)), type);

const browsers: Browser[] = [];
try {
  const homelab = await post<{ pane_id: string }>('/sessions', { name: 'homelab' });
  await post(`/panes/${homelab.pane_id}/split`, { direction: 'right' });
  for (const engine of engines) {
    const name = engine.name();
    const { id: epic } = await post<{ id: number }>('/epics', { title: 'Rebuild the settings', repo });
    const reviewed = await task('What people type', {
      epic,
      body: 'Ask before working.',
      // It stops for the user, rather than being reminded.
      reviewer_questions: 'ask',
      stages: [{ reviewer: claude, fixer: 'implementer' }],
    });

    const browser = await launchBrowser(engine);
    browsers.push(browser);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    // What becomes of a prompt, and of the connection.
    let chat: 'through' | 'refuse' | 'drop' | 'down' = 'through';
    await page.routeWebSocket(/\/ws\/chat\//, (socket) => {
      if (chat === 'down') return void socket.close();
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        if (chat === 'through' || JSON.parse(String(message)).type !== 'prompt') return server.send(message);
        if (chat === 'refuse') return socket.send(JSON.stringify({ type: 'error', message: 'Not now' }));
        chat = 'down';
        void socket.close();
        void server.close();
      });
    });
    // An epic's deletion on its way. Never sent, as it moves a folder to this computer's trash.
    let reply: (() => void) | null = null;
    // The sessions can be behind an agent's chat.
    let behind = 0;
    await page.routeWebSocket(/\/ws\/control/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        const { type, action, request_id } = JSON.parse(String(message));
        if (type !== 'epic_action' || action.type !== 'delete') return server.send(message);
        reply = () => socket.send(JSON.stringify({ type: 'command_result', request_id, error: null }));
      });
      server.onMessage((message) => {
        if (behind) setTimeout(() => socket.send(message), behind);
        else socket.send(message);
      });
    });
    await signIn(page, `${url}/`);
    await place(page).waitFor();
    await page.addStyleTag({ content: '::-webkit-scrollbar, [data-toast-id] { display: none }' });
    const confirm = page.getByRole('alertdialog');
    const permission = page.getByRole('region', { name: 'Permission' });
    const stop = page.getByRole('region', { name: /^The agent stopped without reporting/ });
    const words = async (text: string) => {
      const open = stop.getByRole('button', { name: 'Answer in words' });
      await poll(async () => (await stop.getByRole('textbox').isVisible()) || (await open.isEnabled()));
      if (!(await stop.getByRole('textbox').isVisible())) await open.tap();
      await stop.getByRole('textbox').fill(text);
      await stop.getByRole('button', { name: 'Send', exact: true }).tap();
    };
    const heard = (text: string) =>
      readFileSync(path.join(agents, 'chat-claude.log'), 'utf8')
        .split('\n')
        .filter((line) => line.includes(text)).length;

    await step(`${name}: a long permission opens the chat from Agents`, async () => {
      await go(page, '/live');
      const row = page.getByRole('listitem').filter({ hasText: 'What people type' });
      await row.getByText(/^Bash/).waitFor();
      assert.equal(await row.getByRole('button').count(), 1);
      await row.getByRole('button').tap();
      await page.locator('[data-chat-requests]').getByRole('button', { name: 'Allow once' }).waitFor();
      await action(page, 'Back to Agents').tap();
      await at(page, '/live');
    });
    await checkAgents(page, name, (await taskOf(reviewed)).steps[0].pane_id!, homelab.pane_id);

    await step(`${name}: words to a stopped agent can be sent again until they arrive`, async () => {
      await go(page, `/epics/${epic}`);
      await page.locator(`[data-phone-task="${reviewed}"]`).getByRole('button').tap();
      await at(page, `/tasks/${reviewed}`);
      const mark = permission.locator('[data-state-shape]');
      assert.equal(await mark.getAttribute('data-state-shape'), 'attention');
      assert.equal(await mark.getAttribute('aria-hidden'), 'true');
      await permission.getByRole('button', { name: 'Allow once' }).tap();
      await place(page).getByText('Needs you').waitFor();
      // The reviewer asks as well.
      await poll(async () => (await taskOf(reviewed)).steps.length === 2, { timeout: 60_000 });
      await permission.getByRole('button', { name: 'Deny', exact: true }).tap();
      await stop.waitFor();

      assert.equal(await stop.locator('[data-state-shape]').getAttribute('data-state-shape'), 'attention');
      chat = 'refuse';
      await words(`Refused ${name}`);
      await stop.getByText('It didn’t reach the agent. Send it again.').waitFor();
      assert.equal(await stop.getByRole('textbox').inputValue(), `Refused ${name}`);
      assert(await stop.getByRole('button', { name: 'Restart step' }).isEnabled());
      assert(await stop.getByRole('button', { name: 'Mark step done' }).isEnabled());

      chat = 'drop';
      await words(`Lost ${name}`);
      await stop.getByText('You can send it again once it is connected.').waitFor();
      assert(await stop.getByRole('button', { name: 'Send', exact: true }).isDisabled());
      assert(await stop.getByRole('button', { name: 'Restart step' }).isEnabled());
      assert.equal(await page.locator('[data-phone-outcome]').count(), 0, 'nothing was answered');
      chat = 'through';
      const send = stop.getByRole('button', { name: 'Send', exact: true });
      await poll(() => send.isEnabled());
      assert.equal(await stop.getByRole('textbox').inputValue(), `Lost ${name}`);
      await send.tap();
      await stop.getByText(`You said: Lost ${name}`).waitFor();
      assert.equal(await stop.getByRole('textbox').count(), 0);
      assert.equal(heard(`Refused ${name}`), 0);
    });

    const [first, second] = (await taskOf(reviewed)).steps.map((item) => item.pane_id!);
    await step(`${name}: each agent gets the answer from its own card`, async () => {
      await prompt(first, 'four choices');
      const question = page.getByRole('region', { name: 'Question' });
      await question.getByText('Which approach?').waitFor();
      await words(`Only the reviewer ${name}`);
      // The one that asks can't have said it.
      await stop.getByText(`You said: Only the reviewer ${name}`).waitFor();
      assert.notEqual(first, second);
      await question.getByRole('button', { name: 'Skip' }).tap();
      await question.waitFor({ state: 'hidden' });
    });

    await step(`${name}: another agent's question waits while one is answered`, async () => {
      const question = page.getByRole('region', { name: 'Question' });
      await prompt(second, 'four choices');
      await question.getByRole('button', { name: 'Answer in words' }).tap();
      const text = question.getByRole('textbox');
      await text.fill('Half a sent');
      // The researcher's window comes first.
      await prompt(first, 'question');
      await question.getByText('1 more after this').waitFor();
      assert.equal(await text.inputValue(), 'Half a sent');
      await text.fill('Half a sentence');
      await question.getByRole('button', { name: 'Send', exact: true }).tap();
      await question.getByText('Which color?').waitFor();
      await question.getByRole('button', { name: 'Blue' }).tap();
      await question.waitFor({ state: 'hidden' });
      await stop.getByText('You picked Half a sentence.').waitFor();
    });

    await step(`${name}: a second tap doesn't answer the next request`, async () => {
      // Taps each request the moment it can be, as a finger on its way down.
      await page.evaluate(() => {
        const taps: Record<string, boolean> = {};
        Object.assign(window, { taps });
        const tap = () => {
          // The chat we opened can still be mounted behind the task.
          for (const card of document.querySelectorAll('[data-phone-page] [aria-label="Permission"]')) {
            const command = card.querySelector('[data-request-text]')?.textContent ?? '';
            const allow = [...card.querySelectorAll('button')].find((button) => button.textContent === 'Allow once');
            if (!allow || !command || command in taps) continue;
            taps[command] = !allow.disabled && allow.getAttribute('aria-disabled') !== 'true';
            allow.click();
          }
        };
        new MutationObserver(tap).observe(document.body, { subtree: true, childList: true });
      });
      // The page follows this one's chat, so its request is there before the pane counts as blocked.
      behind = 300;
      await prompt(second, 'ask twice');
      await permission.getByText('ls first').waitFor();
      await permission.getByRole('button', { name: 'Allow once' }).tap();
      await permission.getByText('ls second').waitFor();
      const taps = await page.evaluate(() => (window as unknown as { taps: Record<string, boolean> }).taps);
      assert.deepEqual(Object.values(taps), [false, false], JSON.stringify(taps));
      await permission.getByRole('button', { name: 'Allow once' }).tap();
      await permission.waitFor({ state: 'hidden' });
      await stop.waitFor();
      behind = 0;
    });

    await step(`${name}: the report under Accept is the one it accepts`, async () => {
      await stop.getByRole('button', { name: 'Mark step done' }).tap();
      await confirm.getByRole('button', { name: 'Mark done' }).tap();
      await poll(async () => (await taskOf(reviewed)).readiness === 'report');
      const row = page.locator('[data-phone-report]');
      await row.getByText('All of it.').waitFor();
      await row.getByRole('button').tap();
      await at(page, `/tasks/${reviewed}?report`);
      await page.locator('[data-phone-report-text]').getByText('All of it.').waitFor();
      await action(page, 'Accept').waitFor();
      await action(page, `Back to T${reviewed}`).tap();
      await at(page, `/tasks/${reviewed}`);
    });

    await step(`${name}: accepting by itself asks first`, async () => {
      await more(page, 'Accept once the work is done');
      await confirm.getByText('can be right away').waitFor();
      await confirm.getByRole('button', { name: 'Back' }).tap();
      await confirm.waitFor({ state: 'hidden' });
      const { outcome, readiness } = await taskOf(reviewed);
      assert.deepEqual([outcome.accept, readiness], ['manual', 'report']);
    });

    // Something to lose, so accepting asks again.
    const { worktree } = await get<{ worktree: string }>(`/workspaces/${(await taskOf(reviewed)).workspace}`);
    writeFileSync(path.join(worktree, 'notes.txt'), 'Not committed\n');
    await step(`${name}: a late refusal says so where the user is by then`, async () => {
      let answer = () => {};
      const pressed = new Promise<void>((resolve) => {
        void page.route(`**/api/tasks/${reviewed}/action`, async (route) => {
          await new Promise<void>((go) => {
            answer = go;
            resolve();
          });
          await route.continue();
        });
      });
      await action(page, 'Accept').tap();
      await confirm.getByRole('button', { name: 'Accept' }).tap();
      await pressed;
      await action(page, `Back to E${epic}`).tap();
      await at(page, `/epics/${epic}`);
      answer();
      await page.locator('[data-toast-id]').getByText(`Task T${reviewed}:`).first().waitFor({ state: 'attached' });
      assert.equal(await confirm.count(), 0);
      await page.unroute(`**/api/tasks/${reviewed}/action`);
    });

    await step(
      `${name}: discarding work to accept goes on, to an agent beside others, and Back leaves the round`,
      async () => {
        await post('/chats', { agent: 'claude', pane_id: homelab.pane_id, prompt: 'four choices' });
        await page.locator(`[data-phone-task="${reviewed}"]`).getByRole('button').tap();
        await at(page, `/tasks/${reviewed}`);
        await action(page, 'Accept').tap();
        await confirm.getByRole('button', { name: 'Accept' }).tap();
        await confirm.getByText('notes.txt').waitFor();
        await confirm.getByRole('button', { name: 'Discard and accept' }).tap();
        await page.getByText('Accepted.', { exact: true }).waitFor();
        assert((await taskOf(reviewed)).accepted);
        await place(page).getByText('Accepted').waitFor();
        await action(page, /^Next: /).tap();
        const agent = page.locator('[data-chat-pane]:visible');
        await agent.getByRole('region', { name: 'Question' }).waitFor();
        assert.match(new URL(page.url()).pathname, /^\/s\/homelab\/w\//);
        await agent.getByRole('button', { name: 'Patch the existing one' }).tap();
        await agent.getByText('You picked Patch the existing one.').waitFor();
        await page.goBack();
        await at(page, `/epics/${epic}`);
      },
    );

    const drafts = [
      await task('First draft', { epic, draft: true }),
      await task('Second draft', { epic, draft: true }),
    ];
    await step(`${name}: what is confirmed is what was read`, async () => {
      for (const id of drafts) await knows(page, id, 'draft');
      for (const [item, title] of [
        ['Start all drafts', /Start all \d drafts/],
        ['Cancel all tasks', /^Cancel E\d+'s tasks/],
      ] as const) {
        await more(page, item);
        await confirm.getByText(title).waitFor();
        await finger(page, 'pointerdown');
        const id = await task('Unseen draft', { epic, draft: true });
        await knows(page, id, 'draft');
        // The finger is still down.
        await confirm.waitFor({ state: 'hidden' });
        assert.equal(await page.locator(`[data-phone-task="${id}"]`).count(), 0, 'the rows keep still');
        await finger(page, 'pointerup');
        await page.locator(`[data-phone-task="${id}"]`).waitFor();
        for (const draft of [...drafts, id]) assert.equal((await taskOf(draft)).phase, 'draft');
        await act(id, { type: 'delete' });
        await knows(page, id, null);
      }
    });

    await step(`${name}: a draft that is gone doesn't start`, async () => {
      const start = page.getByRole('button', { name: `Start T${drafts[1]}`, exact: true });
      await start.waitFor();
      await finger(page, 'pointerdown');
      await act(drafts[1], { type: 'delete' });
      await knows(page, drafts[1], null);
      const toasts = await page.locator('[data-toast-id]').count();
      await start.tap();
      await start.waitFor({ state: 'detached' });
      await settled(page);
      assert.equal(await page.locator('[data-toast-id]').count(), toasts, 'nothing was sent to be refused');
    });

    await step(`${name}: a page says how its task ended`, async () => {
      const ended = await task('Ended early', { epic });
      const after = await task('Goes with it', { epic, dependencies: [{ task: drafts[0], on_cancel: 'cancel' }] });
      await poll(async () => (await taskOf(ended)).readiness === 'report', { timeout: 60_000 });
      await act(ended, { type: 'clean_up', keep_branch: true, programs: [] });
      await go(page, `/tasks/${ended}`);
      await place(page).getByText('Ended without acceptance').waitFor();
      await act(drafts[0], { type: 'delete' });
      await go(page, `/tasks/${after}`);
      await place(page).getByText('Canceled').waitFor();
      await page.locator('[data-phone-cancel-reason]').getByText(`T${drafts[0]}`).waitFor();
      await go(page, `/tasks/${reviewed}`);
      await place(page).getByText('Accepted').waitFor();
    });

    await step(`${name}: a page says what its task waits for`, async () => {
      // The fake agent's title for one that hits its limit for an hour.
      const paused = await task('Switch CLI', { epic, outcome: { type: 'pull_request', merge: 'manual' } });
      await go(page, `/tasks/${paused}`);
      await page
        .locator('[data-phone-status]')
        .getByText('Usage limit reached · resumes at')
        .waitFor({ timeout: 30_000 });
      await act(paused, { type: 'cancel' });
      await place(page).getByText('Canceled').waitFor();
      assert.equal(await page.locator('[data-phone-status]').count(), 0);
    });

    await step(`${name}: a late reply doesn't move the user from where they went`, async () => {
      const { id: empty } = await post<{ id: number }>('/epics', { title: 'Nothing here', repo });
      const kept = await task('Read meanwhile', { draft: true });
      await go(page, `/epics/${epic}`);
      await go(page, `/epics/${empty}`);
      await more(page, 'Delete epic');
      await confirm.getByRole('button', { name: 'Delete' }).tap();
      await poll(() => reply !== null);
      await page.goBack();
      await at(page, `/epics/${epic}`);
      await go(page, `/tasks/${kept}`);
      reply!();
      await settled(page);
      await at(page, `/tasks/${kept}`);
      // Stayed for, it leaves.
      await more(page, 'Delete');
      await confirm.getByRole('button', { name: 'Delete' }).tap();
      await at(page, `/epics/${epic}`);
    });
    await page.close();
    assert.deepEqual(errors, []);
  }
  console.log('PASS phone answers');
} catch (error) {
  const pages = browsers.flatMap((browser) => browser.contexts().flatMap((context) => context.pages()));
  for (const page of pages)
    console.log(
      await page
        .locator('[data-phone-page]')
        .innerText()
        .catch(() => 'no page'),
    );
  throw error;
} finally {
  await Promise.allSettled(browsers.map((browser) => browser.close()));
  rmSync(temp, { recursive: true, force: true });
}
