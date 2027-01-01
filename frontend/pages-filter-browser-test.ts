/** Run with `bun browser-test-stack.ts pages-filter-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { EpicView, TaskView, Workspace } from './src/generated/protocol';
import {
  pageHints,
  expectPageHints,
  expectSelectionTint,
  focusMatches,
  launchBrowser,
  pressKey,
  settled,
  step,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const narrow = { width: 700, height: 600 };
const desktop = { width: 1440, height: 900 };
const browser = await launchBrowser();
const page = await browser.newPage({ viewport: narrow });
const press = (key: string) => pressKey(page, key);
const filter = page.locator('[data-page-filter] input');
const checkColumn = async () => {
  assert.equal(await filter.count(), 1);
  assert.deepEqual(await page.locator('[data-page-filter]').evaluate((el) => {
    const field = el.getBoundingClientRect();
    const column = el.closest('[data-page-section="list"]')!.getBoundingClientRect();
    return [column.width, field.left - column.left, field.top - column.top, field.width, field.height];
  }), [320, 16, 16, 288, 28]);
};
const resetFilter = page.getByRole('button', { name: 'Clear filter', exact: true });
const clearMiss = async (message: string) => {
  await page.getByRole('heading', { name: message }).waitFor();
  await resetFilter.click();
  await settled(page);
  assert.equal(await filter.inputValue(), '');
  assert(await focusMatches(page, '[data-page-filter] input'));
  assert.equal(await resetFilter.count(), 0);
};
const detail = page.locator('[data-page-section="detail"]');
const expectEscape = async (action: string) =>
  assert.deepEqual(
    (await pageHints(page)).filter((hint) => hint.startsWith('esc:')),
    [`esc: ${action}`],
  );
const results = ['tab: results', 'down: results'];
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-filters-')));
try {
  // Workspace filters also match the repository and base branch. Keep both free of "a".
  const repo = path.join(parent, 'proj');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args]);
  git('init', '-q', '-b', 'trunk');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Initial', '--allow-empty');
  await page.goto(`${url}/tasks`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.locator('[data-pages-view="tasks"]').waitFor();
  await settled(page);

  const phone = { width: 390, height: 680 };
  const clear = page.getByRole('button', { name: 'Clear Filter tasks' });
  const emptyTasks = page.getByRole('heading', { name: 'No tasks yet' });
  await step('on a narrow empty page the heading shows section focus', async () => {
    await emptyTasks.waitFor();
    await page.locator('[data-pages-view]').focus();
    await expectSelectionTint(emptyTasks);
    await page.keyboard.press('Shift');
    await detail.focus();
    await expectSelectionTint(emptyTasks);
  });

  await step('resize keeps the active task filter clearable on an empty list', async () => {
    await page.setViewportSize(desktop);
    await filter.fill('zzzz');
    await page.setViewportSize(phone);
    await settled(page);
    assert(await emptyTasks.isVisible());
    assert.equal(await resetFilter.count(), 0);
    assert.equal(await filter.inputValue(), 'zzzz');
    await expectEscape('clear filter');
    await clear.click();
    await settled(page);
    assert.equal(await filter.count(), 0);
    assert(await focusMatches(page, '[data-pages-view]'));
    assert(await emptyTasks.isVisible());
    await expectPageHints(page, ['t: timeline'], ['esc: clear filter', '/: filter']);
  });

  const filterTimelineThenList = async () => {
    await press('t');
    assert(await page.getByRole('radio', { name: 'Timeline', exact: true }).isChecked());
    await filter.fill('zzzz');
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    await settled(page);
    assert(await emptyTasks.isVisible());
    assert.equal(await filter.inputValue(), 'zzzz');
    assert(await clear.isVisible());
  };
  const escapeEmptyFilter = async () => {
    await expectEscape('clear filter');
    await press('Escape');
    assert.equal(await filter.count(), 0);
    assert(await focusMatches(page, '[data-pages-view]'));
  };

  await step('Escape works after resizing the focused empty list', async () => {
    // Resizing would put Clear under the mouse, and Escape closes its tooltip first.
    await page.mouse.move(0, 0);
    await page.setViewportSize(desktop);
    await filter.fill('zzzz');
    await page.locator('[data-task-list]').focus();
    await page.setViewportSize(phone);
    await settled(page);
    await escapeEmptyFilter();
  });

  await step('Escape works immediately after switching from Timeline to List', async () => {
    await filterTimelineThenList();
    await escapeEmptyFilter();
    await filterTimelineThenList();
    await press('/');
    assert(await focusMatches(page, '[data-page-filter] input'));
    await escapeEmptyFilter();
  });

  await step('clicks on empty list controls survive deleting the last character', async () => {
    await filterTimelineThenList();
    await filter.fill('z');
    await press('Backspace');
    assert.equal(await filter.inputValue(), '');
    const timeline = page.getByRole('radio', { name: 'Timeline', exact: true });
    await timeline.click();
    await settled(page);
    assert(await timeline.isChecked());

    await filter.fill('z');
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    await settled(page);
    await press('/');
    await press('Backspace');
    assert.equal(await filter.inputValue(), '');
    await page.locator('[data-task-view]').getByRole('button', { name: 'New task' }).click();
    const dialog = page.getByRole('dialog', { name: 'New task' });
    await dialog.waitFor();
    await press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  });

  await step('editing through an empty query keeps typing in the field until blur', async () => {
    await filterTimelineThenList();
    await filter.fill('zz');
    await press('Backspace');
    await press('Backspace');
    await press('n');
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await filter.inputValue(), 'n');
    await filter.fill(' ');
    assert(await focusMatches(page, '[data-page-filter] input'));
    await filter.blur();
    await settled(page);
    assert.equal(await filter.count(), 0);
  });

  await step('a task arriving keeps the query and focus, and Needs you shares the query', async () => {
    await page.setViewportSize(desktop);
    await filter.fill('zzzz');
    await page.setViewportSize(phone);
    await settled(page);
    assert(await focusMatches(page, '[data-page-filter] input'));
    const response = await fetch(`${url}/api/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Other', repo, implementer: { cli: 'claude' }, draft: true }),
    });
    assert(response.ok, `create draft: ${response.status}`);
    await page.getByRole('heading', { name: 'No tasks match the filter.' }).waitFor();
    assert(await focusMatches(page, '[data-page-filter] input'));
    assert.equal(await filter.inputValue(), 'zzzz');
    assert.equal(await page.locator('[data-task-row]').count(), 0);
    await page.getByRole('radio', { name: 'Timeline', exact: true }).click();
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    await settled(page);
    assert(await focusMatches(page, '[data-pages-view]'));
    await page.keyboard.press('Control+a');
    await press('n');
    await page.getByRole('heading', { name: 'Nothing needs you' }).waitFor();
    assert.equal(await filter.inputValue(), 'zzzz');
    assert(await clear.isVisible());
    await press('Escape');
    assert.equal(await filter.count(), 0);
    await page.keyboard.press('Control+a');
    await press('t');
    await page.locator('[data-task-row]').waitFor();
    assert.equal(await filter.inputValue(), '');
  });

  await step('focus follows the task toolbar across the phone breakpoint', async () => {
    const layout = page.getByRole('radio', { name: 'List', exact: true });
    for (const control of [filter, layout]) {
      await control.focus();
      if (control === filter) {
        await filter.fill('Other');
        await filter.evaluate((input: HTMLInputElement) => input.setSelectionRange(1, 4, 'backward'));
      }
      for (const size of [desktop, phone]) {
        await page.setViewportSize(size);
        await settled(page);
        assert(await control.evaluate((el) => el === document.activeElement), `lost ${control} at ${size.width}px`);
        if (control === filter) {
          assert.deepEqual(await filter.evaluate((input: HTMLInputElement) => [
            input.value, input.selectionStart, input.selectionEnd, input.selectionDirection,
          ]), ['Other', 1, 4, 'backward']);
        }
      }
    }
    await filter.fill('');
    await settled(page);
  });

  await step('clear a miss in List and Timeline', async () => {
    for (const layout of ['List', 'Timeline']) {
      await page.getByRole('radio', { name: layout, exact: true }).click();
      await filter.fill('missing');
      await settled(page);
      await expectPageHints(page, ['tab: next control'], results);
      await clearMiss('No tasks match the filter.');
      assert.equal(await page.locator('[data-task-row], [data-timeline-row]').count(), 1);
    }
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    await settled(page);
  });

  await step('desktop Tasks keeps the filter column through a miss and recovery', async () => {
    await page.setViewportSize(desktop);
    await detail.waitFor();
    await settled(page);
    await checkColumn();
    await filter.fill('Other');
    await settled(page);
    await checkColumn();
    await filter.fill('missing');
    await detail.getByRole('button', { name: 'Clear filter', exact: true }).waitFor();
    await checkColumn();
    await clearMiss('No tasks match the filter.');
    await checkColumn();
    await page.getByRole('radio', { name: 'Timeline', exact: true }).click();
    await page.locator('[data-task-timeline-all]').waitFor();
    await settled(page);
    assert.deepEqual(await page.locator('[data-page-filter]').evaluate((el) => {
      const section = el.closest('[data-page-section="timeline"]')!;
      const timeline = section.querySelector('[data-task-timeline-all]')!.getBoundingClientRect();
      const field = el.getBoundingClientRect();
      return [timeline.top - field.bottom, timeline.left - field.left, timeline.right - field.right];
    }), [12, 0, 0]);
    await page.getByRole('radio', { name: 'List', exact: true }).click();
  });

  await step('folding every group keeps the desktop Tasks column', async () => {
    await page.setViewportSize(desktop);
    await detail.waitFor();
    const list = page.locator('[data-task-list]');
    const row = list.locator('[data-task-row] button').first();
    await row.focus();
    await settled(page);
    const width = (await list.boundingBox())!.width;
    assert.equal(width, 320);
    await press('Space');
    await row.waitFor({ state: 'hidden' });
    assert.equal((await list.boundingBox())!.width, width);
    assert(await detail.isVisible());
    await press('U');
    await row.waitFor();
    assert.equal((await list.boundingBox())!.width, width);
  });

  await step('typing into a linked Needs you filter keeps focus when Timeline returns', async () => {
    await page.evaluate(() => sessionStorage.setItem('oodi.tasks.layout', 'timeline'));
    await page.goto(`${url}/needs-you?filter=E1`);
    await page.locator('[data-task-list] [data-page-filter] input').waitFor();
    await settled(page);
    assert.equal(await filter.inputValue(), 'E1');
    // Catch the first commit, before the next animation frame can repair focus.
    await filter.focus();
    const caret = await filter.evaluate((input: HTMLInputElement) => {
      const root = input.closest('[data-task-view]')!;
      return new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          const next = root.querySelector<HTMLInputElement>('[data-page-section="timeline"] [data-page-filter] input');
          if (!next) return;
          observer.disconnect();
          clearTimeout(timeout);
          resolve([document.activeElement === next, next.value, next.selectionStart, next.selectionEnd]);
        });
        const timeout = setTimeout(() => {
          observer.disconnect();
          resolve(null);
        }, 5000);
        observer.observe(root, { subtree: true, childList: true });
        input.setRangeText('2', 1, 1, 'end');
        input.dispatchEvent(new InputEvent('input', { bubbles: true, data: '2' }));
      });
    });
    assert.deepEqual(caret, [true, 'E21', 2, 2]);
    await page.keyboard.press('3');
    await settled(page);
    assert.equal(await filter.inputValue(), 'E231');
    assert.equal(new URL(page.url()).search, '');
    await filter.fill('');
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    await page.goto(`${url}/tasks`);
    await settled(page);
  });

  await step('the last blocked agent resolves while filtered', async () => {
    await page.setViewportSize(desktop);
    const pane = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions[0].windows[0].panes[0].id as string;
    });
    const status = `${url}/api/panes/${pane}/agent-status`;
    assert((await page.request.post(status, { headers, data: { state: 'blocked', message: 'Approve build?' } })).ok());
    const nav = page.locator('a[data-nav-page="needs-you"]');
    await nav.click();
    const agent = page.locator('[data-blocked-agent] button');
    await agent.waitFor();
    await settled(page);
    const field = page.locator('[data-task-list] [data-page-filter]');
    const width = (await field.boundingBox())!.width;
    await filter.fill('absent');
    await resetFilter.waitFor();
    assert.equal((await field.boundingBox())!.width, width);
    assert.equal(await nav.getAttribute('aria-label'), 'Needs you, 1');
    await clearMiss('No tasks or agents match the filter.');
    await filter.fill('approve');
    await press('ArrowDown');
    assert(await focusMatches(page, '[data-blocked-agent] button'));
    assert((await page.request.delete(status, { headers })).ok());
    await page.getByRole('heading', { name: 'Nothing needs you' }).waitFor();
    await settled(page);
    assert.equal(await nav.getAttribute('aria-label'), 'Needs you, 0');
    assert.equal(await resetFilter.count(), 0);
    assert(await focusMatches(page, '[data-pages-view]'));
    await press('Escape');
    assert.equal(await filter.inputValue(), '');
  });

  for (const kind of ['epic', 'workspace'] as const) {
    const list = `/${kind}s`;
    const rows = page.locator(`[data-${kind}-row]`);
    const create = async (title: string) => {
      const body = kind === 'workspace' ? { title, repo, interface: 'none' } : { title };
      const response = await fetch(`${url}/api/${kind}s`, { method: 'POST', headers, body: JSON.stringify(body) });
      assert(response.ok, `create ${title}: ${response.status}`);
      return (await response.json()).id as number;
    };
    const beta = await create('Beta');
    await create('Other');
    const alpha = await create('Alpha');
    if (kind === 'workspace')
      await waitForAsync(page, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().workspaces.filter((w: { phase: string }) => w.phase === 'active').length === 3;
      });
    const expectSelected = async (id: number, title: string) => {
      assert.equal(new URL(page.url()).pathname, `${list}/${id}`);
      assert((await detail.innerText()).includes(title), `${title} detail`);
    };
    const filterList = async () => {
      await press('/');
      assert(await focusMatches(page, '[data-page-filter] input'));
      await press('a');
      assert.equal(await rows.count(), 2);
      await expectPageHints(page, results);
      await expectEscape('clear filter');
    };

    await step(`narrow ${kind} detail releases the filter keys and keeps the query`, async () => {
      await page.setViewportSize(narrow);
      await page.keyboard.press('Control+a');
      await press(kind === 'workspace' ? 'w' : 'e');
      assert.equal(new URL(page.url()).pathname, list);
      await filter.fill('missing');
      await clearMiss(`No ${kind}s match the filter.`);
      assert.equal(await rows.count(), 3);
      await press('Escape');
      await filterList();
      await press('ArrowDown');
      await expectSelected(alpha, 'Alpha');
      assert.equal(await filter.count(), 0);
      assert(await focusMatches(page, '[data-pages-view]'));
      await expectPageHints(
        page,
        ['tab: next page', `down: select ${kind}`, 'enter: open'],
        [...results, '/: filter'],
      );
      await expectEscape(`all ${kind}s`);
      await press('ArrowDown');
      await expectSelected(beta, 'Beta');
      assert(await focusMatches(page, '[data-pages-view]'));
      await expectSelectionTint(detail.locator('[data-detail-title]'));
      await press('Enter');
      assert(await focusMatches(page, '[data-page-section="detail"]'));
      await expectSelectionTint(detail.locator('[data-detail-title]'));
      await expectPageHints(page, ['tab: next control'], [...results, 'enter: open']);
      await expectEscape(`all ${kind}s`);
      // A confirmation gets the first Escape and gives focus back to the detail.
      await press(kind === 'workspace' ? 'X' : 'x');
      const confirm = page.getByRole('alertdialog');
      await confirm.waitFor();
      await press('Escape');
      await confirm.waitFor({ state: 'hidden' });
      assert(await focusMatches(page, '[data-page-section="detail"]'));
      await expectSelected(beta, 'Beta');
      await press('Escape');
      assert.equal(new URL(page.url()).pathname, list);
      assert(await focusMatches(page, '[data-pages-view]'));
      assert.equal(await filter.inputValue(), 'a');
      assert.equal(await rows.count(), 2);
      await expectPageHints(page, ['tab: next page', '/: filter'], [...results, 'tab: next control']);
      await expectEscape('clear filter');
      // Return directly from the view, without focusing the detail first.
      await press('/');
      await press('Tab');
      await expectSelected(alpha, 'Alpha');
      await press('Escape');
      assert(await focusMatches(page, '[data-pages-view]'));
      assert.equal(await filter.inputValue(), 'a');
      await expectPageHints(page, ['tab: next page'], results);
      await press('Escape');
      assert.equal(await filter.inputValue(), '');
      assert.equal(await rows.count(), 3);
    });

    await step(`desktop ${kind} filter hands focus to the selected result`, async () => {
      await page.setViewportSize(desktop);
      await detail.waitFor();
      await settled(page);
      // The input itself makes room for its clear button when the query is nonempty.
      const field = page.locator('[data-page-filter]');
      await checkColumn();
      const width = (await field.boundingBox())!.width;
      await filter.fill('a');
      await settled(page);
      assert.equal((await field.boundingBox())!.width, width);
      await filter.fill('missing');
      await detail.getByRole('button', { name: 'Clear filter', exact: true }).waitFor();
      assert.equal((await field.boundingBox())!.width, width);
      await clearMiss(`No ${kind}s match the filter.`);
      assert.equal((await field.boundingBox())!.width, width);
      await press('Escape');
      await filterList();
      await press('ArrowDown');
      await expectSelected(alpha, 'Alpha');
      assert(await focusMatches(page, `[data-${kind}-row="${alpha}"] button`));
      await expectPageHints(page, ['tab: next section', 'enter: open'], results);
      await press('ArrowDown');
      await expectSelected(beta, 'Beta');
      assert(await focusMatches(page, `[data-${kind}-row="${beta}"] button`));
      // A different row still matches, while the detail keeps showing Beta.
      await press('/');
      await filter.fill('Other');
      await settled(page);
      assert.equal(await rows.count(), 1);
      await expectSelected(beta, 'Beta');
      await page.locator('[data-page-section="list"]').focus();
      await press('Tab');
      assert(await focusMatches(page, '[data-page-section="detail"]'));
      await expectSelectionTint(detail.locator('[data-detail-title]'));
      await filter.fill('a');
      await expectPageHints(page, results);
      await press('Tab');
      assert(await focusMatches(page, `[data-${kind}-row="${beta}"] button`));
      assert.equal(await filter.inputValue(), 'a');
      await expectEscape('clear filter');
      await press('Enter');
      assert(await focusMatches(page, '[data-page-section="detail"]'));
      if (kind === 'epic') {
        await expectEscape('back to list');
        await press('Escape');
        assert(await focusMatches(page, `[data-epic-row="${beta}"] button`));
        assert.equal(await filter.inputValue(), 'a');
      }
      await expectEscape('clear filter');
      await press('Escape');
      assert.equal(await filter.inputValue(), '');
      assert.equal(await rows.count(), 3);

      // Resizing can remove the focused filter without a route change.
      await filterList();
      await page.setViewportSize(narrow);
      await filter.waitFor({ state: 'detached' });
      await settled(page);
      await expectSelected(beta, 'Beta');
      assert(await focusMatches(page, '[data-pages-view]'));
      await expectPageHints(page, ['tab: next page'], results);
      await expectEscape(`all ${kind}s`);
      await press('Escape');
      assert.equal(await filter.inputValue(), 'a');
    });

    if (kind === 'epic') await step('epic folds survive a miss, route changes and a fully folded Tasks list', async () => {
      for (const epic of [alpha, beta]) {
        const response = await fetch(`${url}/api/tasks`, {
          method: 'POST', headers,
          body: JSON.stringify({ title: 'Plan', repo, implementer: { cli: 'claude' }, draft: true, epic }),
        });
        assert(response.ok, `create draft: ${response.status}`);
      }
      await page.setViewportSize(desktop);
      await page.goto(`${url}/tasks`);
      const toggle = page.locator('[data-task-group-toggle="draft"]');
      await toggle.click();
      await settled(page);
      assert.equal(await page.locator('[data-task-list] [data-task-row]').count(), 0);
      await page.goto(`${url}/epics`);
      const row = detail.locator('[data-task-row]');
      await row.waitFor();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      await toggle.click();
      await page.locator(`[data-epic-row="${beta}"] button`).first().click();
      await expectSelected(beta, 'Beta');
      await row.waitFor();
      await page.locator(`[data-epic-row="${alpha}"] button`).first().click();
      await expectSelected(alpha, 'Alpha');
      await settled(page);
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      await toggle.click();
      await row.waitFor();
      const listColumn = page.locator('[data-page-section="list"]');
      const width = (await listColumn.boundingBox())!.width;
      await filter.fill('missing');
      await page.getByRole('heading', { name: 'No epics match the filter.' }).waitFor();
      await expectPageHints(page, [], results);
      await toggle.click();
      await settled(page);
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert(await toggle.isVisible());
      assert.equal(await row.count(), 0);
      await expectSelected(alpha, 'Alpha');
      assert.equal((await listColumn.boundingBox())!.width, width);
      assert(await resetFilter.isVisible());
      await page.reload();
      await toggle.waitFor();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      await page.evaluate(() => Object.defineProperty(window, 'sessionStorage', {
        get() { throw new Error('Storage unavailable'); },
      }));
      await toggle.click();
      await row.waitFor();
      await toggle.click();
      await row.waitFor({ state: 'hidden' });
      await page.goto(`${url}/tasks`);
      await toggle.waitFor();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    });

    if (kind === 'epic') await step('returning after a task row disappears preserves history', async () => {
      await page.locator('[data-task-group-toggle="draft"]').click();
      await filter.fill('Plan');
      const link = page.locator(`[data-task-row][data-page-section-focus] [data-task-epic-badge="${beta}"]`);
      await link.click();
      await page.waitForURL(`**/epics/${beta}`);
      await page.goBack();
      await settled(page);
      assert(await focusMatches(page, `[data-task-epic-badge="${beta}"]`));
      await page.evaluate(async (beta) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        state.setTasks(state.tasks.filter((task: TaskView) => task.epic !== beta));
      }, beta);
      await settled(page);
      assert.equal(new URL(page.url()).pathname, '/tasks', 'removal opened a neighbor');
      assert(await focusMatches(page, '[data-page-filter] input'));
      await page.goForward();
      await settled(page);
      assert.equal(new URL(page.url()).pathname, `/epics/${beta}`);
      await page.goBack();
      await settled(page);
      assert.equal(await filter.inputValue(), 'Plan');
      assert.equal(await page.locator('[data-task-row]').count(), 1);
      assert(await focusMatches(page, '[data-page-filter] input'));
      await press('Enter');
      assert.equal(new URL(page.url()).pathname, '/tasks', 'Enter opened a neighbor');
      assert(await focusMatches(page, '[data-task-row] button'));
      await page.goForward();
      await settled(page);
      assert.equal(new URL(page.url()).pathname, `/epics/${beta}`);
    });

    if (kind === 'workspace') await step('returning to a regrouped or removed workspace reference', async () => {
      await page.setViewportSize(desktop);
      await page.goto(`${url}/workspaces/${alpha}`);
      const row = `[data-workspace-row="${beta}"]`;
      await page.locator(row).waitFor();
      await filter.fill('a');
      const original = await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().workspaces as Workspace[];
      });
      const update = async (mode: 'task' | 'cleaned' | 'removed' | 'unowned') => {
        await page.evaluate(async ({ original, beta, mode }) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setWorkspaces(original.flatMap((ws) => {
            if (ws.id !== beta || mode === 'unowned') return [ws];
            if (mode === 'removed') return [];
            return [{ ...ws, owner: { task: 1 }, phase: mode === 'cleaned' ? 'cleaned_up' : 'active' }];
          }));
        }, { original, beta, mode });
        await settled(page);
      };
      await update('task');
      const link = `${row} [data-workspace-task="1"]`;
      await page.locator(link).click();
      await page.waitForURL('**/tasks/1');
      for (const mode of ['cleaned', 'removed', 'unowned'] as const) {
        await update(mode);
        await page.goBack();
        await settled(page);
        await expectSelected(alpha, 'Alpha');
        assert.equal(await filter.inputValue(), 'a');
        if (mode === 'unowned') {
          assert(await focusMatches(page, `${row} button`));
          await press('Enter');
          await expectSelected(beta, 'Beta');
          break;
        }
        if (mode === 'cleaned') {
          assert(await focusMatches(page, link));
          await update('task');
          assert(await focusMatches(page, link), 'the reference moved with its row');
        } else {
          assert.equal(await page.locator(row).count(), 0);
          assert(await focusMatches(page, '[data-page-filter] input'));
          await press('Enter');
          await expectSelected(alpha, 'Alpha');
        }
        await page.goForward();
        await page.waitForURL('**/tasks/1');
        await settled(page);
      }
    });

    await step(`a selected ${kind} disappears with its reference focused`, async () => {
      await page.goto(`${url}${list}/${beta}`);
      await page.locator(`[data-${kind}-row="${beta}"]`).waitFor();
      await filter.fill('a');
      await page.evaluate(async ({ kind, beta }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        if (kind === 'epic') {
          state.setTasks(state.tasks.map((task: TaskView) =>
            task.epic === beta ? { ...task, phase: 'ready', readiness: 'closed' } : task,
          ));
        } else {
          state.setWorkspaces(state.workspaces.map((ws: Workspace) =>
            ws.id === beta ? { ...ws, owner: { task: 1 } } : ws,
          ));
        }
      }, { kind, beta });
      const link = `[data-${kind}-row="${beta}"] [data-reference]`;
      const destination = kind === 'epic' ? `/needs-you?filter=E${beta}` : '/tasks/1';
      await page.locator(link).click();
      await page.waitForURL(`${url}${destination}`);
      await page.goBack();
      await settled(page);
      assert(await focusMatches(page, link));
      await page.evaluate(async ({ kind, beta }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        if (kind === 'epic') state.setEpics(state.epics.filter((epic: EpicView) => epic.id !== beta));
        else state.setWorkspaces(state.workspaces.filter((ws: Workspace) => ws.id !== beta));
      }, { kind, beta });
      await settled(page);
      assert.equal(new URL(page.url()).pathname, list, 'removal opened a neighbor');
      assert(await focusMatches(page, '[data-page-filter] input'));
      await page.goForward();
      await settled(page);
      assert.equal(page.url(), `${url}${destination}`);
      await page.goBack();
      await settled(page);
      assert.equal(await filter.inputValue(), 'a');
      assert(await focusMatches(page, '[data-page-filter] input'));
    });

    if (kind === 'epic') await step('live task changes keep epic keyboard targets reachable', async () => {
      await page.goto(`${url}/epics/${alpha}`);
      const toggle = detail.locator('[data-task-group-toggle="draft"]');
      await toggle.waitFor();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      // An empty, focused panel receives a group that was previously folded.
      const tasks = await page.evaluate(async (alpha) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        state.setTasks(state.tasks.filter((t: TaskView) => t.epic !== alpha));
        return state.tasks as TaskView[];
      }, alpha);
      await detail.getByRole('heading', { name: 'No tasks yet', exact: true }).waitFor();
      await press('1');
      assert(await focusMatches(page, '[data-page-section="tasks"]'));
      await page.evaluate(async (tasks) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setTasks(tasks);
      }, tasks);
      await toggle.waitFor();
      await press('Shift+ArrowDown');
      assert(await focusMatches(page, '[data-task-group-toggle="draft"]'), 'reach the returning folded group');
      // A hidden draft joins the visible group ahead of its focused row.
      const moveToBlocked = async (from: number) => {
        await page.evaluate(async ({ from, alpha }) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const state = useStore.getState();
          state.setTasks(state.tasks.map((t: TaskView) =>
            t.epic === from && t.phase === 'draft' ? { ...t, epic: alpha, phase: 'blocked' } : t,
          ));
        }, { from, alpha });
        await settled(page);
      };
      await moveToBlocked(beta);
      await press('1');
      const row = detail.locator('[data-task-row]');
      const focused = await row.getAttribute('data-task-row');
      const button = `[data-task-row="${focused}"] button`;
      assert(await focusMatches(page, button));
      await moveToBlocked(alpha);
      assert.equal(await row.count(), 2);
      assert.equal(await row.last().getAttribute('data-task-row'), focused);
      assert(await focusMatches(page, button));
      await press('Enter');
      assert.equal(new URL(page.url()).pathname, `/tasks/${focused}`);
      await page.goto(`${url}/epics`);
      await settled(page);
    });
  }

  await step('the timeline leaves out canceled drafts', async () => {
    const post = async (path: string, body: object) => {
      const response = await fetch(`${url}/api/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
      assert(response.ok, `${path}: ${response.status}`);
      return response;
    };
    const { id: epic } = await (await post('epics', { title: 'Dropped epic' })).json();
    const { id: dropped } = await (
      await post('tasks', { title: 'Dropped', repo, implementer: { cli: 'claude' }, draft: true, epic })
    ).json();
    const { id: later } = await (
      await post('tasks', { title: 'Later', repo, implementer: { cli: 'claude' }, draft: true })
    ).json();
    await post(`epics/${epic}/action`, { type: 'close', cancel_tasks: true });
    await page.setViewportSize(desktop);
    await page.goto(`${url}/tasks`);
    // The list keeps it.
    await filter.fill('Dropped');
    await page.locator('[data-task-row]').getByText(/^T\d+ Dropped$/).waitFor();
    await page.getByRole('radio', { name: 'Timeline', exact: true }).click();
    await page.getByRole('heading', { name: 'The tasks that match the filter never started.' }).waitFor();
    assert.equal(await page.locator('[data-task-timeline-all]').count(), 0);
    await filter.focus();
    await expectPageHints(page, ['tab: next control'], results);
    await clearMiss('The tasks that match the filter never started.');
    // Open drafts stay.
    await page.locator('[data-timeline-row]').getByText('Other').waitFor();
    assert.equal(await page.locator('[data-timeline-row]').getByText('Dropped').count(), 0);
    // Opened directly, the keys go to its neighbors, not to the first or last task.
    const older = await page.evaluate(async (dropped) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const ids = useStore.getState().tasks.map((task: TaskView) => task.id) as number[];
      return Math.max(...ids.filter((id) => id < dropped));
    }, dropped);
    for (const [key, neighbor] of [['k', later], ['j', older]] as const) {
      await page.goto(`${url}/tasks/${dropped}`);
      await page.locator(`[data-task-detail="${dropped}"]`).waitFor();
      await settled(page);
      await press(key);
      await page.waitForURL(`**/tasks/${neighbor}`, { timeout: 5000 });
    }
    await page.goto(`${url}/tasks`);
    await page.locator('[data-timeline-row]').getByText('Other').waitFor();
    // With nothing else, and no filter to clear.
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      state.setTasks(state.tasks.filter((task: TaskView) => task.phase === 'canceled'));
    });
    await page.getByRole('heading', { name: 'Nothing on the timeline' }).waitFor();
    assert.equal(await resetFilter.count(), 0);
  });
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
