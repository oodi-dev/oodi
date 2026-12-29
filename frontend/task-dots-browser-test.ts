/** Run with `bun browser-test-stack.ts task-dots-browser-test.ts`. */
// browser-test-stack: animations
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Page } from 'playwright';
import { launchBrowser, textBox, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const backend = process.env.OODI_TEST_BACKEND_URL;
const token = process.env.OODI_AUTH_TOKEN;
const agents = process.env.OODI_TEST_AGENTS;
assert(token, 'OODI_AUTH_TOKEN is required');
assert(backend && agents, 'run through browser-test-stack.ts');

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-task-counts-')));
const repo = path.join(parent, 'counts-repo');
mkdirSync(repo);
mkdirSync(agents, { recursive: true });
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Counts\n');
git('add', '.');
git('commit', '-qm', 'Initial');
// The planner works until this goes, and the reviewer then asks the user.
writeFileSync(path.join(agents, 'hold-plan'), '');
writeFileSync(path.join(agents, 'ask'), '');

const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const api = async (route: string, body: unknown) => {
  const response = await fetch(`${backend}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await response.text();
  assert(response.ok, `${route}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const claude = { cli: 'claude', model: null, effort: null };
const createTask = (title: string, options: { plan?: boolean; dependencies?: number[] } = {}) =>
  api('/api/tasks', {
    title,
    body: 'Counts.',
    repo,
    plan: options.plan ? { planner: claude, review: null } : null,
    implementer: claude,
    // The fake agent's holds and questions are a terminal agent's.
    interface: 'tui',
    stages: [{ reviewer: { cli: 'codex', model: null, effort: null }, fixer: 'implementer' }],
    dependencies: (options.dependencies ?? []).map((task) => ({ task, on_cancel: 'cancel' })),
  }) as Promise<{ id: number }>;

const link = 'a[data-nav-page="tasks"]';
const count = '[data-page-count="tasks"]';

async function expectCount(page: Page, started: number, breakdown = '') {
  const name = `Tasks, ${started} started${breakdown ? ', ' + breakdown : ''}`;
  const item = page.getByRole('link', { name, exact: true });
  await item.waitFor({ timeout: 60_000 });
  const rail = await page.locator('nav.btm-side-nav-collapsed').count();
  assert.deepEqual(await item.locator(count).allTextContents(), rail || !started ? [] : [String(started)]);
}

async function checkLayout(page: Page, rail: boolean) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  if (rail) {
    const tasks = await page.locator(link).boundingBox();
    const epics = await page.locator('[data-nav-page="epics"]').boundingBox();
    assert(tasks && epics && tasks.height === epics.height);
    assert.equal(await page.locator(count).count(), 0);
    return;
  }
  const layout = await page.locator(link).evaluate((item, selector) => {
    const label = item.querySelector<HTMLElement>(selector)!;
    const number = label.getBoundingClientRect();
    const epics = document.querySelector('[data-page-count="epics"]');
    const row = item.getBoundingClientRect();
    const icon = item.querySelector('svg')!.getBoundingClientRect();
    const hit = (x: number) => item.contains(document.elementFromPoint(x, number.y + number.height / 2));
    return {
      fontSize: getComputedStyle(label).fontSize,
      epicsFontSize: epics && getComputedStyle(epics).fontSize,
      width: number.width,
      height: number.height,
      lineHeight: parseFloat(getComputedStyle(label).lineHeight),
      row: row.width,
      inside: number.left >= row.left && number.right <= row.right && number.top >= row.top && number.bottom <= row.bottom,
      clear: hit(number.left + 1) && hit(number.right - 1),
      scrollWidth: label.scrollWidth,
      clientWidth: label.clientWidth,
      beside: number.left > icon.right && number.top < icon.bottom && number.bottom > icon.top,
    };
  }, count);
  assert.equal(layout.fontSize, layout.epicsFontSize, 'Tasks and Epics use the same count size');
  assert(layout.scrollWidth <= layout.clientWidth, JSON.stringify(layout));
  assert(layout.inside && layout.clear && layout.beside, JSON.stringify(layout));
  assert(layout.height <= layout.lineHeight, 'double digits fit on one line');
}

const setAnimations = (on: boolean) =>
  page.evaluate(async (animations) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.setState({ config: { ...useStore.getState().config, animations } });
    await new Promise(requestAnimationFrame);
  }, on);
const needsYou = '[data-page-count="needs-you"]';

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
try {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions.length > 0;
  });
  await expectCount(page, 0);
  for (let i = 0; i < 9; i++)
    await api('/api/tasks', { title: `Draft ${i}`, body: '', repo, implementer: claude, draft: true });
  await expectCount(page, 0, '9 drafts');

  const first = await createTask('Lead', { plan: true });
  const blocked: number[] = [];
  for (let i = 0; i < 16; i++) {
    blocked.push((await createTask(`Follow ${i}`, { plan: i % 4 === 3, dependencies: [first.id] })).id);
    if (i === 1) await expectCount(page, 3, '1 planning, 2 blocked, 9 drafts');
  }
  await expectCount(page, 17, '1 planning, 16 blocked, 9 drafts');
  await checkLayout(page, true);
  await page.locator(link).hover();
  await page.getByRole('tooltip').filter({ hasText: '17 started, 1 planning, 16 blocked, 9 drafts' }).waitFor();
  await page.mouse.move(500, 500);
  await api(`/api/tasks/${blocked[0]}/action`, { type: 'cancel' });
  await expectCount(page, 16, '1 planning, 15 blocked, 9 drafts');
  rmSync(path.join(agents, 'hold-plan'));
  const review = '1 in review, 15 blocked, 9 drafts';
  await expectCount(page, 16, review);
  await page.locator(needsYou).waitFor();
  // The rail's badge, on Needs you's icon, isn't squeezed to its icon's width.
  assert.equal(await page.locator(needsYou).innerText(), '1');
  assert((await page.locator(needsYou).boundingBox())!.width > 0, 'the badge shows its count');
  assert.equal(await page.locator('a[data-nav-page="needs-you"]').getAttribute('aria-label'), 'Needs you, 1');
  // The rail's badge stays within the item, clear of Commands above.
  const badge = (await page.locator(needsYou).boundingBox())!;
  const needsYouItem = (await page.locator('a[data-nav-page="needs-you"]').boundingBox())!;
  assert(badge.y >= needsYouItem.y - 0.5, `the badge pokes ${needsYouItem.y - badge.y}px above the item`);

  // The task list stays still even with a request.
  const navigate = (to: string) =>
    page.evaluate(async (to) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(to);
    }, to);
  await page.locator('a[data-nav-page="epics"]').focus();
  await page.keyboard.press('Tab');
  assert(await page.locator(link).evaluate((item) => item === document.activeElement));
  await page.keyboard.press('Enter');
  await page.waitForURL('**/tasks');
  await page.locator('[data-task-group="blocked"]').waitFor();
  const pulsingGroups = () =>
    page
      .locator('[data-task-group]')
      .evaluateAll((groups) =>
        groups
          .filter((group) => group.querySelector('[data-state-shape]')!.getAnimations().length)
          .map((group) => (group as HTMLElement).dataset.taskGroup),
      );
  await page.locator('[data-task-group="attention"] [data-state-shape="attention"]').first().waitFor();
  assert.deepEqual(await pulsingGroups(), []);
  await setAnimations(false);
  assert.deepEqual(await pulsingGroups(), [], 'no group pulses without animations');
  await setAnimations(true);
  await navigate('/s/0');

  // Simulate ten waiting tasks until the reload below.
  await page.evaluate(async (id) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const lead = useStore.getState().tasks.find((task: { id: number }) => task.id === id);
    useStore.setState({ tasks: Array.from({ length: 10 }, (_, i) => ({ ...lead, id: id + i })) });
  }, first.id);
  const double = page.locator(needsYou).filter({ hasText: '10' });
  await double.waitFor();
  const box = (await double.boundingBox())!;
  assert.equal(box.height, badge.height);
  assert(await double.evaluate((label) => label.scrollWidth <= label.clientWidth), 'both digits fit');
  await expectCount(page, 10, '10 in review');
  assert(box.y + box.height < (await page.locator(link).boundingBox())!.y);
  await checkLayout(page, true);

  await page.evaluate(() => localStorage.setItem('oodi-nav-collapsed', 'false'));
  await page.reload();
  await expectCount(page, 16, review);
  await checkLayout(page, false);
  await page.setViewportSize({ width: 1280, height: 600 });
  await checkLayout(page, false);
  await page.locator(count).hover();
  await page.getByRole('tooltip').filter({ hasText: review }).waitFor();

  // Needs you's highlighted count ends where the plain ones do, whatever their widths.
  const real = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().tasks;
  });
  const textEnd = (selector: string) => page.locator(selector).evaluate(textBox).then((box) => box.right);
  for (const waiting of [1, 10, 100]) {
    await page.evaluate(async ({ id, waiting }) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const lead = useStore.getState().tasks.find((task: { id: number }) => task.id === id);
      useStore.setState({ tasks: Array.from({ length: waiting }, (_, i) => ({ ...lead, id: id + i })) });
    }, { id: first.id, waiting });
    await page.locator(needsYou).getByText(String(waiting), { exact: true }).waitFor();
    const [highlighted, plain] = [await textEnd(needsYou), await textEnd(count)];
    assert(Math.abs(highlighted - plain) < 0.1, `${waiting}: ${highlighted} and ${plain}`);
    assert(await page.locator(`${needsYou} span`).evaluate((el) => el.scrollWidth <= el.clientWidth), `${waiting} is cut off`);
    const pill = (await page.locator(needsYou).boundingBox())!;
    const row = (await page.locator('a[data-nav-page="needs-you"]').boundingBox())!;
    assert(pill.x + pill.width > highlighted + 4 && pill.x + pill.width <= row.x + row.width + 0.1, 'the pill stays in its row');
    if (process.env.OODI_COUNT_SCREENSHOTS)
      await page.locator('nav.btm-side-nav').screenshot({ path: `${process.env.OODI_COUNT_SCREENSHOTS}-${waiting}.png` });
  }
  await page.evaluate(async (tasks) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.setState({ tasks });
  }, real);

  // A narrow window's drawer.
  const narrow = await context.newPage();
  await narrow.setViewportSize({ width: 390, height: 760 });
  await narrow.goto(`${url}/s/0`);
  await waitForAsync(narrow, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().setMobileNavOpen(true);
    return document.querySelector('[data-page-count="tasks"]') != null;
  });
  await expectCount(narrow, 16, review);
  // Wait for the drawer to finish sliding in before hit-testing both edges.
  await narrow.locator(count).click({ trial: true });
  await checkLayout(narrow, false);
  await narrow.locator(count).click();
  await narrow.waitForURL('**/tasks');
  await narrow.close();

  rmSync(path.join(agents, 'ask'));
  await expectCount(page, 16, '1 at the pull request, 15 blocked, 9 drafts');
  await page.locator(needsYou).waitFor({ state: 'detached' });
  await api(`/api/tasks/${first.id}/action`, { type: 'cancel' });
  await expectCount(page, 0, '9 drafts');
  // Without a number, the row still has the tooltip.
  await page.mouse.move(700, 300);
  await page.locator(link).hover();
  await page.getByRole('tooltip').filter({ hasText: '0 started, 9 drafts' }).waitFor();
  assert.equal(await page.locator(link).getAttribute('aria-describedby'), null, 'the name already has the summary');
  // Collapsing and expanding the sidebar swaps the row's tooltip for the rail's and back.
  for (const [button, text] of [
    ['Collapse', 'Tasks · 0 started, 9 drafts'],
    ['Expand', '0 started, 9 drafts'],
  ]) {
    await page.locator('nav').getByRole('button', { name: new RegExp(button, 'i') }).first().click();
    // Both navs are mounted during the animation.
    await waitForAsync(page, (link) => document.querySelectorAll(link).length === 1, link);
    // Back on the row before its last tooltip is gone, a single move opens none. A mouse makes more.
    await page.mouse.move(700, 300);
    await page.getByRole('tooltip').waitFor({ state: 'detached' });
    await page.locator(link).hover();
    await page.getByRole('tooltip').getByText(text, { exact: true }).waitFor();
  }
  assert.deepEqual(errors, []);
  console.log('Task counts browser test passed');
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
