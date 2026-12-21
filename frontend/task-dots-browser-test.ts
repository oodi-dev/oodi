/** Run with `bun browser-test-stack.ts task-dots-browser-test.ts`. */
// browser-test-stack: animations
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { devices, type Page } from 'playwright';
import { launchBrowser, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const backend = process.env.OODI_TEST_BACKEND_URL;
const token = process.env.OODI_AUTH_TOKEN;
const agents = process.env.OODI_TEST_AGENTS;
assert(token, 'OODI_AUTH_TOKEN is required');
assert(backend && agents, 'run through browser-test-stack.ts');

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-task-dots-')));
const repo = path.join(parent, 'dots-repo');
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
writeFileSync(path.join(repo, 'README.md'), '# Dots\n');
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
    body: 'Dots.',
    repo,
    plan: options.plan ? { planner: claude, review: null } : null,
    implementer: claude,
    // The fake agent's holds and questions are a terminal agent's.
    interface: 'tui',
    stages: [{ reviewer: { cli: 'codex', model: null, effort: null }, fixer: 'implementer' }],
    dependencies: (options.dependencies ?? []).map((task) => ({ task, on_cancel: 'cancel' })),
  }) as Promise<{ id: number }>;

const PULSE = 'btm-task-dot-pulse';

type Dot = {
  id: number;
  stage: string;
  shape: string;
  color: string;
  ring: string;
  border: string;
  animations: string[];
};
const dots = (page: Page) =>
  page.locator('[data-task-dots]').evaluateAll((grids) =>
    grids.flatMap((grid) =>
      [...grid.querySelectorAll<HTMLElement>('[data-task-dot]')].map((dot) => ({
        id: Number(dot.dataset.taskDot),
        stage: dot.dataset.taskStage!,
        shape: dot.dataset.taskShape!,
        color: getComputedStyle(dot).backgroundColor,
        ring: getComputedStyle(dot).boxShadow,
        border: `${getComputedStyle(dot).borderTopStyle} ${getComputedStyle(dot).borderTopColor}`,
        animations: dot.getAnimations().map((a) => (a as CSSAnimation).animationName),
      })),
    ),
  ) as Promise<Dot[]>;
/** The gray of the dots' shapes and the amber of those that need the user, resolved like a dot's. */
const dotColors = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement('span');
    document.body.append(probe);
    const colors = Object.fromEntries(
      ['secondary', 'warning'].map((role) => {
        probe.style.background = `var(--color-icon-${role})`;
        return [role, getComputedStyle(probe).backgroundColor];
      }),
    );
    probe.remove();
    return colors as { secondary: string; warning: string };
  });
const setAnimations = (on: boolean) =>
  page.evaluate(async (animations) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.setState({ config: { ...useStore.getState().config, animations } });
    await new Promise(requestAnimationFrame);
  }, on);
