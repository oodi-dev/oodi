import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { focusMatches, pageHints, poll, pressKey, settled } from './browser-test-utils';
import type { EpicView, ServerMessage } from './src/generated/protocol';

const trash = process.env.OODI_TEST_EPIC_TRASH;
if (process.platform === 'darwin') {
  assert(trash || process.env.OODI_TEST_NATIVE_EPIC_TRASH === '1', 'Run Epics through browser-test-stack.ts');
  console.log(trash ? 'Simulated macOS Trash' : 'Native macOS Trash');
}

/** Also guard the opt-in native run before pressing Delete. */
export function deletionFixture(epic: EpicView) {
  const { dir, id } = epic;
  assert(dir && lstatSync(dir).isDirectory());
  const stack = path.dirname(realpathSync(process.env.OODI_TEST_CONFIG_HOME!));
  assert.equal(realpathSync(dir), path.join(stack, 'state/oodi/epics', String(id)));
  return dir;
}

export function expectMoved(dir: string) {
  assert(!existsSync(dir), 'the original folder remains');
  if (!trash) return;
  const destinations = readdirSync(trash)
    .filter((name) => name.startsWith('moved-'))
    .map((name) => path.join(trash, name, path.basename(dir)))
    .filter((folder) => existsSync(path.join(folder, 'index.md')) && existsSync(path.join(folder, '.git')));
  assert.equal(destinations.length, 1);
}

/** Hold a second client's Delete while the browser and REST keep working. */
export async function checkTrashRefusal(page: Page, id: number, dir: string, ids: number[], repo: string) {
  if (!trash) {
    console.log('SKIP held Delete and refusal retry (requires simulated macOS Trash)');
    return;
  }
  const backend = process.env.OODI_TEST_BACKEND_URL!;
  assert.match(backend, /^http:\/\/127\.0\.0\.1:\d+$/);
  const headers = { Authorization: `Bearer ${process.env.OODI_AUTH_TOKEN}` };
  const hold = path.join(trash, `hold-${id}`);
  const index = () => readFileSync(path.join(dir, 'index.md'), 'utf8');
  const before = index();
  const intact = async () => {
    const response = await fetch(`${backend}/api/epics/${id}`, { headers, signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    const epic = await response.json();
    assert.equal(epic.id, id);
    assert.equal(epic.dir, dir);
    assert.deepEqual(epic.tasks.map((task: { id: number }) => task.id).sort(), [...ids].sort());
    assert.equal(index(), before);
  };
  const socket = new WebSocket(`${backend.replace('http', 'ws')}/ws/control`, { headers } as unknown as string[]);
  const results: Extract<ServerMessage, { type: 'command_result' }>[] = [];
  let heartbeat = false;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data) as ServerMessage;
    if (message.type !== 'command_result') return;
    if (message.request_id == null) heartbeat = true;
    else results.push(message);
  };
  try {
    await poll(() => socket.readyState === WebSocket.OPEN, { timeout: 3000 });
    writeFileSync(hold, '', { flag: 'wx' });
    try {
      socket.send(JSON.stringify({ request_id: '1', type: 'epic_action', id, action: { type: 'delete' } }));
      socket.send(JSON.stringify({ request_id: '2', type: 'ping' }));
      socket.send(JSON.stringify({ request_id: '3', type: 'ping' }));
      await poll(() => existsSync(`${hold}.entered`), { timeout: 3000, message: 'Delete never reached Trash' });
      await Promise.all([
        settled(page, 3000),
        intact(),
        poll(() => heartbeat, { timeout: 3000 }),
        fetch(`${backend}/api/sessions`, { headers, signal: AbortSignal.timeout(3000) }).then((r) =>
          assert.equal(r.status, 200),
        ),
        fetch(`${backend}/api/tasks`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Late join',
            body: '',
            repo,
            implementer: { cli: 'claude' },
            draft: true,
            epic: id,
          }),
          signal: AbortSignal.timeout(3000),
        }).then(async (r) => {
          assert.equal(r.status, 400);
          assert.match(await r.text(), /being deleted/);
        }),
      ]);
      assert.deepEqual(results, [], 'no numbered reply before release');
    } finally {
      if (existsSync(`${hold}.entered`)) unlinkSync(hold);
    }
    await poll(() => results.length >= 3, { timeout: 3000 });
    assert.deepEqual(
      results.map((r) => r.request_id),
      ['1', '2', '3'],
    );
    assert.match(results[0].error!, /Simulated Trash refusal/);
    assert.deepEqual(
      results.slice(1).map((r) => r.error),
      [null, null],
    );
    await intact();
    console.log('PASS held Delete, concurrent join refusal, numbered replies and preserved epic');
  } finally {
    socket.close();
  }
}

