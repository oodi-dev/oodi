/** Run with `bun browser-test-stack.ts tasks-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright';
import { command, expectActionKeys, expectPageHints, expectNoSectionRing, focusMatches, holdLimitResumes, launchBrowser, pageHints, poll, pressKey, section, settled, step, testBinary, waitForAsync, writeConfig } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
const agents = process.env.OODI_TEST_AGENTS;
assert(token, 'OODI_AUTH_TOKEN is required');
assert(agents, 'OODI_TEST_AGENTS is required (run through browser-test-stack.ts)');

// A repository with no remote, so the task opens no pull request.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-task-test-')));
const repo = path.join(parent, 'hello-repo');
mkdirSync(repo);
mkdirSync(agents, { recursive: true });
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Hello\n');
git('add', '.');
git('commit', '-qm', 'Initial');
// The first reviewer waits, as if for the user's answer.
writeFileSync(path.join(agents, 'ask'), '');
// The second stops without reporting, so oodi reminds it to decide.
writeFileSync(path.join(agents, 'stall'), '');

type Task = {
  id: number;
  title: string;
  phase: string;
  attention: { reason: string } | null;
  /** Its workspace's. */
  worktree: string | null;
  steps: {
    changes_from: string | null;
    head: string | null;
    reminded: boolean;
    usage: { requests: number; tool_calls: number } | null;
    started_at: number | null;
    ended_at: number | null;
    waits: { reason: string; since: number; until: number | null }[];
    report_id: string | null;
  }[];
  usage: { tool_calls: number } | null;
};
/** Checks a dependency's row keeps its rule beside its status and within the rows' maximum width (40rem), or the viewport. */
async function dependencyRowFits(scope: Locator, id: number, viewport?: number) {
  const row = scope.locator(`[data-task-dependency="${id}"]`);
  const rows = scope.locator('[data-task-dependency-rows]');
  const status = await row.locator('[data-task-dependency-status]').boundingBox();
  const rule = (await row.getByRole('combobox', { name: `If T${id} is canceled` }).boundingBox())!;
  const box = (await rows.boundingBox())!;
  assert(status && rule && box, `T${id}'s row is laid out`);
  assert(box.width <= 641, `the rows are at most 40rem wide (${box.width})`);
  if (viewport) assert(box.x + box.width <= viewport, 'the rows fit the screen');
  assert(rule.x + rule.width <= box.x + box.width + 0.5, "the rule's selector stays in the row");
  const label = row.getByText('If canceled:');
  assert(await label.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].every((rect) => Math.abs(rect.top - el.getBoundingClientRect().top) < 5);
  }), 'separator stays on the cancellation label line');
  assert(rule.x >= status.x, 'the rule follows the status');
  if (!viewport) {
    assert(Math.abs(rule.y + rule.height / 2 - (status.y + status.height / 2)) < 8, 'the rule is on the status line');
    assert(rule.x - (status.x + status.width) < 140, 'the rule sits next to the status');
  }
}

const tasks = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { tasks, workspaces } = useStore.getState();
    return tasks.map((task: { workspace: number | null }) => ({
      ...task,
      worktree: workspaces.find((w: { id: number }) => w.id === task.workspace)?.worktree ?? null,
    })) as Task[];
  });

/** Shows the pages, at the page and task shown last, or goes back to the last window. */
const setOpen = async (page: Page, open: boolean) => {
  await page.evaluate(async (open) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { lastPagePath, lastWindowPath } = await import('/src/lib/views.ts' as string);
    const state = useStore.getState();
    state.navigateFn(open ? lastPagePath() : lastWindowPath(state.allSessions));
  }, open);
  await page.locator('[data-pages-view]').waitFor({ state: open ? 'visible' : 'detached', timeout: 5000 });
};

const until = async (check: () => boolean | Promise<boolean>, message: string | (() => string)) => {
  await poll(check, { timeout: 15_000 }).catch(() => assert.fail(typeof message === 'string' ? message : message()));
};

const waitForFile = (file: string, timeout = 60_000) =>
  poll(() => existsSync(file), { timeout, interval: 100, message: `${file} never appeared` });

const connect = async (pane: string, query: string, onMessage?: (event: MessageEvent) => void) => {
  const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/ws/pane/${pane}?${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  } as any);
  ws.binaryType = 'arraybuffer';
  if (onMessage) ws.onmessage = onMessage;
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  return ws;
};

/** Follows a pane's PTY size through a plain mirror. */
const watchSize = async (pane: string) => {
  let size = '';
  let ready = false;
  const history: string[] = [];
  const ws = await connect(pane, 'mirror=1', (event) => {
    if (typeof event.data !== 'string') return;
    const msg = JSON.parse(event.data);
    if (msg.type === 'ready') ready = true;
    if (msg.type === 'current_size' || (msg.type === 'size' && ready)) {
      size = `${msg.cols}x${msg.rows}`;
      history.push(size);
    }
  });
  return {
    size: () => size,
    history,
    ws,
    until: (expected: string, what: string) =>
      until(
        () => size === expected,
        () => `${what}: the pane is ${size}, not ${expected}`,
      ),
  };
};

/** The grid the task's terminal fits in its box, once it shows. */
const terminalGrid = (page: Page, pane: string) =>
  waitForAsync(
    page,
    async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const box = document.querySelector(`[data-task-terminal="${pane}"]`);
      if (!box || getComputedStyle(box).visibility !== 'visible') return null;
      for (const term of useStore.getState().terminals.values()) {
        if (!box.contains(term.element)) continue;
        const fit = term.proposeDimensions();
        return fit ? `${fit.cols}x${fit.rows}` : null;
      }
      return null;
    },
    pane,
  ) as Promise<string>;

/** The pane's output so far, as the server renders it. */
const paneOutput = async (pane: string) => {
  const output = await fetch(`${url}/api/panes/${pane}/output`, { headers: { Authorization: `Bearer ${token}` } });
  assert(output.ok);
  return output.text();
};

// Agents run in terminals here; chats are the default.
const configHome = process.env.OODI_TEST_CONFIG_HOME;
assert(configHome, 'OODI_TEST_CONFIG_HOME is required');
mkdirSync(path.join(configHome, 'oodi'), { recursive: true });
writeConfig('[tasks]\ninterface = "tui"\n');