/** The Tasks item's name: its count, then its dots' summary. */
const tasksLabel = async (page: Page) =>
  ((await page.locator('a[data-agents-page="tasks"]').getAttribute('aria-label')) ?? '').replace(/^Tasks, \d+; /, 'Tasks; ');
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
  assert.equal(await page.locator('[data-task-dot]').count(), 0, 'no tasks, no dots');

  // A planning task, then 16 blocked on it: 4 that plan first, 12 that implement first.
  const first = await createTask('Lead', { plan: true });
  const blocked: number[] = [];
  for (let i = 0; i < 16; i++)
    blocked.push((await createTask(`Follow ${i}`, { plan: i % 4 === 3, dependencies: [first.id] })).id);
  // A draft gets no dot.
  await api('/api/tasks', { title: 'Draft', body: '', repo, implementer: claude, draft: true });

  const colors = await dotColors(page);
  const planners = [first.id, ...blocked.filter((_, i) => i % 4 === 3)];
  await waitForAsync(
    page,
    async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const task = useStore.getState().tasks.find((task: { id: number }) => task.id === id);
      return !task?.attention && task?.steps.at(-1)?.launched && document.querySelector(`[data-task-dot="${id}"]`) != null;
    },
    first.id,
    60_000,
  );
  let shown = await dots(page);
  // The running task, then the blocked ones in pipeline order, capped at 16:
  // the planners, then the first implementers by number.
  assert.deepEqual(
    shown.map((dot) => dot.id),
    [...planners, ...blocked.filter((_, i) => i % 4 !== 3)].slice(0, 16),
  );
  for (const dot of shown) {
    assert.equal(dot.stage, planners.includes(dot.id) ? 'plan' : 'implement', `T${dot.id}'s stage`);
    if (dot.id !== first.id) {
      // A hollow dotted ring, in gray whatever stage it starts in.
      assert.equal(dot.shape, 'pending', `T${dot.id}'s shape`);
      assert.equal(dot.color, 'rgba(0, 0, 0, 0)', `T${dot.id} is hollow`);
      assert.equal(dot.border, `dotted ${colors.secondary}`, `T${dot.id}'s ring`);
    } else {
      assert.equal(dot.shape, 'working', `T${dot.id}'s shape`);
      assert.equal(dot.color, colors.secondary, `T${dot.id}'s color`);
      assert.equal(dot.ring, 'none', `T${dot.id} has no ring`);
    }
    // Nothing needs the user: the working planner and the blocked tasks are steady.
    assert(!dot.animations.includes(PULSE), `T${dot.id} pulses`);
  }
  // At 4px, a blocked dot's ring still shows against the nav.
  await page.evaluate(
    (id) =>
      Promise.all(
        document
          .querySelector(`[data-task-dot="${id}"]`)!
          .getAnimations()
          .map((a) => a.finished),
      ),
    blocked[0],
  );
  const ringContrast = await page.evaluate(async (png) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    // The corner is the nav behind it; the ring is the pixel furthest from it.
    let most = 0;
    for (let i = 0; i < data.length; i += 4)
      most = Math.max(most, Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]));
    return most;
  }, (await page.locator(`[data-task-dot="${blocked[0]}"]`).screenshot()).toString('base64'));
  assert(ringContrast > 60, `a blocked dot's ring barely shows (${ringContrast})`);
  // Rows of four, below the rail's icon.
  // Layout sizes: the entrance scales dots.
  const [grid, dot] = await page.evaluate(() =>
    ['[data-task-dots]', '[data-task-dot]'].map((selector) => {
      const element = document.querySelector<HTMLElement>(selector)!;
      return { width: element.offsetWidth, height: element.offsetHeight };
    }),
  );
  assert.deepEqual(dot, { width: 4, height: 4 }, 'dots are 4px');
  assert(grid.height > dot.height * 3.5 && grid.width < dot.width * 6, 'a 4×4 grid');
  assert.equal(await tasksLabel(page), 'Tasks; 17 tasks: 1 planning, 16 blocked');

  // With one blocked task fewer, all 16 show.
  await api(`/api/tasks/${blocked[0]}/action`, { type: 'cancel' });
  await waitForAsync(page, (id) => !document.querySelector(`[data-task-dot="${id}"]`), blocked[0]);

  // The planner reports; the reviewer then asks the user: amber, pulsing, and it needs you.
  rmSync(path.join(agents, 'hold-plan'));
  await waitForAsync(
    page,
    (id) => document.querySelector(`[data-task-dot="${id}"]`)?.getAttribute('data-task-stage') === 'review',
    first.id,
    60_000,
  );
  await waitForAsync(
    page,
    (id) => document.querySelector(`[data-task-dot="${id}"]`)?.getAttribute('data-task-shape') === 'attention',
    first.id,
    60_000,
  );
  shown = await dots(page);
  const lead = shown.find((d) => d.id === first.id)!;
  assert.equal(lead.color, colors.warning);
  assert.deepEqual(
    shown.filter((d) => d.animations.includes(PULSE)).map((d) => d.id),
    [first.id],
    'only the task waiting on the user pulses',
  );
  // With reduced motion, it holds still.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const d of await dots(page)) assert.deepEqual(d.animations, [], `T${d.id} animates with reduced motion`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // Running, it still comes before the blocked tasks.
  assert.equal(shown.length, 16);
  assert.equal(shown[0].id, first.id);
  await waitForAsync(page, (selector) => document.querySelector(selector) != null, needsYou);
  // The rail's badge, on Needs you's icon, isn't squeezed to its icon's width.
  assert.equal(await page.locator(needsYou).innerText(), '1');
  assert((await page.locator(`${needsYou} > *`).boundingBox())!.width > 0, 'the badge shows its count');
  assert.equal(await tasksLabel(page), 'Tasks; 16 tasks: 1 in review, 15 blocked');
  assert.equal(await page.locator('a[data-agents-page="needs-you"]').getAttribute('aria-label'), 'Needs you, 1');
  // The rail's badge stays within the item, clear of Go to above.
  const badge = (await page.locator(needsYou).boundingBox())!;
  const needsYouItem = (await page.locator('a[data-agents-page="needs-you"]').boundingBox())!;
  assert(badge.y >= needsYouItem.y - 0.5, `the badge pokes ${needsYouItem.y - badge.y}px above the item`);

  // The task list's Needs you header pulses with it, and no other group's.
  const navigate = (to: string) =>
    page.evaluate(async (to) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(to);
    }, to);
  await navigate('/tasks');
  await page.locator('[data-task-group="blocked"]').waitFor();
  const pulsingGroups = () =>
    page
      .locator('[data-task-group]')
      .evaluateAll((groups) =>
        groups
          .filter((group) => group.parentElement!.querySelector('.astryx-status-dot')!.getAnimations().length)
          .map((group) => (group as HTMLElement).dataset.taskGroup),
      );
  assert.deepEqual(await pulsingGroups(), ['attention']);
  await setAnimations(false);
  assert.deepEqual(await pulsingGroups(), [], 'no group pulses without animations');
  for (const d of await dots(page)) assert.deepEqual(d.animations, [], `T${d.id} still animates`);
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
  assert(await double.locator('> span').evaluate((label) => label.scrollWidth <= label.clientWidth), 'both digits fit');
  assert(box.y + box.height < (await page.locator('[data-task-dots]').boundingBox())!.y, 'the count clears the dots');
  // The dots sit below Tasks' icon, within its item.
  const tasksItem = (await page.locator('a[data-agents-page="tasks"]').boundingBox())!;
  const railGrid = (await page.locator('[data-task-dots]').boundingBox())!;
  assert(railGrid.y >= tasksItem.y && railGrid.y + railGrid.height <= tasksItem.y + tasksItem.height, 'Tasks holds its dots');

  // Expanded, the dots sit inline before Tasks' count.
  await page.evaluate(() => localStorage.setItem('oodi-nav-collapsed', 'false'));
  await page.reload();
  await page.locator('[data-task-dots] + [data-page-count="tasks"]').waitFor();
  assert.equal((await dots(page)).length, 16);

  // A phone's drawer shows them inline too, within the item.
  const phoneContext = await browser.newContext({ ...devices['iPhone 15'], defaultBrowserType: undefined });
  await phoneContext.addCookies(await context.cookies());
  const phone = await phoneContext.newPage();
  await phone.goto(`${url}/s/0`);
  await waitForAsync(phone, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().setMobileNavOpen(true);
    return document.querySelectorAll('[data-task-dot]').length === 16;
  });
  const item = await phone.locator('a[data-agents-page="tasks"]').boundingBox();
  const phoneGrid = await phone.locator('[data-task-dots]').boundingBox();
  assert(
    item && phoneGrid && phoneGrid.y >= item.y && phoneGrid.y + phoneGrid.height <= item.y + item.height,
    'the drawer item holds its dots',
  );
  await phoneContext.close();

  // Answered, the review's fix ends the steps: with no remote, it waits on the user to clean up, a steady ring.
  rmSync(path.join(agents, 'ask'));
  await waitForAsync(
    page,
    (id) => document.querySelector(`[data-task-dot="${id}"]`)?.getAttribute('data-task-stage') === 'merge',
    first.id,
    60_000,
  );
  const cleanup = (await dots(page)).find((d) => d.id === first.id)!;
  assert.equal(cleanup.shape, 'done');
  assert.equal(cleanup.color, 'rgba(0, 0, 0, 0)');
  assert(cleanup.ring.startsWith(colors.secondary) && cleanup.ring.endsWith('0px 0px 0px 1px inset'), 'a ring');
  assert(!cleanup.animations.includes(PULSE), 'a task past its steps is steady');
  await page.locator(needsYou).waitFor({ state: 'detached' });
  assert.equal(await tasksLabel(page), 'Tasks; 16 tasks: 1 at the pull request, 15 blocked');

  // Canceling the lead cancels those blocked on it: no dots.
  await api(`/api/tasks/${first.id}/action`, { type: 'cancel' });
  await page.locator('[data-task-dot]').first().waitFor({ state: 'detached', timeout: 30_000 });
  assert.deepEqual(errors, []);
  console.log('Task dots browser test passed');
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