/** Hold Delete between the page and the server, so pings on its socket still answer. */
async function holdDeletes(page: Page) {
  const requests: number[] = [];
  const held = new Map<number, { refuse: (error: string) => void; forward: () => void; drop: () => void }>();
  let holding = true;
  await page.routeWebSocket(/\/ws\/control/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const msg = JSON.parse(frame.toString());
      if (msg.type !== 'epic_action' || msg.action.type !== 'delete') return server.send(frame);
      requests.push(msg.id);
      if (!holding) return server.send(frame);
      held.set(msg.id, {
        refuse: (error) =>
          socket.send(JSON.stringify({ type: 'command_result', request_id: msg.request_id, error })),
        forward: () => server.send(frame),
        drop: () => void socket.close(),
      });
    });
  });
  return {
    requests,
    pass: () => (holding = false),
    take: async (id: number) => {
      const reply = await poll(() => held.get(id), { message: `no Delete for E${id}` });
      held.delete(id);
      return reply;
    },
  };
}

/** Pending feedback, refusals, retries and removal, at desktop and phone widths. */
export async function checkPendingDelete(browser: Browser, context: BrowserContext) {
  if (process.platform === 'darwin' && !trash) {
    console.log('SKIP pending Delete (keeps its fixtures out of the native Trash)');
    return;
  }
  const url = process.env.OODI_TEST_URL!;
  const headers = { Authorization: `Bearer ${process.env.OODI_AUTH_TOKEN}`, 'Content-Type': 'application/json' };
  const create = async (title: string) => {
    const response = await fetch(`${url}/api/epics`, { method: 'POST', headers, body: JSON.stringify({ title }) });
    assert.equal(response.status, 200);
  };
  const REFUSAL = "Can't move the epic's docs to the trash: busy";
  for (const title of ['First', 'Second', 'Third', 'Fourth']) await create(`${title} to delete, with a long title`);

  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { requests, pass, take } = await holdDeletes(page);
  const go = (page: Page, route: string) =>
    page.evaluate(async (route) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(route);
    }, route);
  const clearToasts = async (page: Page) => {
    await page.evaluate(async () => {
      const { dismissAllNotifications } = await import('/src/lib/notifications.ts' as string);
      dismissAllNotifications();
    });
    await page.waitForFunction(() => !document.querySelector('.astryx-toast'));
  };
  const row = (page: Page, id: number) => page.locator(`[data-epic-row="${id}"]`);
  const detail = (page: Page, id: number) => page.locator(`[data-epic-page="${id}"]`);
  const button = (page: Page, id: number) => detail(page, id).locator('[data-page-action="epic-delete"]');
  const prompt = (page: Page, id: number) => page.getByRole('alertdialog', { name: `Delete E${id}?` });
  const banners = (page: Page) => page.locator('[data-epic-error]');
  const toasts = (page: Page) => page.locator('.astryx-toast');
  const expectPending = async (page: Page, id: number) => {
    await detail(page, id).getByRole('status').getByText(`Deleting E${id}…`).waitFor();
    assert.equal((await button(page, id).innerText()).trim(), `Deleting E${id}…`);
    assert.equal(await button(page, id).getAttribute('aria-busy'), 'true');
    assert.equal(await button(page, id).getAttribute('aria-disabled'), 'true');
  };
  const expectIdle = async (page: Page, id: number) => {
    await detail(page, id).waitFor();
    await detail(page, id).getByRole('button', { name: 'Delete', exact: true }).waitFor();
    assert.equal(await detail(page, id).locator('[data-epic-actions]').getByText('Deleting').count(), 0);
    assert.notEqual(await button(page, id).getAttribute('aria-disabled'), 'true');
  };
  /** One toast naming the epic in the whole queue, and no banner. */
  const expectToast = async (page: Page, id: number) => {
    await toasts(page).getByText(`Can't delete the epic (E${id})`).waitFor();
    await settled(page);
    assert.equal(await toasts(page).count(), 1);
    assert.equal(await page.locator('[data-more-toasts]').count(), 0);
    assert.equal(await banners(page).count(), 0);
  };
  const expectBanner = async (page: Page, text: string) => {
    await banners(page).getByText(text, { exact: false }).waitFor();
    await settled(page);
    assert.equal(await banners(page).count(), 1);
    assert.equal(await toasts(page).count(), 0);
  };
  const focusedRow = (page: Page, id: number) => focusMatches(page, `[data-epic-row="${id}"] button`);
  const deleteByKey = async (id: number) => {
    await page.keyboard.press('d');
    await prompt(page, id).waitFor();
    await page.keyboard.press('y');
    await prompt(page, id).waitFor({ state: 'hidden' });
  };

  await page.goto(`${url}/epics`);
  await page.getByText('Fourth to delete').first().waitFor();
  await settled(page);
  const ids = (
    await page
      .locator('[data-epic-list="open"] [data-epic-row]')
      .filter({ hasText: 'to delete, with' })
      .evaluateAll((rows) => rows.map((el) => Number(el.getAttribute('data-epic-row'))))
  );
  assert.equal(ids.length, 4);
  const [a, b, c, d] = ids;
  await row(page, a).locator('button').first().click();
  await settled(page);
  await clearToasts(page);

  // d then y, then another epic while it waits.
  await deleteByKey(a);
  const first = await take(a);
  await expectPending(page, a);
  await row(page, a).getByText('Deleting…').waitFor();
  assert(await focusedRow(page, a), 'focus stays on the row');
  const hints = await pageHints(page);
  assert(!hints.some((hint) => /^[dxp]:/.test(hint)), `${hints}`);
  // Queued behind Delete, a planner would start in an epic that may be gone.
  await detail(page, a).locator('[data-epic-planner] input').first().fill('/tmp');
  assert(await detail(page, a).getByRole('button', { name: 'Start planner' }).isDisabled());
  await row(page, a).locator('button').first().focus();
  await pressKey(page, 'p');
  assert(await focusedRow(page, a));
  await pressKey(page, 'd');
  await button(page, a).click({ force: true });
  await settled(page);
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.deepEqual(requests, [a]);
  await row(page, a).locator('button').first().focus();
  await pressKey(page, 'j');
  await expectIdle(page, b);
  assert.equal(await row(page, b).locator('[data-epic-row-deleting]').count(), 0);
  await row(page, a).getByText('Deleting…').waitFor();
  assert((await pageHints(page)).includes('d: delete'), 'the other epic can be deleted');
  first.refuse(REFUSAL);
  await expectToast(page, a);
  assert(await focusedRow(page, b), 'the refusal leaves focus alone');
  await row(page, a).locator('[data-epic-row-status]').waitFor();

  // Its page has no second error. Retrying takes the old one away and survives leaving Epics.
  await pressKey(page, 'k');
  await expectIdle(page, a);
  assert.equal(await banners(page).count(), 0);
  await button(page, a).click();
  await prompt(page, a).getByRole('button', { name: 'Delete' }).click();
  const second = await take(a);
  await expectPending(page, a);
  await poll(() => focusMatches(page, `[data-epic-page="${a}"] [data-page-action="epic-delete"]`), {
    message: 'the pending button keeps focus',
  });
  await toasts(page).waitFor({ state: 'detached' });
  await go(page, '/tasks');
  await page.locator('[data-pages-view="tasks"]').waitFor();
  await go(page, `/epics/${a}`);
  await expectPending(page, a);
  await page.locator('[data-pages-view]').focus();
  await pressKey(page, 'd');
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.deepEqual(requests, [a, a]);
  second.refuse(REFUSAL);
  await expectBanner(page, REFUSAL);
  await expectIdle(page, a);
  await go(page, '/tasks');
  await page.locator('[data-pages-view="tasks"]').waitFor();
  await settled(page);
  assert.equal(await toasts(page).count(), 0);
  await go(page, `/epics/${a}`);
  await expectIdle(page, a);
  assert.equal(await banners(page).count(), 0);

  // In the docs editor the banner has no place, so it's a toast.
  await button(page, a).click();
  await prompt(page, a).getByRole('button', { name: 'Delete' }).click();
  const editing = await take(a);
  await detail(page, a).locator('[data-epic-actions]').getByRole('button', { name: 'Docs' }).click();
  await detail(page, a).locator('[data-epic-doc="index.md"] [data-page-action="epic-doc-open"]').click();
  await page.locator('[data-epic-editor]').waitFor();
  // The editor mounts and takes focus after its toolbar appears.
  const editor = await page.locator('[data-page-editor] .cm-content[data-native-editor]:focus').elementHandle();
  assert(editor);
  editing.refuse(REFUSAL);
  await expectToast(page, a);
  assert(await editor.evaluate((el) => el === document.activeElement));
  await page.locator('[data-epic-editor-close]').click();
  await expectIdle(page, a);
  assert.equal(await banners(page).count(), 0);
  await expectToast(page, a);

  // A lost connection leaves the outcome open.
  await button(page, a).click();
  await prompt(page, a).getByRole('button', { name: 'Delete' }).click();
  const retry = await take(a);
  await toasts(page).waitFor({ state: 'detached' });
  retry.drop();
  await expectBanner(page, 'The epic may still be deleted.');
  await expectIdle(page, a);

  // Two at once: each answer reaches its own epic, and removing one leaves the other shown.
  await row(page, a).locator('button').first().click();
  await settled(page);
  await deleteByKey(a);
  const third = await take(a);
  await pressKey(page, 'j');
  await expectIdle(page, b);
  await deleteByKey(b);
  const other = await take(b);
  await expectPending(page, b);
  await row(page, a).getByText('Deleting…').waitFor();
  other.refuse(REFUSAL);
  await expectBanner(page, REFUSAL);
  await expectIdle(page, b);
  await row(page, a).getByText('Deleting…').waitFor();
  third.forward();
  await row(page, a).waitFor({ state: 'detached' });
  await settled(page);
  assert.match(page.url(), new RegExp(`/epics/${b}$`));
  assert(await focusedRow(page, b));
  assert.equal(await toasts(page).count(), 0);

  // Removing the selected one moves to its neighbor, only once the server has.
  await deleteByKey(b);
  const fourth = await take(b);
  await expectPending(page, b);
  assert.equal(await banners(page).count(), 0);
  assert.match(page.url(), new RegExp(`/epics/${b}$`));
  fourth.forward();
  await page.waitForURL(new RegExp(`/epics/${c}$`));
  await settled(page);
  await poll(() => focusedRow(page, c), { message: 'focus goes to the neighbor' });
  assert.deepEqual(requests, [a, a, a, a, a, b, b]);

  // Phones show it in the detail and, back in the list, on the row.
  const phone = await browser.newPage({
    hasTouch: true,
    viewport: { width: 320, height: 568 },
    colorScheme: 'dark',
    storageState: await context.storageState(),
  });
  phone.on('pageerror', (error) => errors.push(error.message));
  const small = await holdDeletes(phone);
  const fits = async (selector: string, width: number) => {
    const box = await phone.locator(selector).boundingBox();
    assert(box && box.width > 0 && box.x >= 0 && box.x + box.width <= width, `${selector} ${JSON.stringify(box)}`);
  };
  await phone.goto(`${url}/epics/${c}`);
  for (const width of [320, 390]) {
    await phone.setViewportSize({ width, height: 568 });
    await phone.emulateMedia({ colorScheme: width === 320 ? 'dark' : 'light' });
    await expectIdle(phone, c);
    await clearToasts(phone);
    await button(phone, c).tap();
    await prompt(phone, c).getByRole('button', { name: 'Delete' }).tap();
    const reply = await small.take(c);
    await expectPending(phone, c);
    await fits(`[data-epic-page="${c}"] [data-page-action="epic-delete"]`, width);
    await button(phone, c).tap({ force: true });
    await settled(phone);
    assert.equal(await phone.getByRole('alertdialog').count(), 0);
    await phone.getByRole('button', { name: 'All epics', exact: true }).tap();
    await row(phone, c).getByText('Deleting…').waitFor();
    await fits(`[data-epic-row="${c}"] [data-epic-row-deleting]`, width);
    if (width === 320) {
      await row(phone, d).locator('button').first().tap();
      await expectIdle(phone, d);
      reply.refuse(REFUSAL);
      await expectToast(phone, c);
      await go(phone, `/epics/${c}`);
    } else {
      reply.forward();
      await row(phone, c).waitFor({ state: 'detached' });
      await row(phone, d).waitFor();
    }
  }
  assert.deepEqual(small.requests, [c, c]);
  await phone.close();

  // The server's own refusal, held at the simulated Trash. Its socket can't settle meanwhile.
  await page.waitForURL(new RegExp(`/epics/${d}$`));
  await settled(page);
  await row(page, d).locator('button').first().focus();
  pass();
  if (trash) {
    const hold = path.join(trash, `hold-${d}`);
    writeFileSync(hold, '', { flag: 'wx' });
    try {
      await deleteByKey(d);
      await poll(() => existsSync(`${hold}.entered`), { timeout: 5000, message: 'Delete never reached Trash' });
      await expectPending(page, d);
      await row(page, d).getByText('Deleting…').waitFor();
      await page.keyboard.press('d');
      assert.equal(await page.getByRole('alertdialog').count(), 0);
    } finally {
      unlinkSync(hold);
    }
    await expectBanner(page, 'Simulated Trash refusal');
    await expectIdle(page, d);
    assert(await focusedRow(page, d));
  } else console.log('SKIP pending Delete held at Trash (requires simulated macOS Trash)');
  await deleteByKey(d);
  await row(page, d).waitFor({ state: 'detached' });
  assert.deepEqual(requests.slice(7), trash ? [d, d] : [d]);
  assert.deepEqual(errors, []);
  await page.close();
}
