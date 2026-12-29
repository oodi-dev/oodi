/**
 * Run with `bun browser-test-stack.ts task-pages-browser-test.ts`. `OODI_TEST_SCHEME` (`light`, `dark`) and
 * `OODI_TEST_DEVICE` (`desktop`, or `phone` for both widths) run a part of it.
 * `OODI_EPIC_SCREENSHOTS` saves Epics and Usage screenshots at that path prefix.
 */
// Epics, Usage, Tasks, Workspaces and Live agents in both color schemes, on a desktop, a phone and the narrowest screen:
// what takes a press, what scrolls, and what is cut off.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit, type Browser, type Locator, type Page } from 'playwright';
import type { EpicView } from './src/generated/protocol';
import {
  checkContrast, hasFocus, launchBrowser, poll, schemes, setColorScheme, settled, signIn, step, testDevices, textBox, touchMisses, waitForAsync,
} from './browser-test-utils';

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
  { name: 'phone', touch: true, width: 390, height: 844, tablet: { width: 820, height: 1180 } },
  { name: 'narrow phone', touch: true, width: 320, height: 568, tablet: { width: 768, height: 1024 } },
] as const;

const connect = async (page: Page) => {
  await page.route(/\/api\/tasks\/\d+$/, route => route.fulfill({ json: {
    id: Number(route.request().url().split('/').at(-1)),
    body: Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`).join('\n\n'),
    steps: [{ report: null, quoted: null }],
  } }));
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
          report_id: null, report_preview: null, head: null, restarted: false, reminded: false, models: [], chat: null,
          usage: null, attempts: [], waits: [],
        };
        const task = (id: number, outcome: object, epic: number) => ({
          id, title, detail_version: '1', report_step: null, repo: '/r', repo_name: 'r',
          requested_base: 'main', plan: null, implementer: agent, planner_implements: false, stages: [], outcome,
          planner_questions: 'ask', implementer_questions: 'ask', reviewer_questions: 'decide', interface: 'tui',
          permissions: 'auto', created_at: now - 3600, finished_at: null, phase: 'running', steps: [step],
          workspace: null, planner_pane: null, implementer_pane: chat, pr: null, merge_requested_at: null,
          merge_duration: null, marked_ready: null, attention: null, waits: [], usage: null,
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
    // Phones have their own pages for one task or epic (`phone-pages-browser-test.ts`).
    const onTablet = async (run: () => Promise<void>) => {
      if ('tablet' in device) await page.setViewportSize(device.tablet);
      await run();
      await page.setViewportSize({ width, height });
    };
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
      const view = page.viewportSize()!;
      assert.equal(await list.evaluate((el) => !!el.closest('dialog')), view.width < 768, `${name}: a sheet`);
      const box = (await list.boundingBox())!;
      assert(box.x >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height, JSON.stringify(box));
      await page.keyboard.press('Escape');
      await list.waitFor({ state: 'hidden' });
      await poll(() => hasFocus(field), { message: `${name}: focus` });
    };

    const capture = async (name: string) => {
      const prefix = process.env.OODI_EPIC_SCREENSHOTS;
      await settled(page);
      if (prefix) await page.screenshot({ path: `${prefix}-${page.viewportSize()!.width}-${scheme}-${name}.png` });
    };

    const expectFullLabels = async (controls: Locator) => {
      const cut = await controls.evaluateAll((buttons) =>
        buttons.filter((button) => [...button.querySelectorAll('span')].some((el) => el.clientWidth && el.scrollWidth > el.clientWidth))
          .map((button) => button.textContent),
      );
      assert.deepEqual(cut, [], 'cut-off choices');
      if (touch) assert.deepEqual(await touchMisses(controls), []);
    };
    const checkHeader = async (status: Locator, progress: Locator, actions: Locator) => {
      await progress.waitFor();
      assert.equal(await page.getByRole('group', { name: 'Epic progress' }).or(
        page.getByRole('img', { name: /^Task progress/ }),
      ).count(), 1);
      assert.equal(await page.locator('[data-task-row] [data-group], [data-epic-row] [data-group]').count(), 0);
      const above = (await status.boundingBox())!;
      const plot = (await progress.boundingBox())!;
      const below = (await actions.boundingBox())!;
      assert(above.y + above.height <= plot.y && plot.y + plot.height <= below.y, 'between status and actions');
      assert(await progress.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
      await checkContrast(progress.locator('../..'), 'Progress header');
    };
    if (!touch) await step(`${scheme} narrow desktop: workflow progress`, async () => {
      await page.setViewportSize({ width: 320, height: 720 });
      await show(page, '/tasks/2');
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { tasks } = useStore.getState();
        useStore.setState({ tasks: [tasks[0], {
          ...tasks[1], stages: Array(8).fill({ reviewer: null, fixer: 'reviewer' }),
        }] });
      });
      const detail = page.locator('[data-task-detail="2"]');
      const progress = detail.getByRole('img', { name: /Task progress .*Research running.*Review 8 remaining/ });
      await checkHeader(detail.getByText(/0 of 10 steps done/), progress, detail.locator('[data-page-action="task-cancel"]'));
      assert.equal(await progress.locator('[data-group]').count(), 10);
      const running = progress.locator('[data-group="running"]');
      const moving = () => running.locator('path').evaluateAll((paths) =>
        paths.some((path) => Number(path.getAttribute('stroke-opacity') ?? 1) < 1));
      const animate = (animations: boolean) => page.evaluate(async (animations) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.setState({ config: { ...useStore.getState().config, animations } });
      }, animations);
      await animate(true);
      await poll(moving, { message: 'the running step moves' });
      await animate(false);
      await page.locator(':root[data-no-animations]').waitFor();
      assert(!(await moving()), 'animations = false shows solid dots');
      await animate(true);
      await poll(moving, { message: 'the running step moves again' });
      const setAttention = (attention: object | null) => page.evaluate(async (attention) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { tasks } = useStore.getState();
        useStore.setState({ tasks: [tasks[0], { ...tasks[1], attention }] });
      }, attention);
      await setAttention({ reason: 'blocked', message: null, pane_id: null, since: 0 });
      const waiting = detail.getByRole('img', { name: /Task progress .*Research needs you/ });
      await waiting.waitFor();
      assert.equal(await waiting.locator('[data-group="running"]').count(), 0);
      assert.equal(await waiting.locator('path').count(), 10, 'one still path per step');
      await setAttention(null);
      await poll(moving, { message: 'the step moves once it runs again' });
      assert.equal(await progress.getByText('Research').isVisible(), false);
      await capture('progress');
      await page.setViewportSize({ width, height });
    });
    await step(`${scheme} ${device.name}: epic estimates stay in place when highlighted`, () => onTablet(async () => {
      await show(page, '/epics');
      const measure = async (warn: number) => {
        await page.evaluate(async ({ warn, title }) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const state = useStore.getState();
          useStore.setState({ config: { ...state.config, epic_context_warn_tokens: warn } });
          state.setEpics([3100, 8900, 72000, 640].map((tokens, i) => ({
            ...state.epics[0], id: i + 1, tokens, title: i % 2 ? 'Short' : title,
          })));
        }, { warn, title: LONG_TITLE });
        await page.locator('[data-epic-row="4"]').waitFor();
        await settled(page);
        return Promise.all([1, 2, 3, 4].map(async (id) => {
          const row = page.locator(`[data-epic-row="${id}"]`);
          const tokens = row.locator('[data-epic-tokens]');
          const title = row.locator('button > span > span').first();
          return {
            level: await tokens.getAttribute('data-epic-token-level'),
            text: await tokens.evaluate(textBox),
            whole: await tokens.evaluate((el) => [...el.querySelectorAll('span')].every((part) => part.scrollWidth <= part.clientWidth || !part.clientWidth && getComputedStyle(part).display === 'inline')),
            // The pill's box, or the plain text's.
            box: (await tokens.locator(':scope > *').boundingBox())!,
            row: (await row.boundingBox())!,
            title: (await title.boundingBox())!,
            cut: await title.evaluate((el) => [el, ...el.querySelectorAll('*')].some((part) => part.scrollWidth > part.clientWidth && part.clientWidth > 0)),
          };
        }));
      };
      const plain = await measure(0);
      const mixed = await measure(40000);
      await capture('estimates');
      const all = await measure(300);
      assert.deepEqual(mixed.map((row) => row.level), ['normal', 'normal', 'warning', 'normal']);
      assert(all.every((row) => row.level !== 'normal'));
      assert(plain[0].cut && plain[2].cut, 'the long titles are cut off');
      const close = (a: number, b: number, what: string, most = 0.1) =>
        assert(Math.abs(a - b) <= most, `${what}: ${a} and ${b}`);
      for (const rows of [plain, mixed, all])
        rows.forEach((row, i) => {
          close(row.text.right, plain[0].text.right, `estimate ${i + 1} ends in line`);
          // The pill's heavier type is a fraction of a pixel wider.
          close(row.text.left, plain[i].text.left, `estimate ${i + 1} starts in place`, 1);
          assert(row.whole, `estimate ${i + 1} is cut off`);
          close(row.text.top, plain[i].text.top, `estimate ${i + 1} stays on its line`);
          close(row.title.width, plain[i].title.width, `title ${i + 1} keeps its width`, 1);
          close(row.row.height, plain[i].row.height, `row ${i + 1} keeps its height`);
          assert(row.box.x >= row.title.x + row.title.width + 4, 'the pill is clear of the title');
          assert(row.box.x + row.box.width <= row.row.x + row.row.width + 0.1, 'the pill stays in its row');
        });
    }));
    await step(`${scheme} ${device.name}: epic sections`, () => onTablet(async () => {
      await show(page, '/epics');
      const list = page.locator('[data-epic-row="1"]');
      await list.waitFor();
      await capture('list');
      const count = list.locator('[data-epic-tokens]');
      if (!touch) {
        await count.hover();
        await page.getByRole('tooltip').filter({ hasText: 'Estimated tokens of the docs included in full' }).waitFor();
        await capture('token-tip');
      }
      await press(count);
      await page.waitForURL(/\/epics\/1$/);
      await page.locator('[data-epic-tasks]').waitFor();
      await capture('tasks');
      await checkHeader(page.locator('[data-epic-progress]'), page.getByRole('group', { name: 'Epic progress' }),
        page.getByRole('group', { name: 'Epic actions' }));
      assert.deepEqual(await strays(page, '[data-agent-split]'), []);
      await page.locator('[data-epic-status="open"] [data-state-shape="working"]').waitFor();
      if (touch) assert.deepEqual(await touchMisses(page.locator('[data-epic-actions] button')), []);
      await press(page.getByRole('tab', { name: /^Docs/ }));
      const docs = page.locator('[data-epic-docs]');
      await docs.getByRole('switch', { name: 'Included' }).first().waitFor();
      await capture('docs');
      if (touch) {
        await docs.getByRole('switch').last().evaluate((el) => el.scrollIntoView({ block: 'end' }));
        await capture('rows');
      }
      assert.deepEqual(await strays(page, '[data-agent-split]'), []);
      const paragraph = 'This document opens with a long paragraph. '.repeat(5).slice(0, 200);
      await page.evaluate(async (first_line) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        state.setEpics(state.epics.map((epic: EpicView) => epic.id === 1 ? {
          ...epic, docs: epic.docs.map((doc) => doc.path === 'index.md' ? { ...doc, first_line } : doc),
        } : epic));
      }, paragraph);
      const summary = docs.getByText(paragraph, { exact: true });
      assert(await summary.evaluate((el) => el.scrollWidth > el.clientWidth &&
        el.clientHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight))), 'a document summary takes one line');
      if (!touch) {
        await summary.hover();
        await page.locator('[role="tooltip"]').filter({ hasText: paragraph }).waitFor();
      }
      if (touch) {
        assert.deepEqual(await touchMisses(docs.getByRole('switch')), []);
        assert.deepEqual(await touchMisses(docs.getByRole('button', { name: /^Compact/ })), []);
      }
      await checkContrast(docs, 'Docs');
      const add = docs.getByRole('button', { name: 'New doc' });
      await press(add);
      const dialog = page.getByRole('dialog');
      const path = dialog.getByRole('textbox', { name: 'Path' });
      await poll(() => hasFocus(path), { message: 'New doc focuses Path' });
      await capture('new-doc');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await poll(() => hasFocus(add), { message: 'New doc returns focus' });
      await press(page.getByRole('tab', { name: 'History' }));
      await page.locator('[data-epic-commit]').first().waitFor();
      await capture('history');
      const compaction = {
        number: 1, all: true, docs: ['index.md'], phase: 'review', head: 'abc', unexpected: [],
        counts: [{ path: 'index.md', before: 1024, after: 640 }], conflicts: ['index.md'], conflicts_at: 'def',
      };
      await page.route('**/api/epics/1/compaction', (route) =>
        route.fulfill({ json: { compaction, diff: null, meanwhile: null } }),
      );
      await page.evaluate(async (compaction) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        state.setEpics(state.epics.map((epic: { id: number }) => epic.id === 1 ? { ...epic, compaction } : epic));
      }, compaction);
      await press(page.locator('[data-epic-compaction-link]'));
      const choice = page.getByRole('radiogroup', { name: 'Side for index.md' });
      const card = page.locator('[data-epic-compaction]');
      if (touch && process.env.OODI_EPIC_SCREENSHOTS) {
        await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await capture('compaction-header');
      }
      await choice.scrollIntoViewIfNeeded();
      await capture('compaction');
      await expectFullLabels(choice.getByRole('radio'));
      const conflict = page.locator('[data-compaction-conflict][aria-current="true"]');
      const left = (await conflict.boundingBox())!.x;
      assert((await conflict.getByText('index.md', { exact: true }).boundingBox())!.x > left, 'conflict name has padding');
      assert((await choice.boundingBox())!.x > left, 'conflict choices have padding');
      if (touch) assert.deepEqual(await touchMisses(card.getByRole('button')), []);
      assert.deepEqual(await strays(page, '[data-agent-split]'), []);
      await press(choice.getByRole('radio', { name: 'Keep current' }));
      await page.locator('[data-compaction-side="current"]').waitFor();
    }));

    await step(`${scheme} ${device.name}: usage charts, limits and totals`, () => onTablet(async () => {
      await page.route('**/api/agent-limits', (route) =>
        route.fulfill({ json: [{
          cli: 'codex',
          agent: 'codex', plan: 'Pro', updated_at: Date.now() / 1000,
          limits: [{ label: 'Current session', percent: 32, severity: 'normal', resets_at: null }],
        }] }),
      );
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { emptyUsage } = await import('/src/lib/agentUsage.ts' as string);
        const state = useStore.getState();
        const pane = state.allSessions[0].windows[0].panes[0].id;
        const now = Math.floor(Date.now() / 60000) * 60;
        const usage = { ...emptyUsage(), input_tokens: 9400, output_tokens: 3400, cached_tokens: 6200, requests: 32, tool_calls: 8, cost_usd: 0.42 };
        const buckets = [390, 320, 255, 140, 75, 15].map((minutes) => ({ timestamp: now - minutes * 60, usage }));
        useStore.setState({ agentTelemetry: { [pane]: { pane_id: pane, updated_at: now,
          models: [{ agent: 'codex', model: 'gpt-5', totals: usage, buckets }] } } });
        state.navigateFn('/usage');
      });
      await page.locator('[data-agent-limits]').waitFor();
      const totals = page.locator('[data-usage-total]');
      await totals.nth(3).waitFor();
      await capture('usage');
      if (touch) {
        await totals.first().evaluate((el) => el.parentElement!.scrollIntoView());
        await capture('totals');
      }
      assert.deepEqual(await totals.evaluateAll((all) => all.map((el) => getComputedStyle(el).fontWeight)), Array(4).fill('700'));
      assert.deepEqual(await strays(page, '[data-agent-usage]'), []);
      await checkContrast(page.locator('[data-agent-usage]'), 'Usage');
      await expectFullLabels(page.getByRole('radio'));
      await press(page.getByRole('radio', { name: 'Output' }));
      await page.getByRole('radio', { name: 'Output', checked: true }).waitFor();
      // A model name can occur under two agents. Filtering must remove the other line and its key.
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        const pane = state.allSessions[0].windows[0].panes[0].id;
        const telemetry = state.agentTelemetry[pane];
        const model = telemetry.models[0];
        useStore.setState({ agentTelemetry: { [pane]: { ...telemetry, models: [model, { ...model, agent: 'copilot' }] } } });
      });
      const chart = page.locator('[data-agent-chart="Tokens"]');
      const lines = chart.locator('polyline');
      const labels = chart.getByText('gpt-5', { exact: true });
      await labels.nth(1).waitFor();
      assert.equal(await lines.count(), 3, 'two models and their total');
      const model = page.getByRole('button', { name: 'gpt-5' }).last();
      // At the end of the page, which moves if the keys bar changes its height as the focus leaves Output.
      await page.locator('[data-agent-usage]').evaluate((el) => {
        const scroller = el.closest('[data-tab-panel]')!.parentElement!;
        scroller.scrollTop = scroller.scrollHeight;
      });
      await settled(page);
      await press(model);
      await page.getByRole('button', { name: 'All models' }).waitFor();
      assert.equal(await lines.count(), 1);
      assert.equal(await labels.count(), 1);
    }));

    if (device.name === 'phone')
      await step(`${scheme} tablet: a press on the row above the keys bar, from the filter`, () => onTablet(async () => {
        await show(page, '/tasks');
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const [task] = useStore.getState().tasks;
          useStore.setState({
            tasks: Array.from({ length: 40 }, (_, i) => ({ ...task, id: i + 1, title: `Task ${i + 1}` })),
          });
        });
        await page.locator('[data-task-row]').nth(39).waitFor();
        await page.locator('[data-page-filter] input').tap();
        const bar = page.locator('[data-page-hints]');
        await poll(async () => !(await bar.innerText()).includes('new task'), { message: 'the filter has keys of its own' });
        await settled(page);
        const before = (await bar.boundingBox())!;
        // A row with its middle right above the bar, whose next line would cover it.
        const wanted = before.y - 20;
        const row = page.locator('[data-task-row="20"]');
        await row.evaluate((el, wanted) => {
          const { y, height } = el.getBoundingClientRect();
          el.closest('[data-task-list]')!.scrollTop += y + height / 2 - wanted;
        }, wanted);
        await settled(page);
        const { x, y, width, height } = (await row.boundingBox())!;
        assert(Math.abs(y + height / 2 - wanted) < 2, `the row is at ${y}, not above the bar at ${before.y}`);
        // Held, so what the filter's blur changes has time to show.
        await page.mouse.move(x + width / 2, wanted);
        await page.mouse.down();
        await poll(async () => !(await hasFocus(page.locator('[data-page-filter] input'))), { message: 'the filter kept the focus' });
        await settled(page);
        await page.mouse.up();
        await page.waitForURL(`${url}/tasks/20`);
        await poll(async () => (await bar.boundingBox())!.height > before.height, { message: 'the bar never grew after it' });

        // The right button clicks nothing, so its press holds nothing.
        await page.mouse.down({ button: 'right' });
        await page.locator('[data-page-filter] input').focus();
        await poll(async () => !(await bar.innerText()).includes('new task'), { message: 'a right press held the keys' });
        await page.mouse.up({ button: 'right' });
        // Back on a phone, the task would stay the place.
        await show(page, '/usage');
      }));

    await step(`${scheme} ${device.name}: individual requests and failures in Needs you`, () => onTablet(async () => {
      await show(page, '/tasks/2');
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { tasks } = useStore.getState();
        const draft = {
          ...tasks[0], id: 3, phase: 'ready', readiness: 'draft',
          pr: { forge: 'github', number: 3, status: 'draft', checks: 'success', failed: [] },
        };
        useStore.setState({ tasks: [
          ...tasks.map((task: { id: number }) => ({
            ...task, attention: { reason: task.id === 1 ? 'question' : 'error', since: Date.now() / 1000 },
          })),
          draft,
        ] });
      });
      const group = page.locator('[data-task-group="attention"]');
      const draft = group.getByRole('button', { name: /Pull request is a draft/ });
      await draft.locator('[data-state-shape="attention"]').waitFor();
      assert.equal(await draft.locator('svg').count(), 1, 'the state replaces the stage icon');
      for (const [id, text, shape] of [[2, 'Error', 'error'], [1, 'Waiting for an answer', 'attention']] as const) {
        const row = group.locator(`[data-task-row="${id}"]`);
        await row.getByRole('button', { name: new RegExp(text) }).waitFor();
        assert.equal(await row.locator('[data-state-shape]').getAttribute('data-state-shape'), shape);
        await press(row.getByText(text, { exact: true }));
        const banner = page.locator(`[data-task-detail="${id}"] [data-status="${shape === 'error' ? 'error' : 'warning'}"]`);
        const mark = banner.locator('[data-state-shape]');
        assert.equal(await mark.getAttribute('data-state-shape'), shape);
        assert.equal(await mark.getAttribute('aria-hidden'), 'true');
        const current = page.locator(`[data-task-detail="${id}"] [aria-current="step"]`);
        await current.getByRole('img', { name: shape === 'error' ? 'Failed' : 'Needs you' }).waitFor();
      }
    }));

    await step(`${scheme} ${device.name}: a task's list and links`, () => onTablet(async () => {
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
    }));

    await step(`${scheme} ${device.name}: a long task scrolls in its own area`, () => onTablet(async () => {
      for (const [id, field, options] of [[1, 'Merging', 3], [2, 'Acceptance', 2]] as const) {
        await show(page, `/tasks/${id}`);
        const detail = page.locator('[data-task-detail]');
        await checkHeader(detail.getByText(id === 1 ? '0 of 3 steps done' : '0 of 2 steps done'), detail.getByRole('img', { name: /^Task progress/ }),
          detail.locator('[data-page-action="task-add-review"]'));
        await detail.getByRole('button', { name: 'Show more' }).first().click();
        await settled(page);
        const scroller = touch ? '[data-agent-split]' : '[data-task-details]';
        assert(await page.locator(scroller).evaluate((el) => el.scrollHeight > el.clientHeight + 200), 'nothing scrolls');
        assert.deepEqual(await strays(page, scroller), [], `T${id}`);
        const facts = page.locator('[data-task-detail] dl').getByRole('button').or(page.getByRole('combobox', { name: field }));
        assert((await facts.count()) >= 3, `${await facts.count()} controls`);
        if (touch) assert.deepEqual(await touchMisses(facts), [], `T${id}`);
        await checkSelector(field, options);
      }
    }));

    await step(`${scheme} ${device.name}: the agent's buttons beside its role`, () => onTablet(async () => {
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
      const names = ['Show the chat', 'Fit to this screen', 'Open window'];
      const buttons = names.map((name) => panel.getByRole('button', { name }));
      for (const button of buttons) await button.waitFor();
      await settled(page);
      const bounds = (await panel.boundingBox())!;
      for (const button of buttons) {
        const box = (await button.boundingBox())!;
        assert(box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width, `${button}: ${JSON.stringify(box)}`);
        if (touch) assert.deepEqual(await touchMisses(button), []);
      }
      const role = panel.locator('[data-task-agent-role]');
      assert(await role.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the role is cut off');
      await press(buttons[1]);
      await buttons[1].waitFor({ state: 'hidden' });
      await press(buttons[0]);
      await buttons[0].waitFor({ state: 'hidden' });
      await other.close();
    }));

    await step(`${scheme} ${device.name}: a promoted workspace`, () => onTablet(async () => {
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
    }));

    await step(`${scheme} ${device.name}: a press on the timeline opens its own task`, async () => {
      // Phones have no timeline.
      if (touch) await page.setViewportSize({ width: 820, height: 1180 });
      await show(page, '/tasks');
      await press(page.getByRole('radio', { name: 'Timeline', exact: true }));
      const [above, below] = [2, 1].map((id) => page.locator(`[data-timeline-row="${id}"]`));
      await below.waitFor();
      await settled(page);
      assert.deepEqual(await strays(page, '[data-timeline-scroller]'), []);
      if (touch) assert.deepEqual(await touchMisses(page.locator('[data-timeline-scroller] [data-task-epic-badge]')), []);
      await capture('timeline');
      const segment = above.locator('[data-timeline-segment]').last();
      const box = (await segment.boundingBox())!;
      const at = box.x + box.width / 2;
      const bottom = box.y + box.height - 1;
      await (touch ? page.touchscreen.tap(at, bottom) : page.mouse.click(at, bottom));
      await page.waitForURL(/\/tasks\/2$/);
      await show(page, '/tasks');
      await press(page.getByRole('radio', { name: 'List', exact: true }));
      if (touch) await page.setViewportSize({ width, height });
    });

    await step(`${scheme} ${device.name}: Live agents' session and tile menus`, () => onTablet(async () => {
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
    }));
    await step(`${scheme} ${device.name}: a finished task's facts`, () => onTablet(async () => {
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
    }));

    // A short touchscreen is a phone.
    if (!touch) await step(`${scheme} ${device.name}: empty pages in a short window`, async () => {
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
  const devices = DEVICES.filter(({ touch }) => testDevices.some(({ phone }) => phone === touch));
  for (const scheme of schemes)
    for (const device of devices) await check(device.touch ? safari : chromium, scheme, device);
  console.log('Task pages browser test passed');
} finally {
  await Promise.all([chromium.close(), safari.close()]);
  rmSync(parent, { recursive: true, force: true });
}
