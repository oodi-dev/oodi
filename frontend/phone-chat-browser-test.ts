/** Phone chat. OODI_PHONE_CHAT_SCREENSHOTS is a folder for screenshots. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright';
import {
  checkContrast,
  command,
  engines,
  hasFocus,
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
import { scrollDetails } from './chat-browser-utils';
import type { SessionSnapshot, Task, Workspace } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL!;
const shots = process.env.OODI_PHONE_CHAT_SCREENSHOTS;
const portrait = { width: 390, height: 844 };
const sizes = [{ width: 320, height: 568 }, portrait, { width: 844, height: 390 }];
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'oodi-phone-chat-')));
const repo = join(temp, 'demo');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args]);
git('init', '-q', '-b', 'main');
git('commit', '-qm', 'Initial', '--allow-empty');
mkdirSync(process.env.OODI_TEST_AGENTS!, { recursive: true });
writeFileSync(join(process.env.OODI_TEST_AGENTS!, 'hold-implementer'), '');
const api = async <T>(path: string, body?: object): Promise<T> => {
  const response = await fetch(url + '/api' + path, {
    headers: { Authorization: 'Bearer ' + process.env.OODI_AUTH_TOKEN, 'Content-Type': 'application/json' },
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
  });
  assert(response.ok, path + ' ' + response.status);
  return response.json() as Promise<T>;
};
const epicTitle = 'Design system';
const taskTitle = 'Keep the last message in view when the phone turns';

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const place = (page: Page) => page.locator('[data-place]:visible');
const back = (page: Page) => page.getByRole('button', { name: /^Back to / });
const chat = (page: Page) => page.locator('[data-chat-pane]:visible');
const input = (page: Page) => chat(page).getByRole('combobox');
const checkTargets = async (root: Locator) => {
  assert.deepEqual(await touchMisses(root.locator('button, textarea'), { wide: true }), []);
};
async function keyboard(page: Page, size: typeof portrait, open: boolean) {
  const height = size.height - (size.width > size.height ? 230 : 280);
  if (page.context().browser()!.browserType().name() === 'webkit') {
    await page.evaluate(
      (height) => {
        const viewport = visualViewport!;
        if (height) Object.defineProperty(viewport, 'height', { value: height, configurable: true });
        else delete (viewport as { height?: number }).height;
        viewport.dispatchEvent(new Event('resize'));
      },
      open ? height : 0,
    );
  } else await page.setViewportSize(open ? { ...size, height } : size);
  await (open ? button(chat(page), 'Send') : back(page)).waitFor();
  await settled(page);
}
const screenshot = async (page: Page, what: string) => {
  if (!shots) return;
  await settled(page);
  const engine = page.context().browser()!.browserType().name();
  await page.screenshot({ path: join(shots, what + '-' + engine + '.png') });
};

try {
  const epic = await api<{ id: number }>('/epics', { title: epicTitle, repo, planner: true, agent: 'claude' });
  const task = await api<{ id: number }>('/tasks', {
    title: taskTitle,
    epic: epic.id,
    body: 'Check both orientations.',
    repo,
    implementer: { cli: 'claude' },
  });
  const session = await api<{ pane_id: string }>('/sessions', { name: 'workshop for the new phone design' });
  const taskPane = await poll(async () => (await api<Task>('/tasks/' + task.id)).implementer_pane, {
    timeout: 60000,
    message: 'task chat',
  });
  const shell = (await api<Workspace[]>('/workspaces')).find(
    (w) => w.owner && 'task' in w.owner && w.owner.task === task.id,
  )?.shell_pane;
  assert(shell);
  const planner = await poll(
    async () =>
      (await api<Workspace[]>('/workspaces')).find((w) => w.owner && 'epic' in w.owner && w.owner.epic === epic.id)
        ?.agent?.pane_id,
    { timeout: 60000, message: 'planner chat' },
  );
  for (const engine of engines) {
    const name = engine.name();
    const { pane_id: codex } = await api<{ pane_id: string }>('/chats', {
      pane_id: session.pane_id,
      window: true,
      agent: 'codex',
    });
    const browser = await launchBrowser(engine);
    try {
      const page = await browser.newPage({ viewport: portrait, hasTouch: true, isMobile: true });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.setDefaultTimeout(10000);
      await signIn(page, url + '/');
      const visit = async (id: string) => {
        if (id === taskPane || id === shell || id === planner) {
          await page.goto(url + (id === planner ? '/epics/' + epic.id : '/tasks/' + task.id));
          await place(page)
            .getByText(id === planner ? epicTitle : taskTitle, { exact: true })
            .waitFor();
        }
        const path = await waitForAsync(
          page,
          async ({ id, chat }) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            const { allSessions, tasksLoaded, workspacesLoaded, epicsLoaded } = useStore.getState();
            if (!tasksLoaded || !workspacesLoaded || !epicsLoaded) return;
            for (const session of allSessions as SessionSnapshot[])
              for (const window of session.windows)
                if (window.panes.some((p) => p.id === id && (!chat || p.chat)))
                  return '/s/' + encodeURIComponent(session.name) + '/w/' + encodeURIComponent(window.name);
          },
          { id, chat: id !== shell },
        );
        await page.evaluate(async (id) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().navigateToPane(id);
        }, id);
        await page.waitForURL(url + path);
        if (id === shell) return;
        await page.locator(`[data-chat-pane="${id}"]:visible`).waitFor();
        await poll(() => input(page).isEditable(), { message: 'chat ready' });
        await settled(page);
      };
      // The last streamed word can arrive before turn_ended.
      const ready = () =>
        chat(page).locator('[data-chat-header]').getByText('Ready', { exact: true }).waitFor({ state: 'attached' });
      const say = async (text: string) => {
        await input(page).fill(text);
        await input(page).press('Enter');
      };
      await step(name + ' the task shell opens its chat in one tap and Back still goes to the task', async () => {
        await visit(shell);
        const header = place(page);
        await button(page, 'Type').waitFor();
        await page.locator(`[data-pane-id="${shell}"] [data-pane-terminal]:not([inert])`).first().waitFor();
        const link = button(header, 'Chat');
        await link.waitFor();
        assert.equal(await back(page).getAttribute('aria-label'), 'Back to T' + task.id);
        await screenshot(page, 'shell');
        await page.evaluate(async (id) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setLatexCount(id, 2);
        }, shell);
        const formulas = button(header, 'Formulas in the output');
        await formulas.waitFor();
        await checkTargets(header);
        const left = (await link.boundingBox())!;
        const right = (await formulas.boundingBox())!;
        const gap = right.x - left.x - left.width;
        assert(gap >= 0 && gap <= 5, 'Chat and Formulas stay together');
        await link.tap();
        await page.locator(`[data-chat-pane="${taskPane}"]:visible`).waitFor();
        await button(header, 'Terminal').waitFor();
        await button(page, 'Back to T' + task.id).tap();
        await page.waitForURL(url + '/tasks/' + task.id);
      });
      await step(name + ' task and planner, terminal and Back', async () => {
        for (const [id, title, above] of [
          [taskPane, taskTitle, 'T' + task.id],
          [planner, epicTitle, 'E' + epic.id],
        ] as const) {
          await visit(id!);
          const header = place(page);
          await header.getByText(title, { exact: true }).waitFor();
          assert((await header.innerText()).includes(above));
          assert((await header.innerText()).includes('Chat with Claude Code'));
          assert(await header.locator('[data-place-state]').innerText());
          assert.equal(await back(page).getAttribute('aria-label'), 'Back to ' + above);
          assert(!(await hasFocus(input(page))));
          await input(page).fill('Keep this draft');
          await input(page).blur();
          await checkTargets(header);
          await screenshot(page, id === taskPane ? 'task' : 'planner');
          assert.equal(await button(page, 'Terminal').count(), 1);
          await button(header, 'Terminal').tap();
          await page.waitForURL(/\?terminal$/);
          await button(page, 'Type').waitFor();
          assert.equal(await button(header, 'Chat').count(), 0);
          await page.locator(`[data-pane-id="${id}"] [data-pane-terminal]:not([inert])`).first().waitFor();
          await button(page, 'Back to Chat').tap();
          await chat(page).waitFor();
          assert.equal(await input(page).inputValue(), 'Keep this draft');
          await back(page).tap();
          await page.waitForURL(url + (id === taskPane ? '/tasks/' : '/epics/') + above.slice(1));
        }
      });
      await visit(codex);
      // Playwright instruments all sockets, including ones closed during the planner visit.
      // Hold an answer until the test has typed again. Other messages flow normally.
      const gate: { mode: 'hold' | 'refuse' | 'drop' | null; release?: () => void } = { mode: null };
      const sent: string[] = [];
      const opening = Promise.withResolvers<void>();
      await page.routeWebSocket(`**/ws/chat/${codex}*`, async (ws) => {
        await opening.promise;
        const server = ws.connectToServer();
        ws.onMessage((data) => {
          const { type } = JSON.parse(String(data));
          if (type === 'answer' || type === 'prompt') sent.push(type);
          if (type === 'answer' && gate.mode) {
            const mode = gate.mode;
            gate.mode = null;
            if (mode === 'hold') gate.release = () => server.send(data);
            if (mode === 'refuse')
              ws.send(JSON.stringify({ type: 'error', message: 'Answer refused', request_id: null }));
            if (mode === 'drop') {
              void server.close();
              void ws.close();
            }
          } else server.send(data);
        });
      });
      await page.reload();
      await page.locator(`[data-chat-pane="${codex}"]:visible`).waitFor();
      const header = chat(page).locator('[data-chat-header][role="status"]');
      await chat(page).getByRole('log').getByText('Loading…', { exact: true }).waitFor();
      assert.equal(await header.textContent(), 'Reconnecting…');
      assert.equal(await header.locator('[role="status"], [data-spinner]').count(), 0);
      assert.equal((await chat(page).locator('[data-spinner]').boundingBox())!.width, 20);
      opening.resolve();
      await poll(() => input(page).isEditable(), { message: 'routed chat ready' });
      await settled(page);
      await step(name + ' session, chat settings and Back', async () => {
        assert.match(await place(page).innerText(), /Session workshop for the new phone design, window/);
        await say('What is in the folder?');
        await chat(page).getByText('You said: What is in the folder?').waitFor();
        await screenshot(page, 'session');
        await button(place(page), 'Chat settings').tap();
        const dialog = page.getByRole('dialog', { name: 'Chat settings' });
        await button(dialog, 'Auto').waitFor();
        await checkTargets(dialog);
        await checkContrast(dialog, 'chat settings');
        await screenshot(page, 'settings');
        await button(dialog, 'Auto').tap();
        await page.getByRole('menuitemradio', { name: 'Auto', exact: true, checked: true }).tap();
        await page.getByRole('menuitemradio', { name: 'Auto', exact: true }).waitFor({ state: 'hidden' });
        await page.goBack();
        await dialog.waitFor({ state: 'hidden' });
        await chat(page).waitFor();
      });
      const panel = chat(page).locator('[data-chat-requests]');
      await step(name + ' permissions stay on the card and Back closes inspection', async () => {
        await say('ask permission');
        await button(panel, 'Allow once').waitFor();
        assert.equal(await input(page).getAttribute('aria-placeholder'), 'Message Codex');
        await button(panel, 'Inspect request').tap();
        const inspect = page.getByRole('dialog', { name: 'Permission' });
        await inspect.waitFor();
        await settled(page);
        await checkTargets(inspect);
        await page.goBack();
        await inspect.waitFor({ state: 'hidden' });
        await button(panel, 'Allow once').tap();
        await panel.waitFor({ state: 'hidden' });
        await chat(page).getByText('There is hello.txt').waitFor();
        await ready();
      });
      await say('Ask a question');
      await button(panel, 'Red').waitFor();
      // Start each viewport without a focused field, as on a fresh visit.
      await input(page).blur();
      for (const scheme of schemes) {
        await setColorScheme(page, scheme);
        for (const size of sizes)
          await step(name + ' ' + size.width + ' ' + scheme, async () => {
            await page.setViewportSize(size);
            await settled(page);
            await button(panel, 'Red').waitFor();
            const box = input(page);
            const row = chat(page).locator('[data-chat-composer-row]');
            assert.equal(await box.getAttribute('aria-placeholder'), 'Answer Codex');
            await button(row, 'Go to').waitFor();
            assert.deepEqual(await row.locator('button, textarea').evaluateAll((all) => all.map((el) => el.tagName)), [
              'BUTTON',
              'BUTTON',
              'TEXTAREA',
            ]);
            assert.equal(await panel.getByRole('textbox').count(), 0);
            assert((await place(page).innerText()).includes('Chat with Codex'));
            assert((await place(page).innerText()).includes('Needs you'));
            await checkTargets(place(page));
            await checkTargets(row);
            await checkTargets(panel);
            await checkContrast(place(page), 'place');
            await checkContrast(row, 'composer');
            await checkContrast(panel, 'question');
            await screenshot(page, 'question-' + size.width + '-' + scheme);
            await box.tap();
            assert(await hasFocus(box));
            await keyboard(page, size, true);
            assert.equal(await back(page).count(), 0);
            assert.equal(await button(row, 'Go to').count(), 0);
            assert.equal(await row.getByRole('button').count(), 1);
            assert(await button(row, 'Send').isDisabled());
            await box.fill('Amber');
            await button(panel, 'Collapse request').waitFor();
            const title = panel.locator('[data-chat-preview]:visible, [data-request-text]:visible').first();
            assert((await title.innerText()).includes('Which color?'));
            const label = (await title.boundingBox())!;
            const field = (await box.boundingBox())!;
            assert(label.height >= 16 && label.y + label.height <= field.y && field.height >= 44);
            await checkTargets(row);
            await checkTargets(place(page));
            assert(await hasFocus(box));
            await screenshot(page, 'typing-' + size.width + '-' + scheme);
            await box.fill('');
            await button(place(page), 'Done').tap();
            await keyboard(page, size, false);
            assert(!(await hasFocus(box)));
            await button(panel, 'Collapse request').waitFor();
            await button(panel, 'Red').waitFor();
          });
      }
      await step(name + ' sending an answer, then a message, leaves the keyboard open', async () => {
        await page.setViewportSize(portrait);
        await settled(page);
        const scroller = chat(page).locator('[data-chat-scroller]');
        await input(page).tap();
        await keyboard(page, portrait, true);
        // Target checks scroll controls into view. Start the following check at the bottom.
        if (!(await scroller.evaluate(scrollDetails)).follow) {
          await button(chat(page), 'Scroll to bottom').tap();
          await input(page).tap();
          await keyboard(page, portrait, true);
        }
        await poll(async () => (await scroller.evaluate(scrollDetails)).follow);
        const send = button(chat(page), 'Send');
        await input(page).fill('Amber');
        gate.mode = 'hold';
        const before = sent.length;
        await send.tap();
        await poll(() => !!gate.release);
        await input(page).press('Enter');
        await page.keyboard.type('Now write the tests');
        gate.release!();
        await chat(page).getByText('You picked Amber.').waitFor();
        await ready();
        assert.deepEqual(sent.slice(before), ['answer']);
        assert.equal(await input(page).getAttribute('aria-placeholder'), 'Message Codex');
        assert.equal(await input(page).inputValue(), 'Now write the tests');
        assert(await hasFocus(input(page)));
        await input(page).fill('Write a long reply');
        await send.tap();
        await chat(page).getByText('Line 59 of a long reply.').waitFor();
        await poll(async () => (await scroller.evaluate(scrollDetails)).gap < 1, { message: 'following a long reply' });
        await button(place(page), 'Done').tap();
        await keyboard(page, portrait, false);
        await scroller.evaluate((el) => {
          el.scrollTop -= 500;
        });
        await poll(async () => !(await scroller.evaluate(scrollDetails)).follow);
        const jump = button(chat(page), 'Scroll to bottom');
        await jump.waitFor();
        assert.deepEqual(await touchMisses(jump, { wide: true }), []);
        const { top } = await scroller.evaluate(scrollDetails);
        await ready();
        await say('More text');
        await chat(page).getByText('You said: More text').waitFor({ state: 'attached' });
        await button(chat(page), 'New messages').waitFor();
        assert.equal((await scroller.evaluate(scrollDetails)).top, top);
        await button(chat(page), 'New messages').tap();
        await poll(async () => (await scroller.evaluate(scrollDetails)).gap < 1);
      });
      await step(name + ' requests keep their own drafts', async () => {
        await ready();
        await input(page).fill('Still writing');
        await input(page).evaluate(async (el) => {
          const clipboardData = new DataTransfer();
          const canvas = new OffscreenCanvas(1, 1);
          canvas.getContext('2d');
          const png = await canvas.convertToBlob();
          clipboardData.items.add(new File([png], 'draft.png', { type: 'image/png' }));
          el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
        });
        const remove = button(chat(page), 'Remove draft.png');
        await remove.waitFor();
        await input(page).blur();
        await page.evaluate(async (id) => {
          const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
          chatConnection(id).send({
            type: 'prompt',
            text: 'async question pair then finish',
            images: [],
            delivery: 'steer',
          });
        }, codex);
        await panel.getByText('1 of 2').waitFor();
        for (const size of sizes) {
          await page.setViewportSize(size);
          await settled(page);
          await input(page).tap();
          await keyboard(page, size, true);
          await input(page).fill('Green');
          await settled(page);
          const row = chat(page).locator('[data-chat-composer-row]');
          assert(await row.evaluate((el) => el.scrollHeight <= el.clientHeight), 'image, answer and Send fit');
          await checkTargets(row);
          await screenshot(page, 'attachment-' + size.width);
          await button(place(page), 'Done').tap();
          await keyboard(page, size, false);
        }
        await page.setViewportSize(portrait);
        await settled(page);
        await button(panel, 'Next request').tap();
        await input(page).fill('It reads well');
        await button(panel, 'Previous request').tap();
        assert.equal(await input(page).inputValue(), 'Green');
        await button(panel, 'Next request').tap();
        assert.equal(await input(page).inputValue(), 'It reads well');
        await chat(page).getByText('Reply when ready.').waitFor();
        await input(page).press('Enter');
        await button(panel, 'Next request').waitFor({ state: 'hidden' });
        assert.equal(await input(page).inputValue(), 'Green');
        await button(panel, 'Skip').tap();
        await panel.waitFor({ state: 'hidden' });
        assert.equal(await input(page).inputValue(), 'Still writing');
        await remove.tap();
      });
      await step(name + ' a focused sentence keeps its destination', async () => {
        await input(page).fill('Please also upd');
        await page.evaluate(async (id) => {
          const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
          chatConnection(id).send({
            type: 'prompt',
            text: 'async question then finish',
            images: [],
            delivery: 'steer',
          });
        }, codex);
        await button(panel, 'Red').waitFor();
        assert.equal(await input(page).getAttribute('aria-placeholder'), 'Message Codex');
        await page.keyboard.type('ate the docs');
        const before = sent.length;
        await input(page).press('Enter');
        await poll(() => sent.length > before);
        assert.deepEqual(sent.slice(before), ['prompt']);
        await chat(page).getByText('Please also update the docs', { exact: true }).waitFor();
        await button(panel, 'Skip').tap();
        await panel.waitFor({ state: 'hidden' });
        await ready();
        await say('Another question');
        await button(panel, 'Blue').waitFor();
        await input(page).fill('Light');
        // An answer from another client bypasses the local card.
        await page.evaluate(async (id) => {
          const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
          const connection = chatConnection(id);
          connection.send({
            type: 'answer',
            request_id: connection.state.view.pending[0].requestId,
            answers: { color: 'Blue' },
            selections: {},
            text: null,
            option_id: null,
          });
        }, codex);
        await panel.waitFor({ state: 'hidden' });
        await page.keyboard.type(' green');
        assert.equal(await input(page).inputValue(), 'Light green');
        const after = sent.length;
        await input(page).press('Enter');
        await settled(page);
        assert.equal(sent.length, after);
        assert.equal(await input(page).inputValue(), 'Light green');
        await input(page).blur();
        assert.equal(await input(page).inputValue(), '');
      });
      await step(name + ' refused and disconnected answers restore the draft', async () => {
        await ready();
        await say('Ask a question again');
        await button(panel, 'Red').waitFor();
        for (const mode of ['refuse', 'drop'] as const) {
          gate.mode = mode;
          await say('Keep this answer');
          await poll(() => !gate.mode);
          await poll(
            async () => (await input(page).isEditable()) && (await input(page).inputValue()) === 'Keep this answer',
          );
          assert.equal(await input(page).getAttribute('aria-placeholder'), 'Answer Codex');
          if (mode === 'refuse') {
            const toast = page.locator('[data-toast-id]').filter({ hasText: 'Answer refused' });
            await button(toast, 'Dismiss notification').tap();
          }
        }
        await button(panel, 'Blue').tap();
        await panel.waitFor({ state: 'hidden' });
      });
      await step(name + ' one way back from its uncovered terminal', async () => {
        await ready();
        await say('Edit hello.txt');
        await chat(page).getByText('Edited hello.txt.').waitFor();
        // Phones have no file browser, so its name is text.
        await chat(page).getByText(/hello\.txt/).first().waitFor();
        assert.equal(await chat(page).getByRole('link', { name: /hello\.txt/ }).count(), 0);
        const header = place(page);
        // As it may be from the time the screen was wider.
        await page.evaluate(async (id) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().toggleChat(id, false);
        }, codex);
        await button(header, 'Chat').tap();
        await button(header, 'Terminal').waitFor();
      });
      await step(name + ' a split has the zoom line on its chat, not on its terminal', async () => {
        const line = page.locator('[data-zoom-line]');
        assert.equal(await line.count(), 0, 'a chat alone in its window has none');
        const { pane_id } = await api<{ pane_id: string }>('/panes/' + codex + '/split', {
          direction: 'right',
          select: false,
        });
        await line.waitFor();
        const show = (chat: boolean) =>
          page.evaluate(
            async ({ codex, chat }) => {
              const { useStore } = await import('/src/state/store.tsx' as string);
              useStore.getState().toggleChat(codex, chat);
            },
            { codex, chat },
          );
        await show(false);
        await page.locator(`[data-pane-id="${codex}"] [data-pane-terminal]:visible`).waitFor();
        assert.equal(await line.count(), 0);
        await show(true);
        await line.waitFor();
        const session_id = await page.evaluate(async (id) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const sessions = useStore.getState().allSessions as SessionSnapshot[];
          return sessions.find((s) => s.windows.some((w) => w.panes.some((p) => p.id === id)))!.id;
        }, codex);
        await command(page, { type: 'kill_pane', session_id, pane_id });
        await line.waitFor({ state: 'detached' });
        await settled(page);
      });
      await step(name + ' chat prompts fit beside Go to at 320px and on its side', async () => {
        await ready();
        await input(page).blur();
        const goTo = button(chat(page), 'Go to');
        const prompt = async (full: string, short: string) => {
          for (const [size, text] of [[{ width: 568, height: 320 }, short], [sizes[0], full]] as const) {
            await page.setViewportSize(size);
            await goTo.waitFor();
            await settled(page);
            assert(await goTo.locator('svg').isHidden());
            const label = chat(page).locator('[data-chat-input]').getByText(text, { exact: true });
            await label.waitFor();
            assert.equal(await input(page).getAttribute('aria-placeholder'), full);
            assert(await label.evaluate((el) => {
              const box = el.parentElement!;
              return box.scrollWidth <= box.clientWidth;
            }), text);
          }
        };
        await prompt('Message Codex', 'Message');
        for (const [failed, text] of [[false, 'Agent stopped'], [true, 'Start failed']] as const) {
          await page.evaluate(
            async ({ id, failed }) => {
              const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
              const connection = chatConnection(id);
              if (!failed) return connection.receive({ type: 'live', live: false });
              connection.receive({
                type: 'events',
                events: [
                  {
                    type: 'start_failed',
                    seq: connection.state.view.lastSeq + 1,
                    at: Date.now(),
                    message: 'Agent unavailable',
                    unsent: null,
                    model: null,
                    effort: null,
                  },
                ],
              });
            },
            { id: codex, failed },
          );
          await prompt(text, failed ? 'Failed' : 'Stopped');
        }
        await page.setViewportSize(portrait);
      });
      await step(name + ' Answer uses the checked options and the write-in', async () => {
        const grok = await api<{ pane_id: string }>('/chats', {
          pane_id: session.pane_id,
          window: true,
          agent: 'grok',
        });
        await visit(grok.pane_id);
        await say('multiple question');
        const red = button(panel, 'Red, white');
        await red.tap();
        await input(page).tap();
        await keyboard(page, portrait, true);
        await input(page).fill('Green as well');
        await button(place(page), 'Done').tap();
        await keyboard(page, portrait, false);
        await screenshot(page, 'multiple');
        await button(panel, 'Answer').tap();
        await chat(page).getByText('You picked Red, white, Green as well.').waitFor();
        await ready();
        await say('multiple question');
        await red.waitFor();
        await input(page).fill('Just green');
        await input(page).blur();
        await button(panel, 'Answer').tap();
        await chat(page).getByText('You picked Just green.').waitFor();
        await ready();
      });
      await step(name + ' a group needs exactly one blank for a separate write-in', async () => {
        await chat(page).evaluate(async (el) => {
          const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
          const connection = chatConnection(el.getAttribute('data-chat-pane'));
          const questions = ['First', 'Second'].map((id) => ({
            id,
            question: id,
            header: null,
            multi_select: false,
            options: [],
          }));
          connection.receive({
            type: 'events',
            events: [
              {
                seq: connection.state.view.lastSeq + 1,
                at: Date.now(),
                type: 'question',
                request_id: 'group',
                questions,
              },
            ],
          });
        });
        const fields = panel.getByRole('textbox');
        const checkHint = async (text: string) => {
          await input(page).press('Enter');
          const toast = page.locator('[data-toast-id]').filter({ hasText: text });
          await button(toast, 'Dismiss notification').tap();
          assert.equal(await input(page).inputValue(), 'Two');
          assert(await button(panel, 'Answer').isDisabled());
        };
        await input(page).fill('Two');
        await checkHint('Answer the other questions on the card, leaving one blank for this text.');
        await fields.first().fill('One');
        assert(await button(panel, 'Answer').isEnabled());
        await fields.last().fill('Another');
        await checkHint('Clear the answer box or leave one question blank for it.');
        await input(page).fill('');
        assert(await button(panel, 'Answer').isEnabled());
      });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
