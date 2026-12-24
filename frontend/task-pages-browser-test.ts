/**
 * Run with `bun browser-test-stack.ts task-pages-browser-test.ts`. `OODI_TEST_SCHEME` (`light`, `dark`) and
 * `OODI_TEST_DEVICE` (`desktop`, `phone`, `narrow phone`) run a part of it.
 */
// Tasks, Workspaces and Live agents in both color schemes, on a desktop, a phone and the narrowest screen:
// what takes a press, what scrolls, and what is cut off.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit, type Browser, type Locator, type Page } from 'playwright';
import { hasFocus, launchBrowser, poll, setColorScheme, settled, signIn, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const api = async <T>(route: string, body: object): Promise<T> => {
  const response = await fetch(`${url}/api${route}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  assert(response.ok, `${route}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
};

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-task-pages-')));
const repo = path.join(parent, 'proj');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args]);
git('init', '-q', '-b', 'main');
writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
git('add', '.');
git('commit', '-qm', 'Initial');

const LONG_TITLE = 'A task with a title that is much longer than any list or phone has room for on one line of its own';
const DEVICES = [
  { name: 'desktop', touch: false, width: 1440, height: 800 },
  { name: 'phone', touch: true, width: 390, height: 844 },
  { name: 'narrow phone', touch: true, width: 320, height: 568 },
] as const;

const connect = async (page: Page) => {
  // Another page of its context may have signed in.
  if ((await page.context().storageState()).cookies.length) await page.goto(url);
  else await signIn(page, url);
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { allSessions, workspacesLoaded } = useStore.getState();
    return allSessions.length > 0 && workspacesLoaded;
  });
};

