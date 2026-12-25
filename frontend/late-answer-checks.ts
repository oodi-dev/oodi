/** A form that was closed while its request ran still says that the request failed, in a toast. */
import assert from 'node:assert/strict';
import { type Browser, type Page, webkit, type WebSocketRoute } from 'playwright';
import { launchBrowser, openSettingsSection, poll, settled, signIn, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const api = async <T>(route: string, body?: object): Promise<T> => {
  const response = await fetch(`${url}/api${route}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  assert(response.ok, `${route}: ${response.status}`);
  // An action has no answer.
  return JSON.parse((await response.text()) || 'null') as T;
};

type Dialog = ReturnType<Page['getByRole']>;
const toasts = (page: Page) => page.locator('[data-toast-id]');
const dismiss = (page: Page) =>
  page.evaluate(async () => (await import('/src/lib/notifications.ts' as string)).dismissAllNotifications());
const go = async (page: Page, pathname: string) => {
  await page.evaluate(async (pathname) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(pathname);
  }, pathname);
  await page.waitForURL(url + pathname);
  await settled(page);
};

const STAGE = { reviewer: null, fixer: 'reviewer' };

/** What the test answers itself. */
const HELD = ['add_stages', 'new_doc', 'open_doc', 'save_task_profile'] as const;
type Held = (typeof HELD)[number];

/** Holds those requests on the page's control socket. */
async function intercept(page: Page) {
  let socket: WebSocketRoute;
  const held: { id: string; type: Held }[] = [];
  await page.routeWebSocket(/\/ws\/control/, (route) => {
    socket = route;
    const server = route.connectToServer();
    route.onMessage((message) => {
      const request = JSON.parse(String(message));
      const type = HELD.find((type) => [request.type, request.action?.type].includes(type));
      if (type) held.push({ id: request.request_id, type });
      else server.send(message);
    });
  });
  const waiting = (type: Held) => held.filter((request) => request.type === type).length;
  return {
    waiting,
    sent: (type: Held, count = 1) =>
      poll(() => waiting(type) === count, { message: `${count} of ${type} were never sent` }),
    /** Answers the oldest `count`. */
    answer: async (error: string | null, count = held.length) => {
      for (const { id: request_id } of held.splice(0, count))
        socket.send(JSON.stringify({ type: 'command_result', request_id, error }));
      await settled(page);
    },
    lose: async () => {
      held.length = 0;
      await socket.close();
      await settled(page);
    },
  };
}

/** On pages of its own, with tasks and an epic of its own. */
export async function lateAnswerChecks(chromium: Browser) {
  const ids: number[] = [];
  for (const title of ['One', 'Two']) {
    const task = { title, body: 'Do it.', repo: `/nonexistent/${title}`, implementer: { cli: 'claude' } };
    ids.push((await api<{ id: number }>('/tasks', task)).id);
  }
  const { id: full } = await api<{ id: number }>('/tasks', {
    title: 'Seven stages',
    body: 'Do it.',
    repo: '/nonexistent/seven',
    implementer: { cli: 'claude' },
    stages: Array(7).fill(STAGE),
  });
  const { id: epic } = await api<{ id: number }>('/epics', { title: 'Docs' });
  for (const name of ['Earlier', 'Later'])
    await api('/task-profiles', {
      name,
      implementer: { cli: 'claude' },
      stages: [],
      outcome: { type: 'pull_request' },
    });
  // Their repositories are missing, so they wait for the user, where stages can still be added.
  for (const id of [...ids, full])
    await poll(async () => (await api<{ attention: object | null }>(`/tasks/${id}`)).attention, {
      timeout: 30_000,
      message: `T${id} never failed its setup`,
    });

  const errors: string[] = [];
  const loaded = (page: Page) =>
    waitForAsync(
      page,
      async ({ task, epic }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { tasks, epics } = useStore.getState();
        return [tasks, epics].every((list, i) => list.some((item: { id: number }) => item.id === [task, epic][i]));
      },
      { task: ids[1], epic },
    );
  const context = await chromium.newContext({ viewport: { width: 1200, height: 900 } });
  const safari = await launchBrowser(webkit);
  try {
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    const control = await intercept(page);
    await signIn(page, url);
    await loaded(page);

    const openReview = async (id: number) => {
      await page.locator(`[data-task-detail="${id}"]`).getByRole('button', { name: 'Add review' }).click();
      const review = page.getByRole('dialog', { name: `Add a review stage to task T${id}` });
      await review.waitFor();
      await settled(page);
      return review;
    };
    const sendReview = async (id: number) => {
      const review = await openReview(id);
      await review.getByRole('button', { name: 'Add stage' }).click();
      await control.sent('add_stages');
      return review;
    };
    /** Closes what asked, answers it, and expects exactly this toast. */
    const expectToast = async (
      close: () => Promise<void>,
      answer: () => Promise<void>,
      title: string,
      body: string,
    ) => {
      await close();
      assert.equal(await toasts(page).count(), 0);
      await answer();
      await toasts(page).filter({ hasText: title }).filter({ hasText: body }).waitFor();
      assert.equal(await toasts(page).count(), 1);
      await dismiss(page);
    };
    const escape = (dialog: Dialog) => async () => {
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    };
    const refuse = () => control.answer('Refused.');
    const LOST = 'It may still have gone through.';

    await go(page, `/tasks/${ids[0]}`);
    await step('an open Add review says it was refused, without a toast', async () => {
      const review = await sendReview(ids[0]);
      await refuse();
      await review.getByRole('alert').filter({ hasText: 'Refused.' }).waitFor();
      assert.equal(await toasts(page).count(), 0);
      await escape(review)();
    });
    await step('a closed Add review says that the review was not added', async () => {
      const review = await sendReview(ids[0]);
      await expectToast(escape(review), refuse, `Couldn't add a review to T${ids[0]}`, 'Refused.');
    });
    await step('a closed Add review says that the connection was lost', async () => {
      const review = await sendReview(ids[0]);
      await expectToast(
        escape(review),
        control.lose,
        `Connection lost while trying to add a review to T${ids[0]}`,
        LOST,
      );
    });
    await step("a late answer leaves another task's Add review alone", async () => {
      for (const answer of ['Refused.', null]) {
        await escape(await sendReview(ids[0]))();
        await go(page, `/tasks/${ids[1]}`);
        const other = await openReview(ids[1]);
        await control.answer(answer);
        assert(await other.isVisible(), 'the other dialog stays open');
        assert.equal(await other.getByRole('alert').count(), 0);
        const said = toasts(page).filter({ hasText: `Couldn't add a review to T${ids[0]}` });
        if (answer) await said.waitFor();
        else assert.equal(await toasts(page).count(), 0);
        await dismiss(page);
        await escape(other)();
        await go(page, `/tasks/${ids[0]}`);
      }
    });

    await step('two tasks have a review on the way, each once', async () => {
      const [one, two] = ids;
      const submitIn = (review: Dialog) => review.getByRole('button', { name: 'Add stage' });
      const busy = async (review: Dialog) => (await submitIn(review).getAttribute('aria-busy')) === 'true';
      await escape(await sendReview(one))();
      await go(page, `/tasks/${two}`);
      const second = await openReview(two);
      await submitIn(second).click();
      await control.sent('add_stages', 2);
      await escape(second)();

      await go(page, `/tasks/${one}`);
      const first = await openReview(one);
      assert(await busy(first), `T${one} is still adding its review`);
      await submitIn(first).click({ force: true });
      await page.keyboard.press('ControlOrMeta+Enter');
      await settled(page);
      assert.equal(control.waiting('add_stages'), 2, 'nothing is sent twice');
      await control.answer(null, 1);
      assert(await first.isVisible(), 'the reopened dialog stays open');
      assert(!(await busy(first)), `T${one} can have another review`);
      await escape(first)();

      await go(page, `/tasks/${two}`);
      await openReview(two);
      assert(await busy(second), `T${two} is still adding its review`);
      await control.answer(null);
      assert(!(await busy(second)));
      await escape(second)();
      assert.equal(await toasts(page).count(), 0);
      await go(page, `/tasks/${one}`);
    });

    await step('a closed New doc says that the doc was not created', async () => {
      await go(page, `/epics/${epic}`);
      await page.getByRole('tab', { name: 'Docs' }).click();
      const form = page.getByRole('dialog', { name: 'New doc' });
      for (const [answer, title, body] of [
        [refuse, "Couldn't create design.md", 'Refused.'],
        [control.lose, 'Connection lost while trying to create design.md', LOST],
      ] as const) {
        await page.getByRole('button', { name: 'New doc', exact: true }).click();
        await form.getByRole('textbox', { name: 'Path' }).fill('design');
        await form.getByRole('button', { name: 'Create and edit' }).click();
        await control.sent('new_doc');
        await expectToast(escape(form), answer, title, body);
      }
    });

    await step('a doc created late opens no editor', async () => {
      const form = page.getByRole('dialog', { name: 'New doc' });
      const path = form.getByRole('textbox', { name: 'Path' });
      const history = page.getByRole('tab', { name: 'History' });
      const open = () => page.getByRole('button', { name: 'New doc', exact: true }).click();
      const create = async () => {
        await open();
        await path.fill('one');
        await form.getByRole('button', { name: 'Create and edit' }).click();
        await control.sent('new_doc');
      };
      await create();
      await escape(form)();
      await open();
      await path.fill('two');
      await control.answer(null);
      assert.equal(control.waiting('open_doc'), 0);
      assert.equal(await path.inputValue(), 'two');
      await escape(form)();

      await create();
      await escape(form)();
      await history.click();
      await control.answer(null);
      assert.equal(control.waiting('open_doc'), 0);
      assert.equal(await history.getAttribute('aria-selected'), 'true');

      // Still open, it does.
      await page.getByRole('tab', { name: 'Docs' }).click();
      await create();
      await control.answer(null);
      await form.waitFor({ state: 'hidden' });
      await control.sent('open_doc');
      await control.answer('Not now.');
      await dismiss(page);
    });

    await step('a closed Save as profile says that the profile was not saved', async () => {
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setNewRequested({ kind: 'task' });
      });
      const form = page.locator('[data-new-form="task"]');
      const naming = page.getByRole('dialog', { name: 'Save as profile' });
      for (const [answer, title, body] of [
        [refuse, "Couldn't save the task profile Quick", 'Refused.'],
        [control.lose, 'Connection lost while trying to save the task profile Quick', LOST],
      ] as const) {
        await form.getByRole('button', { name: 'Save as profile' }).click();
        await naming.getByRole('textbox', { name: 'Profile name' }).fill('Quick');
        await naming.getByRole('button', { name: 'Save', exact: true }).click();
        await control.sent('save_task_profile');
        await expectToast(escape(naming), answer, title, body);
      }

      // Saved late, it leaves the profile picked since alone.
      const picker = form.getByRole('combobox', { name: 'Profile' });
      for (const [closed, picked] of [
        [true, 'Later'],
        [false, 'Earlier'],
      ] as const) {
        await picker.click();
        await page.getByRole('option', { name: 'Later' }).click();
        await form.getByRole('button', { name: 'Save as profile' }).click();
        await naming.getByRole('textbox', { name: 'Profile name' }).fill('Earlier');
        await naming
          .getByRole('button', { name: 'Save', exact: true })
          .or(naming.getByRole('button', { name: 'Replace' }))
          .click();
        await control.sent('save_task_profile');
        if (closed) await escape(naming)();
        await control.answer(null);
        await toasts(page).filter({ hasText: 'Task profile saved: Earlier' }).waitFor();
        await poll(async () => (await picker.textContent())?.includes(picked), { message: `${picked} is picked` });
        await dismiss(page);
      }
      await page.keyboard.press('Escape');
      await form.waitFor({ state: 'hidden' });
    });

    await step('closed Settings say that a passkey was not removed', async () => {
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const now = Math.floor(Date.now() / 1000);
        useStore.getState().setConnect({
          hostname: 'laptop.test',
          public_url: 'https://laptop.test',
          relay: 'relay.test',
          tunnel: { state: 'up' },
          certificate: { issuer: 'Test CA', self_signed: false, not_after: now + 86400 },
          acme: { directory: "Let's Encrypt", error: null, renews_at: now + 3600, stopped: false },
          passkeys: [{ id: 'one', label: 'Laptop', created: now, last_used: now }],
        });
        useStore.getState().setSettingsOpen(true);
      });
      const settings = page.getByRole('dialog', { name: 'Settings' });
      await openSettingsSection(settings, 'Connect');
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let asked = false;
      await page.route('**/api/connect/passkeys/one', async (route) => {
        asked = true;
        await held;
        await route.fulfill({ status: 500, body: 'Refused.' });
      });
      await settings.getByRole('button', { name: /^Remove/ }).click();
      const confirm = page.getByRole('alertdialog');
      await confirm.getByRole('button', { name: 'Remove passkey' }).click();
      await poll(() => asked);
      const close = async () => {
        await escape(confirm)();
        await escape(settings)();
      };
      await expectToast(close, async () => release(), "Couldn't remove the passkey", 'Refused.');
    });

    await step("a phone's closed Add review says that the review was not added", async () => {
      const phone = await safari.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      phone.on('pageerror', (error) => errors.push(error.message));
      const control = await intercept(phone);
      await signIn(phone, url);
      await loaded(phone);
      await go(phone, `/tasks/${ids[0]}`);
      await phone.locator('[data-phone-page]').getByRole('button', { name: 'More actions' }).tap();
      await phone.getByRole('menuitem', { name: 'Add review' }).tap();
      const review = phone.getByRole('dialog', { name: `Add a review stage to task T${ids[0]}` });
      await review.waitFor();
      await settled(phone);
      await review.getByRole('button', { name: 'Add stage' }).tap();
      await control.sent('add_stages');
      await phone.goBack();
      await review.waitFor({ state: 'hidden' });
      await control.answer('Refused.');
      await toasts(phone)
        .filter({ hasText: `Couldn't add a review to T${ids[0]}` })
        .filter({ hasText: 'Refused.' })
        .waitFor();
      assert.equal(await toasts(phone).count(), 1);

      await dismiss(phone);
      for (const viewport of [
        { width: 320, height: 568 },
        { width: 844, height: 390 },
      ]) {
        await phone.setViewportSize(viewport);
        await settled(phone);
        await phone.locator('[data-phone-page]').getByRole('button', { name: 'More actions' }).tap();
        await phone.getByRole('menuitem', { name: 'Add review' }).tap();
        await review.waitFor();
        await settled(phone);
        const alert = review.getByRole('alert').filter({ hasText: 'Refused.' });
        // The second time, scrolled away from the first.
        for (let time = 0; time < 2; time++) {
          await review.getByRole('combobox').first().scrollIntoViewIfNeeded();
          await review.getByRole('button', { name: 'Add stage' }).tap();
          await control.sent('add_stages');
          await control.answer('Refused.');
          await alert.waitFor();
          await settled(phone);
          const shown = await alert.evaluate((alert) => {
            const footer = alert.closest('[role="dialog"], dialog')!.querySelector('footer')!;
            const { top, bottom } = alert.getBoundingClientRect();
            return { top, bottom, footer: footer.getBoundingClientRect().top };
          });
          assert(shown.top >= 0 && shown.bottom <= shown.footer + 1, JSON.stringify({ viewport, time, shown }));
        }
        await phone.goBack();
        await review.waitFor({ state: 'hidden' });
      }
    });

    await step("a phone's Add review stays closed after the last stage a task can have", async () => {
      const phone = await safari.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      phone.on('pageerror', (error) => errors.push(error.message));
      const control = await intercept(phone);
      await signIn(phone, url);
      await loaded(phone);
      await go(phone, `/tasks/${full}`);
      const actions = phone.locator('[data-phone-page]').getByRole('button', { name: 'More actions' });
      const item = phone.getByRole('menuitem', { name: 'Add review' });
      const review = phone.getByRole('dialog', { name: `Add a review stage to task T${full}` });
      await actions.tap();
      await item.tap();
      await review.waitFor();
      await settled(phone);
      await review.getByRole('button', { name: 'Add stage' }).tap();
      await control.sent('add_stages');
      // The page hears of the stage before the answer.
      await api(`/tasks/${full}/action`, { type: 'add_stages', stages: [STAGE] });
      await review.waitFor({ state: 'hidden' });
      await control.answer(null);
      await poll(() => phone.evaluate(() => !history.state?.usr?.level), { message: 'Back would only close it' });

      const { stages } = await api<{ stages: object[] }>(`/tasks/${full}`);
      await api(`/tasks/${full}/action`, {
        type: 'remove_stage',
        index: stages.length - 1,
        stage: stages.at(-1),
        stages: stages.length,
      });
      // Offered again, once the page has heard of it.
      await poll(async () => {
        await actions.tap();
        await phone.getByRole('menu').waitFor();
        if (await item.isVisible()) return true;
        await phone.goBack();
        await phone.getByRole('menu').waitFor({ state: 'hidden' });
        return false;
      });
      assert.equal(await review.count(), 0);
    });
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([context.close(), safari.close()]);
  }
}
