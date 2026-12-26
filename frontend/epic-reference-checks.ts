/** Links between epics, tasks, workspaces and Needs you, for epic-planner-browser-test.ts. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import type { TaskView, Workspace } from './src/generated/protocol';
import {
  command,
  expectActionKeys,
  expectPageHints,
  focusMatches,
  hasFocus,
  poll,
  pressKey,
  settled,
  step,
  waitForAsync,
  writeConfig,
} from './browser-test-utils';

interface Setup {
  url: string;
  repo: string;
  agents: string;
  rest: (method: string, route: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
}

const store = <T>(page: Page, pick: 'tasks' | 'workspaces') =>
  page.evaluate(async (pick) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState()[pick];
  }, pick) as Promise<T[]>;

export async function checkReferences(page: Page, { url, repo, agents, rest }: Setup) {
  const TITLE = 'Linked references across every list';
  const post = async (route: string, body: unknown) => {
    const { status, body: reply } = await rest('POST', route, body);
    assert(status < 300, `${route}: ${status} ${JSON.stringify(reply)}`);
    return reply as { id: number };
  };
  const at = () => {
    const { pathname, search } = new URL(page.url());
    return pathname + search;
  };
  const go = async (route: string) => {
    await page.evaluate(async (route) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(route);
    }, route);
    await settled(page);
  };
  const back = async () => {
    await page.goBack();
    await settled(page);
  };
  const filter = page.locator('[data-page-filter] input');
  const list = page.locator('[data-page-section="list"]');
  const nested = () =>
    page
      .locator('[data-pages-view]')
      .evaluate((view) => view.querySelectorAll(':is(a, button) :is(a, button)').length);

  // The implementers hold, so nothing but this test changes their state.
  writeFileSync(path.join(agents, 'hold-implementer'), '');
  writeConfig('[tasks]\ninterface = "tui"\n\n[epics]\ninterface = "terminal"\nagent = "claude"\n');
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().config?.task_interface === 'tui';
  });
  const { id: epic } = await post('/api/epics', { title: TITLE, repo, planner: true });
  const { id: other } = await post('/api/epics', { title: 'Elsewhere' });
  const create = async (title: string, more: object = {}) =>
    (await post('/api/tasks', { title, body: '', repo, implementer: { cli: 'claude' }, epic, ...more })).id;
  const asking = await create('Asks while it runs');
  const lost = await create('Loses its agent');
  const draft = await create('Still a draft', { draft: true });
  // Names the epic without belonging to it, so the filter must not count it.
  const decoy = await create(`Follow up on E${epic}`, { draft: true, epic: other });

  const task = async (id: number) => (await store<TaskView>(page, 'tasks')).find((t) => t.id === id)!;
  const workspace = async (owner: { task: number } | { epic: number }) =>
    (await store<Workspace>(page, 'workspaces')).find((ws) => JSON.stringify(ws.owner) === JSON.stringify(owner))!;
  /** Waits for the pane's agent to start, so its own hooks don't clear the status set next. */
  const reported = (pane: string, states: string[]) =>
    waitForAsync(
      page,
      async ({ pane, states }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore
          .getState()
          .allSessions.some((s: any) =>
            s.windows.some((w: any) => w.panes.some((p: any) => p.id === pane && states.includes(p.agent_status.state))),
          );
      },
      { pane, states },
      30_000,
    );
  const block = async (pane: string, message: string) => {
    assert.equal((await rest('POST', `/api/panes/${pane}/agent-status`, { state: 'blocked', message })).status, 204);
    await reported(pane, ['blocked']);
  };
  for (const id of [asking, lost])
    await poll(async () => (await task(id))?.implementer_pane, { timeout: 60_000, message: `T${id} never started` });
  await poll(async () => (await workspace({ epic }))?.agent?.pane_id, { timeout: 60_000, message: 'no planner' });
  const planner = (await workspace({ epic })).agent!.pane_id!;
  await reported(planner, ['done']);
  const implementer = (await task(asking)).implementer_pane!;
  await reported(implementer, ['working', 'done', 'idle']);
  await block(implementer, 'Which column?');
  await block(planner, 'Which milestone?');
  // An agent outside the epic: only the global count has it.
  const plain = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions.find((s: any) => s.name === '0').windows[0].panes[0].id as string;
  });
  await block(plain, `Unrelated to E${epic}?`);
  assert.equal((await rest('DELETE', `/api/panes/${(await task(lost)).implementer_pane}`)).status, 204);
  await poll(async () => (await task(lost)).attention, { timeout: 60_000, message: 'no attention' });

  const count = page.locator(`[data-epic-needs-you="${epic}"]`);
  const badge = (id: number) => list.locator(`[data-task-row="${id}"] [data-task-epic-badge="${epic}"]`);
  const nav = page.locator('a[data-nav-page="needs-you"]');

  await step('an epic’s count opens Needs you with just what it counts', async () => {
    // The list it opens ignores folds and the timeline's day.
    await go('/tasks');
    await page.evaluate(() => {
      sessionStorage.setItem('oodi.tasks.folded', JSON.stringify(['attention', 'running']));
      sessionStorage.setItem('oodi.tasks.layout', 'timeline');
    });
    await page.goto(`${url}/epics/${epic}`);
    await count.waitFor();
    // Folding a counted task on the epic's page changes nothing here.
    await page.locator('[data-page-section="tasks"] [data-task-group-toggle="attention"]').click();
    assert.equal(await count.innerText(), '3 need you');
    assert.equal(await count.getAttribute('aria-label'), `3 need you in E${epic}`);
    assert.equal(await count.locator('[data-state-shape]').count(), 0);
    assert.equal(await nested(), 0, 'nested controls on Epics');
    await go('/epics');
    await filter.fill('Linked');
    await pressKey(page, 'ArrowDown');
    assert(await focusMatches(page, `[data-epic-row="${epic}"] button`));
    const from = at();
    await expectPageHints(page, ['left: links', 'enter: open']);
    await pressKey(page, 'ArrowRight');
    assert(await hasFocus(count));
    await expectPageHints(page, ['enter: go there'], ['enter: open']);
    await expectActionKeys(page);
    await pressKey(page, 'ArrowLeft');
    assert(await focusMatches(page, `[data-epic-row="${epic}"] button`));
    const total = await nav.getAttribute('aria-label');
    await pressKey(page, 'ArrowRight');
    await pressKey(page, 'Enter');
    await settled(page);
    assert.equal(at(), `/needs-you?filter=E${epic}`);
    const expectCounted = async (view: Page) => {
      await view.locator(`[data-blocked-agent="${planner}"]`).waitFor();
      const rows = view.locator('[data-page-section="list"] [data-task-row]');
      const ids = await rows.evaluateAll((all) => all.map((row) => Number(row.getAttribute('data-task-row'))));
      assert.deepEqual(ids.sort((a, b) => a - b), [asking, lost]);
      assert.equal(await view.locator('[data-blocked-agent]').count(), 1);
      assert.equal(await view.locator('[data-page-filter] input').inputValue(), `E${epic}`);
    };
    await expectCounted(page);
    assert.equal(await nav.getAttribute('aria-label'), total, 'the badge counts everything');
    await back();
    assert.equal(at(), from);
    assert.equal(await filter.inputValue(), 'Linked');
    assert(await hasFocus(count));
    await page.goForward();
    await settled(page);
    await expectCounted(page);

    assert.equal(at(), `/needs-you?filter=E${epic}`);
    await back();
    assert.equal(at(), from);
    assert.equal(await filter.inputValue(), 'Linked');
    assert(await hasFocus(count));
    await pressKey(page, 'Enter');
    assert.equal(at(), `/needs-you?filter=E${epic}`);
    await expectCounted(page);

    // Its details keep the address's filter; elsewhere the user's own one returns.
    await list.locator(`[data-task-row="${lost}"] button`).click();
    await settled(page);
    assert.equal(at(), `/needs-you/${lost}?filter=E${epic}`);
    await expectCounted(page);
    await nav.click();
    await settled(page);
    assert.equal(at(), '/needs-you');
    assert.equal(await filter.inputValue(), '');
    await go('/tasks');
    await filter.fill('own');
    await go(`/needs-you?filter=E${epic}`);
    await expectCounted(page);
    await go('/tasks');
    assert.equal(await filter.inputValue(), 'own', 'the link replaced the filter on Tasks');

    // Revisit a linked entry after changing the personal query elsewhere.
    await go(`/needs-you?filter=E${epic}`);
    await badge(asking).click();
    await page.waitForURL(`**/epics/${epic}`);
    await go('/tasks');
    await filter.fill('newer');
    await back();
    await back();
    await expectCounted(page);
    assert(await hasFocus(badge(asking)));
    await page.goForward();
    await settled(page);
    assert.equal(at(), `/epics/${epic}`);
    await back();
    assert.equal(at(), `/needs-you?filter=E${epic}`);
    await expectCounted(page);
    assert(await hasFocus(badge(asking)));
    await go('/tasks');
    assert.equal(await filter.inputValue(), 'newer');
    await filter.fill('');
    await go(`/needs-you?filter=E${epic}`);
    await expectCounted(page);

    // Folding here is this list's. Editing the filter makes it the user's: the address and folds go back.
    await list.locator('[data-task-group-toggle="attention"]').click();
    await list.locator('[data-task-row]').first().waitFor({ state: 'detached' });
    await list.locator('[data-task-group-toggle="attention"]').click();
    await expectCounted(page);
    await filter.fill('');
    await settled(page);
    assert.equal(at(), '/needs-you');
    await page.getByRole('radio', { name: 'Timeline', exact: true, checked: true }).waitFor();
    await page.locator('[data-blocked-agent]').nth(1).waitFor();
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    await list.locator('[data-task-group-toggle="attention"][aria-expanded="false"]').waitFor();
    await list.locator('[data-task-group-toggle="attention"]').click();

    // A modified click opens the same list in a tab and leaves this page alone.
    await go(from);
    await filter.fill('Linked');
    const [tab] = await Promise.all([
      page.context().waitForEvent('page'),
      count.click({ modifiers: ['ControlOrMeta'] }),
    ]);
    await expectCounted(tab);
    await tab.close();
    assert.equal(at(), from);
    assert.equal(await filter.inputValue(), 'Linked');
  });

  await step('a task row’s epic opens it, and Back returns to the filtered list', async () => {
    await go('/tasks');
    await filter.fill(`E${epic}`);
    assert.equal(await list.locator(`[data-task-row="${decoy}"]`).count(), 0, 'E numbers match only the epic');
    await list.locator(`[data-task-row="${lost}"] button`).click();
    await settled(page);
    assert.equal(at(), `/tasks/${lost}`);
    assert.equal(await nested(), 0, 'nested controls on Tasks');
    // From another row, without selecting it.
    await badge(asking).click();
    await settled(page);
    assert.equal(at(), `/epics/${epic}`);
    await filter.fill('Linked');
    await count.click();
    await settled(page);
    const expectEpic = async (query: string) => {
      assert.equal(at(), `/epics/${epic}`);
      assert.equal(await filter.inputValue(), query);
      assert(await list.locator(`[data-epic-row="${epic}"][data-page-section-focus]`).isVisible());
      assert(await hasFocus(count));
    };
    await back();
    await expectEpic('Linked');
    await filter.fill('references');
    await settled(page);
    assert(await hasFocus(filter));
    const expectTask = async () => {
      assert.equal(at(), `/tasks/${lost}`);
      assert.equal(await filter.inputValue(), `E${epic}`);
      assert(await list.locator(`[data-task-row="${lost}"][data-page-section-focus]`).isVisible());
      assert(await hasFocus(badge(asking)));
    };
    await back();
    await expectTask();
    await page.goForward();
    await settled(page);
    await expectEpic('references');
    // A new entry can keep the same list mounted.
    await go('/epics');
    await filter.fill('no matches');
    await back();
    await expectEpic('references');
    await back();
    await expectTask();
    await pressKey(page, 'Enter');
    await settled(page);
    assert.equal(at(), `/epics/${epic}`);
    await back();
    // Arrows go on from the focused row.
    const rows = await list
      .locator('[data-task-row]')
      .evaluateAll((all) => all.map((row) => Number(row.getAttribute('data-task-row'))));
    // The planner drafts one too.
    const next = rows[rows.indexOf(asking) + 1];
    await pressKey(page, 'ArrowDown');
    assert.equal(at(), `/tasks/${next}`);
    assert(await focusMatches(page, `[data-task-row="${next}"] button`));

    // An explicit detail stays open beside a miss.
    await filter.fill('nothing like it');
    await page.locator(`[data-task-detail="${next}"] [data-task-epic-link]`).click();
    await settled(page);
    await back();
    assert.equal(at(), `/tasks/${next}`);
    assert(await focusMatches(page, '[data-task-epic-link]'));
    await page.getByRole('button', { name: 'Clear filter', exact: true }).click();
    await settled(page);
    assert(await focusMatches(page, '[data-page-filter] input'));
    assert.equal(await filter.inputValue(), '');
  });

  await step('an epic’s task rows name the window once and return to their row', async () => {
    await go(`/epics/${epic}`);
    const tasks = page.locator('[data-page-section="tasks"]');
    // Still folded from the first step.
    await tasks.locator('[data-task-group-toggle="attention"][aria-expanded="false"]').click();
    const row = tasks.locator(`[data-task-row="${asking}"]`);
    const ws = await workspace({ task: asking });
    const chip = row.locator(`[data-epic-chip="W${ws.id}"]`);
    await chip.waitFor();
    assert.equal((await row.innerText()).split(ws.branch!).length - 1, 1, 'the branch shows only in the chip');
    const draftRow = tasks.locator(`[data-task-row="${draft}"]`);
    assert.doesNotMatch(await draftRow.innerText(), /workspace/);
    assert.match(await draftRow.innerText(), /proj/);
    await row.locator('button').first().click();
    await settled(page);
    assert.equal(at(), `/tasks/${asking}`);
    await back();
    assert(await focusMatches(page, `[data-page-section="tasks"] [data-task-row="${asking}"] button`));
    await pressKey(page, 'Enter');
    await settled(page);
    assert.equal(at(), `/tasks/${asking}`);
    await page.setViewportSize({ width: 768, height: 800 });
    await settled(page);
    const location = page.getByRole('navigation', { name: 'Location' });
    await location.getByRole('heading', { name: 'Tasks', exact: true }).waitFor();
    const detail = page.locator(`[data-task-detail="${asking}"]`);
    await detail.getByText(`T${asking} Asks while it runs`, { exact: true }).waitFor();
    await detail.locator('[data-task-epic-link]').waitFor();
    await page.setViewportSize({ width: 1400, height: 900 });
  });

  await step('a workspace row’s owner opens the task or epic, never the shell', async () => {
    const closed = await workspace({ task: lost });
    await command(page, { type: 'kill_window', window_id: closed.window_id });
    await waitForAsync(
      page,
      async (id) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().workspaces.find((ws: Workspace) => ws.id === id).window_id == null;
      },
      closed.id,
    );
    await go('/workspaces');
    await filter.fill('proj');
    const owner = list.locator(`[data-workspace-row="${closed.id}"] [data-workspace-task="${lost}"]`);
    assert.equal(await owner.getAttribute('aria-label'), `Task T${lost} Loses its agent`);
    assert.equal(await nested(), 0, 'nested controls on Workspaces');
    await list.locator(`[data-workspace-row="${closed.id}"] button`).focus();
    await settled(page);
    await pressKey(page, 'ArrowRight');
    assert(await hasFocus(owner));
    await expectActionKeys(page);
    await pressKey(page, 'Enter');
    await settled(page);
    assert.equal(at(), `/tasks/${lost}`);
    await back();
    assert.equal(at(), '/workspaces');
    assert.equal(await filter.inputValue(), 'proj');
    assert(await hasFocus(owner));
    const after = await workspace({ task: lost });
    assert.deepEqual([after.phase, after.window_id, after.shell_pane], ['active', null, null]);
    const planning = await workspace({ epic });
    await list.locator(`[data-workspace-row="${planning.id}"] [data-workspace-planner="${epic}"]`).click();
    await settled(page);
    assert.equal(at(), `/epics/${epic}`);

    // Open makes the one replacement shell.
    const windows = () =>
      page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().allSessions.flatMap((s: any) => s.windows).length as number;
      });
    const before = await windows();
    await go(`/workspaces/${closed.id}`);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.waitForURL(/\/s\//);
    assert.equal(await windows(), before + 1);
    assert((await workspace({ task: lost })).shell_pane);
  });

  await step('references take taps on a small tablet and Back returns to the list', async () => {
    const tablet = await page.context().browser()!.newPage({
      storageState: await page.context().storageState(),
      hasTouch: true,
      viewport: { width: 820, height: 1180 },
    });
    const planning = await workspace({ epic });
    const cases = [
      ['/tasks', `E${epic}`, `[data-task-row="${asking}"] [data-task-epic-badge]`, `/epics/${epic}`],
      ['/epics', 'Linked', `[data-epic-needs-you="${epic}"]`, `/needs-you?filter=E${epic}`],
      ['/workspaces', 'proj', `[data-workspace-row="${planning.id}"] [data-workspace-planner]`, `/epics/${epic}`],
    ];
    for (const width of [1024, 768])
      for (const [route, query, selector, target] of cases) {
        await tablet.setViewportSize({ width, height: 1024 });
        await tablet.goto(`${url}${route}`);
        const link = tablet.locator(`[data-page-section="list"] ${selector}`);
        await link.waitFor();
        await settled(tablet);
        await tablet.locator('[data-page-filter] input').fill(query);
        await settled(tablet);
        const cursor = tablet.locator('[data-task-row][data-page-section-focus]');
        let selected: string | null = null;
        if (route === '/tasks') {
          await pressKey(tablet, 'Tab');
          await pressKey(tablet, 'ArrowDown');
          assert(await focusMatches(tablet, '[data-task-row][data-page-section-focus] button'));
          selected = await cursor.getAttribute('data-task-row');
        }
        await link.scrollIntoViewIfNeeded();
        await settled(tablet);
        const box = (await link.boundingBox())!;
        assert(box.x >= 0 && box.x + box.width <= width, `${width}px ${route}: ${JSON.stringify(box)}`);
        // A badge takes taps around it too.
        const taps = await link.evaluate((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return [-15, 15].map((dy) => el.contains(document.elementFromPoint(x + width / 2, y + height / 2 + dy)));
        });
        assert.deepEqual(taps, [true, true], `${width}px ${route}: 30px takes taps`);
        const own = await link.evaluate((el) => {
          const button = el.closest('[data-task-row], [data-epic-row], [data-workspace-row]')!.querySelector('button')!;
          const { x, width } = button.getBoundingClientRect();
          return { x, width };
        });
        assert(own.width >= 120 && own.x + own.width <= box.x + 0.5, `${width}px ${route}: row ${JSON.stringify(own)}`);
        // The address names the selected row.
        const from = tablet.url();
        await tablet.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        await tablet.waitForURL(`${url}${target}`);
        await settled(tablet);
        await tablet.goBack();
        await settled(tablet);
        assert(await hasFocus(link));
        await tablet.goForward();
        await settled(tablet);
        assert.equal(tablet.url(), `${url}${target}`);
        await tablet.goBack();
        await settled(tablet);
        assert.equal(tablet.url(), from);
        assert.equal(await tablet.locator('[data-page-filter] input').inputValue(), query);
        if (selected) {
          assert(await cursor.isVisible());
          assert.equal(await cursor.getAttribute('data-task-row'), selected);
        }
        assert(await hasFocus(link), `${width}px ${route}: focus after Back`);
        await pressKey(tablet, 'Enter');
        assert.equal(tablet.url(), `${url}${target}`);
      }
    await tablet.close();
  });
  for (const pane of [implementer, planner, plain]) await rest('DELETE', `/api/panes/${pane}/agent-status`);
}