const browser = await launchBrowser();
// Too narrow to split the task detail (see the split below).
const context = await browser.newContext({ viewport: { width: 1150, height: 900 } });
const page = await context.newPage();
const headers = { Authorization: `Bearer ${token}` };
// New task is at the header's end, where toasts show: dismiss them first.
const newTask = async () => {
  // One may show just after the last action (Draft saved); hovered, it stays.
  const dismissals = page.getByRole('button', { name: 'Dismiss notification' });
  await poll(
    async () => {
      for (const dismiss of await dismissals.all()) await dismiss.click({ timeout: 2_000 }).catch(() => {}); // It may be leaving.
      return (await dismissals.count()) === 0;
    },
    { interval: 100, message: 'notifications stayed' },
  );
  await page.getByRole('button', { name: 'New task' }).first().click();
};
try {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    if (useStore.getState().config?.task_interface !== 'tui') return false;
    return useStore.getState().allSessions.length > 0;
  });

  // prefix + T opens New task from the panes, before the pages first shows, and closing it gives the keys to the view.
  const newTaskForm = page.getByRole('dialog', { name: 'New task' });
  const closeToView = async (path: RegExp) => {
    await newTaskForm.getByRole('tab', { name: 'Task', selected: true }).waitFor();
    assert.match(page.url(), path);
    await page.keyboard.press('Escape');
    await newTaskForm.waitFor({ state: 'hidden' });
    await waitForAsync(page, () => !!document.activeElement?.closest('[data-pages-view]'));
  };
  await page.locator('[data-pane-terminal]').first().click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Shift+T');
  await closeToView(/\/tasks$/);
  section('opening the pages and a new task with review stages');
  // The palette runs it too, over another page.
  await page.locator('a[data-nav-page="usage"]').click();
  await page.waitForURL(/\/usage$/);
  await page.keyboard.press('Control+a');
  await page.keyboard.press(':');
  await page.keyboard.type('New task');
  await page.keyboard.press('Enter');
  await closeToView(/\/usage$/);
  await page.locator('a[data-nav-page="tasks"]').click();

  await setOpen(page, false);

  // The pages open on the page shown last.
  await setOpen(page, true);
  await page.waitForURL(/\/tasks$/);
  assert.equal(await page.locator('[data-nav-page][aria-current="page"]').getAttribute('data-nav-page'), 'tasks');
  await page.getByRole('heading', { name: 'No tasks yet' }).waitFor();

  // A task with three review stages: the implementer fixes the first one's findings,
  // the second reviewer fixes its own, and the implementer does the third.
  await newTask();
  const form = page.getByRole('dialog', { name: 'New task' });
  await form.getByRole('textbox', { name: 'Title' }).fill('Say hello');
  await form.getByRole('textbox', { name: 'Description' }).fill('Add a hello.txt that greets the world.');
  await form.getByRole('textbox', { name: 'Repository' }).fill(repo);
  // Models come from each CLI, with the efforts each takes.
  const [implementerModel, reviewerModel] = [0, 1].map((i) => form.getByRole('combobox', { name: 'Model' }).nth(i));
  const implementerEffort = form.getByRole('combobox', { name: 'Effort' }).first();
  // The Model list may still be closing beside it.
  const efforts = page.getByRole('listbox', { name: 'Effort' });
  const implementerAgent = form.getByRole('combobox', { name: 'Implementer agent' });
  await implementerAgent.click();
  await page.getByRole('option', { name: 'OpenCode', exact: true }).click();
  await implementerModel.click();
  await page.getByRole('option', { name: 'local/mock', exact: true }).click();
  assert(await implementerEffort.isDisabled(), 'OpenCode has no TUI effort flag');
  await implementerAgent.click();
  await page.getByRole('option', { name: 'GitHub Copilot CLI', exact: true }).click();
  const copilotApproval = form.getByText('Copilot uses its interactive approval settings');
  const agentInterface = form.getByRole('radiogroup', { name: 'Agents run as' });
  await copilotApproval.waitFor();
  await agentInterface.getByRole('radio', { name: 'Chats' }).click();
  await copilotApproval.waitFor({ state: 'hidden' });
  await agentInterface.getByRole('radio', { name: 'Terminals' }).click();
  await copilotApproval.waitFor();
  assert(await implementerEffort.isDisabled(), 'Copilot has no known default model');
  await implementerModel.click();
  await page.getByRole('option', { name: 'Copilot basic', exact: true }).click();
  assert(await implementerEffort.isDisabled(), 'Copilot basic advertises no efforts');
  await implementerModel.click();
  await page.getByRole('option', { name: 'Copilot test', exact: true }).click();
  await implementerEffort.click();
  await efforts.getByRole('option').first().waitFor();
  assert.deepEqual(await efforts.getByRole('option').allInnerTexts(), ['Default', 'low', 'high']);
  await page.getByRole('option', { name: 'high', exact: true }).click();
  await implementerAgent.click();
  await page.getByRole('option', { name: 'Claude Code', exact: true }).click();
  await implementerModel.getByText('Default (Fake Opus)').waitFor();
  await implementerModel.click();
  await page.getByRole('option', { name: /^Fake Haiku/ }).click();
  await implementerEffort.click();
  await efforts.getByRole('option').first().waitFor();
  assert.deepEqual(await efforts.getByRole('option').allInnerTexts(), ['Default'], 'Fake Haiku takes no effort');
  // Escape closes the menu, not the form.
  await page.keyboard.press('Escape');
  await page.getByRole('option').first().waitFor({ state: 'hidden' });
  assert(await form.isVisible(), 'Escape on an open menu closed the form');
  await implementerModel.click();
  await page.getByRole('option', { name: /^Fake Opus/ }).click();
  await implementerEffort.click();
  await page.getByRole('option', { name: 'max', exact: true }).click();
  await reviewerModel.getByText('Default (Fake GPT)').waitFor();
  await reviewerModel.click();
  await page.getByRole('option', { name: /^Fake GPT Mini/ }).click();
  await form.getByRole('combobox', { name: 'Fixes' }).first().click();
  await page.getByRole('option', { name: 'Implementer fixes' }).click();
  await form.getByRole('button', { name: 'Add stage' }).click();
  await form.getByRole('combobox', { name: 'Fixes' }).nth(1).click();
  await page.getByRole('option', { name: 'Reviewer fixes' }).click();
  // The implementer reviews in its own session, with its model and effort, and fixes what it finds.
  await form.getByRole('button', { name: 'Add stage' }).click();
  await form.getByRole('combobox', { name: 'Stage 3 reviewer agent' }).click();
  await page.getByRole('option', { name: 'Implementer', exact: true }).click();
  for (const [name, index, value] of [
    ['Model', 3, 'Fake Opus'],
    ['Effort', 3, 'max'],
    ['Fixes', 2, 'Implementer fixes'],
  ] as const) {
    const field = form.getByRole('combobox', { name }).nth(index);
    await field.getByText(value).waitFor();
    assert(await field.isDisabled(), `${name} is the implementer's`);
  }
  // The implementer asks by default, and reviewers don't.
  const asks = form.getByRole('radiogroup', { name: "Implementer's questions" });
  await asks.getByRole('radio', { name: 'Ask me', checked: true }).waitFor();
  await form
    .getByRole('radiogroup', { name: "Reviewers' questions" })
    .getByRole('radio', { name: "Don't ask me", checked: true })
    .waitFor();
  await asks.getByRole('radio', { name: 'Decide itself' }).click();
  // Escape closes a pinned info tip, not the dialog under it.
  const tip = page.getByRole('tooltip');
  await form.getByRole('button', { name: 'About review stages' }).click();
  await tip.getByText(/Stages run one at a time/).waitFor();
  await page.keyboard.press('Escape');
  await tip.waitFor({ state: 'hidden' });
  assert(await form.isVisible(), 'Escape on a pinned tip closed the form');
  // Agents use their auto modes by default; Bypass warns that they run unsandboxed.
  const approval = form.getByRole('combobox', { name: 'Approval mode' });
  await approval.getByText('Auto', { exact: true }).waitFor();
  const unsandboxed = form.getByText('Agents run without a sandbox');
  await approval.click();
  await page.getByRole('option', { name: 'Bypass', exact: true }).click();
  await unsandboxed.waitFor();
  await approval.click();
  await page.getByRole('option', { name: 'Accept edits', exact: true }).click();
  await unsandboxed.waitFor({ state: 'hidden' });
  await form.getByRole('button', { name: 'Create task' }).click();
  await form.waitFor({ state: 'hidden' });
  await page.locator('[data-task-row="1"]').waitFor();
  await page.locator('[data-task-detail="1"]').getByText('Accept edits', { exact: true }).waitFor();

  section("the waiting reviewer's terminal in the task's detail");
  // The implementer is done once the first reviewer starts, which then waits.
  await waitForFile(path.join(agents, 'reviewer-pane'));
  const reviewer = readFileSync(path.join(agents, 'reviewer-pane'), 'utf8').trim();
  const detail = page.locator('[data-task-detail="1"]');
  await detail.getByText('Which greeting?').first().waitFor();
  const requestBadge = page.locator('[data-task-row="1"]').getByText('Pending request');
  await requestBadge.waitFor();
  await detail.getByRole('button', { name: 'Go to agent' }).waitFor();
  // The waiting reviewer's terminal, under the actions, at the detail's full width inside its padding.
  const panel = detail.locator(`[data-task-agent-panel="${reviewer}"]`);
  const agentBox = detail.locator(`[data-task-agent="${reviewer}"]`);
  await agentBox.getByText('Which greeting?').waitFor();
  const terminalBox = (await agentBox.boundingBox())!;
  const detailWidth = await detail.evaluate((el) => {
    const style = getComputedStyle(el);
    return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  });
  assert(
    Math.abs(terminalBox.width - detailWidth) < 1,
    `the terminal takes the full width: ${JSON.stringify({ terminalBox, detailWidth })}`,
  );
  const factsBox = (await detail.getByText('Repository', { exact: true }).boundingBox())!;
  assert(terminalBox.y < factsBox.y, 'the terminal is above the facts');
  // Its header names the agent, its role, and where it runs.
  assert.equal(await panel.locator('[data-task-agent-role]').innerText(), 'Reviewer');
  await panel.getByText(/^Codex · fake-gpt-mini/).waitFor();
  assert.match(await panel.locator('[data-task-agent-place]').innerText(), /^hello-repo › 1-hello › pane \d+$/);
  assert.equal(await detail.getByRole('button', { name: 'Go to pane' }).count(), 0, 'the header opens the pane');
  // The first viewer, it sizes the pane to its box.
  const pty = await watchSize(reviewer);
  const boxGrid = await terminalGrid(page, reviewer);
  await pty.until(boxGrid, 'the terminal sizes the pane');
  const fitButton = page.getByRole('button', { name: 'Fit to this screen' });
  assert.equal(await fitButton.count(), 0, 'nothing to fit');

  // The wheel reaches the terminal only once it has focus; until then it scrolls the details.
  await agentBox.locator('[data-pane-terminal]').evaluate((el) => {
    (window as any).__terminalWheels = 0;
    el.addEventListener('wheel', () => (window as any).__terminalWheels++, true);
  });
  const terminalWheels = () => page.evaluate(() => (window as any).__terminalWheels as number);
  await agentBox.hover();
  await page.mouse.wheel(0, 120);
  // The terminal's listener would have run before the details scrolled.
  await page.waitForFunction((el) => el!.scrollTop > 0, await detail.elementHandle(), { timeout: 5000 });
  assert.equal(await terminalWheels(), 0, 'an unfocused terminal took the wheel');
  await detail.evaluate((el) => (el.scrollTop = 0));

  // Typing goes to the agent's pane, which echoes it, and the view stays.
  await agentBox.locator('[data-pane-terminal]').click();
  await waitForAsync(page, (pane) => !!document.activeElement?.closest(`[data-task-agent="${pane}"]`), reviewer);
  const pageUrl = page.url();
  await page.keyboard.type('typed-in-task');
  await page.mouse.wheel(0, -120);
  await until(async () => (await terminalWheels()) > 0, 'the focused terminal never took the wheel');
  await until(async () => (await paneOutput(reviewer)).includes('typed-in-task'), 'typing never reached the pane');
  // The prefix twice sends it there too, staying in the pages.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+a');
  await until(
    async () => (await paneOutput(reviewer)).includes('typed-in-task^A'),
    'the prefix never reached the pane',
  );
  assert.equal(page.url(), pageUrl);
  // Ctrl+U clears the line, so the agent never reads it.
  await page.keyboard.press('Control+u');

  // Another viewer's claim leaves it a follower, which can fit the pane again.
  const other = await connect(reviewer, 'cols=100&rows=30');
  other.send(JSON.stringify({ type: 'claim' }));
  await pty.until('100x30', 'another viewer claims');
  await panel.getByRole('button', { name: 'Fit to this screen' }).click();
  await pty.until(boxGrid, 'Fit to this screen claims the size');
  await fitButton.waitFor({ state: 'detached' });
  // Focus stays on the terminal.
  await waitForAsync(page, (pane) => !!document.activeElement?.closest(`[data-task-agent="${pane}"]`), reviewer);
  // So does a key.
  other.send(JSON.stringify({ type: 'claim' }));
  await pty.until('100x30', 'another viewer claims again');
  await fitButton.waitFor();
  await page.keyboard.press('Shift');
  await pty.until(boxGrid, 'a key claims the size');
  await fitButton.waitFor({ state: 'detached' });
  other.close();

  // Scrolled up, it says how far, and a press goes back down. Written only to this viewer's emulator.
  const taskTerminal = agentBox.locator('[data-pane-terminal]');
  await page.evaluate(async (pane) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const box = document.querySelector(`[data-task-terminal="${pane}"]`)!;
    const term = [...useStore.getState().terminals.values()].find((term: any) => box.contains(term.element));
    term.write('\r\n'.repeat(200));
  }, reviewer);
  await settled(page);
  const scrollPosition = agentBox.getByRole('button', { name: /^Scroll to bottom, / });
  assert.equal(await scrollPosition.count(), 0);
  await taskTerminal.evaluate((el) => (el.scrollTop = 0));
  await scrollPosition.click();
  await scrollPosition.waitFor({ state: 'detached' });
  assert(await taskTerminal.evaluate((el) => el.contains(document.activeElement)), 'the terminal lost the focus');

  // Its terminal has a smaller font than panes.
  const fontSizes = await page.evaluate(async (pane) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { getTerminalFontSize } = await import('/src/state/configDefaults.ts' as string);
    const el = document.querySelector<HTMLElement>(`[data-task-agent="${pane}"] .btm-wterm`)!;
    return {
      pane: getTerminalFontSize(useStore.getState().config),
      task: parseFloat(el.style.getPropertyValue('--term-font-size')),
    };
  }, reviewer);
  assert.equal(
    fontSizes.task,
    Math.min(fontSizes.pane, Math.max(10, Math.round(fontSizes.pane * 0.8))),
    JSON.stringify(fontSizes),
  );

  // On a 13" laptop with the list shown, the agent sits beside the details, each half the width, at full
  // height, and only the details scroll.
  const paneSockets: string[] = [];
  page.on('websocket', (ws) => ws.url().includes(`/ws/pane/${reviewer}`) && paneSockets.push(ws.url()));
  await agentBox.locator('[data-pane-terminal]').evaluate((el) => ((el as any).__kept = true));
  const details = detail.locator('[data-task-details]');
  const isSplit = () => details.evaluate((el) => getComputedStyle(el).display !== 'contents');
  const nav = page.getByRole('navigation', { name: 'Navigation' });
  const sidebar = async (expand: boolean) => {
    const toggle = nav.getByRole('button', { name: expand ? 'Expand sidebar' : 'Collapse sidebar' });
    if (await toggle.count()) await toggle.click();
    await nav.getByRole('button', { name: expand ? 'Collapse sidebar' : 'Expand sidebar' }).waitFor();
  };
  await sidebar(true);
  // The nav lists recent tasks, without those that are gone.
  await page.evaluate(() => {
    const recent = [
      { kind: 'task', id: 999 },
      { kind: 'task', id: 1 },
    ];
    localStorage.setItem('oodi-recent', JSON.stringify(recent));
    window.dispatchEvent(new Event('oodi-recent'));
  });
  const recentTask = nav.locator('[data-recent-item="task:1"]');
  await recentTask.getByText('T1', { exact: true }).waitFor();
  // No dot: its name ends with its state.
  assert.equal(await recentTask.locator('[data-state-shape]').count(), 0);
  assert.match((await recentTask.getAttribute('aria-label'))!, /^T1 .+, \S/);
  assert.equal(await nav.locator('[data-recent-item="task:999"]').count(), 0, 'a gone task stays recent');
  await page.setViewportSize({ width: 1470, height: 900 });
  await until(isSplit, 'the details never split');
  assert(await page.locator('[data-task-list]').isVisible(), 'the list is shown');
  // As on a 13" laptop: the sidebar and list leave the detail about 890px.
  const detailColumn = await detail.evaluate((el) => el.parentElement!.clientWidth);
  assert(detailColumn > 860 && detailColumn < 920, `the detail column is ${detailColumn}px`);
  const [splitDetail, splitDetails, splitAgent] = [
    (await detail.boundingBox())!,
    (await details.boundingBox())!,
    (await agentBox.boundingBox())!,
  ];
  assert(splitAgent.x >= splitDetails.x + splitDetails.width, 'the agent is right of the details');
  assert(Math.abs(splitAgent.width - splitDetails.width) < 2, 'the agent and details are equal');
  assert(splitAgent.y + splitAgent.height > splitDetail.y + splitDetail.height - 2, 'the agent reaches the bottom');
  assert.equal(await detail.evaluate((el) => getComputedStyle(el).overflowY), 'hidden', 'only the details scroll');
  assert.equal(await details.evaluate((el) => getComputedStyle(el).overflowY), 'auto');
  // Nothing in the details overflows their column, even a title of one long word.
  const retitle = (title: string | null) =>
    page.evaluate(async (title) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const w = window as { __title?: string };
      useStore.setState((state: { tasks: Task[] }) => ({
        tasks: state.tasks.map((t) => {
          if (t.id !== 1) return t;
          w.__title ??= t.title;
          return { ...t, title: title ?? w.__title };
        }),
      }));
    }, title);
  await retitle(`Rename_${'x'.repeat(120)}`);
  await detail.getByText(/Rename_x+/).waitFor();
  const overflow = await details.evaluate((column) => {
    const right = column.getBoundingClientRect().right + 1;
    return [...column.querySelectorAll<HTMLElement>('*')]
      .filter((el) => el.getBoundingClientRect().right > right && el.getClientRects().length > 0)
      .map((el) => `${el.tagName}.${el.className}: ${el.textContent?.slice(0, 40)}`);
  });
  assert.deepEqual(overflow, [], 'the details overflow their column');
  assert(await details.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the details scroll sideways');
  await retitle(null);
  const wideGrid = await terminalGrid(page, reviewer);
  await pty.until(wideGrid, 'the split terminal sizes the pane');
  // Unfocused, the wheel over it scrolls it, not the details.
  await detail.getByText('Repository', { exact: true }).click();
  await waitForAsync(page, (pane) => !document.activeElement?.closest(`[data-task-agent="${pane}"]`), reviewer);
  const wheelsBefore = await terminalWheels();
  await agentBox.hover();
  await page.mouse.wheel(0, 120);
  await until(async () => (await terminalWheels()) > wheelsBefore, 'the wheel never reached the split terminal');
  // Narrower, stacked again, with the same terminal and socket.
  await page.setViewportSize({ width: 1150, height: 900 });
  await sidebar(false);
  await until(async () => !(await isSplit()), 'the details never stacked again');
  await pty.until(boxGrid, 'the stacked terminal sizes the pane');
  assert(await agentBox.locator('[data-pane-terminal]').evaluate((el) => (el as any).__kept === true), 'remounted');
  assert.deepEqual(paneSockets, [], 'the terminal reconnected');

  // The description comes first, under the title.
  const description = (await detail.locator('[data-task-description]').boundingBox())!;
  const facts = (await detail.getByText('Repository', { exact: true }).boundingBox())!;
  assert(description.y < facts.y, 'the description is above the facts');
  const descriptionMore = detail.getByRole('button', { name: 'Show more', exact: true });
  assert.equal(await descriptionMore.count(), 0, 'a one-line description has nothing more to show');
  await detail.getByRole('button', { name: 'About steps' }).click();
  await tip.waitFor();
  await page.keyboard.press('Escape');
  await tip.waitFor({ state: 'hidden' });
  assert(await detail.isVisible(), 'Escape on a pinned tip closed the pages');
  await page.locator('[data-task-group="attention"] [data-task-row="1"]').waitFor();
  section('counts on the rail and in Needs you');
  // On the rail, the count rides in the item's name.
  await page.locator('a[data-nav-page="needs-you"][aria-label="Needs you, 1"]').waitFor();
  // And in a badge on its icon, not clipped to the icon's width.
  const railCount = page.locator('a[data-nav-page="needs-you"] [data-page-count="needs-you"]');
  assert.equal(await railCount.innerText(), '1');
  const { width, height, backgroundColor, opacity } = await railCount.evaluate((badge) => {
    const { width, height } = badge.getBoundingClientRect();
    const { backgroundColor, opacity } = getComputedStyle(badge);
    return { width, height, backgroundColor, opacity };
  });
  assert(height >= 14 && height <= 16 && width === height, 'a single digit fits in a small circle');
  assert.match(backgroundColor, /^rgb\(/, 'the rail badge has an opaque fill');
  assert.equal(opacity, '1');
  assert(await railCount.evaluate((badge) => badge.scrollWidth <= badge.clientWidth), 'the rail badge shows its count');
  // It isn't cut off by the nav, and stays within its item, clear of the item above.
  const cut = await railCount.evaluate((badge) => {
    const box = badge.getBoundingClientRect();
    for (let el = badge.parentElement; el; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const clip = el.getBoundingClientRect();
      if (box.left < clip.left || box.right > clip.right || box.top < clip.top || box.bottom > clip.bottom)
        return el.tagName;
    }
    return null;
  });
  assert.equal(cut, null, 'the rail badge is clipped');
  const railBadge = (await railCount.boundingBox())!;
  const railItem = (await page.locator('a[data-nav-page="needs-you"]').boundingBox())!;
  assert(railBadge.y >= railItem.y - 0.5, `the rail badge pokes ${railItem.y - railBadge.y}px above its item`);
  // A real reviewer request counts once beside a blocked non-task pane.
  const tasksUrl = page.url();
  await page.locator('a[data-nav-page="needs-you"]').click();
  await page.waitForURL(/\/needs-you$/);
  await page.locator('[data-task-group="attention"] [data-task-row="1"]').click();
  await page.waitForURL(/\/needs-you\/1$/);
  assert.deepEqual(
    await page.$$eval('[data-task-group]', (lists) => lists.map((list) => list.getAttribute('data-task-group'))),
    ['attention'],
  );
  assert.equal(await page.locator('a[data-nav-page="needs-you"]').getAttribute('aria-current'), 'page');
  const plain = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions.find((s: any) => s.name === '0').windows[0].panes[0].id as string;
  });
  const statusUrl = `${url}/api/panes/${plain}/agent-status`;
  const block = await page.request.post(statusUrl, { headers, data: { state: 'blocked', message: 'Allow T1 changes?' } });
  assert(block.ok());
  const outside = page.locator(`[data-blocked-agent="${plain}"]`);
  await outside.getByText('Allow T1 changes?').waitFor();
  assert.equal(await railCount.innerText(), '2');
  assert.equal(await page.locator('[data-blocked-agent]').count(), 1);
  await requestBadge.waitFor();
  const needsFilter = page.getByRole('searchbox', { name: 'Filter tasks and agents' });
  await needsFilter.fill('T1');
  await outside.waitFor({ state: 'detached' });
  await requestBadge.waitFor();
  await needsFilter.fill('1');
  await outside.waitFor();
  await requestBadge.waitFor();
  const resetFilter = page.getByRole('button', { name: 'Clear filter', exact: true });
  await needsFilter.fill('Allow changes?');
  await page.locator('[data-task-row]').waitFor({ state: 'detached' });
  assert(await outside.isVisible());
  assert.equal(await resetFilter.count(), 0);
  await pressKey(page, 'Tab');
  assert(await focusMatches(page, '[data-blocked-agent] button'));
  await pressKey(page, 'c');
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.match(page.url(), /\/needs-you\/1$/);
  assert(await detail.isVisible());
  await pressKey(page, '/');
  await needsFilter.fill('no such request');
  await page.getByRole('heading', { name: 'No tasks or agents match the filter.' }).waitFor();
  assert.equal(await railCount.innerText(), '2');
  await resetFilter.click();
  await settled(page);
  assert(await focusMatches(page, '[data-page-filter] input'));
  assert.equal(await needsFilter.inputValue(), '');
  await outside.waitFor();
  await page.locator('[data-task-row="1"] button').first().focus();
  await pressKey(page, 'ArrowDown');
  assert(await focusMatches(page, '[data-blocked-agent] button'));
  await pressKey(page, 'c');
  assert.equal(await page.getByRole('dialog').count(), 0, 'agent keys cannot cancel a task');
  await pressKey(page, 'ArrowUp');
  assert(await focusMatches(page, '[data-task-row="1"] button'));
  await step('Back in a narrow window returns to the filtered Needs you list or Timeline', async () => {
    const narrow = await browser.newPage({
      storageState: await context.storageState(), colorScheme: 'light', viewport: { width: 390, height: 844 },
    });
    await narrow.goto(`${url}/needs-you`);
    const search = narrow.getByRole('searchbox', { name: 'Filter tasks and agents' });
    await search.fill('T1');
    const back = narrow.locator('[data-page-action="tasks-back"]');
    for (const [selector, label] of [['[data-task-row="1"]', 'Needs you'], ['[data-timeline-row-button]', 'Timeline']]) {
      if (label === 'Timeline') await narrow.getByRole('radio', { name: label }).click();
      const row = narrow.locator(selector);
      await row.click();
      await back.getByText(label, { exact: true }).waitFor();
      await settled(narrow);
      assert.equal(await search.count(), 0);
      await expectPageHints(narrow, [], ['/: filter', 'esc: clear filter']);
      await back.getByText(label, { exact: true }).click();
      await row.waitFor();
      assert.equal(await search.inputValue(), 'T1');
      assert.equal(await narrow.locator('[data-blocked-agent]').count(), 0);
    }
    await narrow.close();
  });
  // In the narrow list Tab still has another section before leaving the page.
  await page.setViewportSize({ width: 500, height: 800 });
  await page.locator('[data-task-list]').waitFor({ state: 'hidden' });
  await page.locator('[data-pages-view]').focus();
  await pressKey(page, 'Escape');
  await page.waitForURL(/\/needs-you$/);
  await page.locator('[data-task-row="1"] button:focus').waitFor();
  await settled(page);
  await expectPageHints(page, ['tab: next section']);
  await pressKey(page, 'Tab');
  assert(await focusMatches(page, '[data-blocked-agent] button'));
  await expectPageHints(page, ['tab: next page', 'enter: open pane']);
  await pressKey(page, 'Shift+Tab');
  assert(await focusMatches(page, '[data-task-row="1"] button'));
  await pressKey(page, 't');
  const narrowTimeline = page.locator('[data-timeline-row="1"] [data-timeline-row-button]');
  await narrowTimeline.click();
  await page.locator('[data-page-action="tasks-back"]').getByText('Timeline').waitFor();
  await page.locator('[data-pages-view]').focus();
  await settled(page);
  await expectPageHints(page, ['esc: timeline']);
  await pressKey(page, 'Escape');
  await page.locator('[data-timeline-row="1"] [data-timeline-row-button]:focus').waitFor();
  await pressKey(page, 't');
  await page.setViewportSize({ width: 1150, height: 900 });
  await detail.waitFor();
  await pressKey(page, 't');
  const timelineTask = page.locator('[data-timeline-row="1"] [data-timeline-row-button]');
  await timelineTask.focus();
  await pressKey(page, 'ArrowDown');
  assert(await focusMatches(page, '[data-blocked-agent] button'));
  assert.equal(await page.locator('[data-timeline-row]').count(), 1);
  await pressKey(page, 'Enter');
  await page.waitForURL(/\/s\/0\/w\//);
  await page.locator('a[data-nav-page="needs-you"]').click();
  await outside.waitFor();
  await page.getByRole('radio', { name: 'List', exact: true }).click();
  await page.locator('[data-task-row="1"]').click();
  assert((await page.request.delete(statusUrl, { headers })).ok());
  await outside.waitFor({ state: 'detached' });
  await requestBadge.waitFor();
  assert.equal(await railCount.innerText(), '1');
  assert.match(page.url(), /\/needs-you\/1$/);
  section('Open window and task notifications');
  // Tasks returns to what it showed.
  await page.locator('a[data-nav-page="tasks"]').click();
  await page.waitForURL(tasksUrl);

  // Open window shows the reviewer in the task's window, in the repo's session.
  await panel.getByRole('button', { name: 'Open window' }).click();
  await page.waitForURL((u) => u.pathname.startsWith('/s/hello-repo/w/'));
  const shown = await waitForAsync(
    page,
    async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      if (!location.pathname.startsWith('/s/')) return null;
      const session = state.allSessions.find((s: any) => s.name === 'hello-repo');
      const window = session?.windows[session.active_window];
      return window?.panes[window.active_pane]?.id === pane ? window.name : null;
    },
    reviewer,
  );
  assert.equal(shown, '1-hello', 'the window follows the branch the implementer named');

  // Its own terminal sizes the pane again, with nothing left to fit.
  const restored = async (what: string) => {
    const grids = await waitForAsync(
      page,
      async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const term = useStore.getState().terminals.get(pane);
        const fit = term?.proposeDimensions();
        return fit && fit.cols === term.cols && fit.rows === term.rows ? `${fit.cols}x${fit.rows}` : null;
      },
      reviewer,
    );
    await pty.until(grids!, what);
    await fitButton.waitFor({ state: 'detached' });
    return grids!;
  };
  const splitGrid = await restored('Open window restores the split');

  // A task's notification shows the task, closing what covers the view.
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    state.showToast('Task needs you', 'attention', { taskId: 1, persistent: true });
    state.navigateFn('/recent-windows');
  });
  await page.locator('[data-recent-windows]').waitFor();
  // The task's own attention toast may still show too; this one is newest.
  await page.getByRole('button', { name: 'View task', exact: true }).last().click();
  await page.waitForURL(/\/tasks\/1$/);
  await page.locator('[data-recent-windows]').waitFor({ state: 'detached' });
  await page.locator('[data-task-detail="1"]').waitFor();

  // With the pane's own terminal mounted, hidden, beside the pages, the task's
  // terminal is a follower until it claims.
  await terminalGrid(page, reviewer);
  await panel.getByRole('button', { name: 'Fit to this screen' }).waitFor();
  await settled(page);
  // absence: showing the terminal must not resize the pane.
  await page.waitForTimeout(500);
  assert.equal(pty.size(), splitGrid, 'showing the terminal leaves the size');
  await agentBox.locator('[data-pane-terminal]').click();
  await pty.until(boxGrid, 'a click claims the size');
  // Each has its own emulator; capture-pane and the key overlay find the pane's again once it goes.
  await panel.getByRole('button', { name: 'Open window' }).click();
  await detail.waitFor({ state: 'hidden' });
  assert.equal(await restored('Open window restores the split'), splitGrid);
  pty.ws.close();

  const cli = (args: string[], input?: string) =>
    spawnSync(testBinary(), ['task', ...args], {
      cwd: parent,
      env: { ...process.env, OODI_API_URL: process.env.OODI_TEST_BACKEND_URL },
      encoding: 'utf8',
      input,
      timeout: 15_000,
    });

  section('adding and removing stages');
  // While the first review waits, a stage is added after the others, and one that hasn't started removed.
  type Stage = { reviewer: { cli: string } | null; fixer: string };
  const stagesOf = async () => ((await tasks(page)).find((t) => t.id === 1) as unknown as { stages: Stage[] }).stages;
  const stagesBefore = await stagesOf();
  await setOpen(page, true);
  assert.equal(await detail.getByRole('button', { name: 'Remove review 1' }).count(), 0, 'review 1 has started');
  await detail.getByRole('button', { name: 'Add review' }).click();
  const addForm = page.getByRole('dialog', { name: 'Add a review stage to task T1' });
  // Like the last stage: the implementer's own review.
  await addForm.getByRole('combobox', { name: 'Stage 4 reviewer agent' }).getByText('Implementer').waitFor();
  await addForm.getByRole('button', { name: 'Add stage' }).click();
  await addForm.waitFor({ state: 'hidden' });
  await detail.locator('[data-task-step]').getByText('Review 4', { exact: true }).waitFor();
  // While one is removed, all the buttons stay: the pressed one loads and the others are disabled.
  await page.evaluate(() => {
    const { send } = WebSocket.prototype;
    const held: (() => void)[] = [];
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"remove_stage"')) held.push(() => send.call(this, data));
      else send.call(this, data);
    };
    const release = () => {
      WebSocket.prototype.send = send;
      for (const go of held) go();
      return held.length;
    };
    Object.assign(window, { release });
  });
  const removeReview = (n: number) => detail.getByRole('button', { name: `Remove review ${n}` });
  await removeReview(3).click();
  await detail.locator('[data-page-action="task-remove-stage"][aria-busy="true"]').waitFor();
  assert.equal(await removeReview(3).getAttribute('aria-busy'), 'true', 'the pressed button loads');
  for (const n of [2, 4]) {
    assert.equal(await removeReview(n).getAttribute('aria-busy'), null, 'only the pressed button loads');
    assert.equal(await removeReview(n).getAttribute('aria-disabled'), 'true', 'the others are disabled');
  }
  for (const n of [2, 3, 4]) await removeReview(n).click({ force: true });
  const sent = await page.evaluate(() => (window as unknown as { release(): number }).release());
  assert.equal(sent, 1, 'another press sent another');
  await detail.locator('[data-task-step]').getByText('Review 4', { exact: true }).waitFor({ state: 'detached' });
  await settled(page);
  assert.equal(await detail.locator('[data-page-action="task-remove-stage"][aria-busy]').count(), 0);
  assert.equal(await removeReview(3).getAttribute('aria-disabled'), null);
  assert.deepEqual(await stagesOf(), stagesBefore, 'the added stage took the removed one’s place');
  // Also from the CLI, which counts stages from 1.
  const addedByCli = cli(['add-review', '1', 'agy,model=m,fixer=implementer', 'self']);
  assert.equal(addedByCli.status, 0, addedByCli.stderr);
  const added = (await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const stages = useStore.getState().tasks.find((t: { id: number }) => t.id === 1)?.stages;
    return stages?.length === 5 ? stages : null;
  })) as Stage[];
  assert.deepEqual(added.slice(3), [
    { reviewer: { cli: 'agy', model: 'm', effort: null }, fixer: 'implementer' },
    { reviewer: null, fixer: 'implementer' },
  ]);
  const started = cli(['remove-review', '1', '1']);
  assert.equal(started.status, 1);
  assert.match(started.stderr, /Review stage 1 has already started/);
  for (const stage of ['5', '4']) {
    const removed = cli(['remove-review', '1', stage]);
    assert.equal(removed.status, 0, removed.stderr);
  }
  assert.deepEqual(await stagesOf(), stagesBefore);
  await setOpen(page, false);
  await detail.waitFor({ state: 'hidden' });

  const taskOneState = () =>
    page.evaluate(() => {
      const view = document.querySelector('[data-pages-view="tasks"]');
      const box = (el: Element | null) => {
        if (!el) return null;
        const { x, y, width, height } = el.getBoundingClientRect();
        const visible = el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && width > 0 && height > 0;
        return { visible, x, y, width, height };
      };
      return {
        route: location.pathname === '/tasks/1',
        tasks: box(view),
        detail: box(view?.querySelector('[data-task-detail="1"]') ?? null),
      };
    });
  const expectTaskOne = async () => {
    const state = await taskOneState();
    assert(state.route && state.tasks?.visible && state.detail?.visible, `Expected visible T1: ${JSON.stringify(state)}`);
  };

  // Keep the reviewer blocked until Playwright sees the return. Rapid pane changes can stall the locator.
  try {
    await setOpen(page, true);
  } catch (cause) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<string>((resolve) => {
      // Bound the diagnostic too. The renderer may still be busy.
      timer = setTimeout(() => resolve('page did not answer'), 5000);
    });
    const state = await Promise.race([taskOneState(), deadline]).catch(() => 'page unavailable');
    clearTimeout(timer);
    throw new Error(`Failed to return to T1. State after failure: ${JSON.stringify(state)}`, { cause });
  }
  await expectTaskOne();
  await requestBadge.waitFor();
  await agentBox.getByText('Which greeting?').waitFor();

  section('findings, reports and the finished task');
  // Answered: the review goes on, its findings go to the implementer, then the second stage.
  rmSync(path.join(agents, 'ask'));
  await waitForAsync(
    page,
    async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().tasks[0]?.phase === 'ready';
    },
    undefined,
    30_000,
  );
  await detail.getByText('Done; no pull request').first().waitFor();
  await expectTaskOne();
  await requestBadge.waitFor({ state: 'detached' });
  assert.equal(await detail.getByRole('button', { name: 'Go to agent' }).count(), 0);
  // The terminal followed the steps to the implementer's pane.
  const implementerPane = ((await tasks(page))[0] as unknown as { implementer_pane: string }).implementer_pane;
  await detail.locator(`[data-task-agent="${implementerPane}"] [data-pane-terminal]`).waitFor();
  assert.equal(await detail.locator('[data-task-agent-role]').innerText(), 'Implementer');
  for (const step of ['Implement', 'Review 1', 'Fix review 1', 'Review 2', 'Review 3']) {
    await detail.locator('[data-task-step]').getByText(step, { exact: true }).waitFor();
  }
  // Reports start collapsed to their summary's first line; findings show once expanded.
  const findings = detail.getByText('1. hello.txt:1 greets nobody; say hello to the world.');
  const review = detail.locator('[data-task-step="review"]').first();
  await review.getByText('Findings for the implementer.').waitFor();
  assert.equal(await findings.count(), 0, 'findings start collapsed');
  const showMore = review.getByRole('button', { name: 'Show more for Review 1', exact: true });
  assert.equal(await showMore.getAttribute('aria-expanded'), 'false');
  await showMore.press('Enter');
  await findings.waitFor();
  const showLess = review.getByRole('button', { name: 'Show less for Review 1', exact: true });
  assert.equal(await showLess.getAttribute('aria-expanded'), 'true');
  await showLess.click();
  await findings.waitFor({ state: 'detached' });
  // V shows every report whole, and hides them again.
  await page.locator('[data-pages-view] [data-page-section="detail"]').focus();
  await settled(page);
  await expectPageHints(page, ['V: show reports']);
  await pressKey(page, 'V');
  await findings.waitFor();
  assert.equal(await review.getByRole('button', { name: 'Show less for Review 1', exact: true }).count(), 1);
  await expectPageHints(page, ['V: hide reports']);
  assert((await expectActionKeys(page)).includes('task-reports'));
  // A report that goes (a restarted step clears its own) takes its expansion along, and V's hint once none is left.
  const reports = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const tasks = useStore.getState().tasks as Task[];
    useStore.setState({
      tasks: tasks.map((t) => (t.id === 1 ? { ...t, steps: t.steps.map((s) => ({ ...s, report_id: null })) } : t)),
    });
    return tasks.find((t) => t.id === 1)!.steps.map((s) => s.report_id);
  });
  await settled(page);
  await findings.waitFor({ state: 'detached' });
  await expectPageHints(page, [], ['V:']);
  await page.evaluate(async (reports) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const tasks = useStore.getState().tasks as Task[];
    useStore.setState({
      tasks: tasks.map((t) => (t.id === 1 ? { ...t, steps: t.steps.map((s, i) => ({ ...s, report_id: reports[i] })) } : t)),
    });
  }, reports);
  await settled(page);
  // Back, it starts collapsed.
  await expectPageHints(page, ['V: show reports']);
  assert.equal(await findings.count(), 0, 'a returning report starts collapsed');
  await pressKey(page, 'V');
  await findings.waitFor();
  await pressKey(page, 'V');
  // Reports replaced in place (new summaries) still offer V: each new one says it has a Show more.
  await page.route('**/api/tasks/1', async route => {
    const response = await route.fetch();
    const data = await response.json();
    for (const step of data.steps) if (step.report) step.report.summary += ' (again)';
    await route.fulfill({ response, json: data });
  }, { times: 1 });
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const tasks = useStore.getState().tasks as Task[];
    useStore.setState({
      tasks: tasks.map((t) => t.id !== 1 ? t : {
        ...t, detail_version: 'replacement',
        steps: t.steps.map((s) => ({ ...s, report_id: s.report_id && s.report_id + '-new' })),
      }),
    });
  });
  await detail.getByText('Decided and noted it. (again)').waitFor();
  await settled(page);
  await expectPageHints(page, ['V: show reports']);
  await findings.waitFor({ state: 'detached' });
  // Every step taken shows how long it took.
  for (const time of await detail.locator('[data-task-step] [data-task-time]').allTextContents()) {
    assert.match(time, /^(\d+s|\d+m \d+s)$/);
  }
  assert.equal(await detail.locator('[data-task-step] [data-task-time]').count(), 5);
  section("steps' times, models and usage");
  // Without a pull request, it waits for the user, with nothing after its steps.
  await page.locator('[data-task-group="cleanup"] [data-task-row="1"]').waitFor();
  assert.equal(await detail.locator('[data-task-step="checks"], [data-task-step="merge"]').count(), 0);
  // Each step names the model its agent reported, which may differ from the one asked for.
  await detail
    .locator('[data-task-step="implement"]')
    .getByText('Claude Code · fake-opus-1 · max effort', { exact: true })
    .waitFor();
  await detail
    .locator('[data-task-step="review"]')
    .first()
    .getByText(/^Codex · fake-gpt-mini/)
    .waitFor();
  // Each step shows its time and its agents' usage from telemetry, and the task their sum.
  await detail
    .locator('[data-task-step="review"]')
    .first()
    .locator('[data-task-usage]')
    .getByText(/active · .*1K in \/ 0 out · \d+ tool calls?$/)
    .waitFor();
  await detail
    .locator('[data-task-step="implement"] [data-task-usage]')
    .getByText(/0 in \/ 0 out/)
    .waitFor();
  await detail
    .locator('[data-task-total-usage]')
    .getByText(/K in \/ 0 out · \d+ tool calls · .* active/)
    .waitFor();
  const usage = (await tasks(page))[0];
  assert(usage.steps.every((step) => step.usage && step.usage.requests >= 1 && step.usage.tool_calls >= 1));
  assert.equal(
    usage.usage?.tool_calls,
    usage.steps.reduce((sum, step) => sum + (step.usage?.tool_calls ?? 0), 0),
  );
  // The reviewer's question was a wait in its step, closed once answered.
  assert.deepEqual(
    usage.steps[1].waits.map((wait) => [wait.reason, wait.until !== null]),
    [['blocked', true]],
  );
  assert(usage.steps.every((step) => step.waits.every((wait) => wait.until !== null)));

  section('timelines of a task and of a day');
  // Fast reviews may start or end in the same second as the wait.
  const ownRow = detail.locator('[data-task-timeline="1"]');
  const reviewStep = usage.steps[1];
  const [pause] = reviewStep.waits;
  const split = reviewStep.started_at! < pause.since && pause.until! < reviewStep.ended_at!;
  const reviews = ownRow.locator('[data-timeline-segment="review"][data-timeline-step="1"]');
  assert.equal(await reviews.count(), split ? 2 : 1);
  if (split) {
    assert.match((await reviews.last().getAttribute('aria-label'))!, /, part 2$/);
    assert.equal(await reviews.first().getAttribute('aria-description'), await reviews.last().getAttribute('aria-description'));
  }
  const waitBar = ownRow.locator('[data-timeline-track] [data-timeline-segment="waiting"]');
  assert.equal(await waitBar.getAttribute('aria-label'), 'Waiting on you, Waiting for a decision');
  assert(await waitBar.locator('path[data-level="lit"]').getAttribute('d'));
  await reviews.last().click();
  await waitForAsync(page, async () => document.activeElement?.getAttribute('data-task-step-index') === '1');
  // Its tooltip describes it: when, and how long.
  assert.match((await waitBar.getAttribute('aria-description'))!, /^(\d+s|\d+m \d+s), from /);
  await waitBar.click();
  await waitForAsync(page, async () => document.activeElement?.getAttribute('data-task-step-index') === '1');
  // All tasks' timeline, filtered like the list; clicking a row opens its task.
  // Switching to it leaves the task shown.
  await page.getByRole('radio', { name: 'Timeline', exact: true }).click();
  await page.waitForURL(/\/tasks$/);
  const timelineRow = page.locator('[data-task-timeline-all] [data-timeline-track="1"]');
  await timelineRow.waitFor();
  // One day at a time, the latest. A run across local midnight splits the task's activity over two days.
  const timelineAll = page.locator('[data-task-timeline-all]');
  const oneDay = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const day = (t: number) => new Date(t * 1000).toDateString();
    const shown = (useStore.getState().tasks as { created_at: number; phase: string }[]).filter(
      (t) => t.phase !== 'draft',
    );
    return shown.every((t) => day(t.created_at) === day(Date.now() / 1000));
  });
  assert(await timelineAll.getByRole('button', { name: 'Next day', exact: true }).isDisabled());
  // Its tooltip names its key, also while disabled.
  await timelineAll.getByRole('button', { name: 'Next day', exact: true }).hover();
  await page.getByRole('tooltip').filter({ hasText: 'Next day' }).getByRole('img', { name: 'Right', exact: true }).waitFor();
  await page.mouse.move(0, 0);
  assert.equal(await timelineAll.getByRole('button', { name: 'Latest', exact: true }).count(), 0);
  if (oneDay) {
    assert.equal(await timelineRow.locator('[data-timeline-segment="waiting"]').count(), 1);
    assert.equal(await timelineRow.locator('[data-timeline-segment="implement"]').count(), 1);
    assert.equal(await timelineRow.locator('[data-timeline-segment="review"]').count(), split ? 4 : 3);
    assert.equal(await timelineAll.locator('[data-timeline-day-label]').textContent(), 'Today');
    assert(await timelineAll.getByRole('button', { name: 'Previous day', exact: true }).isDisabled());
    assert.equal(await timelineAll.locator('[data-timeline-continues]').count(), 0);
  } else {
    assert(!(await timelineAll.getByRole('button', { name: 'Previous day', exact: true }).isDisabled()));
  }
  const filterTasks = page.getByRole('searchbox', { name: 'Filter tasks' });
  await filterTasks.fill('no such task');
  await page.getByRole('heading', { name: 'No tasks match the filter.' }).waitFor();
  await timelineRow.waitFor({ state: 'detached' });
  await filterTasks.fill('T1');
  await page.locator('[data-timeline-row="1"]').getByRole('button', { name: /^T1 / }).click();
  await page.waitForURL(/\/tasks\/1$/);
  await detail.waitFor();
  await page.getByRole('button', { name: 'Timeline', exact: true }).click();
  await timelineRow.waitFor();
  await filterTasks.fill('');
  await page.getByRole('radio', { name: 'List', exact: true }).click();
  await page.locator('[data-task-row="1"]').waitFor();
  assert.equal((await tasks(page))[0].attention, null);
  assert.deepEqual(
    (await tasks(page))[0].steps.map((step) => step.reminded),
    [false, false, false, true, false],
    'only the reviewer that stopped was reminded',
  );
  assert.equal(await page.getByText(/without reporting|isn't running/).count(), 0, 'only the question needed the user');

  section("the agents' branch, flags and prompts");
  // The implementer couldn't create tasks through any of the server's entry points.
  for (const attempt of ['create-cli', 'create-curl', 'create-mcp', 'create-ws']) {
    assert.match(readFileSync(path.join(agents, attempt), 'utf8'), /belongs to task T1/);
  }
  assert.equal((await tasks(page)).length, 1);

  // Each step's work is on the branch: the agents' commits, and oodi's for what was left.
  const [task] = await tasks(page);
  assert(task.worktree);
  assert.deepEqual(git('log', '--format=%s', 'main..1-hello').split('\n'), [
    'Check the greeting',
    'Task T1: review 2',
    'Greet the world',
    'Add hello.txt',
  ]);
  assert.equal(readFileSync(path.join(task.worktree, 'hello.txt'), 'utf8'), 'Hello, world.\nReviewed.\nChecked.\n');

  // Each CLI got the flags of the task's approval mode, the chosen model and effort, and the prompt last.
  const calls = readdirSync(agents)
    .filter((file) => file.endsWith('.args'))
    .map((file) => readFileSync(path.join(agents, file), 'utf8').split('\n'));
  const claude = calls.filter((args) => args[0] === 'claude');
  const codex = calls.filter((args) => args[0] === 'codex');
  assert.equal(claude.length, 1, 'the implementer fixes the findings and reviews in its own session');
  assert.equal(codex.length, 2, 'a reviewer per stage, but for the implementer’s own');
  assert.deepEqual(claude[0].slice(1, 8), [
    '--permission-mode',
    'acceptEdits',
    '--model',
    'fake-opus',
    '--effort',
    'max',
    '--',
  ]);
  // Each is told what to do with questions, and reviewers what the implementer reported.
  assert.match(claude[0].join('\n'), /decide it yourself/);
  assert(codex.some((args) => /put them in your findings/.test(args.join('\n'))));
  for (const args of codex) assert.match(args.join('\n'), /<summary>\nAdds hello\.txt\.\n<\/summary>/);
  // As with `oodi codex`, telemetry's exporter comes first.
  assert.equal(codex[0][1], '-c');
  assert.match(codex[0][2], /^otel\.exporter=.*\/telemetry\/v1\/logs/);
  // The second stage copied the first's agent.
  for (const args of codex)
    assert.deepEqual(args.slice(3, 10), [
      '-a',
      'on-request',
      '-s',
      'workspace-write',
      '--model',
      'fake-gpt-mini',
      '--',
    ]);

  await detail.getByRole('button', { name: 'View changes', exact: true }).click();
  await page.waitForURL(/\/s\//);
  const changes = page.getByRole('dialog', { name: 'Git', exact: true });
  await changes.getByText('Branch changes', { exact: true }).first().waitFor();
  await changes.getByText(/Since the merge base with (origin\/)?main/).waitFor();
  await changes.getByText('Reviewed.', { exact: true }).waitFor();
  await settled(page);
  const connection = changes.locator('[data-loading-header]').getByText(/^(Re)?connecting…$/i);
  assert.equal(await connection.count(), 0, 'branch changes leave the Files socket idle');
  const taskWindow = () => page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    const workspace = state.workspaces.find((w: any) => w.id === state.tasks.find((t: any) => t.id === 1).workspace);
    const win = state.allSessions.flatMap((s: any) => s.windows).find((w: any) => w.id === workspace.window_id);
    return {
      session: workspace.session_id, window: workspace.window_id, shell: workspace.shell_pane,
      browser: state.fileBrowserPaneId, active: win.panes[win.active_pane].id, count: win.panes.length,
    };
  });
  const shell = await taskWindow();
  assert(shell.shell && shell.browser === shell.shell && shell.active === shell.shell, 'changes open over the task shell');
  const backToTask = async () => {
    await page.keyboard.press('Escape');
    await changes.waitFor({ state: 'hidden' });
    await page.goBack();
    await detail.waitFor();
    await page.locator('[data-pages-view] [data-page-section="detail"]').focus();
    await settled(page);
  };
  await changes.getByRole('button', { name: 'Status', exact: true }).click();
  await changes.getByText('Working tree clean', { exact: true }).waitFor();
  assert.equal(await connection.count(), 0);
  await backToTask();
  const [implementationStep, firstReviewStep, fix] = task.steps;
  assert.equal(implementationStep.changes_from, git('rev-parse', 'main'));
  assert.equal(firstReviewStep.changes_from, null);
  assert.equal(fix.changes_from, implementationStep.head);
  assert.equal(await detail.locator('[data-step-changes]').count(), 4);
  await detail.getByRole('button', { name: 'View changes for step 3, Fix review 1' }).click();
  await changes.getByText('Step 3 · Fix review 1').waitFor();
  await changes.getByText(`${implementationStep.head!.slice(0, 7)} → ${fix.head!.slice(0, 7)}`).waitFor();
  await changes.getByText('Hello, world.', { exact: true }).waitFor();
  assert.equal(await changes.getByText('Reviewed.', { exact: true }).count(), 0);
  assert.equal(await connection.count(), 0, 'step changes leave the Files socket idle');
  // Fail one context change, then request the previously displayed diff again.
  await page.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"git_compare"')) {
        WebSocket.prototype.send = send;
        const request = JSON.parse(data);
        request.payload.from = '0'.repeat(40);
        return send.call(this, JSON.stringify(request));
      }
      return send.call(this, data);
    };
  });
  await page.keyboard.press('+');
  await changes.getByText(/Step commit 0+ is missing/).waitFor();
  await page.keyboard.press('0');
  await changes.getByText('Hello, world.', { exact: true }).waitFor({ timeout: 5000 });
  await page.keyboard.press('B');
  await changes.getByText('Reviewed.', { exact: true }).waitFor();
  await backToTask();
  await page.keyboard.press('S');
  await changes.getByText(/^Step 5 ·/).waitFor();
  await changes.getByRole('button', { name: 'Branch changes', exact: true }).click();
  await changes.getByText(/Since the merge base/).waitFor();
  await backToTask();
  await detail.getByRole('button', { name: 'View changes for step 1, Implement' }).focus();
  await page.keyboard.press('S');
  await changes.getByText('Step 1 · Implement').waitFor();
  await backToTask();
  // Simulate a saved range whose start has since been pruned.
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const tasks = useStore.getState().tasks as Task[];
    useStore.setState({
      tasks: tasks.map((t) => t.id === 1 ? {
        ...t, steps: t.steps.map((s, i) => i === 2 ? { ...s, changes_from: '0'.repeat(40) } : s),
      } : t),
    });
  });
  await settled(page);
  await detail.getByRole('button', { name: 'View changes for step 3, Fix review 1' }).click();
  await changes.getByText(/Step commit 0+ is missing/).waitFor();
  await changes.getByText('Step 3 · Fix review 1').waitFor();
  await changes.getByText(`0000000 → ${fix.head!.slice(0, 7)}`).waitFor();
  await page.keyboard.press('B');
  await changes.getByText('Reviewed.', { exact: true }).waitFor();
  await backToTask();
  console.log('PASS review a single step and switch to branch changes');
  if (shell.count === 1) {
    await command(page, { type: 'split', session_id: shell.session, pane_id: shell.shell, direction: 'v' });
  }
  await command(page, { type: 'kill_pane', session_id: shell.session, pane_id: shell.shell });
  await settled(page);
  await page.keyboard.press('B');
  await changes.getByText('Reviewed.', { exact: true }).waitFor();
  await settled(page);
  const fallback = await taskWindow();
  assert(fallback.active !== shell.shell && fallback.browser === fallback.active, 'B uses another pane in the task window');
  await backToTask();
  await command(page, { type: 'kill_window', window_id: shell.window });
  await settled(page);
  await page.keyboard.press('B');
  await page
    .getByRole('region', { name: 'Notifications' })
    .getByText('Cannot show changes because the task window is closed.')
    .waitFor();
  assert.equal(await changes.count(), 0);
  console.log('PASS branch changes from a task');

  section('cleanup');
  // Cleaning up removes the worktree and its window, keeping the branch, and
  // first lists the programs left in the worktree, which it stops.
  const preview = 'sleep 600; echo preview';
  const openPreview = (command: string) => page.evaluate(
    async ({ session, cwd, command }) => {
      const response = await fetch(`/api/sessions/${session}/windows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'signal-preview', cwd, select: false, command: { shell: command }, keep_open: true }),
      });
      if (!response.ok) throw new Error(await response.text());
      return (await response.json()).pane_id as string;
    },
    { session: shell.session, cwd: task.worktree, command },
  );
  const opened = await openPreview(preview);
  const paneOpen = (pane = opened) =>
    page.evaluate(async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore
        .getState()
        .allSessions.some((s: any) => s.windows.some((w: any) => w.panes.some((p: any) => p.id === pane)));
    }, pane);
  await poll(paneOpen, { message: 'the preview never showed' });
  const cleanUp = page.getByRole('alertdialog');
  const remove = cleanUp.getByRole('button', { name: 'Remove worktree' });
  const lookup = cleanUp.locator('[data-confirm-lookup]');
  const programsUrl = '**/api/tasks/1/programs';
  // A failed lookup can't be confirmed.
  await page.route(programsUrl, (route) => route.fulfill({ status: 500, body: 'No luck' }), { times: 1 });
  await detail.getByRole('button', { name: 'Clean up' }).click();
  await lookup.getByText(/No luck/).waitFor();
  assert(await remove.isDisabled());
  await cleanUp.getByRole('button', { name: 'Back' }).click();
  await cleanUp.waitFor({ state: 'hidden' });
  // Nor one still running, by key either.
  const answer = Promise.withResolvers<void>();
  await page.route(
    programsUrl,
    async (route) => {
      await answer.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await detail.getByRole('button', { name: 'Clean up' }).click();
  await lookup.getByText('Checking for running programs…').waitFor();
  assert(await remove.isDisabled());
  await page.keyboard.press('y');
  await settled(page);
  assert(await cleanUp.isVisible(), 'y waits for the programs');
  answer.resolve();
  await lookup.getByRole('listitem').waitFor();
  assert.deepEqual(await lookup.getByRole('listitem').allInnerTexts(), [`signal-preview: ${preview}`]);
  // One started while the dialog is open isn't stopped unseen: it asks again.
  const another = 'sleep 601; echo second';
  const anotherPane = await openPreview(another);
  await remove.click();
  await cleanUp.getByText('Stop these programs too?').waitFor();
  await lookup.getByRole('listitem').nth(1).waitFor();
  const listed = await lookup.getByRole('listitem').allInnerTexts();
  assert.equal(listed.length, 2);
  assert(listed.some((text) => text.endsWith(preview)) && listed.some((text) => text.endsWith(another)), `${listed}`);
  assert(existsSync(task.worktree) && (await paneOpen()), 'the refusal stopped something');
  await remove.click();
  await page.locator('[data-task-group="finished"] [data-task-row="1"]').waitFor();
  await poll(async () => !(await paneOpen()) && !(await paneOpen(anotherPane)), {
    message: 'the previews kept running',
  });
  assert.equal(await detail.locator('[data-task-agent]').count(), 0, 'a finished task shows no terminal');
  await detail.getByRole('button', { name: 'View changes' }).waitFor({ state: 'detached' });
  assert(!existsSync(task.worktree), 'the worktree is gone');
  assert.equal(git('branch', '--list', '1-hello'), '1-hello');
  const windows = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore
      .getState()
      .allSessions.flatMap((s: any) => s.windows.map((w: any) => w.name))
      .filter((name: string) => name === '1-hello');
  });
  assert.deepEqual(windows, []);

  section('a task on a phone');
  // On a phone, the list and a task each take the full width; actions work there.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(`${url}/s/0`);
  await phone.getByLabel('Access token').fill(token);
  await phone.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(phone, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    if (state.tasks.length === 0) return false;
    state.navigateFn('/tasks');
    return true;
  });
  const longSummary = 'a'.repeat(200);
  await phone.route('**/api/tasks/1', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.steps[0].report.summary = longSummary;
    await route.fulfill({ response, json: data });
  });
  await phone.locator('[data-task-row="1"]').click();
  await phone.waitForURL(/\/tasks\/1$/);
  const phoneDetail = phone.locator('[data-task-detail="1"]');
  assert.equal(await phone.locator('[data-task-row="1"]').count(), 0, 'the list gives way to the task');
  assert((await phoneDetail.boundingBox())!.width > 300, 'the task takes the width');
  const phoneStep = phoneDetail.locator('[data-task-step="implement"]');
  await phoneStep.getByRole('button', { name: 'Show more' }).click();
  const summary = phoneStep.getByText(longSummary, { exact: true });
  assert(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the expanded summary fits the pane');
  await phoneDetail.getByRole('button', { name: 'Delete' }).click();
  await phone.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await phone.getByRole('heading', { name: 'No tasks yet' }).waitFor();
  await page.getByRole('heading', { name: 'No tasks yet' }).waitFor();

  const body = 'Description from stdin.\nIts second line.\nIts third line.\nIts fourth line.';
  const created = cli(['create', 'Try a missing repo', '--repo', './missing'], body);
  assert.equal(created.status, 0, created.stderr);
  const id = created.stdout.trim();
  assert.equal(id, '2');
  const shownTask = JSON.parse(cli(['show', id]).stdout);
  assert.equal(shownTask.repo, path.join(parent, 'missing'));
  assert.equal(shownTask.body, body);
  const timedOut = cli(['wait', id, '--state', 'finished', '--timeout', '0']);
  assert.equal(timedOut.status, 2, timedOut.stderr);
  assert.equal(JSON.parse(timedOut.stdout).timed_out, true);
  const canceled = cli(['cancel', id]);
  assert.equal(canceled.status, 0, canceled.stderr);
  const waited = cli(['wait', id, '--timeout', '0']);
  assert.equal(waited.status, 0, waited.stderr);
  assert.equal(JSON.parse(waited.stdout).task.phase, 'canceled');
  // Selecting a task is a step in history, which a reload keeps.
  await page.locator('[data-task-row="2"]').click();
  await page.waitForURL(/\/tasks\/2$/);
  // Needs you leaves out a canceled task, which Tasks lists.
  await page.locator('a[data-nav-page="needs-you"]').click();
  await page.waitForURL(/\/needs-you$/);
  await page.getByRole('heading', { name: 'Needs you', exact: true }).waitFor();
  assert.equal(await page.locator('[data-task-row="2"]').count(), 0, 'Needs you lists a canceled task');
  await page.goBack();
  await page.waitForURL(/\/tasks\/2$/);
  await page.locator('a[data-nav-page="usage"]').click();
  await page.waitForURL(/\/usage$/);
  await page.goBack();
  await page.waitForURL(/\/tasks\/2$/);
  await page.locator('[data-task-detail="2"]').waitFor();
  await page.reload();
  await page.locator('[data-task-detail="2"]').waitFor({ timeout: 15_000 });
  assert.match(page.url(), /\/tasks\/2$/);
  // Needs you on a task that no longer needs you moves to Tasks, and on an unknown one to its list.
  await page.goto(`${url}/needs-you/2`);
  await page.waitForURL(/\/tasks\/2$/, { timeout: 15_000 });
  await page.goto(`${url}/needs-you/999`);
  await page.waitForURL(/\/needs-you$/, { timeout: 15_000 });
  await page.goto(`${url}/tasks/2`);
  await page.locator('[data-task-detail="2"]').waitFor({ timeout: 15_000 });
  // A long description starts clamped to three lines.
  const canceledDetail = page.locator('[data-task-detail="2"]');
  const longDescription = canceledDetail.locator('[data-task-description]');
  const descriptionLines = () =>
    longDescription.evaluate((el) =>
      Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)),
    );
  const showsLines = (lines: number, what: string) => until(async () => (await descriptionLines()) === lines, what);
  await showsLines(3, 'the description is not clamped to three lines');
  const moreDescription = canceledDetail.getByRole('button', { name: 'Show more', exact: true });
  assert.equal(await moreDescription.getAttribute('aria-expanded'), 'false');
  await moreDescription.click();
  await showsLines(4, 'the description did not expand');
  await canceledDetail.getByRole('button', { name: 'Show less', exact: true }).click();
  const collapsed = (what: string) => showsLines(3, what);
  await collapsed('the description did not collapse');

  section('planning first');
  // Planning first: the plan is reviewed, revised by the planner, and implemented in its session.
  const claudeCalls = () => readdirSync(agents).filter((file) => /^claude-.*\.args$/.test(file)).length;
  const claudeBefore = claudeCalls();
  const holdPlan = path.join(agents, 'hold-plan');
  writeFileSync(holdPlan, '');
  await newTask();
  await form.getByRole('textbox', { name: 'Title' }).fill('Plan hello');
  await form.getByRole('textbox', { name: 'Repository' }).fill(repo);
  assert.equal(await form.getByRole('combobox', { name: 'Planner agent' }).count(), 0, 'no planning by default');
  await form.getByRole('checkbox', { name: 'Plan first' }).click();
  await form.getByRole('checkbox', { name: 'Review the plan' }).click();
  await form.getByRole('combobox', { name: 'Revises' }).click();
  await page.getByRole('option', { name: 'Planner revises' }).click();
  await form.getByRole('combobox', { name: 'Implementer agent' }).click();
  await page.getByRole('option', { name: 'Planner', exact: true }).click();
  // The planner's session implements, with its model and effort.
  assert(
    await form.getByRole('combobox', { name: 'Model' }).nth(2).isDisabled(),
    "the implementer's model is the planner's",
  );
  const removeStage = form.getByRole('button', { name: /^Remove stage/ });
  while ((await removeStage.count()) > 0) await removeStage.first().click();
  await form.getByRole('button', { name: 'Create task' }).click();
  await form.waitFor({ state: 'hidden' });
  await page.locator('[data-task-row="3"]').click();
  const planned = page.locator('[data-task-detail="3"]');
  // Work stays still even with animations on.
  const setAnimations = async (on: boolean) => {
    writeConfig(`animations = ${on}\n[tasks]\ninterface = "tui"\n`);
    await waitForAsync(
      page,
      async (on) => (await import('/src/state/store.tsx' as string)).useStore.getState().config?.animations === on,
      on,
    );
  };
  await setAnimations(true);
  const planStatus = planned.getByText('Plan: working', { exact: true });
  const planRing = planned.locator('[data-task-stage="plan"] [aria-current="step"] [data-state-shape="working"]');
  await planStatus.waitFor();
  const animation = (locator: typeof planStatus) => locator.evaluate((el) => getComputedStyle(el).animationName);
  assert.equal(await animation(planStatus), 'none');
  assert.equal(await animation(planRing), 'none');
  assert.equal(await animation(page.locator('[data-task-row="3"] svg').first()), 'none');
  await setAnimations(false);
  rmSync(holdPlan);
  await waitForAsync(
    page,
    async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().tasks.find((t: { id: number }) => t.id === 3)?.phase === 'ready';
    },
    undefined,
    30_000,
  );
  const plannedTask = (await tasks(page)).find((t) => t.id === 3) as Task & { steps: { kind: string }[] };
  assert.deepEqual(
    plannedTask.steps.map((step) => step.kind),
    ['plan', 'plan_review', 'revise', 'implement'],
  );
  assert.equal(plannedTask.steps[3].changes_from, git('rev-parse', 'main'));
  section('stages of a planned task and keys in its terminal');
  // Steps are grouped by stage, with the revised plan; the timeline's legend names roles too.
  for (const text of ['Planning', 'Implementation', 'Review plan', 'Revise plan']) {
    await planned.locator('[data-task-stage]').getByText(text, { exact: true }).waitFor();
  }
  await planned.locator('[data-task-step="plan_review"]').getByRole('button', { name: 'Show more' }).click();
  await planned.getByText('1. Greet the world, not nobody.', { exact: true }).waitFor();
  await planned.getByText('1. Add hello.txt greeting the world.', { exact: true }).waitFor();
  const plannerPanes = readFileSync(path.join(agents, 'planner-panes'), 'utf8').trim().split('\n');
  assert.equal(plannerPanes.length, 3);
  assert.equal(new Set(plannerPanes).size, 1, 'the planner revises and implements in its own pane');
  assert.equal(claudeCalls() - claudeBefore, 1, 'one claude session plans and implements');
  const planReviewer = readFileSync(path.join(agents, 'plan-reviewer-pane'), 'utf8').trim();
  const panes = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore
      .getState()
      .allSessions.flatMap((s: any) => s.windows.flatMap((w: any) => w.panes.map((p: any) => p.id)));
  });
  assert(!panes.includes(planReviewer), "the plan reviewer's pane closed");
  assert(panes.includes(plannerPanes[0]), "the planner's pane stays, as it implemented");
  // Planning commits nothing.
  assert.deepEqual(git('log', '--format=%s', 'main..3-planned').split('\n'), ['Add planned.txt']);

  // j/k and the arrows select tasks, in list order (ready 3, then canceled 2), with focus.
  const detailShown = (id: number) => page.locator(`[data-task-detail="${id}"]`).waitFor();
  await page.locator('[data-task-row="3"]').click();
  for (const [key, id] of [
    ['j', 2],
    ['j', 2],
    ['k', 3],
    ['ArrowDown', 2],
    ['ArrowUp', 3],
  ] as const) {
    await page.keyboard.press(key);
    await detailShown(id);
  }
  await page.keyboard.press('j');
  await detailShown(2);
  await waitForAsync(page, async () => !!document.activeElement?.closest('[data-task-row="2"]'));
  // Left expanded, the description collapses again once another task is shown.
  await moreDescription.click();
  await showsLines(4, 'the description did not expand');
  // From the view's background too.
  await page.locator('[data-pages-view]').focus();
  await page.keyboard.press('k');
  await detailShown(3);
  // Focus moves into the list, so Tab reaches the tab's controls.
  await waitForAsync(page, async () => !!document.activeElement?.closest('[data-task-row="3"]'));
  // A control in the detail, which the next task's replaces, hands focus to the list.
  await page.locator('[data-task-detail="3"]').getByRole('button').first().focus();
  await page.keyboard.press('j');
  await detailShown(2);
  await collapsed('the description stayed expanded for another task');
  await waitForAsync(page, async () => !!document.activeElement?.closest('[data-task-row="2"]'));
  await page.keyboard.press('k');
  await detailShown(3);
  // In the task's terminal, they go to its agent.
  // The planner implemented in its pane, so its agent is the implementer now.
  await planned.locator('[data-task-agent-role]').getByText('Implementer', { exact: true }).waitFor();
  await planned.locator('[data-task-agent] [data-pane-terminal]').click();
  await waitForAsync(page, async () => !!document.activeElement?.closest('[data-task-agent]'));
  await page.keyboard.press('j');
  // Moving to another task would be synchronous.
  await settled(page);
  assert.match(page.url(), /\/tasks\/3$/);
  await page.locator('[data-task-row="3"]').click();

  section('profiles');
  // Profiles: saved with the CLI, applied and saved again in the form, deleted there.
  const chatProfile = cli(['profile', 'save', 'OpenCode chat', '--interface=chat', '--implementer=opencode,effort=high']);
  assert.equal(chatProfile.status, 0, chatProfile.stderr);
  const savedProfile = cli(['profile', 'save', 'Quick', '--repo', repo, '--review=self', '--auto-merge']);
  assert.equal(savedProfile.status, 0, savedProfile.stderr);
  await newTask();
  // A task's own mode isn't the next one's: the form starts from [tasks] permissions.
  await approval.getByText('Auto', { exact: true }).waitFor();
  // A saved chat effort must be clearable before switching to terminals.
  await form.getByRole('combobox', { name: 'Profile' }).click();
  await page.getByRole('option', { name: /^OpenCode chat/ }).click();
  await implementerEffort.getByText('high', { exact: true }).waitFor();
  await implementerEffort.click();
  await page.getByRole('option', { name: 'Default', exact: true }).click();
  assert(await implementerEffort.isDisabled());
  assert.equal(cli(['profile', 'delete', 'OpenCode chat']).status, 0);
  await form.getByRole('textbox', { name: 'Repository' }).fill('');
  const base = form.getByRole('textbox', { name: 'Base branch' });
  await base.fill('old-branch');
  await form.getByRole('combobox', { name: 'Profile' }).click();
  await page.getByRole('option', { name: /^Quick/ }).click();
  assert.equal(await form.getByRole('textbox', { name: 'Repository' }).inputValue(), repo);
  assert.equal(await base.inputValue(), '', "a profile's repository can use its default branch");
  await form.getByRole('combobox', { name: 'Merging' }).getByText('Merge once checks pass').waitFor();
  await form.getByRole('combobox', { name: 'Stage 1 reviewer agent' }).getByText('Implementer').waitFor();
  assert.equal(await form.getByRole('button', { name: /^Remove stage/ }).count(), 1);
  await form.getByRole('button', { name: 'Add stage' }).click();
  // Picking the choice that's shown by default keeps it, whatever [tasks] interface says later.
  assert.equal(JSON.parse(cli(['profile', 'show', 'Quick']).stdout).interface, null);
  await agentInterface.getByRole('radio', { name: 'Terminals', checked: true }).click();
  // With a title and repository, Ctrl+Enter in the profile's name saves only the profile.
  await form.getByRole('textbox', { name: 'Title' }).fill('Not a task');
  const tasksBefore = (await tasks(page)).length;
  await form.getByRole('button', { name: 'Save as profile' }).click();
  const naming = page.getByRole('dialog', { name: 'Save as profile' });
  const profileName = naming.getByRole('textbox', { name: 'Profile name' });
  assert.equal(await profileName.inputValue(), 'Quick', 'the applied profile is offered to replace');
  await naming.getByRole('button', { name: 'Replace' }).waitFor();
  await profileName.fill('Twice');
  await naming.getByRole('checkbox', { name: 'Include repository and base branch' }).click();
  await profileName.press('Control+Enter');
  await naming.waitFor({ state: 'hidden' });
  await settled(page);
  assert(await form.isVisible(), 'Ctrl+Enter in the profile closed the task form');
  assert.equal((await tasks(page)).length, tasksBefore, 'Ctrl+Enter in the profile created a task');
  const twice = JSON.parse(cli(['profile', 'show', 'Twice']).stdout);
  assert.equal(twice.repo, null);
  assert.equal(twice.outcome.merge, 'auto');
  assert.equal(twice.interface, 'tui');
  assert.deepEqual(
    twice.stages.map((stage: Stage) => stage.reviewer),
    [null, null],
  );
  const fromProfile = cli(['create', 'Use Twice', 'Profile smoke test.', '--profile', 'Twice']);
  assert.equal(fromProfile.status, 0, fromProfile.stderr);
  const fromProfileId = fromProfile.stdout.trim();
  const profileTask = JSON.parse(cli(['show', fromProfileId]).stdout);
  assert.equal(profileTask.repo, parent, 'the CLI falls back to its current directory');
  assert.equal(profileTask.outcome.merge, 'auto');
  assert.equal(cli(['cancel', fromProfileId]).status, 0);
  await form.getByRole('button', { name: 'Delete profile Twice' }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().taskProfiles.length === 1;
  });
  assert.deepEqual(
    JSON.parse(cli(['profile', 'list']).stdout).map((p: { name: string }) => p.name),
    ['Quick'],
  );
  await form.getByRole('button', { name: 'Discard', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
  await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
  await form.getByRole('button', { name: 'Close' }).click();
  await form.waitFor({ state: 'hidden' });
  const mixed = cli(['create', 'Mixed', '--profile', 'Quick', '--review=codex']);
  assert.notEqual(mixed.status, 0, 'a profile replaces the settings flags');
  const missing = cli(['create', 'Missing', '--profile', 'Nope']);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /No task profile/);

  section('drafts');
  // Drafts: saved and listed, but nothing runs until started; amended from the CLI and the form.
  const drafted = cli(['create', 'Draft hello', 'Draft body.\nIts second line.', '--profile', ' Quick ', '--draft']);
  assert.equal(drafted.status, 0, drafted.stderr);
  const draftId = drafted.stdout.trim();
  const draftOf = () => JSON.parse(cli(['show', draftId]).stdout);
  assert.equal(draftOf().phase, 'draft');
  assert.equal(draftOf().request.profile, ' Quick ', 'a draft keeps the profile as given');
  const draftWait = cli(['wait', draftId, '--timeout', '60']);
  assert.equal(draftWait.status, 0, draftWait.stderr);
  assert.equal(JSON.parse(draftWait.stdout).task.state, 'draft', 'waiting on a draft returns at once');
  // Changed meanwhile: the draft takes the profile as it is.
  const resaved = cli(['profile', 'save', 'Quick', '--repo', repo, '--review=self']);
  assert.equal(resaved.status, 0, resaved.stderr);
  const draftRow = page.locator(`[data-task-row="${draftId}"]`);
  // Under Drafts, the row needs no Draft badge; its details have one.
  await page.locator(`[data-task-group="draft"] [data-task-row="${draftId}"]`).waitFor();
  assert.equal(await draftRow.getByText('Draft', { exact: true }).count(), 0, 'a draft repeats its heading');
  // A click selects the draft, like any task; its details open the form.
  const editDraft = async (id: number | string) => {
    await page.locator(`[data-task-row="${id}"]`).click();
    await page.locator(`[data-task-detail="${id}"]`).getByRole('button', { name: 'Edit draft' }).click();
  };
  await draftRow.click();
  const editButton = page.locator(`[data-task-detail="${draftId}"]`).getByRole('button', { name: 'Edit draft' });
  await editButton.waitFor();
  const draftDetail = page.locator(`[data-task-detail="${draftId}"]`);
  await draftDetail.getByText('Draft', { exact: true }).waitFor();
  // With the dashed ring drafts and blocked tasks share.
  await draftDetail.locator('[data-task-state-badge="Draft"] [data-state-shape="pending"]').waitFor();
  // Two lines fit under the clamp: nothing to show more of.
  await settled(page);
  await draftDetail.locator('[data-task-description]').getByText('Its second line.').waitFor();
  assert.equal(await draftDetail.getByRole('button', { name: 'Show more', exact: true }).count(), 0, 'Show more hides nothing');
  assert.equal(await page.getByRole('dialog').count(), 0, 'selecting a draft opens no dialog');
  await editButton.click();
  const draftForm = page.getByRole('dialog', { name: `Draft T${draftId}` });
  const draftTitle = draftForm.getByRole('textbox', { name: 'Title' });
  assert.equal(await draftTitle.inputValue(), 'Draft hello');
  await draftForm.getByRole('combobox', { name: 'Profile' }).getByText('Quick').waitFor();
  await draftForm.getByRole('combobox', { name: 'Merging' }).getByText('I merge the pull request').waitFor();
  await draftTitle.fill('Draft hello again');
  await draftForm.getByRole('combobox', { name: 'Approval mode' }).click();
  await page.getByRole('option', { name: 'Ask', exact: true }).click();
  await draftForm.getByRole('button', { name: 'Save draft' }).click();
  await draftForm.waitFor({ state: 'hidden' });
  assert.equal(draftOf().title, 'Draft hello again');
  assert.equal(draftOf().phase, 'draft');
  assert.equal(draftOf().request.profile, ' Quick ', 'unchanged settings stay the profile’s');
  assert.equal(draftOf().request.permissions, 'ask', 'a mode of its own keeps the profile');
  await page.locator(`[data-task-detail="${draftId}"]`).getByText('Ask', { exact: true }).waitFor();
  // The CLI replaces the request, keeping the repository it named.
  const edited = cli(['edit', draftId, 'Draft edited', 'Edited body.', '--profile', 'Quick']);
  assert.equal(edited.status, 0, edited.stderr);
  assert.equal(draftOf().title, 'Draft edited');
  assert.equal(draftOf().request.fallback_repo, parent);
  await draftDetail.locator('[data-task-description]').getByText('Edited body.').waitFor();
  const notDraft = cli(['edit', '2', 'Not a draft']);
  assert.notEqual(notDraft.status, 0);
  assert.match(notDraft.stderr, /isn't a draft/);
  // A previous save must not lock the next opening if its request fails.
  await page.route(`**/api/tasks/${draftId}`, route => route.fulfill({ status: 503 }), { times: 1 });
  await editButton.click();
  await draftForm.getByRole('button', { name: 'Retry loading details' }).waitFor();
  await draftForm.getByRole('button', { name: 'Close', exact: true }).click();
  await draftForm.waitFor({ state: 'hidden' });
  // Changed settings are saved with the draft instead.
  await editDraft(draftId);
  await draftTitle.waitFor();
  assert.equal(await draftTitle.inputValue(), 'Draft edited');
  assert.equal(await draftForm.getByRole('textbox', { name: 'Description' }).inputValue(), 'Edited body.');
  await draftForm.getByRole('combobox', { name: 'Merging' }).click();
  await page.getByRole('option', { name: 'Merge once checks pass' }).click();
  await draftForm.getByRole('button', { name: 'Save draft' }).click();
  await draftForm.waitFor({ state: 'hidden' });
  assert.equal(draftOf().request.profile, undefined);
  assert.equal(draftOf().request.outcome.merge, 'auto');
  assert.equal(draftOf().request.repo, repo);

  // A new task saved as a draft, then deleted.
  await newTask();
  await form.getByRole('textbox', { name: 'Title' }).fill('Second draft');
  await form.getByRole('textbox', { name: 'Repository' }).fill('');
  await form.getByRole('combobox', { name: 'Profile' }).click();
  await page.getByRole('option', { name: /^Quick/ }).click();
  await form.getByRole('button', { name: 'Save as draft' }).click();
  await form.waitFor({ state: 'hidden' });
  const second = (await tasks(page)).find((t) => t.title === 'Second draft');
  assert(second, 'the draft is listed');
  assert.equal(second.phase, 'draft');
  const secondOf = () => JSON.parse(cli(['show', String(second.id)]).stdout);
  assert.equal(secondOf().request.profile, 'Quick');
  assert.equal(secondOf().request.repo, null, 'the draft inherits the profile repository');
  assert.equal(secondOf().request.base, null, 'the draft inherits the profile base branch');
  assert.equal(secondOf().request.fallback_repo, null);
  assert.equal(cli(['edit', String(second.id), 'Second draft', 'CLI edit', '--profile', 'Quick']).status, 0);
  assert.equal(secondOf().request.fallback_repo, null, 'edit keeps a missing fallback repository');
  assert.equal(cli(['profile', 'delete', 'Quick']).status, 0);
  await editDraft(second.id);
  const secondForm = page.getByRole('dialog', { name: `Draft T${second.id}` });
  await secondForm.getByText('Profile Quick was deleted.').waitFor();
  const secondTitle = secondForm.getByRole('textbox', { name: 'Title' });
  await secondTitle.fill('Unsaved draft title');
  await secondForm.getByRole('button', { name: 'Start', exact: true }).click();
  await secondForm
    .getByRole('alert')
    .getByText(/No task profile named/)
    .waitFor();
  assert.equal(secondOf().phase, 'draft');
  assert.equal(secondOf().title, 'Second draft', 'failed starts do not save edits');
  await secondForm.getByRole('button', { name: 'Delete', exact: true }).click();
  const confirmation = page.getByRole('alertdialog');
  await confirmation.getByRole('button', { name: 'Back', exact: true }).click();
  assert.equal(await secondTitle.inputValue(), 'Unsaved draft title');
  await secondForm.getByRole('button', { name: 'Use current settings' }).click();
  await secondForm.getByRole('button', { name: 'Save draft' }).click();
  await secondForm.waitFor({ state: 'hidden' });
  assert.equal(secondOf().request.profile, undefined);
  assert.equal(secondOf().request.repo, repo);
  // The dependency saves first. Undo it after the rest of the edit is refused.
  await editDraft(second.id);
  await secondForm.getByRole('combobox', { name: 'Wait for' }).click();
  await page.getByRole('option', { name: `T${draftId} Draft edited` }).click();
  await secondTitle.fill('x'.repeat(201));
  await secondForm.getByRole('button', { name: 'Save draft' }).click();
  await secondForm.getByRole('alert').getByText(/title is longer than 200 characters/).waitFor();
  assert.deepEqual(secondOf().dependencies, [{ task: Number(draftId), on_cancel: 'cancel' }]);
  await secondForm.getByRole('button', { name: `Don't wait for T${draftId}` }).click();
  await secondTitle.fill('Second draft');
  await secondForm.getByRole('button', { name: 'Save draft' }).click();
  await secondForm.waitFor({ state: 'hidden' });
  assert.deepEqual(secondOf().dependencies, []);
  await editDraft(second.id);
  // Membership can change in another tab while the draft stays open.
  const startSecond = secondForm.getByRole('button', { name: 'Start', exact: true });
  await startSecond.waitFor();
  const parked = await page.request.post(`${url}/api/epics`, { headers, data: { title: 'Parked drafts' } });
  assert(parked.ok());
  const { id: parkingEpic } = await parked.json();
  const moveSecond = (epic: number | null) =>
    command(page, { type: 'task_action', id: second.id, action: { type: 'set_epic', epic } });
  await moveSecond(parkingEpic);
  await command(page, { type: 'epic_action', id: parkingEpic, action: { type: 'close' } });
  await poll(() => startSecond.isDisabled());
  await moveSecond(null);
  await poll(() => startSecond.isEnabled());
  await secondForm.getByRole('button', { name: 'Delete', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.locator(`[data-task-row="${second.id}"]`).waitFor({ state: 'detached' });

  // Started from the form, it keeps its number and runs; here its repository is missing.
  assert.equal(cli(['edit', draftId, 'Draft edited', '--repo', './missing-draft']).status, 0);
  await editDraft(draftId);
  await draftTitle.fill('Started from the form');
  await draftForm.getByRole('button', { name: 'Start', exact: true }).click();
  await draftForm.waitFor({ state: 'hidden' });
  const startedDraft = JSON.parse(cli(['wait', draftId, '--timeout', '30']).stdout).task;
  assert.equal(startedDraft.state, 'attention');
  assert.equal(startedDraft.title, 'Started from the form');
  assert.equal(startedDraft.repo, path.join(parent, 'missing-draft'));
  assert.equal(draftOf().request, null);
  await page.locator(`[data-task-detail="${draftId}"]`).getByRole('button', { name: 'Retry' }).waitFor();
  assert.equal(cli(['cancel', draftId]).status, 0);

  section('dependencies');
  // Dependencies: a task started after a draft waits, blocked, and deleting the draft cancels it.
  const upstreamCreated = cli(['create', 'Upstream', 'First.', '--repo', './missing-upstream', '--draft']);
  assert.equal(upstreamCreated.status, 0, upstreamCreated.stderr);
  const upstream = Number(upstreamCreated.stdout.trim());
  await newTask();
  await form.getByRole('textbox', { name: 'Title' }).fill('Downstream');
  await form.getByRole('textbox', { name: 'Repository' }).fill(path.join(parent, 'missing-downstream'));
  await form.getByRole('combobox', { name: 'Wait for' }).click();
  await page.getByRole('option', { name: `T${upstream} Upstream` }).click();
  const link = form.locator(`[data-task-dependency="${upstream}"]`);
  // A row: the upstream's status, then its cancel rule beside it, and its title linking to it.
  await link.locator('[data-task-dependency-status]').getByText('Draft', { exact: true }).waitFor();
  await link.getByText('If canceled:').waitFor();
  await form.locator('[data-task-dependencies-heading]').getByText('Wait for').waitFor();
  await link
    .getByRole('combobox', { name: `If T${upstream} is canceled` })
    .getByText('cancel this too')
    .waitFor();
  // The title opens the upstream in a new tab, keeping the form and what it holds.
  const formUrl = page.url();
  const [upstreamTab] = await Promise.all([
    page.context().waitForEvent('page'),
    link.getByRole('link', { name: `T${upstream} Upstream` }).click(),
  ]);
  await upstreamTab.waitForURL(new RegExp(`/tasks/${upstream}$`));
  await upstreamTab.locator(`[data-task-detail="${upstream}"]`).waitFor();
  await upstreamTab.close();
  assert.equal(page.url(), formUrl, 'the form stays where it was');
  assert.equal(await form.getByRole('textbox', { name: 'Title' }).inputValue(), 'Downstream');
  await link.waitFor();
  await dependencyRowFits(form, upstream);
  await form.getByRole('button', { name: 'Create task' }).click();
  await form.waitFor({ state: 'hidden' });
  const downstream = (await tasks(page)).find((t) => t.title === 'Downstream')!.id;
  const downstreamOf = () => JSON.parse(cli(['show', String(downstream)]).stdout);
  assert.equal(downstreamOf().phase, 'blocked');
  assert.deepEqual(downstreamOf().dependencies, [{ task: upstream, on_cancel: 'cancel' }]);
  const blockedRow = page.locator(`[data-task-group="blocked"] [data-task-row="${downstream}"]`);
  await blockedRow.getByText(`Blocked by T${upstream} (T${upstream} not started)`).waitFor();
  assert.equal(await blockedRow.getByText('Blocked', { exact: true }).count(), 0, 'a blocked task repeats its heading');
  await page.locator(`[data-task-row="${upstream}"]`).getByText(`Blocks T${downstream}`).waitFor();
  // On the day's timeline, waiting on the task it runs after, which its tooltip names.
  await page.getByRole('radio', { name: 'Timeline', exact: true }).click();
  const blockedTrack = page.locator(`[data-task-timeline-all] [data-timeline-track="${downstream}"]`);
  const blockedBar = blockedTrack.locator('[data-timeline-segment="blocked"]');
  await blockedBar.waitFor();
  assert.equal(await blockedTrack.locator('[data-timeline-segment="setup"]').count(), 0);
  assert.equal(await blockedBar.getAttribute('aria-label'), 'Waiting on tasks');
  await blockedBar.hover();
  await waitForAsync(
    page,
    async (id) => {
      const bar = document.querySelector(
        `[data-task-timeline-all] [data-timeline-track="${id}"] [data-timeline-segment="blocked"]`,
      );
      const tip = document.getElementById(bar?.getAttribute('aria-describedby') ?? '');
      return !!tip?.textContent?.includes('After T');
    },
    downstream,
  );
  const blockedTip = await blockedBar.evaluate(
    (el) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent ?? '',
  );
  assert(blockedTip.includes(`After T${upstream}`), blockedTip);
  await page.mouse.move(0, 0);
  await page.getByRole('radio', { name: 'List', exact: true }).click();
  const blockedWait = JSON.parse(cli(['wait', String(downstream), '--state', 'blocked']).stdout);
  assert.equal(blockedWait.task.state, 'blocked');
  // The detail: a count while waiting, the same rows, linked titles, and the status of a live upstream.
  await blockedRow.click();
  const waitingDetail = page.locator(`[data-task-detail="${downstream}"]`);
  await waitingDetail.getByText('Blocked', { exact: true }).waitFor();
  // With the dashed ring drafts and blocked tasks share.
  await waitingDetail.locator('[data-task-state-badge="Blocked"] [data-state-shape="pending"]').waitFor();
  const deps = waitingDetail.locator(`[data-task-deps="${downstream}"]`);
  await deps.locator('[data-task-waiting-count]').getByText('· waiting for 1').waitFor();
  assert.equal(await deps.locator('[data-task-waiting]').count(), 0, 'no line repeats the rows');
  await dependencyRowFits(deps, upstream);
  const live = (await tasks(page)).find((t) => t.phase === 'ready' || t.phase === 'running')!;
  assert(live, 'a running or ready task to wait for');
  assert.equal(cli(['deps', String(downstream), String(upstream), String(live.id)]).status, 0);
  const liveGroup = await page
    .locator(`[data-task-row="${live.id}"]`)
    .evaluate((el) => el.closest('[data-task-group]')!.getAttribute('data-task-group')!);
  const liveLabel = {
    running: 'Running',
    checks: 'Running checks',
    merging: 'Merging',
    ready: 'Ready to merge',
    cleanup: 'Ready to clean up',
    attention: 'Needs you',
  }[liveGroup];
  assert(liveLabel, `an unexpected group ${liveGroup}`);
  const liveRow = deps.locator(`[data-task-dependency="${live.id}"]`);
  await liveRow.locator('[data-task-dependency-status]').getByText(liveLabel, { exact: true }).waitFor();
  await deps.locator('[data-task-waiting-count]').getByText('· waiting for 2').waitFor();
  await dependencyRowFits(deps, live.id);
  // Narrow, the second line may wrap, but stays in the row.
  await phone.evaluate(async (route) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(route);
  }, `/tasks/${downstream}`);
  const phoneDeps = phone.locator(`[data-task-deps="${downstream}"]`);
  await phoneDeps.locator(`[data-task-dependency="${live.id}"]`).waitFor();
  for (const id of [upstream, live.id]) await dependencyRowFits(phoneDeps, id, 390);
  // The title goes to the task.
  await liveRow.getByRole('link', { name: new RegExp(`^T${live.id} `) }).click();
  await page.waitForURL(new RegExp(`/tasks/${live.id}$`));
  await page
    .locator(`[data-task-detail="${live.id}"] [data-task-blocks]`)
    .getByRole('link', { name: `T${downstream}` })
    .click();
  await page.waitForURL(new RegExp(`/tasks/${downstream}$`));
  assert.equal(cli(['deps', String(downstream), String(upstream)]).status, 0);
  await deps.locator(`[data-task-dependency="${live.id}"]`).waitFor({ state: 'detached' });
  // Cycles are refused, naming them; rules change while blocked.
  const cycle = cli(['deps', String(upstream), String(downstream)]);
  assert.notEqual(cycle.status, 0);
  assert.match(cycle.stderr, new RegExp(`T${upstream} → T${downstream} → T${upstream}`));
  assert.equal(cli(['deps', String(downstream), `${upstream}:unblock`]).status, 0);
  assert.equal(downstreamOf().dependencies[0].on_cancel, 'unblock');
  assert.equal(cli(['deps', String(downstream), String(upstream)]).status, 0);
  // Back to a draft, and started again.
  await blockedRow.click();
  const blockedDetail = page.locator(`[data-task-detail="${downstream}"]`);
  await blockedDetail.getByRole('button', { name: 'Back to draft' }).click();
  await page.locator(`[data-task-group="draft"] [data-task-row="${downstream}"]`).waitFor();
  assert.equal(cli(['start', String(downstream)]).status, 0);
  await blockedRow.waitFor();
  // Deleting the draft it waits for cancels it, after a confirmation naming it.
  await editDraft(upstream);
  const upstreamForm = page.getByRole('dialog', { name: `Draft T${upstream}` });
  await upstreamForm.getByRole('button', { name: 'Delete', exact: true }).click();
  await confirmation.getByText(`T${downstream} is canceled too, as it waits for it.`).waitFor();
  await confirmation.getByRole('button', { name: 'Delete', exact: true }).click();
  const canceledRow = page.locator(`[data-task-group="finished"] [data-task-row="${downstream}"]`);
  await canceledRow.getByText(`Canceled because T${upstream} was deleted`).waitFor();
  assert.equal(downstreamOf().phase, 'canceled');
  // Duplicated as it ran, without the link that canceled it.
  await canceledRow.click();
  await page.locator(`[data-task-detail="${downstream}"]`).getByRole('button', { name: 'Duplicate' }).click();
  await until(
    async () => (await tasks(page)).filter((t) => t.title === 'Downstream').length === 2,
    'the duplicate never appeared',
  );
  const copy = (await tasks(page)).find((t) => t.title === 'Downstream' && t.phase === 'draft')!;
  const copyOf = JSON.parse(cli(['show', String(copy.id)]).stdout);
  assert.deepEqual(copyOf.dependencies, []);
  assert.equal(copyOf.request.repo, path.join(parent, 'missing-downstream'));
  assert.equal(copyOf.request.permissions, downstreamOf().permissions, 'settings are spelled out');
  const duplicated = cli(['duplicate', String(downstream)]);
  assert.equal(duplicated.status, 0, duplicated.stderr);
  assert.match(duplicated.stdout.trim(), /^\d+$/);
  for (const id of [copy.id, Number(duplicated.stdout.trim()), downstream]) {
    assert.equal(cli(['delete', String(id)]).status, 0);
  }

  section('finished tasks 20 at a time');
  // The list renders finished tasks 20 at a time, more as it scrolls or on Show more.
  const holdCreated = cli(['create', 'Hold', 'Held.', '--repo', './missing-hold', '--draft']);
  assert.equal(holdCreated.status, 0, holdCreated.stderr);
  const hold = holdCreated.stdout.trim();
  // Its badge links from each row.
  const manyEpic = await page.evaluate(async () => {
    const response = await fetch('/api/epics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Many' }),
    });
    return (await response.json()).id as number;
  });
  const post = async (route: string, data: object) => {
    const response = await page.request.post(`${url}${route}`, { headers, data });
    assert(response.ok(), `${route}: ${await response.text()}`);
    return response;
  };
  // An open page renders every change of a burst, which takes a busy machine many seconds.
  const whileAway = async <T>(change: () => Promise<T>) => {
    await page.goto('about:blank');
    const result = await change();
    await page.goto(`${url}/tasks`);
    await settled(page);
    return result;
  };
  const manyIds = await whileAway(async () => {
    const made = await Promise.all(
      Array.from({ length: 45 }, async (_, i) => {
        const response = await post('/api/tasks', {
          title: `Finished ${i}`,
          body: 'Done.',
          repo: path.join(parent, 'missing-many'),
          implementer: { cli: 'claude', model: null, effort: null },
          dependencies: [{ task: Number(hold) }],
          epic: manyEpic,
        });
        return (await response.json()).id as number;
      }),
    );
    assert.equal(cli(['delete', hold]).status, 0);
    return made.sort((a, b) => a - b);
  });
  await until(
    async () => (await tasks(page)).filter((t) => manyIds.includes(t.id) && t.phase === 'canceled').length === 45,
    'the held tasks were never canceled',
  );
  const finishedTotal = (await tasks(page)).filter((t) => t.phase === 'done' || t.phase === 'canceled').length;
  // Reopened, the view starts at 20 again.
  await setOpen(page, false);
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn('/tasks');
  });
  const finishedGroup = page.locator('[data-task-group="finished"]');
  const finishedRows = finishedGroup.locator('[data-task-row]');
  await finishedRows.first().waitFor();
  assert.equal(await finishedRows.count(), 20);
  assert.equal(await page.locator('[data-task-group-count="finished"]').innerText(), String(finishedTotal));
  const showMoreFinished = page.getByRole('button', { name: `Show more (${finishedTotal - 20} hidden)` });
  await showMoreFinished.waitFor();
  await page.locator('[data-task-list]').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await until(async () => (await finishedRows.count()) >= 40, 'scrolling never rendered more finished tasks');
  assert((await finishedRows.count()) < finishedTotal, 'scrolling rendered every finished task');
  const openTasks = async (route: string) => {
    await setOpen(page, false);
    await page.evaluate(async (route) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(route);
    }, route);
    await finishedRows.first().waitFor();
  };
  // Activate Show more without scrolling it into the observer's range.
  await openTasks('/tasks');
  await showMoreFinished.dispatchEvent('click');
  await settled(page);
  assert.equal(await finishedRows.count(), 40);
  const lateRow = finishedRows.nth(25);
  const lateId = await lateRow.getAttribute('data-task-row');
  await lateRow.locator('[data-reference]').click();
  await page.waitForURL(`**/epics/${manyEpic}`);
  const expectExpanded = async () => {
    await page.goBack();
    await settled(page);
    assert.equal(new URL(page.url()).pathname, '/tasks');
    assert.equal(await finishedRows.count(), 40);
    assert(await focusMatches(page, `[data-task-row="${lateId}"] [data-reference]`));
  };
  await expectExpanded();
  await page.goForward();
  await settled(page);
  assert.equal(new URL(page.url()).pathname, `/epics/${manyEpic}`);
  await expectExpanded();
  await pressKey(page, 'ArrowLeft');
  assert(await focusMatches(page, `[data-task-row="${lateId}"] button`));
  // Removing the association leaves the same row as the keyboard target.
  await page.goForward();
  await settled(page);
  const changeEpic = async (epic: number | null) => {
    await command(page, { type: 'task_action', id: Number(lateId), action: { type: 'set_epic', epic } });
    await settled(page);
  };
  await changeEpic(null);
  await page.goBack();
  await settled(page);
  assert(await focusMatches(page, `[data-task-row="${lateId}"] button`));
  await pressKey(page, 'Enter');
  assert.equal(new URL(page.url()).pathname, `/tasks/${lateId}`);
  await changeEpic(manyEpic);
  // Down from the last rendered finished task renders the next batch and moves into it.
  const finishedIds = (await tasks(page))
    .filter((t) => t.phase === 'done' || t.phase === 'canceled')
    .map((t) => t.id)
    .sort((a, b) => b - a);
  await openTasks(`/tasks/${finishedIds[19]}`);
  assert.equal(await finishedRows.count(), 20);
  await page.locator('[data-pages-view]').focus();
  await page.keyboard.press('j');
  await until(async () => (await finishedRows.count()) >= 40, 'Down never rendered more finished tasks');
  await waitForAsync(page, async (id) => !!document.activeElement?.closest(`[data-task-row="${id}"]`), finishedIds[20]);
  // A task opened from the timeline leaves the list's limit alone.
  await openTasks('/tasks');
  await page.getByRole('radio', { name: 'Timeline', exact: true }).click();
  // Move up to a row whose top is behind the sticky time axis.
  const titles = page.locator('[data-timeline-row-button]');
  await titles.nth(2).focus();
  await titles.nth(1).evaluate(el => {
    const scroller = el.closest('[data-timeline-scroller]')!;
    scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  });
  await page.keyboard.press('ArrowUp');
  await waitForAsync(page, async () => document.activeElement === document.querySelectorAll('[data-timeline-row-button]')[1]);
  const axisBottom = await page.locator('[data-timeline-axis]').evaluate(el => el.getBoundingClientRect().bottom);
  assert((await titles.nth(1).boundingBox())!.y >= axisBottom, 'the sticky axis covers the focused row');
  await page.locator(`[data-timeline-row="${manyIds[0]}"]`).getByRole('button', { name: /^T/ }).click();
  await page.waitForURL(new RegExp(`/tasks/${manyIds[0]}$`));
  await page.getByRole('button', { name: 'Timeline', exact: true }).click();
  await page.getByRole('radio', { name: 'List', exact: true }).click();
  await finishedRows.first().waitFor();
  assert.equal(await finishedRows.count(), 20, 'the timeline selection grew the list');
  // A selected task past the limit is rendered.
  await openTasks(`/tasks/${manyIds[0]}`);
  await finishedGroup.locator(`[data-task-row="${manyIds[0]}"]`).waitFor();
  await whileAway(() => Promise.all(manyIds.map((id) => post(`/api/tasks/${id}/action`, { type: 'delete' }))));

  section('a reviewer that may be asking');
  // A reviewer that may be asking something: dismissed until it works again, from any tab.
  writeFileSync(path.join(agents, 'stall'), '');
  const stallCreated = cli(
    ['create', 'Stall', '--repo', repo, '--interface', 'tui', '--review', 'claude', '--reviewer-questions', 'ask'],
    'Hi.',
  );
  assert.equal(stallCreated.status, 0, stallCreated.stderr);
  const stallId = stallCreated.stdout.trim();
  const stallTask = () => JSON.parse(cli(['show', stallId]).stdout) as Task & { steps: { dismissed: boolean }[] };
  await openTasks(`/tasks/${stallId}`);
  const stallDetail = page.locator(`[data-task-detail="${stallId}"]`);
  const dismiss = stallDetail.getByRole('button', { name: 'Dismiss', exact: true });
  await dismiss.waitFor({ timeout: 30_000 });
  assert.equal(stallTask().attention?.reason, 'question');
  const recovery = stallDetail.locator('[data-task-details]');
  const stopped = recovery.getByText('The agent stopped without reporting (Review 1)', { exact: true });
  await stopped.waitFor();
  assert.equal((await recovery.innerText()).match(/stopped without reporting/g)?.length, 1);
  const message = 'I compared both parsers.\nThe first is faster on small inputs.';
  await page.evaluate(async ({ id, message }) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { tasks } = useStore.getState();
    useStore.setState({ tasks: tasks.map((task: Task) => task.id === id
      ? { ...task, attention: { ...task.attention, message } } : task) });
  }, { id: Number(stallId), message });
  await recovery.getByText(/I compared both parsers/).waitFor();
  assert(await stopped.isVisible());
  assert.equal(await page.locator(`[data-task-row="${stallId}"]`).getByText('Pending request').count(), 0);
  await recovery.locator('[data-task-destructive]').getByRole('button', { name: 'Cancel task' }).waitFor();
  await recovery.getByRole('button', { name: 'Go to agent' }).click();
  await waitForAsync(page, () => !!document.activeElement?.closest('[data-task-agent]'));
  await dismiss.click();
  await dismiss.waitFor({ state: 'detached' });
  await stallDetail.getByRole('button', { name: 'Remind to report', exact: true }).waitFor({ state: 'detached' });
  const dismissed = stallTask();
  assert.equal(dismissed.attention, null);
  assert(dismissed.steps.at(-1)!.dismissed);
  assert(dismissed.steps.every((step) => step.waits.every((wait) => wait.until !== null)));
  assert.match(cli(['dismiss', stallId]).stderr, /Nothing to dismiss/);
  // Reminded, it works again and reports.
  assert.equal(cli(['nudge', stallId]).status, 0);
  await until(() => stallTask().phase === 'ready', 'the reminded reviewer never reported');

  section('agents as chats');
  // Agents as chats: the self review is a prompt to the implementer's chat, with the task's approval mode.
  // Its agent asks before each report, which oodi approves by itself.
  const chatCreated = cli(
    ['create', 'Chat task', '--repo', repo, '--interface', 'chat', '--review', 'self', '--permissions', 'accept-edits'],
    'Hi. Ask before reporting.',
  );
  assert.equal(chatCreated.status, 0, chatCreated.stderr);
  const chatTaskId = chatCreated.stdout.trim();
  type ChatStep = { kind: string; pane_id: string | null; chat: { id: string; agent: string } | null };
  const showChatTask = () =>
    JSON.parse(cli(['show', chatTaskId]).stdout) as {
      phase: string;
      interface: string;
      permissions: string;
      steps: ChatStep[];
    };
  await poll(() => showChatTask().phase === 'ready', { timeout: 60_000, interval: 250 }).catch(() =>
    assert.fail(`the chat task never got ready: ${JSON.stringify(showChatTask())}`),
  );
  const chatTask = showChatTask();
  assert.equal(chatTask.interface, 'chat');
  assert.equal(chatTask.permissions, 'accept-edits');
  assert.deepEqual(
    chatTask.steps.map((step) => step.kind),
    ['implement', 'self_review'],
  );
  const [implemented, reviewed] = chatTask.steps;
  assert(implemented.chat && implemented.chat.agent === 'claude', JSON.stringify(implemented));
  assert.equal(reviewed.pane_id, implemented.pane_id);
  assert.equal(reviewed.chat?.id, implemented.chat.id);
  const chatLog = readFileSync(path.join(agents, 'chat-claude.log'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args?: string[]; prompt?: string });
  const chatStart = chatLog.findLastIndex((entry) => entry.args);
  const chatArgs = chatLog[chatStart].args!;
  assert.equal(chatArgs[chatArgs.indexOf('--permission-mode') + 1], 'acceptEdits', chatArgs.join(' '));
  const chatPrompts = chatLog.slice(chatStart).flatMap((entry) => (entry.prompt ? [entry.prompt] : []));
  assert(chatPrompts[0].includes('You are the implementer'), chatPrompts[0]);
  assert(
    chatPrompts.some((prompt) => prompt.includes('As its implementer, review the work')),
    chatPrompts.join('\n'),
  );
  const transcript = (await (await page.request.get(`${url}/api/panes/${implemented.pane_id}/chat`)).json()) as {
    events: { type: string; text?: string }[];
  };
  assert(transcript.events.some((event) => event.type === 'assistant_message'));
  // Its details show the chat, whose terminal the tab can show instead.
  await page.evaluate(async (id) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(`/tasks/${id}`);
  }, chatTaskId);
  const chatAgent = page.locator(`[data-task-detail="${chatTaskId}"] [data-task-agent="${implemented.pane_id}"]`);
  await chatAgent.locator(`[data-chat-pane="${implemented.pane_id}"]`).waitFor();
  assert.equal(await chatAgent.locator('[data-pane-terminal]').count(), 0);
  // Stacked, the wheel over the chat scrolls the details until it has focus.
  const chatDetail = page.locator(`[data-task-detail="${chatTaskId}"]`);
  const chatPane = chatAgent.locator(`[data-chat-pane="${implemented.pane_id}"]`);
  await chatPane.evaluate((el) => {
    (window as any).__chatWheels = 0;
    el.addEventListener('wheel', () => (window as any).__chatWheels++, true);
  });
  const chatWheels = () => page.evaluate(() => (window as any).__chatWheels as number);
  await chatDetail.evaluate((el) => (el.scrollTop = 0));
  await chatAgent.hover();
  await page.mouse.wheel(0, 120);
  await until(
    () => chatDetail.evaluate((el) => el.scrollTop > 0),
    'the wheel over the chat never scrolled the details',
  );
  assert.equal(await chatWheels(), 0, 'an unfocused chat took the wheel');
  await chatAgent.hover();
  await page.mouse.down();
  await page.mouse.up();
  await page.mouse.wheel(0, 120);
  await until(async () => (await chatWheels()) > 0, 'the focused chat never took the wheel');
  // Page keys don't reach the focused chat, so the footer hides their hints, keeping its size.
  await waitForAsync(page, () => !!document.activeElement?.closest('[data-task-agent]'));
  await settled(page);
  const footerHints = page.locator('[data-pages-view] [data-page-hints]');
  assert.equal(await footerHints.getAttribute('data-page-hints-hidden'), 'true', 'hints hide in the chat');
  assert(!(await footerHints.isVisible()), 'hidden hints are invisible');
  await chatAgent.getByRole('button', { name: 'Show the terminal' }).click();
  await chatAgent.locator('[data-pane-terminal]').waitFor();
  const chatPanel = page.locator(`[data-task-agent-panel="${implemented.pane_id}"]`);
  assert.equal(await chatPanel.locator('[data-task-agent-role]').innerText(), 'Implementer');
  await chatPanel.getByRole('button', { name: 'Show the chat' }).click();
  await chatAgent.locator(`[data-chat-pane="${implemented.pane_id}"]`).waitFor();

  section('a chat step on a usage limit');
  // A chat step that hits a usage limit waits for its reset, not for the user, and goes on.
  writeFileSync(path.join(agents, 'limit'), '');
  const limitCreated = cli(['create', 'Limited', '--repo', repo, '--interface', 'chat', '--review', 'self', '--draft'], 'Hi.');
  assert.equal(limitCreated.status, 0, limitCreated.stderr);
  const limitId = limitCreated.stdout.trim();
  type LimitedTask = Task & {
    limit_wait: { step: number | null; until: number } | null;
  };
  const showLimited = () => JSON.parse(cli(['show', limitId]).stdout) as LimitedTask;
  await openTasks(`/tasks/${limitId}`);
  const limitDetail = page.locator(`[data-task-detail="${limitId}"]`);
  await limitDetail.waitFor();
  const releaseResume = holdLimitResumes(agents);
  assert.equal(cli(['start', limitId]).status, 0);
  // The status line, besides the chat's own banner.
  await limitDetail
    .locator('[data-task-details]')
    .getByText(/^Usage limit reached · resumes at /)
    .waitFor({ timeout: 60_000 });
  const paused = showLimited();
  assert.equal(paused.attention, null);
  assert.equal(paused.limit_wait?.step, 0);
  assert.deepEqual(paused.steps[0].waits.map(({ reason, until }) => [reason, until]), [['usage_limit', null]]);
  const limitTimeline = limitDetail.locator('[data-task-timeline]');
  await limitTimeline.getByText('Waiting on tasks or limits', { exact: true }).waitFor();
  const limitBar = limitTimeline.getByRole('button', { name: /^Waiting on a usage limit/ });
  assert.equal(await limitBar.getAttribute('data-timeline-segment'), 'blocked');
  assert.equal(await limitTimeline.locator('[data-timeline-segment="waiting"]').count(), 0);
  // Listed as running, not under Needs you.
  await page.locator(`[data-task-group="running"] [data-task-row="${limitId}"]`).waitFor();
  // Resumed after the reset, the step reports and the self review follows.
  releaseResume();
  await poll(
    () => {
      const task = showLimited();
      assert.equal(task.attention, null, 'a usage limit needed the user');
      return task.phase === 'ready';
    },
    { timeout: 60_000, interval: 250 },
  );
  const resumed = showLimited();
  assert.equal(resumed.limit_wait, null);
  const waits = resumed.steps[0].waits;
  assert.deepEqual(waits.map((wait) => wait.reason), ['usage_limit']);
  assert(waits[0].until !== null && waits[0].until >= paused.limit_wait.until);
  assert(!existsSync(path.join(agents, 'limit')));

  section("the Tasks page's keys");
  // Keyboard alone: the Tasks page's keys act on the selected task as its state allows, and the footer says which.
  {
    const press = (key: string) => pressKey(page, key);
    const hints = page.locator('[data-pages-view] [data-page-hints]');
    const hinted = () => pageHints(page);
    const expectHints = (want: string[], not: string[]) => expectPageHints(page, want, not);
    const focused = (selector: string) => focusMatches(page, selector);
    const phaseOf = async (id: number) => (await tasks(page)).find((t) => t.id === id)?.phase;
    const confirm = page.getByRole('alertdialog');
    const holdImplementer = path.join(agents, 'hold-implementer');
    writeFileSync(holdImplementer, '');
    const draft = (title: string) => {
      const made = cli(['create', title, 'By keys.', '--repo', repo, '--draft']);
      assert.equal(made.status, 0, made.stderr);
      return Number(made.stdout.trim());
    };
    const first = draft('Keys first');
    const second = draft('Keys second');
    const newest = draft('Keys newest');
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn('/tasks');
    });
    await page.locator(`[data-task-row="${newest}"]`).waitFor();
    await page.locator('[data-pages-view]').focus();

    // / filters; while it has focus, the footer shows only its own keys.
    await press('/');
    assert(await focused('[data-page-filter] input'), '/ focuses the filter');
    await page.keyboard.type('Keys');
    await settled(page);
    await expectHints(['tab: results', 'down: results', 'esc: clear filter'], ['s:', 'd:', 'n:', 'up']);
    assert.equal((await hinted()).filter((key) => key.startsWith('down')).length, 1, 'one Down hint');
    // Shown first without an address, the newest draft is deleted from the view: its neighbor takes over.
    await page.locator('[data-pages-view]').focus();
    await press('d');
    await confirm.getByText(`Delete draft T${newest}?`).waitFor();
    await press('y');
    await page.locator(`[data-task-row="${newest}"]`).waitFor({ state: 'detached' });
    await page.waitForURL(new RegExp(`/tasks/${second}$`));
    await settled(page);
    assert(await focused(`[data-task-row="${second}"] button`), 'focus goes to the shown neighbor');
    await expectActionKeys(page);
    // So it does when focus was left on the list itself.
    const dropped = draft('Keys dropped');
    await page.locator(`[data-task-row="${dropped}"] button`).first().click();
    await page.waitForURL(new RegExp(`/tasks/${dropped}$`));
    await settled(page);
    await page.locator('[data-page-section="list"]').focus();
    assert.equal(cli(['delete', String(dropped)]).status, 0);
    await page.waitForURL(new RegExp(`/tasks/${second}$`));
    await poll(() => focused(`[data-task-row="${second}"] button`), { message: 'focus stayed on the list' });

    // Down goes into what matches, keeping the selection.
    await press('/');
    await press('ArrowDown');
    await page.waitForURL(new RegExp(`/tasks/${second}$`));
    assert(await focused(`[data-task-row="${second}"] button`), 'Down moves into the results');
    assert.equal(await page.locator('[data-task-row]').count(), 2, 'the filter stays');
    // A draft starts, is edited, or deleted.
    await expectHints(['s: start', 'e: edit draft', 'd: delete', 'n: new task', '/: filter', 't: timeline'], ['c:']);
    assert.deepEqual((await expectActionKeys(page)).sort(), [
      'task-delete',
      'task-edit',
      'task-open',
      'task-start',
      'tasks-fold',
    ]);
    await press('e');
    const editForm = page.getByRole('dialog', { name: `Draft T${second}` });
    await editForm.waitFor();
    await press('Escape');
    await editForm.waitFor({ state: 'hidden' });
    assert(await focused(`[data-task-row="${second}"] button`), 'closing the draft gives focus back to its row');

    // s starts it; running, it can be canceled.
    await press('s');
    await poll(async () => (await phaseOf(second)) === 'running', { timeout: 30_000, message: 's started it' });
    await settled(page);
    assert(await focused(`[data-task-row="${second}"] button`), 'focus follows its row into Running');
    await expectHints(['c: cancel'], ['s:', 'e:', 'd:', 'y:']);
    await expectActionKeys(page);
    // c asks first; n refuses, y cancels.
    await press('c');
    await confirm.getByText(`Cancel task T${second}?`).waitFor();
    await confirm.getByRole('checkbox', { name: 'Keep the workspace' }).waitFor();
    await press('n');
    await confirm.waitFor({ state: 'hidden' });
    assert(await focused(`[data-task-row="${second}"] button`), 'refusing gives focus back to the row');
    assert.equal(await phaseOf(second), 'running');
    await press('c');
    await confirm.getByText(`Cancel task T${second}?`).waitFor();
    await press('y');
    await confirm.waitFor({ state: 'hidden' });
    await poll(async () => (await phaseOf(second)) === 'canceled', { timeout: 30_000, message: 'y canceled it' });
    await settled(page);
    rmSync(holdImplementer);
    // Canceled: duplicate, clean up, delete.
    await expectHints(['y: duplicate', 'x: clean up', 'd: delete'], ['c:', 's:']);
    assert.deepEqual((await expectActionKeys(page)).sort(), [
      'task-clean-up',
      'task-delete',
      'task-duplicate',
      'task-open',
      'task-time-scale',
      'task-view-changes',
      'tasks-fold',
    ]);
    const before = (await tasks(page)).length;
    await press('y');
    await poll(async () => (await tasks(page)).length === before + 1, { message: 'y duplicated it' });
    await press('x');
    await confirm.getByText('Remove the worktree?').waitFor();
    await confirm.locator('button:enabled', { hasText: 'Remove worktree' }).waitFor();
    await press('y');
    await poll(
      async () => !(await page.locator('[data-pages-view] [data-page-hints]').innerText()).includes('clean up'),
      {
        message: 'x cleaned it up',
      },
    );
    // Folding: space folds the selection's group, its header taking focus; F and U fold and unfold all.
    await press(' ');
    await page.locator('[data-task-group="finished"][data-task-group-folded]').waitFor({ state: 'attached' });
    assert(await focused('[data-task-group-toggle="finished"]'), 'the folded group’s header takes focus');
    await expectHints(['space: unfold group', 'U: unfold all'], []);
    await expectActionKeys(page);
    await press(' ');
    await page.locator(`[data-task-row="${second}"]`).waitFor();
    await press('F');
    assert.equal(await page.locator('[data-task-group]:not([data-task-group-folded])').count(), 0, 'F folds all');
    await press('U');
    assert.equal(await page.locator('[data-task-group][data-task-group-folded]').count(), 0, 'U unfolds all');
    // Up goes to the drafts above it, Down back.
    await press('ArrowUp');
    await page.waitForURL(new RegExp(`/tasks/${first}$`));
    await press('ArrowDown');
    await page.waitForURL(new RegExp(`/tasks/${second}$`));
    // d deletes it, and the selection and focus go to its neighbor.
    await press('d');
    await confirm.getByText(`Delete task T${second}?`).waitFor();
    await press('y');
    await page.locator(`[data-task-row="${second}"]`).waitFor({ state: 'detached' });
    await page.waitForURL(new RegExp(`/tasks/${first}$`));
    await settled(page);
    assert(await focused(`[data-task-row="${first}"] button`), 'focus goes to the neighbor');
    await expectActionKeys(page);
    // Enter opens the focused row's task, not the selected one.
    const copy = (await tasks(page)).find((t) => t.title === 'Keys second' && t.phase === 'draft')!.id;
    await page.locator(`[data-task-row="${copy}"] button`).focus();
    await settled(page);
    await press('Enter');
    await page.waitForURL(new RegExp(`/tasks/${copy}$`));
    assert(await focused('[data-page-section="detail"], [data-page-section="detail"] *'), 'Enter opens its detail');
    // esc clears the filter.
    await press('Escape');
    assert.equal(await page.getByRole('searchbox', { name: 'Filter tasks' }).first().inputValue(), '');
    for (const t of await tasks(page)) if (t.phase === 'draft') assert.equal(cli(['delete', String(t.id)]).status, 0);

    // A task that leaves Needs you hands the selection and focus to its neighbor.
    const needing = ['Keys needs one', 'Keys needs two'].map((title) => {
      const made = cli(['create', title, 'By keys.', '--repo', './missing-keys']);
      assert.equal(made.status, 0, made.stderr);
      return Number(made.stdout.trim());
    });
    await poll(
      async () =>
        (await tasks(page)).filter((t) => needing.includes(t.id) && t.attention?.reason === 'error').length === 2,
      { timeout: 30_000, message: 'the tasks never needed me' },
    );
    await page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(`/needs-you/${id}`);
    }, needing[1]);
    await page.locator(`[data-task-detail="${needing[1]}"]`).waitFor();
    await page.locator('[data-pages-view]').focus();
    await press('j');
    await press('k');
    assert.match(page.url(), new RegExp(`/needs-you/${needing[1]}$`));
    assert(await focused(`[data-task-row="${needing[1]}"] button`));
    await expectHints(['c: cancel', 'r: retry'], ['d:']);
    await expectActionKeys(page);
    await press('c');
    await confirm.getByText(`Cancel task T${needing[1]}?`).waitFor();
    await press('y');
    await page.locator(`[data-task-row="${needing[1]}"]`).waitFor({ state: 'detached' });
    await page.waitForURL(new RegExp(`/needs-you/${needing[0]}$`));
    await settled(page);
    assert(await focused(`[data-task-row="${needing[0]}"] button`), 'focus goes to the neighbor in Needs you');
    await expectActionKeys(page);
    assert.equal(cli(['cancel', String(needing[0])]).status, 0);

    // The timeline: t switches to it, left and right page by day, . goes to the latest, + and - set the scale.
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn('/tasks');
    });
    await page.locator('[data-task-row]').first().waitFor();
    // A task from yesterday, for a day to page to.
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { tasks } = useStore.getState();
      const shift = (value: unknown, key = ''): unknown => {
        if (typeof value === 'number' && /(_at|since|until)$/.test(key)) return value - 86_400;
        if (Array.isArray(value)) return value.map((item) => shift(item));
        if (value && typeof value === 'object')
          return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shift(v, k)]));
        return value;
      };
      const ran = tasks.find((t: { steps: unknown[] }) => t.steps.length);
      if (!ran) throw new Error('no task with steps');
      const yesterday = {
        ...(shift(ran) as object),
        id: 9999,
        title: 'Yesterday task',
        phase: 'done',
        attention: null,
      };
      useStore.setState({ tasks: [...tasks, yesterday] });
    });
    await press('t');
    const timelineAll = page.locator('[data-task-timeline-all]');
    await timelineAll.waitFor();
    assert(await focused('[data-page-section="timeline"]'), 't focuses the timeline');
    await expectNoSectionRing(page, 'timeline');
    const dayLabel = timelineAll.locator('[data-timeline-day-label]');
    assert.equal(await dayLabel.textContent(), 'Today');
    await expectHints(['left: day', 'right: day', '+: time scale', 't: list'], ['.:', 's:', 'space:']);
    assert.deepEqual((await expectActionKeys(page)).sort(), [
      'task-open',
      'timeline-next-day',
      'timeline-previous-day',
      'timeline-scale',
    ]);
    await press('ArrowLeft');
    assert.equal(await dayLabel.textContent(), 'Yesterday');
    await expectHints(['.: latest'], []);
    assert((await expectActionKeys(page)).includes('timeline-latest'));
    await press('.');
    assert.equal(await dayLabel.textContent(), 'Today');
    await press('ArrowLeft');
    await press('ArrowRight');
    assert.equal(await dayLabel.textContent(), 'Today');
    const scale = timelineAll.getByRole('radiogroup', { name: 'Time scale' });
    await press('+');
    assert.equal(await scale.getByRole('radio', { name: 'Wall clock' }).getAttribute('aria-checked'), 'true');
    await press('-');
    assert.equal(await scale.getByRole('radio', { name: 'Active time' }).getAttribute('aria-checked'), 'true');
    // From the focused scale, + moves focus with the check, and Tab goes on to the timeline's next control.
    await scale.getByRole('radio', { name: 'Active time' }).focus();
    await settled(page);
    await press('+');
    assert(await focused('[role="radio"][aria-checked="true"]'), 'focus follows the checked scale');
    assert.equal(await scale.getByRole('radio', { name: 'Wall clock' }).getAttribute('aria-checked'), 'true');
    await press('Tab');
    assert.match(page.url(), /\/tasks$/, 'Tab stays on the page');
    assert(await focused('[data-page-section="timeline"] *'), 'Tab stays in the timeline');
    await press('-');
    // Down focuses a row, Enter opens it (its hint says so), and Escape goes back to the timeline.
    await page.locator('[data-page-section="timeline"]').focus();
    await press('ArrowDown');
    assert(await focused('[data-timeline-row-button]'), 'Down focuses a row');
    await expectHints(['enter: open'], []);
    await press('Enter');
    await page.waitForURL(/\/tasks\/\d+$/);
    await expectHints(['esc: timeline'], []);
    await expectActionKeys(page);
    await press('Escape');
    await timelineAll.waitFor();
    // Filtered, esc clears the filter before going back; a deleted task's neighbor takes the detail.
    await press('/');
    await page.keyboard.type('Keys needs');
    await settled(page);
    await press('ArrowDown');
    await press('Enter');
    await page.waitForURL(new RegExp(`/tasks/${needing[1]}$`));
    await expectHints(['esc: clear filter'], ['esc: timeline']);
    await press('d');
    await confirm.getByText(`Delete task T${needing[1]}?`).waitFor();
    await press('y');
    await page.waitForURL(new RegExp(`/tasks/${needing[0]}$`));
    await settled(page);
    assert(
      await focused('[data-page-section="detail"], [data-page-section="detail"] *'),
      'focus stays in the detail',
    );
    await expectActionKeys(page);
    await press('Escape');
    assert.equal(await page.getByRole('searchbox', { name: 'Filter tasks' }).first().inputValue(), '');
    assert.match(page.url(), new RegExp(`/tasks/${needing[0]}$`), 'esc cleared the filter first');
    await expectHints(['esc: timeline'], ['esc: clear filter']);
    await press('Escape');
    await timelineAll.waitFor();
    await press('t');
    await page.locator('[data-task-list]').waitFor();
    assert(await focused('[data-page-section="list"] *, [data-page-section="list"]'), 't focuses the list');

    await page.locator('[data-task-list]').focus();
    await expectNoSectionRing(page, 'list');

    // Narrow screens keep a cursor in the list: Up and Down move it, space folds its group, Enter opens it.
    await page.setViewportSize({ width: 500, height: 800 });
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn('/tasks');
    });
    await page.locator('[data-task-list]').waitFor();
    await page.locator('[data-pages-view]').focus();
    await settled(page);
    const rowIds = await page
      .locator('[data-task-row]')
      .evaluateAll((rows) => rows.map((row) => Number(row.getAttribute('data-task-row'))));
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowUp');
    assert.match(page.url(), /\/tasks$/, 'moving opens nothing');
    assert(await focused(`[data-task-row="${rowIds[0]}"] button`), 'the cursor has focus');
    assert(await page.locator(`[data-task-row="${rowIds[0]}"]`).evaluate((row) =>
      getComputedStyle(row).backgroundColor !== getComputedStyle(row.nextElementSibling ?? row.parentElement!).backgroundColor,
    ), 'the narrow list cursor has a tint');
    const cursorGroup = await page
      .locator(`[data-task-row="${rowIds[0]}"]`)
      .evaluate((row) => row.closest('[data-task-group]')!.getAttribute('data-task-group'));
    await press(' ');
    await page.locator(`[data-task-group="${cursorGroup}"][data-task-group-folded]`).waitFor({ state: 'attached' });
    assert(await focused(`[data-task-group-toggle="${cursorGroup}"]`), 'its header takes focus');
    // A tapped hint unfolds it too.
    await hints.getByRole('button', { name: 'space: unfold group' }).click();
    await settled(page);
    await page.locator(`[data-task-row="${rowIds[0]}"]`).waitFor();
    await page.locator(`[data-task-row="${rowIds[0]}"] button`).focus();
    await settled(page);
    await press('Enter');
    await page.waitForURL(new RegExp(`/tasks/${rowIds[0]}$`));
    await expectNoSectionRing(page, 'detail');
    await press('Escape');
    await page.locator('[data-task-list]').waitFor();
    await settled(page);
    assert(await focused(`[data-task-row="${rowIds[0]}"] button`), 'back on its row');
    await page.setViewportSize({ width: 1150, height: 600 });

    // Finished tasks show a batch at a time: Show more, or Down from the last one shown, renders the next.
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { tasks } = useStore.getState();
      const ran = tasks.find((t: { steps: unknown[] }) => t.steps.length);
      const many = Array.from({ length: 45 }, (_, i) => ({
        ...ran,
        id: 10_000 + i,
        title: `Batch task ${i}`,
        phase: 'done',
        attention: null,
        created_at: ran.created_at - 1000 - i,
      }));
      useStore.setState({ tasks: [...tasks, ...many] });
    });
    const showMore = page.locator('[data-task-show-more] button');
    await showMore.waitFor();
    assert((await expectActionKeys(page)).includes('tasks-show-more'));
    const finishedRows = page.locator('[data-task-group="finished"] [data-task-row]');
    const lastShown = await finishedRows.last().getAttribute('data-task-row');
    const shownBefore = await finishedRows.count();
    await page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(`/tasks/${id}`);
    }, lastShown);
    await page.locator(`[data-task-row="${lastShown}"] button`).focus();
    await settled(page);
    await press('ArrowDown');
    await poll(async () => (await finishedRows.count()) > shownBefore, { message: 'Down showed more' });
    await page.waitForURL((url) => !url.pathname.endsWith(`/${lastShown}`));
    const shownNow = await finishedRows.count();
    if (await showMore.isVisible()) {
      await showMore.focus();
      await press('Enter');
      await poll(async () => (await finishedRows.count()) > shownNow, { message: 'Show more showed more' });
    }
    await page.setViewportSize({ width: 1150, height: 900 });

    // The task detail's keys: i focuses the agent, a double esc comes back, R restarts the step.
    writeFileSync(holdImplementer, '');
    const made = cli(['create', 'Keys detail', 'By keys.', '--repo', repo]);
    assert.equal(made.status, 0, made.stderr);
    const held = Number(made.stdout.trim());
    type Held = Task & { steps: { pane_id: string | null; attempts: unknown[] }[] };
    const heldTask = async () => (await tasks(page)).find((t) => t.id === held) as Held | undefined;
    await poll(async () => !!(await heldTask())?.steps[0]?.pane_id, { timeout: 30_000, message: 'it never started' });
    const heldPane = (await heldTask())!.steps[0].pane_id!;
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn('/tasks');
    });
    await page.locator(`[data-task-row="${held}"]`).waitFor();
    await page.locator('[data-pages-view]').focus();
    await press('/');
    await page.keyboard.type('Keys detail');
    await settled(page);
    await press('ArrowDown');
    await press('Enter');
    await page.waitForURL(new RegExp(`/tasks/${held}$`));
    const heldDetail = page.locator(`[data-task-detail="${held}"]`);
    const heldAgent = heldDetail.locator(`[data-task-agent="${heldPane}"]`);
    await heldAgent.locator('[data-pane-terminal]').waitFor();
    await settled(page);
    assert(await focused('[data-page-section="detail"]'), 'Enter focuses the detail');
    await expectNoSectionRing(page, 'detail');
    await expectHints(
      ['i: focus terminal', 'R: restart step', 'f: mark step done', 'a: add review', 'B: view changes', 'o: open window', 'c: cancel'],
      ['g:', 'C:', 'M:', 'p:'],
    );
    assert.deepEqual((await expectActionKeys(page)).sort(), [
      'task-add-review',
      'task-cancel',
      'task-mark-done',
      'task-open',
      'task-open-pane',
      'task-restart-step',
      'task-time-scale',
      'task-view-changes',
      'tasks-fold',
    ]);
    // i: typing reaches the agent, which reads it, and the hints hide without resizing the terminal.
    const agentHeight = async () => (await heldAgent.boundingBox())!.height;
    const height = await agentHeight();
    const input = path.join(agents, `implementer-input-${heldPane}`);
    const read = () => (existsSync(input) ? readFileSync(input, 'utf8') : '');
    await press('i');
    assert(await focused(`[data-task-agent="${heldPane}"] *`), 'i focuses the terminal');
    assert.equal(await hints.getAttribute('data-page-hints-hidden'), 'true');
    assert.equal(await agentHeight(), height, 'i keeps the terminal’s size');
    await page.keyboard.type('typed-by-keys');
    await settled(page);
    await poll(async () => read().includes('typed-by-keys'), { message: 'the agent never read the typing' });
    // A double esc comes back to the detail (the pair within 300 ms); the first one reaches the agent, the second doesn't.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await settled(page);
    assert(await focused('[data-page-section="detail"]'), 'a double esc returns to the detail');
    assert.equal(await hints.getAttribute('data-page-hints-hidden'), null);
    assert.equal(await agentHeight(), height, 'coming back keeps the terminal’s size');
    await expectActionKeys(page);
    // Back in, what's typed next follows the one esc the agent got.
    await press('i');
    await page.keyboard.type('more');
    await settled(page);
    await poll(async () => read().includes('typed-by-keys\x1bmore'), {
      message: `the agent read ${JSON.stringify(read())}, not one esc between`,
    });
    // A click that leaves focus in the agent (as in WebKit) still runs the detail's button.
    await heldDetail
      .getByRole('button', { name: 'Add review' })
      .evaluate((button) => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const clickedReview = page.getByRole('dialog', { name: `Add a review stage to task T${held}` });
    await clickedReview.waitFor();
    await press('Escape');
    await clickedReview.waitFor({ state: 'hidden' });
    await heldAgent.locator('[data-pane-terminal] textarea').focus();
    await settled(page);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await settled(page);
    assert(await focused('[data-page-section="detail"]'));
    // a opens Add review; closing it gives the keys back to the detail.
    await press('a');
    const addReview = page.getByRole('dialog', { name: `Add a review stage to task T${held}` });
    await addReview.waitFor();
    await press('Escape');
    await addReview.waitFor({ state: 'hidden' });
    assert(await focused('[data-page-section="detail"]'), 'Add review gives focus back');
    // R asks first; n refuses, y restarts the step.
    await press('R');
    await confirm.getByText('Restart Implement?').waitFor();
    await press('n');
    await confirm.waitFor({ state: 'hidden' });
    assert(await focused('[data-page-section="detail"]'), 'refusing gives focus back to the detail');
    const refusedStep = (await heldTask())!.steps[0];
    assert.equal(refusedStep.attempts.length, 0);
    assert.equal(refusedStep.pane_id, heldPane);
    await press('R');
    await confirm.getByText('Restart Implement?').waitFor();
    await press('y');
    await confirm.waitFor({ state: 'hidden' });
    const restartedPane = await poll(
      async () => {
        const step = (await heldTask())?.steps[0];
        return step?.attempts.length === 1 && step.pane_id !== heldPane ? step.pane_id : null;
      },
      { timeout: 30_000, message: 'the restarted step never got a pane' },
    );
    await heldDetail.locator(`[data-task-agent="${restartedPane}"] [data-pane-terminal]`).waitFor();
    await settled(page);
    assert(await focused('[data-page-section="detail"]'), 'the detail keeps focus after the restart');
    await expectHints(['i: focus terminal', 'R: restart step'], []);
    await expectActionKeys(page);
    // esc clears the filter, then goes back to the task's row.
    await press('Escape');
    assert.equal(await page.getByRole('searchbox', { name: 'Filter tasks' }).first().inputValue(), '');
    await expectHints(['esc: list'], []);
    await press('Escape');
    assert(await focused(`[data-task-row="${held}"] button`), 'esc goes back to the list');
    await expectActionKeys(page);
    // With its group folded, esc from the detail goes to the group's header.
    await press('Tab');
    assert(await focused('[data-page-section="detail"]'), 'Tab goes to the detail');
    await press('F');
    await page.locator('[data-task-group="running"][data-task-group-folded]').waitFor({ state: 'attached' });
    await press('Escape');
    assert(await focused('[data-task-group-toggle="running"]'), 'esc goes to the folded group’s header');
    await expectActionKeys(page);
    await press('U');
    rmSync(holdImplementer);
    assert.equal(cli(['cancel', String(held)]).status, 0);
  }

  const profile = cli(['profile', 'save', 'Research', '--repo', repo, '--interface=tui', '--report',
    '--review=codex,fixer=implementer', '--review=codex', '--review=self']);
  assert.equal(profile.status, 0, profile.stderr);
  for (const [flags, reason] of [[[], 'report task'], [['--report'], 'no report yet']] as const) {
    const draft = cli(['create', 'Draft', 'Investigate.', '--repo', repo, '--draft', ...flags]);
    assert.equal(draft.status, 0, draft.stderr);
    const missing = cli(['show', draft.stdout.trim(), '--report']);
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout, '');
    assert(missing.stderr.includes(reason), missing.stderr);
  }
  const research = cli(['create', 'Investigate', 'Check the evidence.', '--profile', 'Research']);
  assert.equal(research.status, 0, research.stderr);
  const reportId = research.stdout.trim();
  await poll(async () => (await tasks(page)).some((t) => t.id === Number(reportId) && t.phase === 'ready'), {
    timeout: 60_000, message: 'report task never finished review',
  });
  const reportTask = () => JSON.parse(cli(['show', reportId]).stdout);
  const ready = reportTask();
  assert.equal(ready.readiness, 'report');
  assert.equal(ready.pr, null);
  assert.deepEqual(ready.steps.map((s: { kind: string }) => s.kind), ['implement', 'review', 'fix', 'review', 'self_review']);
  assert.equal(ready.steps.at(-1).report.summary, '# Final');
  assert.equal(cli(['show', reportId, '--report']).stdout, '# Final');
  const accepted = cli(['accept', reportId]);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(reportTask().accepted, true);
  assert(!existsSync(ready.worktree));

  assert.deepEqual(errors, []);
  section();
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
console.log('Task browser tests passed.');
process.exit(0);
