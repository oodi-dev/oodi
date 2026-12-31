/** `[tasks] max-active`, and steps held by plan limits. Run with `bun browser-test-stack.ts task-slots-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright';
import type { EpicView, TaskView } from './src/generated/protocol';
import { launchBrowser, poll, pressKey, settled, signIn, step, testBinary, writeConfig } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const agents = process.env.OODI_TEST_AGENTS;
const gh = process.env.OODI_TEST_GH;
const shots = process.env.OODI_SLOTS_SCREENSHOTS;
assert(agents && gh, 'OODI_TEST_AGENTS and OODI_TEST_GH are required (run through browser-test-stack.ts)');

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-task-slots-test-')));
const origin = path.join(parent, 'hello.git');
const originUrl = 'https://github.com/test/hello.git';
const repo = path.join(parent, 'hello');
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
git(repo, 'commit', '-q', '--allow-empty', '-m', 'Initial');
git(repo, 'remote', 'add', 'origin', originUrl);
git(repo, 'config', `url.${origin}.insteadOf`, originUrl);
git(repo, 'push', '-q', 'origin', 'main');
mkdirSync(path.join(gh, 'pr'), { recursive: true });
mkdirSync(agents, { recursive: true });
const limit = (lines: string) => writeConfig(`[tasks]\ninterface = "tui"\n${lines}`);
limit('max-active = 1\n');

const headers = { Authorization: `Bearer ${process.env.OODI_AUTH_TOKEN}`, 'Content-Type': 'application/json' };
async function rest<T>(route: string, body?: object): Promise<T> {
  const init = body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers };
  const response = await fetch(`${url}${route}`, init);
  const text = await response.text();
  assert(response.ok, `${route}: ${response.status} ${text}`);
  return (text && text !== 'ok' ? JSON.parse(text) : null) as T;
}
type Listed = Pick<TaskView, 'id' | 'phase' | 'attention' | 'queued' | 'queue_position' | 'limit_wait'> & {
  state: string;
  slots: { active: number; limit: number } | null;
};
const list = () => rest<Listed[]>('/api/tasks');
const reaches = (id: number, check: (task: Listed) => boolean) => {
  let last: Listed | undefined;
  return poll(
    async () => {
      last = (await list()).find((task) => task.id === id);
      return last && check(last) ? last : undefined;
    },
    { timeout: 30_000, interval: 100, message: `task T${id} never got there` },
  ).catch((error) => {
    throw new Error(`${error.message}: ${JSON.stringify(last)}`);
  });
};
const create = async (title: string, epic?: number, cli = 'claude') => {
  const { id } = await rest<{ id: number }>('/api/tasks', {
    title,
    body: 'Say hello.',
    repo,
    implementer: { cli },
    stages: [],
    outcome: { type: 'pull_request', merge: 'auto' },
    epic,
  });
  return id;
};
const hold = path.join(agents, 'hold-implementer');
const pending = path.join(gh, 'pr', 'pending');

const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  const notified: string[] = [];
  const watch = (target: Page) => {
    target.on('pageerror', (error) => errors.push(error.message));
    target.on('websocket', (socket) =>
      socket.on('framereceived', ({ payload }) => {
        if (typeof payload !== 'string' || !payload.includes('"notification"')) return;
        const msg = JSON.parse(payload);
        if (msg.type === 'notification') notified.push(msg.title);
      }),
    );
  };
  watch(page);
  const limitReads: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/agent-limits')) limitReads.push(request.url());
  });
  const shot = async (target: Page, name: string) => {
    if (shots) await target.screenshot({ path: path.join(shots, `${name}.png`) });
  };
  const fits = async (target: Page) =>
    assert(
      await target.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
      'nothing runs off the side',
    );
  await signIn(page, `${url}/tasks`);
  // The limit applies once the server has read the config.
  await poll(async () => (await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().taskSlots?.limit;
  })) === 1, { timeout: 10_000, message: 'max-active never applied' });

  const group = page.locator('[data-task-group="queued"]');
  const heading = group.locator('[data-task-group-toggle="queued"]');
  const row = (id: number) => page.locator(`[data-task-row="${id}"]`);
  const inLine = async (at: Locator, text: string) => at.getByText(text, { exact: true }).first().waitFor();

  const epic = await rest<EpicView>('/api/epics', { title: 'Greetings' });
  let checked!: number, active!: number, queued!: number;
  await step('a start waits for a slot, which checks do not take', async () => {
    writeFileSync(pending, '');
    checked = await create('Say hello', epic.id);
    await reaches(checked, (task) => task.phase === 'ready');
    writeFileSync(hold, '');
    active = await create('Hold the slot');
    await reaches(active, (task) => task.phase === 'running');
    assert.equal(await group.count(), 0, 'nothing waits');
    queued = await create('Say more', epic.id);
    await inLine(row(queued), 'Waiting for a task slot · 1st in line');
    await group.locator(`[data-task-row="${queued}"]`).waitFor();
    await heading.getByText('· 1 of 1 active', { exact: true }).waitFor();
    const task = await reaches(queued, () => true);
    assert.equal(task.state, 'queued');
    assert.deepEqual(task.slots, { active: 1, limit: 1 });
  });

  await step('failed checks go ahead of the start', async () => {
    rmSync(pending);
    const task = await reaches(checked, (task) => !!task.queued);
    assert.equal(task.queued!.recovery, 'failed_checks');
    assert.equal(task.attention, null);
    await inLine(row(checked), 'Waiting for a task slot to fix checks · 1st in line');
    await inLine(row(queued), 'Waiting for a task slot · 2nd in line');
    const listed = group.locator('[data-task-row]');
    const ids = await listed.evaluateAll((rows) => rows.map((row) => Number(row.getAttribute('data-task-row'))));
    assert.deepEqual(ids, [checked, queued], 'listed as they are in line');
    assert.equal((await list()).filter((t) => t.state === 'attention').length, 0);
    await page.locator('a[data-nav-page="needs-you"][aria-label="Needs you, 0"]').waitFor();
    // The CLI prints the same.
    const shown = JSON.parse(
      execFileSync(testBinary(), ['task', 'show', `T${checked}`], {
        encoding: 'utf8',
        env: { ...process.env, OODI_API_URL: process.env.OODI_TEST_BACKEND_URL ?? url },
      }),
    );
    assert.equal(shown.queue_position, 1);
    assert.equal(shown.queued.recovery, 'failed_checks');
    await shot(page, 'tasks');
  });

  await step('the detail and the epic say why', async () => {
    await row(checked).click();
    const detail = page.locator(`[data-task-detail="${checked}"]`);
    await detail.locator('[data-task-state-badge="Queued"]').waitFor();
    await inLine(detail, 'Waiting for a task slot to fix checks · 1st in line');
    await detail.locator('[data-task-slots]').getByText('1 of 1 active', { exact: true }).waitFor();
    await detail.locator('[data-task-step="fix_checks"]').getByText(/ · queued$/).waitFor();
    await detail.locator('[data-task-timeline] [data-timeline-segment="blocked"]').first().waitFor();
    assert.equal(await detail.getByRole('button', { name: /^Restart/ }).count(), 0);
    await detail.getByRole('button', { name: 'About task slots' }).click();
    await page.getByRole('tooltip').getByText(/max-active in the config file/).waitFor();
    await shot(page, 'detail');
    await page.goto(`${url}/epics/${epic.id}`);
    await inLine(row(checked), 'Waiting for a task slot to fix checks · 1st in line');
    await heading.getByText('· 1 of 1 active', { exact: true }).waitFor();
    await shot(page, 'epic');
  });

  await step('by keys, a queued start is a draft again, starts, and is canceled', async () => {
    await page.goto(`${url}/tasks/${queued}`);
    const detail = page.locator(`[data-task-detail="${queued}"]`);
    await detail.locator('[data-task-state-badge="Queued"]').waitFor();
    await page.locator('[data-pages-view]').focus();
    await settled(page);
    await pressKey(page, 'b');
    await detail.locator('[data-task-state-badge="Draft"]').waitFor();
    assert.equal((await reaches(queued, (t) => t.state === 'draft')).queue_position, null);
    await pressKey(page, 's');
    await inLine(detail, 'Waiting for a task slot · 2nd in line');
    const other = await create('Changed my mind');
    await page.goto(`${url}/tasks/${other}`);
    await inLine(page.locator(`[data-task-detail="${other}"]`), 'Waiting for a task slot · 3rd in line');
    await page.locator('[data-pages-view]').focus();
    await settled(page);
    await pressKey(page, 'c');
    const dialog = page.getByRole('alertdialog');
    await dialog.getByText(/It never started, so there is nothing to clean up/).waitFor();
    await dialog.getByRole('button', { name: 'Cancel task' }).click();
    await reaches(other, (t) => t.phase === 'canceled');
  });

  await step('a narrow window and a phone show it whole', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${url}/tasks`);
    await inLine(row(checked), 'Waiting for a task slot to fix checks · 1st in line');
    await heading.getByText('· 1 of 1 active', { exact: true }).waitFor();
    await fits(page);
    await shot(page, 'narrow-tasks');
    await row(checked).click();
    await page.locator(`[data-task-detail="${checked}"] [data-task-slots]`).waitFor();
    await fits(page);
    await shot(page, 'narrow-detail');
    await page.setViewportSize({ width: 1440, height: 900 });

    const phones = await browser.newContext({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });
    const phone = await phones.newPage();
    watch(phone);
    await signIn(phone, `${url}/epics/${epic.id}`);
    const waits = phone.locator(`[data-phone-task="${checked}"]`);
    await waits.getByText(/Waiting for a task slot to fix checks/).waitFor();
    await fits(phone);
    await shot(phone, 'phone-epic');
    await waits.click();
    await phone.waitForURL(new RegExp(`/tasks/${checked}$`));
    await phone.getByText('Waiting for a task slot to fix checks · 1st in line').first().waitFor();
    await fits(phone);
    await shot(phone, 'phone-task');
    await phones.close();
  });

  await step('a raised limit admits the recovery, then the start', async () => {
    await page.goto(`${url}/tasks`);
    await heading.waitFor();
    limit('max-active = 2\n');
    // The fix pushes and gives its slot on. Its checks pass, so it merges.
    await reaches(queued, (task) => task.phase === 'running' && !task.queued);
    await reaches(checked, (task) => task.phase === 'done' || task.phase === 'merged');
    await group.waitFor({ state: 'detached' });
    const last = await create('One more');
    await inLine(row(last), 'Waiting for a task slot · 1st in line');
    await heading.getByText('· 2 of 2 active', { exact: true }).waitFor();
    // Without a limit, nothing waits or says how many are active.
    limit('');
    await group.waitFor({ state: 'detached' });
    const task = await reaches(last, (task) => task.phase === 'running');
    assert.deepEqual([task.queued, task.slots], [null, null]);
    await row(last).click();
    await page.locator(`[data-task-detail="${last}"]`).waitFor();
    assert.equal(await page.locator('[data-task-slots]').count(), 0);
  });

  await step('a step waits for used-up plan limits to reset, though no page reads them', async () => {
    const resetsAt = Math.ceil(Date.now() / 1000) + 12;
    writeFileSync(
      path.join(agents, 'codex-limits'),
      JSON.stringify({ planType: 'pro', primary: { windowDurationMins: 300, usedPercent: 100, resetsAt } }),
    );
    const held = await create('Wait for the reset', undefined, 'codex');
    const waiting = await reaches(held, (task) => !!task.limit_wait);
    assert.equal(waiting.limit_wait!.agent, 'codex');
    assert(waiting.limit_wait!.until >= resetsAt);
    assert.equal(waiting.attention, null);
    const launched = async () => (await rest<TaskView>(`/api/tasks/${held}`)).steps[0].launched;
    assert.equal(await launched(), false);
    await poll(launched, { timeout: 30_000, interval: 100 });
    assert(Date.now() / 1000 >= resetsAt, 'it started before the reset');
    assert.equal((await reaches(held, () => true)).limit_wait, null);
    assert.deepEqual(limitReads, []);
  });

  assert.deepEqual(
    notified.filter((title) => /slot|queue/i.test(title)),
    [],
  );
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
console.log('Task slots browser tests passed.');
process.exit(0);