const [chromium, safari] = await Promise.all([launchBrowser(), launchBrowser(webkit)]);
try {
  const setup = await chromium.newPage({ viewport: { width: 1200, height: 800 } });
  await connect(setup);
  const session = await setup.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions[0].id as string;
  });
  const { pane_id: chat } = await api<{ pane_id: string }>('/chats', {
    session_id: session,
    agent: 'claude',
    prompt: 'hello there',
  });
  const agents: string[] = [];
  for (const name of ['one', 'two', 'three', 'four']) {
    const { pane_id } = await api<{ pane_id: string }>(`/sessions/${session}/windows`, { name, select: false });
    agents.push(pane_id);
  }
  for (const title of ['First epic', 'Second epic']) await api('/epics', { title });
  await api('/workspaces', { title: 'Fix it', repo, prompt: '' });
  await poll(
    () =>
      setup.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return !!useStore.getState().workspaces[0]?.worktree;
      }),
    { message: 'the workspace was never set up' },
  );
  await setup.close();

  /** Shows tasks that no agent runs, so nothing changes by itself. */
  const show = async (page: Page, route: string) => {
    await page.evaluate(
      async ({ route, chat, title }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        const now = Date.now() / 1000;
        const agent = { cli: 'claude', model: null, effort: null };
        const step = {
          kind: 'implement', stage: null, agent, pane_id: chat, launched: true, started_at: now - 3600, ended_at: null,
          report: null, reported_at: null, head: null, restarted: false, reminded: false, models: [], chat: null,
          usage: null, attempts: [], waits: [], model_window: null,
        };
        const task = (id: number, outcome: object, epic: number) => ({
          id, title, body: Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`).join('\n\n'), repo: '/r', repo_name: 'r',
          requested_base: 'main', plan: null, implementer: agent, planner_implements: false, stages: [], outcome,
          planner_questions: 'ask', implementer_questions: 'ask', reviewer_questions: 'decide', interface: 'tui',
          permissions: 'auto', created_at: now - 3600, finished_at: null, phase: 'running', steps: [step],
          workspace: null, planner_pane: null, implementer_pane: chat, pr: null, merge_requested_at: null,
          merge_duration: null, merge_armed: false, marked_ready: null, attention: null, waits: [], usage: null,
          check_rounds: [], request: null, dependencies: [], cancel_reason: null, epic,
        });
        useStore.setState({
          tasksLoaded: true,
          tasks: [task(1, { type: 'pull_request', merge: 'auto' }, 1), task(2, { type: 'report', accept: 'manual' }, 2)],
          // As promoted: the task got a title of its own.
          workspaces: state.workspaces.map((ws: object) => ({ ...ws, owner: { task: 1 } })),
        });
        state.navigateFn(route);
      },
      { route, chat, title: LONG_TITLE },
    );
    await page.waitForURL(`${url}${route}`);
    await settled(page);
  };
  const hideChat = (page: Page) =>
    page.evaluate(async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().toggleChat(pane, false);
    }, chat);

  /** What takes a press at the edges of the 44px around each control's middle, unless it is the control. */
  const misses = (controls: Locator) =>
    controls.evaluateAll((all) =>
      all.flatMap((el) => {
        el.scrollIntoView({ block: 'center' });
        const { left, right, top, bottom } = el.getBoundingClientRect();
        const middle = (top + bottom) / 2;
        return [left + 2, (left + right) / 2, right - 2].flatMap((x) =>
          [middle - 21, middle + 21].flatMap((y) => {
            const hit = document.elementFromPoint(x, y);
            if (hit && el.contains(hit)) return [];
            return [`${el.ariaLabel ?? el.textContent}: ${hit?.closest('button, a')?.ariaLabel ?? hit?.tagName}`];
          }),
        );
      }),
    );
  /** Boxes around the page's own scroll area that scroll too, or anything wider than its box. */
  const strays = (page: Page, scroller: string) =>
    page.locator(scroller).evaluate((el) => {
      const found = el.scrollWidth > el.clientWidth ? [`${el.scrollWidth}px in ${el.clientWidth}px`] : [];
      for (let outer = el.parentElement; outer; outer = outer.parentElement)
        if (outer.scrollHeight > outer.clientHeight + 1 && getComputedStyle(outer).overflowY !== 'visible')
          found.push(`${outer.className}: ${outer.scrollHeight - outer.clientHeight}px`);
      return found;
    });

  const check = async (browser: Browser, scheme: 'light' | 'dark', device: (typeof DEVICES)[number]) => {
    const { touch, width, height } = device;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, colorScheme: scheme });
    const page = await context.newPage();
    const press = (locator: Locator) => (touch ? locator.tap() : locator.click());
    await connect(page);
    await setColorScheme(page, scheme);
    /** A selector opens as a sheet on phones. Escape closes it and gives the focus back. */
    const checkSelector = async (name: string, options: number) => {
      const field = page.getByRole('combobox', { name });
      await field.scrollIntoViewIfNeeded();
      await press(field);
      const list = page.getByRole('listbox', { name });
      await list.waitFor();
      await settled(page);
      assert.equal(await list.getByRole('option').count(), options, name);
      assert.equal(await list.evaluate((el) => !!el.closest('dialog')), touch, `${name}: a sheet`);
      const box = (await list.boundingBox())!;
      assert(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height, JSON.stringify(box));
      await page.keyboard.press('Escape');
      await list.waitFor({ state: 'hidden' });
      await poll(() => hasFocus(field), { message: `${name}: focus` });
    };

    await step(`${scheme} ${device.name}: a task's list and links`, async () => {
      await show(page, '/tasks');
      const row = page.locator('[data-task-row="2"]');
      await row.waitFor();
      assert.deepEqual(await strays(page, '[data-task-list]'), []);
      if (!touch) {
        await row.locator('[data-task-name]').hover();
        await page.locator('[role="tooltip"]').filter({ hasText: LONG_TITLE }).waitFor();
        await page.mouse.move(0, 0);
      }
      const age = (await row.locator('[data-task-age]').boundingBox())!;
      const at = [age.x + age.width / 2, age.y + age.height / 2] as const;
      await (touch ? page.touchscreen.tap(...at) : page.mouse.click(...at));
      await page.waitForURL(/\/tasks\/2$/);
      await show(page, '/tasks');
      await press(page.locator('[data-task-row="1"] [data-task-epic-badge]'));
      await page.waitForURL(/\/epics\/1$/);
    });

    await step(`${scheme} ${device.name}: a long task scrolls in its own area`, async () => {
      for (const [id, field, options] of [[1, 'Merging', 3], [2, 'Acceptance', 2]] as const) {
        await show(page, `/tasks/${id}`);
        await page.locator('[data-task-detail]').getByRole('button', { name: 'Show more' }).first().click();
        await settled(page);
        const scroller = touch ? '[data-agent-split]' : '[data-task-details]';
        assert(await page.locator(scroller).evaluate((el) => el.scrollHeight > el.clientHeight + 200), 'nothing scrolls');
        assert.deepEqual(await strays(page, scroller), [], `T${id}`);
        const facts = page.locator('[data-task-detail] dl').getByRole('button').or(page.getByRole('combobox', { name: field }));
        assert((await facts.count()) >= 3, `${await facts.count()} controls`);
        if (touch) assert.deepEqual(await misses(facts), [], `T${id}`);
        await checkSelector(field, options);
      }
    });

    await step(`${scheme} ${device.name}: the agent's buttons beside its role`, async () => {
      // Another viewer has the terminal's size.
      const other = await context.newPage();
      await other.setViewportSize({ width: 1200, height: 700 });
      await connect(other);
      await show(other, '/tasks/1');
      await hideChat(other);
      await other.locator('[data-task-agent] .btm-wterm').waitFor();
      await settled(other);
      await show(page, '/tasks/1');
      await hideChat(page);
      const panel = page.locator('[data-task-agent-panel]');
      const buttons = ['Show the chat', 'Fit to this screen', 'Open window'].map((name) => panel.getByRole('button', { name }));
      for (const button of buttons) await button.waitFor();
      await settled(page);
      const bounds = (await panel.boundingBox())!;
      for (const button of buttons) {
        const box = (await button.boundingBox())!;
        assert(box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width, `${button}: ${JSON.stringify(box)}`);
        if (touch) assert.deepEqual(await misses(button), []);
      }
      const role = panel.locator('[data-task-agent-role]');
      assert(await role.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the role is cut off');
      await press(buttons[1]);
      await buttons[1].waitFor({ state: 'hidden' });
      await press(buttons[0]);
      await buttons[0].waitFor({ state: 'hidden' });
      await other.close();
    });

    await step(`${scheme} ${device.name}: a promoted workspace`, async () => {
      await show(page, '/workspaces');
      const row = page.locator('[data-workspace-row]').first();
      const title = row.getByText(LONG_TITLE);
      await title.waitFor();
      const list = page.locator('[data-page-section="list"]').filter({ has: row });
      assert.equal(await list.evaluate((el) => el.scrollWidth - el.clientWidth), 0, 'the list is wider than its column');
      assert(await title.evaluate((el) => el.scrollWidth > el.clientWidth), 'the title is cut off');
      if (!touch) {
        await title.hover();
        await page.locator('[role="tooltip"]').filter({ hasText: LONG_TITLE }).waitFor();
        await page.mouse.move(0, 0);
      }
      await press(row.getByRole('button'));
      await page.locator('[data-workspace-detail]').waitFor();
    });

    await step(`${scheme} ${device.name}: a press on the timeline opens its own task`, async () => {
      await show(page, '/tasks');
      await press(page.getByRole('radio', { name: 'Timeline', exact: true }));
      const [above, below] = [2, 1].map((id) => page.locator(`[data-timeline-row="${id}"]`));
      await below.waitFor();
      await settled(page);
      assert.deepEqual(await strays(page, '[data-timeline-scroller]'), []);
      if (touch) assert.deepEqual(await misses(page.locator('[data-timeline-scroller] [data-task-epic-badge]')), []);
      const segment = above.locator('[data-timeline-segment]').last();
      const badge = (await below.locator('[data-task-epic-badge]').boundingBox())!;
      const box = (await segment.boundingBox())!;
      // Below the segment's end is the next task's badge.
      const at = touch ? badge.x + badge.width / 2 : box.x + box.width / 2;
      assert(at > box.x && at < box.x + box.width, JSON.stringify({ badge, box }));
      const bottom = box.y + box.height - 1;
      await (touch ? page.touchscreen.tap(at, bottom) : page.mouse.click(at, bottom));
      await page.waitForURL(/\/tasks\/2$/);
      await show(page, '/tasks');
      await press(page.getByRole('radio', { name: 'List', exact: true }));
    });

    await step(`${scheme} ${device.name}: Live agents' session and tile menus`, async () => {
      await show(page, '/live');
      await page.locator('[data-agent-row]').nth(3).waitFor();
      const showAll = page.getByRole('button', { name: 'Show all', exact: true });
      if (await showAll.isVisible()) await press(showAll);
      await page.locator('[data-agent-tile]').nth(3).waitFor();
      await settled(page);
      // All sessions, the first one, and the workspace's.
      await checkSelector('Session', 3);
      const trigger = page.getByRole('button', { name: 'Agent actions' }).first();
      if (touch) {
        await trigger.scrollIntoViewIfNeeded();
        await trigger.tap();
        const menu = page.getByRole('menu', { name: 'Agent actions' });
        await menu.waitFor();
        await settled(page);
        assert(await menu.evaluate((el) => !!el.closest('dialog')), 'a sheet');
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        await poll(() => hasFocus(trigger), { message: 'the menu gives the focus back' });
      }
      // A press on a tile opens its pane.
      const tile = page.locator(`[data-agent-tile="${agents[1]}"]`);
      await tile.scrollIntoViewIfNeeded();
      const { x, y, height: tall } = (await tile.boundingBox())!;
      await (touch ? page.touchscreen.tap(x + 30, y + tall - 20) : page.mouse.click(x + 30, y + tall - 20));
      await waitForAsync(
        page,
        async ({ session, pane }) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          return location.pathname.startsWith('/s/') && useStore.getState().getActivePaneId(session) === pane;
        },
        { session, pane: agents[1] },
      );
    });
    await step(`${scheme} ${device.name}: a finished task's facts`, async () => {
      await show(page, '/tasks/1');
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const tasks = useStore.getState().tasks.map((task: object) => ({ ...task, phase: 'done' }));
        useStore.setState({ tasks });
      });
      await page.getByRole('combobox', { name: 'Merging' }).waitFor({ state: 'detached' });
      const spare = (name: string) =>
        page.locator('[data-task-detail] dl > div').filter({ hasText: name })
          .evaluate((el) => el.clientHeight - el.querySelector('dd')!.clientHeight);
      assert.equal(await spare('Merging'), 0, 'Merging has room for a selector');
      assert.equal((await spare('Usage')) > 0, touch, 'room for a tap on the info tip');
    });

    await step(`${scheme} ${device.name}: empty pages in a short window`, async () => {
      await page.setViewportSize({ width, height: 240 });
      for (const route of ['/tasks', '/workspaces']) {
        await show(page, route);
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.setState({ tasks: [], workspaces: [] });
        });
        const icon = page.locator('[data-pages-view] h3:visible').locator('xpath=../../span[@aria-hidden]').first();
        await icon.waitFor();
        await settled(page);
        // From the top, the icon is below what is before it, and scrolling gets to it.
        const { top, above } = await icon.evaluate((el) => {
          let scroller = el.parentElement!;
          while (scroller.scrollHeight <= scroller.clientHeight || getComputedStyle(scroller).overflowY === 'visible')
            scroller = scroller.parentElement!;
          scroller.scrollTop = 0;
          const filter = [...document.querySelectorAll('[data-page-filter]')].find((box) => box.checkVisibility());
          const above = filter?.getBoundingClientRect().bottom ?? scroller.getBoundingClientRect().top;
          return { top: el.getBoundingClientRect().top, above };
        });
        assert(top >= above, `${route}: ${top}px, below ${above}px`);
      }
      await page.setViewportSize({ width, height });
    });
    await context.close();
  };

  // Agents that wait, as their hooks say. At a shell's prompt they would be gone.
  for (const pane of agents) {
    // Formatted, so the echoed command line doesn't match.
    await api(`/panes/${pane}/input`, { text: "printf 'agent-%s\\n' started; sleep 99999", keys: ['Enter'] });
    await poll(
      async () => {
        const shown = await fetch(`${url}/api/panes/${pane}/capture`, { headers: { Authorization: `Bearer ${token}` } });
        return (await shown.text()).includes('agent-started');
      },
      { message: "an agent's program never started" },
    );
    await api(`/panes/${pane}/notify`, { hook_event_name: 'PermissionRequest', session_id: pane, tool_name: 'Bash' });
  }
  const { OODI_TEST_SCHEME: onlyScheme, OODI_TEST_DEVICE: onlyDevice } = process.env;
  const schemes = (['light', 'dark'] as const).filter((scheme) => !onlyScheme || scheme === onlyScheme);
  const devices = DEVICES.filter(({ name }) => !onlyDevice || name === onlyDevice);
  assert(schemes.length && devices.length, 'an unknown OODI_TEST_SCHEME or OODI_TEST_DEVICE');
  for (const scheme of schemes)
    for (const device of devices) await check(device.touch ? safari : chromium, scheme, device);
  console.log('Task pages browser test passed');
} finally {
  await Promise.all([chromium.close(), safari.close()]);
  rmSync(parent, { recursive: true, force: true });
}
