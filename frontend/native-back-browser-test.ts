/** Run with `bun browser-test-stack.ts native-back-browser-test.ts`. */
// browser-test-stack: animations
// Repeated Back (the browser's own close requests) leaves the dialogs that stay
// open modal, and nothing typed reaches a terminal under them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserContextOptions, CDPSession, Locator, Page } from 'playwright';
import { hasFocus, launchBrowser, openSettingsSection, poll, settled, step, watchNotifications } from './browser-test-utils';
import type { TaskView } from './src/generated/protocol';
import type { NewRequest } from './src/lib/newItem';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-back-test-')));
const repo = path.join(parent, 'proj');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
git('add', '.');
git('commit', '-qm', 'Initial');

const headers = { Authorization: `Bearer ${token}` };
const capture = async (pane: string) => (await fetch(`${url}/api/panes/${pane}/capture`, { headers })).text();

/** Added to each page: holds chosen requests, drops sockets, and watches the dialogs. */
function instrument() {
  const w = window as any;
  const Original = window.WebSocket;
  const net = (w.net = {
    /** Message types to hold, and those held, each to send as it was or changed. */
    hold: [] as string[],
    held: [] as ((change?: (msg: any) => void) => void)[],
    /** Paths whose new sockets fail. */
    down: '',
    sockets: [] as WebSocket[],
    /** Terminal input sent, per pane socket. */
    typed: [] as string[],
    drop(paths: string) {
      net.down = paths;
      for (const socket of net.sockets) if (new URL(socket.url).pathname.startsWith(paths)) socket.close();
    },
  });
  w.WebSocket = class extends Original {
    constructor(to: string | URL, protocols?: string | string[]) {
      const { pathname } = new URL(to);
      super(net.down && pathname.startsWith(net.down) ? 'ws://127.0.0.1:9/' : to, protocols);
      net.sockets.push(this);
    }
    send(data: any) {
      if (typeof data !== 'string') {
        if (this.url.includes('/ws/pane/')) net.typed.push(new TextDecoder().decode(data));
        return super.send(data);
      }
      const msg = JSON.parse(data);
      if (!net.hold.includes(msg.action?.type ?? msg.type)) return super.send(data);
      net.held.push((change) => {
        change?.(msg);
        super.send(JSON.stringify(msg));
      });
    }
  };
  // Hidden from page scripts, Escape reaches the browser's close watcher, as Android's Back does.
  window.addEventListener('keydown', (e) => w.native && e.key === 'Escape' && e.stopImmediatePropagation(), true);

  const name = (el: Element | null | undefined) =>
    el && (el.getAttribute('aria-label') || el.querySelector('h1, h2')?.textContent);
  const shown = () => [...document.querySelectorAll('dialog')].filter((d) => getComputedStyle(d).display !== 'none');
  const stranded = () => shown().filter((d) => !d.matches(':modal'));
  // What a person could notice while a dialog stays open.
  w.seen = [];
  const note = (what: string) => w.watching && w.seen.push(what);
  const frame = () => {
    if (stranded().length) note(`a frame without a modal ${name(stranded()[0])}`);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  window.addEventListener('close', (e) => note(`close ${name(e.target as Element)}`), true);
  window.addEventListener('focusin', (e) => {
    if (!(e.target as Element).closest('dialog')) note(`focus on ${(e.target as Element).outerHTML.slice(0, 80)}`);
  });
  window.addEventListener('animationstart', (e) => {
    if (e.target instanceof HTMLDialogElement) note(`animation of ${name(e.target)}`);
  });
  /** As `settled` waits for animations, which needs a connection. */
  w.still = () =>
    !document
      .getAnimations()
      .some(
        ({ playState, timeline, effect }) =>
          playState === 'running' &&
          timeline instanceof DocumentTimeline &&
          effect?.getTiming().iterations !== Infinity,
      );
  w.look = () => {
    const at = document.activeElement;
    return {
      modal: shown()
        .filter((d) => d.matches(':modal'))
        .map(name)
        .sort(),
      toast: name(document.querySelector('[data-toast-id]')?.closest('dialog:modal')) ?? null,
      stranded: stranded().map(name),
      /** The dialog on top at the middle of the window. */
      top: name(document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('dialog')) ?? null,
      focus: name(at?.closest('dialog')) ?? null,
      field: at?.getAttribute('aria-label') ?? (at as HTMLElement | null)?.innerText?.split('\n')[0] ?? '',
      seen: w.seen,
    };
  };
}
type Look = {
  modal: string[];
  stranded: string[];
  top: string | null;
  focus: string | null;
  field: string;
  seen: string[];
};

const browser = await launchBrowser();
let storageState: BrowserContextOptions['storageState'];
const errors: string[] = [];

/** Runs `run` on a page of its own at `to`. */
async function on(
  to: string,
  run: (page: Page, cdp: Cdp) => Promise<unknown>,
  options: BrowserContextOptions = { viewport: { width: 1400, height: 1000 } },
) {
  const context = await browser.newContext({ ...options, storageState });
  await context.addInitScript(instrument);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}${to}`);
  if (!storageState) {
    await page.getByLabel('Access token').fill(token!);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
  }
  await page
    .locator(to === '/tasks' ? '[data-pages-view]' : '[data-pane-terminal]')
    .first()
    .waitFor();
  await settled(page);
  storageState ??= await context.storageState();
  await run(page, new Cdp(await context.newCDPSession(page)));
  await context.close();
}

/**
 * Drives a page without giving it input. Playwright's own evaluations count as
 * input, which would let the page refuse every Back.
 */
class Cdp {
  constructor(private session: CDPSession) {}
  async eval<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.session.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: false,
    });
    assert(!exceptionDetails, `${expression}: ${exceptionDetails?.exception?.description}`);
    return result.value as T;
  }
  look = () => this.eval<Look>('look()');
  until = (expression: string, timeout = 10_000) =>
    poll(() => this.eval<boolean>(`!!(${expression})`), { timeout, message: `never: ${expression}` });
  /** Presses the browser's Back, and lets it draw what came of it. */
  async back(page: Page) {
    await this.eval('native = true');
    await page.keyboard.press('Escape');
    await this.eval(
      'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(native = false))))',
    );
  }
  /** `count` Backs that wait behind a busy page, so nothing it schedules runs between them. */
  async backs(page: Page, count: number) {
    await this.eval('native = true');
    const busy = this.eval('for (const start = performance.now(); performance.now() - start < 100; );');
    await Promise.all([busy, ...Array.from({ length: count }, () => page.keyboard.press('Escape'))]);
    await this.eval(
      'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(native = false))))',
    );
  }
  /** `count` Backs that leave `modal` open and `top` over the rest, moving and redrawing nothing. */
  async stays(page: Page, modal: string[], top: string, count = 3) {
    const before = await this.look();
    assert.deepEqual(before.modal, [...modal].sort(), 'before Back');
    assert.equal(before.top, top, 'before Back');
    await this.eval('seen = [], watching = true');
    for (let i = 1; i <= count; i++) {
      await this.back(page);
      assert.deepEqual(await this.look(), before, `after Back ${i}`);
    }
    await this.backs(page, 3);
    assert.deepEqual(await this.look(), before, 'after three more at once');
    await this.eval('watching = false');
  }
  /** Sends what is held, after `change`. */
  release = (change = '') => this.eval(`net.hold = [], net.held.splice(0).forEach((send) => send(${change})), 0`);
}

const button = (scope: Locator | Page, name: string) => scope.getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const field = (page: Page, name: string) =>
  page.locator('dialog:modal').getByRole('textbox', { name }).filter({ visible: true });
const tasks = (page: Page) =>
  page.evaluate(async () => (await import('/src/state/store.tsx' as string)).useStore.getState().tasks) as Promise<
    TaskView[]
  >;
const openNew = async (page: Page, request: NewRequest = { kind: 'task' }) => {
  await page.evaluate(async (request) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().setNewRequested(request);
  }, request);
  await page.locator(`[data-new-dialog="${request.kind}"]`).waitFor();
  await settled(page);
};
const go = async (page: Page, to: string) => {
  await page.evaluate(async (to) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(to);
  }, to);
  await settled(page);
};
/** Presses a button, and waits until its request is held and the form busy. */
const submit = async (page: Page, cdp: Cdp, type: string, target: Locator) => {
  await cdp.eval(`net.hold = ['${type}'], 0`);
  await target.click();
  // The press leaves a tooltip over the dialog, which would be the top layer.
  await page.mouse.move(0, 0);
  await cdp.until(`net.held.length === 1 && !document.querySelector('[role="tooltip"]:popover-open')`);
  await target.and(page.locator('[aria-busy="true"]')).waitFor();
  await settled(page);
};
const refused = `(msg) => (msg.epic = 99999)`;
const paneOf = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return [...useStore.getState().terminals.keys()][0] as string;
  });
const terminalFocused = `document.activeElement?.closest('[data-pane-terminal]') && !document.activeElement.closest('dialog')`;
/** Types a line, and checks no terminal got it. */
const typeNowhere = async (page: Page, cdp: Cdp, pane: string, word: string) => {
  const before = await cdp.eval<number>('net.typed.length');
  await page.keyboard.type(`echo ${word}`);
  await page.keyboard.press('Enter');
  await cdp.eval('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
  assert.equal(await cdp.eval('net.typed.length'), before, `${word} was sent`);
  assert(!(await capture(pane)).includes(word), `${word} reached the pane`);
};
/** Types a line into the pane's terminal, which has focus. */
const typeInPane = async (page: Page, cdp: Cdp, pane: string, word: string) => {
  await cdp.until(terminalFocused);
  await page.keyboard.type(`echo ${word}`);
  await page.keyboard.press('Enter');
  await poll(async () => (await capture(pane)).split(word).length > 2, { message: `${word} never ran` });
};
const outage = async (cdp: Cdp, paths: string) => {
  await cdp.eval(`net.drop('${paths}')`);
  await cdp.until(`look().modal.includes('Connection lost')`);
  await cdp.until('still()');
};
const reconnect = async (page: Page, cdp: Cdp) => {
  await cdp.eval(`net.down = '', window.dispatchEvent(new Event('online'))`);
  await cdp.until(`!look().modal.includes('Connection lost') && __oodiTest.connected()`, 20_000);
  await settled(page);
};

try {
  await step('a busy New form stays modal, and its reply closes it once', () =>
    on('/tasks', async (page, cdp) => {
      await openNew(page);
      await field(page, 'Title').fill('Held');
      await field(page, 'Repository').fill(repo);
      const save = button(dialog(page, 'New task'), 'Save as draft');
      await submit(page, cdp, 'create_task', save);
      await cdp.stays(page, ['New task'], 'New task');
      // Refused, it keeps the input and stays modal.
      await cdp.release(refused);
      await page.getByText("Can't save the draft").waitFor();
      assert.equal(await field(page, 'Title').inputValue(), 'Held');
      assert.deepEqual((await cdp.look()).modal, ['New task']);
      await submit(page, cdp, 'create_task', save);
      await cdp.stays(page, ['New task'], 'New task');
      await cdp.release();
      await cdp.until('!look().modal.length');
      await settled(page);
      assert.equal((await tasks(page)).filter((t) => t.title === 'Held').length, 1);
      // The next opening is a normal one: the first Back closes it, once.
      await openNew(page);
      assert.equal(await field(page, 'Title').inputValue(), '');
      await cdp.eval('seen = [], watching = true');
      await cdp.back(page);
      await cdp.until('!look().modal.length');
      assert.deepEqual(
        (await cdp.look()).seen.filter((what) => what.startsWith('close')),
        ['close New task'],
      );
    }),
  );

  await step('so does a later opening, whichever way the earlier request ends', async () => {
    for (const kind of ['task', 'epic'] as const)
      for (const refuse of [false, true])
        await on('/tasks', async (page, cdp) => {
          const what = `${kind}, ${refuse ? 'refused' : 'created'}`;
          const title = `Earlier (${what})`;
          await openNew(page);
          await field(page, 'Title').fill(title);
          await field(page, 'Repository').fill(repo);
          await submit(page, cdp, 'create_task', button(dialog(page, 'New task'), 'Save as draft'));
          await go(page, '/s/0');
          await go(page, '/tasks');
          await openNew(page, { kind });
          if (kind === 'epic') await field(page, 'Title').fill('Beside it');
          const notices = await watchNotifications(page);
          await cdp.stays(page, [`New ${kind}`], `New ${kind}`);
          const { focus, field: focusedField } = await cdp.look();
          assert.equal(await cdp.eval('net.held.length'), 1, `${what}: one submission`);
          await cdp.release(refuse ? refused : '');
          await cdp.until(`!document.querySelector('[data-new-dialog] [aria-busy="true"]:not([role="combobox"])')`);
          await settled(page);
          const after = await cdp.look();
          assert.deepEqual(after.modal, [`New ${kind}`], what);
          assert.deepEqual([after.focus, after.field], [focus, focusedField], what);
          // Refused, only the form it isn't on needs telling.
          assert.deepEqual(
            (await notices.sent()).map((text) => text.replace(/Go back to the Task form.*/, '')),
            refuse ? (kind === 'epic' ? ["Couldn't save the draft"] : []) : [`Draft saved: ${title}`],
            what,
          );
          assert.equal(await notices.queued(), refuse && kind === 'task' ? 0 : 1, what);
          assert.equal(
            await field(page, 'Title').inputValue(),
            kind === 'epic' ? 'Beside it' : refuse ? title : '',
            what,
          );
          assert.equal((await tasks(page)).filter((t) => t.title === title).length, refuse ? 0 : 1, what);
          await cdp.back(page);
          await cdp.until('!look().modal.length');
        });
  });

  await step('a saved draft keeps unsaved edits', () =>
    on('/tasks', async (page, cdp) => {
      const { id } = (await tasks(page)).find((t) => t.title === 'Held')!;
      await go(page, `/tasks/${id}`);
      await button(page, 'Edit draft').click();
      const draft = dialog(page, `Draft T${id}`);
      await field(page, 'Title').fill('Edited');
      const save = button(draft, 'Save draft');
      await submit(page, cdp, 'update_draft', save);
      await cdp.stays(page, [`Draft T${id}`], `Draft T${id}`);
      await cdp.release('(msg) => (msg.action.epic = 99999)');
      await page.getByText("Can't save the draft").waitFor();
      assert.equal(await field(page, 'Title').inputValue(), 'Edited');
      assert.deepEqual((await cdp.look()).modal, [`Draft T${id}`]);
      await submit(page, cdp, 'update_draft', save);
      await cdp.release();
      await cdp.until('!look().modal.length');
      assert.equal((await tasks(page)).filter((t) => t.title === 'Edited').length, 1);
    }),
  );

  await step('Escape and a click between Backs still find a busy form', () =>
    on('/tasks', async (page, cdp) => {
      await openNew(page);
      await field(page, 'Title').fill('Controls');
      await field(page, 'Repository').fill(repo);
      await submit(page, cdp, 'create_task', button(dialog(page, 'New task'), 'Save as draft'));
      const before = await cdp.look();
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('Escape');
        assert.deepEqual(await cdp.look(), before, `Escape ${i + 1}`);
      }
      for (let i = 0; i < 3; i++) {
        await cdp.back(page);
        await dialog(page, 'New task').getByRole('heading', { name: 'New task' }).click();
        assert.deepEqual((await cdp.look()).modal, ['New task'], `Back ${i + 1} before a click`);
      }
      await cdp.release(refused);
      await page.getByText("Can't save the draft").waitFor();
      await page.keyboard.press('Escape');
      await cdp.until('!look().modal.length');
    }),
  );

  await step('Back and Escape close an open info tip before its form', () =>
    on('/tasks', async (page, cdp) => {
      await openNew(page);
      const about = dialog(page, 'New task')
        .getByRole('button', { name: /^About / })
        .first();
      const tip = page.locator('[role="tooltip"]:popover-open');
      await about.click();
      await tip.waitFor();
      await settled(page);
      assert(
        await tip.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        }),
        'the tip is on top',
      );
      await cdp.back(page);
      await tip.waitFor({ state: 'detached' });
      assert.deepEqual((await cdp.look()).modal, ['New task'], 'Back closes only the tip');
      await about.click();
      await tip.waitFor();
      await settled(page);
      await page.keyboard.press('Escape');
      await tip.waitFor({ state: 'detached' });
      assert.deepEqual((await cdp.look()).modal, ['New task'], 'Escape closes only the tip');
      await page.mouse.move(0, 0);
      await settled(page);
      await cdp.back(page);
      await cdp.until('!look().modal.length');
    }),
  );

  await step('Back closes an open menu before its dialog', () =>
    on('/tasks', async (page, cdp) => {
      const menu = `document.querySelector('[role="listbox"]:popover-open, :popover-open [role="listbox"]')`;
      const openMenu = async (picker: Locator) => {
        await picker.click();
        await cdp.until(menu);
        await page.mouse.move(0, 0);
        await settled(page);
      };
      await openNew(page);
      await openMenu(dialog(page, 'New task').getByRole('combobox', { name: 'Approval mode' }));
      await cdp.back(page);
      await cdp.until(`!${menu}`);
      assert.deepEqual((await cdp.look()).modal, ['New task'], 'only the menu closed');
      await cdp.back(page);
      await cdp.until('!look().modal.length');

      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setSettingsOpen(true);
      });
      const settings = dialog(page, 'Settings');
      await openSettingsSection(settings, 'General');
      await settings.getByRole('switch', { name: 'VS Code keys' }).click();
      await settings.getByText('1 pending change', { exact: true }).waitFor();
      await openMenu(settings.getByRole('combobox').first());
      await cdp.back(page);
      await cdp.until(`!${menu}`);
      assert.deepEqual((await cdp.look()).modal, ['Settings'], 'only the menu closed');
      for (const modal of ['Discard changes?,Settings', 'Settings', 'Discard changes?,Settings']) {
        await cdp.back(page);
        await cdp.until(`look().modal.join() === '${modal}' && still()`);
      }
      await button(page, 'Discard changes').click();
      await cdp.until('!look().modal.length');
    }),
  );

  await step('the connection dialog keeps input from a terminal that is still connected', async () => {
    for (const paths of ['/ws/control', '/ws/'])
      await on('/s/0', async (page, cdp) => {
        const word = paths === '/ws/' ? 'all' : 'control';
        const pane = await paneOf(page);
        await page.locator('[data-pane-terminal]').first().click();
        await typeInPane(page, cdp, pane, `${word}-before`);
        await outage(cdp, paths);
        await cdp.stays(page, ['Connection lost'], 'Connection lost');
        await typeNowhere(page, cdp, pane, `${word}-during`);
        await cdp.stays(page, ['Connection lost'], 'Connection lost');
        await reconnect(page, cdp);
        await typeInPane(page, cdp, pane, `${word}-after`);
        assert(!(await capture(pane)).includes(`${word}-during`), 'nor after reconnecting');
      });
  });

  await step('an outage over a form gives the form back', () =>
    on('/tasks', async (page, cdp) => {
      await openNew(page);
      await field(page, 'Title').fill('Through an outage');
      await outage(cdp, '/ws/control');
      await cdp.eval(`import('/src/lib/notifications.ts').then(({showNotification}) =>
        showNotification({message:'Over both dialogs', level:'info'}))`);
      await cdp.until("look().toast === 'Connection lost' && still()");
      await cdp.stays(page, ['Connection lost', 'New task'], 'Connection lost', 4);
      await cdp.until("!document.querySelector('[data-toast-id]')");
      assert.equal((await cdp.look()).focus, 'Connection lost');
      await reconnect(page, cdp);
      const { modal, top, focus } = await cdp.look();
      assert.deepEqual({ modal, top, focus }, { modal: ['New task'], top: 'New task', focus: 'New task' });
      await poll(() => hasFocus(field(page, 'Title')), { message: 'the title has no focus' });
      await page.keyboard.type('!');
      assert.equal(await field(page, 'Title').inputValue(), 'Through an outage!');
      await cdp.back(page);
      await cdp.until('!look().modal.length');
    }),
  );

  await step('a submission that fails under the connection dialog shows on its form only', () =>
    on('/tasks', async (page, cdp) => {
      const notices = await watchNotifications(page);
      let posts = 0;
      let refuse!: () => void;
      await page.route('**/api/epics', async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        posts++;
        await new Promise<void>((resolve) => (refuse = resolve));
        await route.fulfill({ status: 500, body: 'Not today' });
      });
      for (const kind of ['epic', 'task'] as const) {
        await openNew(page, { kind });
        await field(page, 'Title').fill(`Covered ${kind}`);
        const form = dialog(page, `New ${kind}`);
        const error = form.getByText(kind === 'epic' ? 'Not today' : "Can't save the draft");
        if (kind === 'epic') {
          await button(form, 'Create epic').click();
          await poll(() => posts === 1);
          await page.mouse.move(0, 0);
        } else {
          await field(page, 'Repository').fill(repo);
          await submit(page, cdp, 'create_task', button(form, 'Save as draft'));
        }
        // The outage itself answers a task: it's lost with the socket.
        await outage(cdp, '/ws/control');
        await cdp.stays(page, ['Connection lost', `New ${kind}`], 'Connection lost');
        if (kind === 'epic') refuse();
        await error.waitFor();
        await cdp.stays(page, ['Connection lost', `New ${kind}`], 'Connection lost');
        assert.equal((await cdp.look()).focus, 'Connection lost');
        await reconnect(page, cdp);
        const { modal, top, focus } = await cdp.look();
        assert.deepEqual({ modal, top, focus }, { modal: [`New ${kind}`], top: `New ${kind}`, focus: `New ${kind}` });
        await error.scrollIntoViewIfNeeded();
        assert(
          await error.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
          }),
          `${kind}: the error is covered`,
        );
        assert.equal(await field(page, 'Title').inputValue(), `Covered ${kind}`);
        assert.deepEqual([await notices.sent(), await notices.queued()], [[], 0], kind);
        await cdp.eval('net.hold = [], net.held = [], 0');
        await cdp.back(page);
        await cdp.until('!look().modal.length');
      }
      assert.equal(posts, 1);

      // Left first, a lost task is told once, as it may have been created.
      await openNew(page);
      await submit(page, cdp, 'create_task', button(dialog(page, 'New task'), 'Save as draft'));
      await go(page, '/s/0');
      await outage(cdp, '/ws/control');
      await cdp.until('!!document.querySelector("[data-toast-id]")');
      assert.equal((await cdp.look()).focus, 'Connection lost');
      await reconnect(page, cdp);
      const [lost, ...rest] = await notices.sent();
      assert.match(lost, /^No answer about saving the draft/);
      assert.deepEqual(rest, []);
      assert.equal(await notices.queued(), 1);
      assert.deepEqual((await cdp.look()).modal, []);
      await go(page, '/tasks');
      await openNew(page);
      await page.getByText("Can't save the draft").waitFor();
      assert.deepEqual([await notices.sent(), await notices.queued()], [[], 0]);
    }),
  );

  await step('a popup keeps its input, also under the connection dialog', () =>
    on('/s/0', async (page, cdp) => {
      const pane = await paneOf(page);
      const run = `clear; "$OODI_BIN" popup -T Ask sh -c 'while read -r line; do echo "got $line"; done'`;
      await page.request.post(`${url}/api/panes/${pane}/input`, { data: { text: run, keys: ['Enter'] } });
      const popup = page.locator('[data-popup]');
      const popupFocused = `document.activeElement?.closest('[data-popup] [data-pane-terminal]')`;
      const answers = async (word: string) => {
        await cdp.until(popupFocused);
        await page.keyboard.type(word);
        await page.keyboard.press('Enter');
        await poll(async () => (await popup.innerText()).includes(`got ${word}`), { message: `${word} never read` });
        assert(!(await capture(pane)).includes(word), `${word} reached the pane underneath`);
      };
      await popup.waitFor();
      await cdp.until(popupFocused);
      await settled(page);
      await cdp.stays(page, ['Ask'], 'Ask');
      await answers('first');
      await outage(cdp, '/ws/control');
      await cdp.stays(page, ['Ask', 'Connection lost'], 'Connection lost', 4);
      await typeNowhere(page, cdp, pane, 'covered');
      assert(!(await popup.innerText()).includes('covered'));
      await reconnect(page, cdp);
      assert.equal((await cdp.look()).top, 'Ask');
      await answers('second');
      await button(popup, 'Close popup').click();
      await popup.waitFor({ state: 'detached' });
      await typeInPane(page, cdp, pane, 'uncovered');
    }),
  );

  const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
  for (const [name, options] of [
    ['compact', phone],
    ['wide', undefined],
    // One request can then also reach the popup, which must not get ahead of the prompt.
    ['wide over a popup', undefined],
  ] as const)
    await step(`Settings (${name}) and its discard prompt answer every Back`, () =>
      on(
        '/s/0',
        async (page, cdp) => {
          const under = name === 'wide over a popup' ? 'Under' : '';
          if (under) {
            const pane = await paneOf(page);
            const data = { text: `"$OODI_BIN" popup -T ${under} cat`, keys: ['Enter'] };
            await page.request.post(`${url}/api/panes/${pane}/input`, { data });
            await dialog(page, under)
              .or(page.getByRole('alertdialog', { name: under }))
              .waitFor();
            await cdp.until(`document.activeElement?.closest('[data-popup] [data-pane-terminal]')`);
          }
          const settings = dialog(page, 'Settings');
          const alert = page.getByRole('alertdialog', { name: 'Discard changes?' });
          await page.evaluate(async () => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            useStore.getState().setSettingsOpen(true);
          });
          await settings.waitFor();
          await openSettingsSection(settings, 'General');
          const setting = settings.getByRole('switch', { name: options ? 'Animations' : 'VS Code keys' });
          const was = await setting.isChecked();
          await setting.click();
          await settings.getByText('1 pending change', { exact: true }).waitFor();
          await page.mouse.move(0, 0);
          await settled(page);
          const modal = (...names: string[]) =>
            `look().modal.join() === '${[...names, ...(under ? [under] : [])].join()}'`;
          const only = `${modal('Settings')} && look().focus === 'Settings'`;
          const asked = `${modal('Discard changes?', 'Settings')} && look().top === 'Discard changes?' && look().focus === 'Discard changes?'`;
          const back = async (then: string) => {
            await cdp.back(page);
            await cdp.until(`${then} && still()`);
          };
          if (options) {
            // Up to the list first.
            await back(`${only} && document.activeElement.dataset.tabValue === 'general'`);
          }
          for (let i = 0; i < 3; i++) {
            await back(asked);
            await back(only);
          }
          // At once, each still counts. A phone's prompt ignores Back while it fades out.
          for (const [count, then] of [
            [2, only],
            [1, asked],
            ...(options
              ? []
              : ([
                  [2, asked],
                  [3, only],
                  [3, asked],
                ] as const)),
            [1, only],
          ] as const) {
            await cdp.backs(page, count);
            await cdp.until(`${then} && still()`);
          }
          // Its Close still asks. The wide layout has another in the footer.
          await settings
            .getByRole('button', { name: options ? /^Back to / : 'Close' })
            .first()
            .click();
          await button(alert, 'Keep editing').click();
          await alert.waitFor({ state: 'hidden' });
          await settings.getByText('1 pending change', { exact: true }).waitFor();
          if (options) await openSettingsSection(settings, 'General');
          assert.equal(await setting.isChecked(), !was);
          if (options) await back(only);
          await back(asked);
          await button(alert, 'Discard changes').click();
          await cdp.until(`look().modal.join() === '${under}'`);
          assert.deepEqual((await cdp.look()).stranded, []);
          if (under) await button(page, 'Close popup').click();
        },
        options,
      ),
    );

  await step('a commit and a new file stay modal over the file browser while busy', () =>
    on('/s/0', async (page, cdp) => {
      const pane = await paneOf(page);
      const browse = (mode: 'files' | 'git') =>
        page.evaluate(
          async ({ pane, repo, mode }) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            useStore.getState().setFileBrowserOpen(true, repo, pane, mode);
          },
          { pane, repo, mode },
        );
      writeFileSync(path.join(repo, 'README.md'), '# Changed\n');
      git('add', '.');
      await browse('git');
      await dialog(page, 'Git').getByText('README.md').first().waitFor();
      await settled(page);
      await page.keyboard.press('c');
      const commit = dialog(page, 'Commit staged changes');
      await commit.getByRole('textbox', { name: /^Subject/ }).fill('Held commit');
      await submit(page, cdp, 'git_commit', button(commit, 'Commit'));
      await cdp.stays(page, ['Commit staged changes', 'Git'], 'Commit staged changes', 4);
      await cdp.release();
      await commit.waitFor({ state: 'hidden' });
      await settled(page);
      assert.deepEqual((await cdp.look()).modal, ['Git']);
      assert.equal(git('log', '--format=%s').trim(), 'Held commit\nInitial');
      await button(page, 'Close file browser').click();
      await cdp.until('!look().modal.length');

      await browse('files');
      await dialog(page, 'Files').getByText('README.md').first().waitFor();
      await settled(page);
      await page.keyboard.press('a');
      const create = dialog(page, 'New file or folder');
      const file = create.getByRole('textbox', { name: 'Name' });
      await file.fill('README.md');
      await submit(page, cdp, 'create_entry', button(create, 'Create'));
      await cdp.stays(page, ['Files', 'New file or folder'], 'New file or folder', 4);
      // Refused, as it exists.
      await cdp.release();
      await create.getByRole('alert').waitFor();
      assert.equal(await file.inputValue(), 'README.md');
      assert.deepEqual((await cdp.look()).modal, ['Files', 'New file or folder']);
      await page.keyboard.press('Escape');
      await create.waitFor({ state: 'hidden' });
      assert.deepEqual((await cdp.look()).modal, ['Files']);
    }),
  );

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
console.log('Native Back browser tests passed.');
process.exit(0);
