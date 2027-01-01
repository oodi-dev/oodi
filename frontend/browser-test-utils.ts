import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  chromium,
  webkit,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type BrowserType,
  type LaunchOptions,
  type Locator,
  type Page,
} from 'playwright';
import { passLine } from './browser-test-output';
import type { ProviderChange } from './test-sso-provider';
import { contrastRatio } from './src/ui/color';

/** The backend under test, for running its CLI or another server. */
export function testBinary() {
  assert(process.env.OODI_TEST_BINARY, 'OODI_TEST_BINARY is required (run through browser-test-stack.ts)');
  return process.env.OODI_TEST_BINARY;
}

/** Open an MCP session and read JSON results, with auth per request. */
export async function mcpClient(url: string, auth: Record<string, string>) {
  let session: string | null = null;
  let id = 0;
  const rpc = async (body: object, headers = auth) => {
    // Vite doesn't proxy /mcp.
    const response = await fetch(`${process.env.OODI_TEST_BACKEND_URL ?? url}/mcp`, {
      method: 'POST',
      headers: {
        ...headers,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        ...(session ? { 'mcp-session-id': session } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    });
    assert(response.ok, `mcp: ${response.status}`);
    session ??= response.headers.get('mcp-session-id');
    const text = await response.text();
    const data = text.split('\n').find((line) => line.startsWith('data:') && line.length > 6);
    return data ? JSON.parse(data.slice(5)).result : null;
  };
  await rpc({
    id: ++id,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
  });
  assert(session, 'no MCP session');
  await rpc({ method: 'notifications/initialized' });
  return {
    list: async () => (await rpc({ id: ++id, method: 'tools/list' })).tools,
    call: async (name: string, args: object, headers = auth) => {
      const result = await rpc({ id: ++id, method: 'tools/call', params: { name, arguments: args } }, headers);
      assert(result && !result.isError, `MCP tool failed: ${name}`);
      return JSON.parse(result.content[0].text);
    },
  };
}

/** Signs `page` in with the stack's token at `url`, where it stays. */
export async function signIn(page: Page, url: string) {
  await page.goto(url);
  await page.getByLabel('Access token').fill(process.env.OODI_AUTH_TOKEN!);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#access-token'));
}

/**
 * Poll `predicate` in the page until it returns a truthy value.
 * `page.waitForFunction` treats a returned Promise as truthy, so it can't wait
 * on async predicates (e.g. ones that import app modules). Errors, including
 * those from navigations replacing the page context, count as falsy.
 */
export async function waitForAsync<Arg, R>(
  page: Page,
  predicate: (arg: Arg) => Promise<R> | R,
  arg?: Arg,
  timeout = 30_000,
): Promise<R> {
  const deadline = Date.now() + timeout;
  let lastError: unknown;
  for (;;) {
    try {
      const value = (await page.evaluate(predicate as any, arg)) as R;
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `waitForAsync timed out after ${timeout}ms${lastError ? ` (last error: ${lastError})` : ''}: ${predicate}`,
      );
    }
    await page.waitForTimeout(50);
  }
}

/**
 * Poll `predicate` in the test process until it returns a truthy value, for
 * conditions outside the page (files, REST replies, logs). The one sleep loop
 * the browser test lint (`scripts/lint-browser-tests.ts`) allows.
 */
export async function poll<R>(
  predicate: () => Promise<R> | R,
  {
    timeout = 10_000,
    interval = 50,
    message,
  }: { timeout?: number; interval?: number; message?: string | (() => string) } = {},
): Promise<R> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline)
      throw new Error(
        `poll timed out after ${timeout}ms: ${(typeof message === 'function' ? message() : message) ?? predicate}`,
      );
    await Bun.sleep(interval);
  }
}

type TestHook = {
  connected(): boolean;
  request(msg: { type: string; [key: string]: unknown }): Promise<string | null>;
};

/** Show an epic whose planner is an existing pane: where a tablet has an agent among a page's details. */
export async function showAgentEpic(page: Page, id: number, pane: string) {
  await page.evaluate(
    async ({ id, pane }) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const now = Date.now() / 1000;
      const epic = {
        id, title: `An agent on a tablet ${id}`, state: 'open', dir: null, head: null, docs: [], tokens: 0,
        planner_pane: pane, repo: '/r', planner_starts: false, planner_agent: null, planner: null, by_reference: [],
        created_at: now - 120, closed_at: null, compaction: null, compactions: 0, owner: null,
      };
      const workspace = {
        id, title: `Planner ${id}`, repo: '/r', repo_root: '/r', repo_name: 'r', base: 'main',
        base_commit: 'abc', branch: `ws-${id}`, requested_branch: null, detached: false, own_branch: true,
        worktree: `/r-ws-${id}`, session_id: null, created_session: false, window_id: null, shell_pane: null,
        owner: { epic: id }, phase: 'active', error: null, created_at: now - 120, cleaned_up_at: null, quiet_since: null,
        agent: {
          interface: 'terminal', cli: 'claude', model: null, effort: null, prompt: 'Its prompt.', pane_id: pane,
          chat_id: null, error: null, launched_at: now - 60,
        },
        git: null, missing: false,
      };
      const state = useStore.getState();
      const others = <T extends { id: number }>(items: T[]) => items.filter((item) => item.id !== id);
      useStore.setState({
        epics: [...others(state.epics), epic],
        workspaces: [...others(state.workspaces), workspace],
        epicsLoaded: true,
        workspacesLoaded: true,
      });
      state.navigateFn(`/epics/${id}`);
    },
    { id, pane },
  );
  await page.waitForURL(new RegExp(`/epics/${id}$`));
  await page.locator(`[data-task-agent="${pane}"]`).waitFor();
  await settled(page);
}

/** Whether a path shows a page (Tasks, Epics…), not a window. */
export const isPagePath = (path: string) => /^\/(needs-you|epics|tasks|workspaces|live|usage|resources|recent-windows)(\/|$)/.test(path);

/**
 * Wait until the page has caught up and stopped moving: every command it sent
 * has its result, and every broadcast before them is applied (a ping on its
 * control socket, whose result the server sends after them), React has
 * committed, and no finite, time-based animation runs. Use after an action, a REST call,
 * or an `update_config` command, instead of a sleep. `writeConfig` reloads
 * through the file watcher, later: wait for the config field in the store.
 */
export async function settled(page: Page, timeout = 30_000) {
  await waitForAsync(
    page,
    async () => {
      const hook = (window as unknown as { __oodiTest?: TestHook }).__oodiTest;
      // Requests on a closed socket fail with a toast.
      if (!hook?.connected()) return false;
      const answered = await Promise.race([
        hook.request({ type: 'ping' }).then((error) => error === null),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
      ]);
      if (!answered) return false;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      // Endless and scroll-driven ones never finish.
      return !document
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === 'running' &&
            animation.timeline instanceof DocumentTimeline &&
            animation.effect?.getTiming().iterations !== Infinity,
        );
    },
    undefined,
    timeout,
  );
}

/** Buttons that aren't actions anywhere: info tips, form fields, and what an agent's terminal, chat, or an editor holds. */
const NOT_ACTIONS = [
  'button[aria-label^="About "]',
  '[role="combobox"]',
  // Selectors' triggers.
  'button[aria-haspopup="listbox"]',
  'button[aria-haspopup="dialog"]',
  '[role="switch"]',
  '[data-page-filter] button',
  '[data-task-agent] button',
  '[data-page-editor] button',
  // The dependency picker is a field: Tab reaches each row's Don't wait for, which Enter presses, as in forms.
  '[data-task-dependency-rows] button',
  // A timeline's segment bars scroll to their step and hold its times' tooltip: the pointer's way to what keys
  // reach by scrolling the detail (the epic's keys.md).
  '[data-timeline-segment]',
  // A narrow live tile's actions menu: its items are the tile's actions, each with its key.
  '[data-page-actions]',
];

/**
 * Assert that every visible button in the pages' shown page carries
 * `data-page-action` (on itself or the row around it) naming an action in
 * the page's key table (`lib/pageKeys.ts`, through the test hook), so every
 * button has a key. Buttons matching `exempt` (CSS selectors), and those
 * that are never actions, are skipped. Returns the actions found.
 */
export async function expectActionKeys(page: Page, { exempt = [] }: { exempt?: string[] } = {}) {
  const result = await page.evaluate(
    (skip) => {
      const table = (window as { __oodiPageKeys?: () => { action: string }[] | null }).__oodiPageKeys?.();
      if (!table) return { error: 'the shown page has no key table' };
      const actions = new Set(table.map((entry) => entry.action));
      const panel = [...document.querySelectorAll<HTMLElement>('[data-pages-view] [data-tab-panel]')].find((el) =>
        el.checkVisibility(),
      );
      if (!panel) return { error: 'no page is shown' };
      const found = new Set<string>();
      const problems: string[] = [];
      for (const button of panel.querySelectorAll<HTMLElement>('button, [role="button"]')) {
        if (!button.checkVisibility() || skip.some((selector) => button.matches(selector))) continue;
        const name = button.getAttribute('aria-label') || button.textContent?.trim() || button.outerHTML.slice(0, 80);
        const action = button.closest('[data-page-action]')?.getAttribute('data-page-action');
        if (!action) problems.push(`"${name}" has no data-page-action`);
        else if (!actions.has(action)) problems.push(`"${name}"'s action ${action} isn't in the page's key table`);
        else found.add(action);
      }
      return { problems, found: [...found] };
    },
    [...NOT_ACTIONS, ...exempt],
  );
  if ('error' in result) throw new Error(`expectActionKeys: ${result.error}`);
  if (result.problems.length) throw new Error(`expectActionKeys:\n${result.problems.join('\n')}`);
  return result.found;
}

/** Presses a key, then waits for the page to settle. */
export async function pressKey(page: Page, key: string) {
  await page.keyboard.press(key);
  await settled(page);
}

/** The pages' footer hints, as `key: label`. */
export const pageHints = (page: Page) =>
  page
    .locator('[data-pages-view] [data-page-hints] button')
    .evaluateAll((keys) => keys.map((key) => key.getAttribute('aria-label') ?? ''));

/** Asserts the pages' footer hints include every `want` and none starting with a `not`. */
export async function expectPageHints(page: Page, want: string[], not: string[] = []) {
  const keys = await pageHints(page);
  for (const key of want) assert(keys.includes(key), `${key} in ${keys}`);
  for (const key of not) assert(!keys.some((k) => k.startsWith(key)), `no ${key} in ${keys}`);
}

/** Whether the focused element matches `selector`. */
export const focusMatches = (page: Page, selector: string) =>
  page.evaluate((selector) => !!document.activeElement?.matches(selector), selector);

/** Whether `locator`, or something in it, has focus. */
export const hasFocus = (locator: Locator) =>
  locator.evaluate((el) => el === document.activeElement || el.contains(document.activeElement));

/** The focused element, named for messages. */
export const focusName = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el ? `${el.tagName} ${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? ''}` : 'none';
  });

/** Tabs to `locator`, forward or back, where focus stays once settled; fails after `max` presses. */
export async function tabToIn(
  page: Page,
  locator: Locator,
  what: string,
  { back = false, max = 80 }: { back?: boolean; max?: number } = {},
) {
  for (let i = 0; i < max; i++) {
    // React commits what a focus shows before this reads it.
    if (await hasFocus(locator)) {
      await settled(page);
      assert(await hasFocus(locator), `focus left ${what} for ${await focusName(page)}`);
      return;
    }
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`Tab never reached ${what}`);
}

/** On a focused picker: opens it, moves to the option named `option` with arrows, and picks it with `key`. */
export async function pickIn(page: Page, picker: Locator, option: string | RegExp, key: 'Enter' | ' ' = 'Enter') {
  const press = async (key: string) => {
    await page.keyboard.press(key);
    await settled(page);
  };
  if (!(await hasFocus(picker)))
    throw new Error(`picker ${await picker.getAttribute('aria-label')} has focus, not ${await focusName(page)}`);
  await press('ArrowDown');
  const listbox = page.getByRole('listbox');
  await listbox.waitFor();
  const options = listbox.getByRole('option');
  const target = await listbox.getByRole('option', { name: option, exact: typeof option === 'string' }).elementHandle();
  const wanted = await options.evaluateAll((options, target) => options.indexOf(target as HTMLElement), target);
  // The highlight: the focused option, or the active descendant of the focused field (a search) or the list.
  const highlighted = () =>
    options.evaluateAll((options) => {
      const id =
        document.activeElement?.getAttribute('aria-activedescendant') ??
        document.querySelector('[role="listbox"][aria-activedescendant]')?.getAttribute('aria-activedescendant');
      return options.findIndex((option) => option === document.activeElement || (!!id && option.id === id));
    });
  for (let i = await options.count(); i > 0; i--) {
    const at = await highlighted();
    if (at === wanted) break;
    await press(at < wanted ? 'ArrowDown' : 'ArrowUp');
  }
  if ((await highlighted()) !== wanted) throw new Error(`the highlight never reached ${option}`);
  await press(key === ' ' ? 'Space' : key);
  await listbox.waitFor({ state: 'hidden' });
}

/**
 * The text of every notification shown from here on, dismissed or not, and how
 * many are queued. Leaves the store alone: replacing its `showToast` would
 * restart the control socket.
 */
export async function watchNotifications(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __shown?: Map<string, string> };
    if (w.__shown) return;
    const shown = (w.__shown = new Map<string, string>());
    const seen = new Set<string>();
    new MutationObserver(() => {
      for (const card of document.querySelectorAll<HTMLElement>('.btm-toasts [data-toast-id]')) {
        const text = card.querySelector('[data-btm-toast]')?.textContent ?? '';
        // A repeat can update a card in place.
        const key = `${card.dataset.toastId} ${text}`;
        if (!seen.has(key)) shown.set(key, text);
        seen.add(key);
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  return {
    /** Those since the last call. */
    sent: () =>
      page.evaluate(() => {
        const { __shown } = window as unknown as { __shown: Map<string, string> };
        const texts = [...__shown.values()];
        __shown.clear();
        return texts;
      }),
    queued: () =>
      page.evaluate(() => {
        const host = document.querySelector('.btm-toasts');
        const waiting = host?.querySelector('[data-more-toasts]')?.textContent?.match(/\d+/)?.[0];
        return (host?.querySelectorAll('[data-toast-id]').length ?? 0) + Number(waiting ?? 0);
      }),
  };
}

/** Dismisses every notification, shown or queued, as they may cover controls. */
export async function dismissNotifications(page: Page) {
  await page.evaluate(async () => (await import('/src/lib/notifications.ts' as string)).dismissAllNotifications());
  await page.locator('[data-toast-id]').first().waitFor({ state: 'detached' });
}

/**
 * Send a control command on the page's socket and wait for its result, whose
 * broadcasts the page has applied by then. Throws the command's error.
 */
export async function command(page: Page, msg: { type: string; [key: string]: unknown }) {
  await waitForAsync(page, () => !!(window as unknown as { __oodiTest?: TestHook }).__oodiTest?.connected());
  const error = await page.evaluate(
    (msg) => (window as unknown as { __oodiTest: TestHook }).__oodiTest.request(msg),
    msg,
  );
  if (error) throw new Error(`${msg.type} failed: ${error}`);
}

/** Picks an action in Commands, opened from the sidebar, by its whole label. */
export async function runFromCommands(page: Page, label: string) {
  await page.getByRole('button', { name: 'Commands', exact: true }).click();
  const palette = page.locator('dialog[open]').filter({ has: page.getByLabel('Search commands') });
  await palette.locator('input').fill(label);
  await palette.getByText(label, { exact: true }).click();
  await palette.waitFor({ state: 'detached' });
}

/** What covers the active pane of the first session, or of the one named: an editor, `browser`, `chat`, or null. */
export async function expectSurface(page: Page, surface: string | null, session?: string) {
  const shown = () =>
    page.evaluate(async (name) => {
      const { paneSurface, useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      const session = state.allSessions.find((item: { name: string }) => !name || item.name === name);
      return paneSurface(state, state.getActivePaneId(session.id)) as string | null;
    }, session);
  let last: string | null = null;
  await poll(async () => (last = await shown()) === surface, {
    message: () => `${last ?? 'nothing'} covers the pane instead of ${surface ?? 'nothing'}`,
  });
}

/** Defer automatic chat resumes until the test has inspected or canceled the pause. */
export function holdLimitResumes(agents: string) {
  const file = path.join(agents, 'hold-limit-resumes');
  writeFileSync(file, '');
  return () => rmSync(file);
}

/** Put `muted-dark` and `muted-light` in the colors directory and reload the config, which lists them. */
export function addMutedSchemes() {
  const dir = path.join(process.env.OODI_TEST_CONFIG_HOME!, 'oodi');
  cpSync(path.join(import.meta.dirname, 'test-fixtures', 'colors'), path.join(dir, 'colors'), { recursive: true });
  appendFileSync(path.join(dir, 'config.toml'), '\n# With the muted schemes.\n');
}

/**
 * Write the stack's config.toml: `toml` after the stack's base settings
 * (`animations = false` unless the file opts in), which `toml` may override.
 */
export function writeConfig(toml: string) {
  const home = process.env.OODI_TEST_CONFIG_HOME;
  if (!home) throw new Error('OODI_TEST_CONFIG_HOME is not set');
  const base = (process.env.OODI_TEST_BASE_CONFIG ?? '').split('\n').filter((line) => {
    const key = /^([\w-]+)\s*=/.exec(line)?.[1];
    return line && !(key && new RegExp(`^${key}\\s*=`, 'm').test(toml.split(/^\[/m)[0]));
  });
  writeFileSync(path.join(home, 'oodi', 'config.toml'), [...base, toml].join('\n'));
}

// The stack's trace dir; the stack deletes it with its logs when the file passes.
const traceDir = process.env.OODI_TEST_TRACES;
const traceName = path.basename(process.argv[1] ?? 'test', '.ts');
let traces = 0;

/** What an environment variable chooses, if anything. A typo must not pass by running nothing. */
function choice<T extends string>(name: string, options: readonly T[]): T | undefined {
  const value = process.env[name];
  if (!value) return;
  if (!options.includes(value as T)) throw new Error(`${name} is "${value}". Use ${options.join(' or ')}.`);
  return value as T;
}

const engine = choice('OODI_TEST_ENGINE', ['chromium', 'webkit']);
const colorScheme = choice('OODI_TEST_SCHEME', ['light', 'dark']);
const device = choice('OODI_TEST_DEVICE', ['desktop', 'phone']);

/** For tests that run in both, or only in `OODI_TEST_ENGINE`. */
export const engines = [chromium, webkit].filter((type) => !engine || type.name() === engine);

/** For a test that runs in one, by default `type`. */
export const engineOr = (type: BrowserType) => (engine ? engines[0] : type);

/** Tab to every control: Safari on a Mac skips buttons without Option. */
export const tabKey = (page: Page, shift = false) =>
  [
    shift && 'Shift',
    page.context().browser()!.browserType() === webkit && process.platform === 'darwin' && 'Alt',
    'Tab',
  ]
    .filter(Boolean)
    .join('+');

/** For a context whose scheme matters, by default `scheme`. */
export const schemeOr = (scheme: 'light' | 'dark') => colorScheme ?? scheme;

const DEVICES = {
  desktop: { viewport: { width: 1300, height: 900 } },
  phone: { viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true },
} satisfies Record<string, BrowserContextOptions>;
export type Device = keyof typeof DEVICES;

/** For tests that run on both, or only on `OODI_TEST_DEVICE`. */
export const testDevices = (['desktop', 'phone'] as const)
  .filter((name) => !device || name === device)
  .map((name) => ({ name, phone: name === 'phone', options: DEVICES[name] }));

/** The schemes of a test that sets its own, or only `OODI_TEST_SCHEME`. */
export const schemes = (['light', 'dark'] as const).filter((scheme) => !colorScheme || scheme === colorScheme);

/**
 * Launch a browser (headless; Chromium honors `OODI_TEST_BROWSER`) whose
 * contexts record a Playwright trace, including those `newPage` makes. Each
 * trace is saved to the stack's `traces` dir when its context or the browser
 * closes, so tests must close the browser in a `finally`. Open one with
 * `bunx playwright show-trace <zip>`. WebKit traces have screenshots but no
 * DOM snapshots.
 */
export async function launchBrowser(type: BrowserType = chromium, options: LaunchOptions = {}): Promise<Browser> {
  const browser = await type.launch({
    headless: true,
    channel: type === chromium ? process.env.OODI_TEST_BROWSER : undefined,
    ...options,
  });
  const newPlain = browser.newContext.bind(browser);
  const newContext = (options?: BrowserContextOptions) =>
    newPlain(colorScheme ? { colorScheme, ...options } : options);
  // Playwright's `newPage` calls it too.
  browser.newContext = newContext;
  if (!traceDir) return browser;
  mkdirSync(traceDir, { recursive: true });
  const open = new Set<BrowserContext>();
  // One save per context; the browser waits for every save before it closes.
  const saves = new Map<BrowserContext, Promise<void>>();
  const save = (context: BrowserContext) => {
    let saving = saves.get(context);
    if (!saving) {
      if (!open.delete(context)) return Promise.resolve();
      const file = path.join(traceDir, `${traceName}-${type.name()}-${++traces}.zip`);
      saving = context.tracing.stop({ path: file }).catch(() => {});
      saves.set(context, saving);
    }
    return saving;
  };
  browser.newContext = async (options) => {
    const context = await newContext(options);
    // DOM snapshots break mobile-browser-test.ts in WebKit (its panes never show).
    const snapshots = type.name() !== 'webkit';
    await context.tracing.start({ screenshots: true, snapshots, title: traceName });
    open.add(context);
    const close = context.close.bind(context);
    context.close = async (...closeArgs) => {
      await save(context);
      return close(...closeArgs);
    };
    return context;
  };
  // Like Playwright's: the page owns its context, and closing it closes the context.
  browser.newPage = async (...args) => {
    const context = await browser.newContext(...args);
    let page: Page;
    try {
      page = await context.newPage();
    } catch (error) {
      await context.close().catch(() => {});
      throw error;
    }
    const closeContext = () => context.close().catch(() => {});
    const closePage = page.close.bind(page);
    page.close = async (...closeArgs) => {
      await closePage(...closeArgs);
      // With `runBeforeUnload` the page may stay open; the close event handles it.
      if (!closeArgs[0]?.runBeforeUnload) await closeContext();
    };
    // A page closing itself (`window.close()`).
    page.once('close', () => void closeContext());
    return page;
  };
  const close = browser.close.bind(browser);
  browser.close = async (...args) => {
    await Promise.all([...[...open].map(save), ...saves.values()]);
    return close(...args);
  };
  return browser;
}

/**
 * Run one named step: prints `STEP <name>` before and `PASS <name>` with its
 * duration after, so the stack names it when it fails.
 */
export async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  console.log(`STEP ${name}`);
  const startedAt = performance.now();
  const value = await run();
  console.log(passLine(name, performance.now() - startedAt));
  return value;
}

let ongoing: { name: string; startedAt: number } | undefined;

/**
 * `step` for statements that share variables with the rest of the file: ends
 * the last section and starts `name`, or with none only ends it. A failure
 * leaves its section without a `PASS`.
 */
export function section(name?: string) {
  if (ongoing) console.log(passLine(ongoing.name, performance.now() - ongoing.startedAt));
  ongoing = name === undefined ? undefined : { name, startedAt: performance.now() };
  if (name !== undefined) console.log(`STEP ${name}`);
}

/** A team member a `// browser-test-stack: team` stack seeded. */
export type TeamMember = {
  name: string;
  role: 'admin' | 'member';
  id: string;
  rpId: string;
  credentialId: string;
  privateKey: string;
  userHandle: string;
};

/** The stack's team members, by name (Ada, Bob). */
export function teamMembers(): Record<string, TeamMember> {
  const json = process.env.OODI_TEST_TEAM;
  if (!json) throw new Error('OODI_TEST_TEAM is not set: add a `// browser-test-stack: team` line');
  return Object.fromEntries((JSON.parse(json) as TeamMember[]).map((member) => [member.name, member]));
}

/**
 * Gives `page` a virtual authenticator (Chromium only), holding `member`'s
 * passkey if given; returns its ID. Chromium allows one `internal` (platform)
 * authenticator; others can be `usb` security keys.
 */
export async function addAuthenticator(
  page: Page,
  member?: TeamMember,
  transport: 'internal' | 'usb' = 'internal',
): Promise<string> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport,
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  if (member) {
    await cdp.send('WebAuthn.addCredential', {
      authenticatorId,
      credential: {
        credentialId: member.credentialId,
        isResidentCredential: true,
        rpId: member.rpId,
        privateKey: member.privateKey,
        userHandle: member.userHandle,
        signCount: 0,
      },
    });
  }
  return authenticatorId;
}

/**
 * Changes a `team sso` stack's identity provider (`test-sso-provider.ts`):
 * the people who can sign in, or how it answers.
 */
export async function provider(change: ProviderChange) {
  const response = await fetch(`${process.env.OODI_TEST_SSO_PROVIDER}/test`, {
    method: 'POST',
    body: JSON.stringify(change),
  });
  if (!response.ok) throw new Error(`provider: ${response.status}`);
}

/**
 * Options that make Chromium trust a `team sso` stack's certificate:
 * `ignoreHTTPSErrors` alone leaves passkeys off. WebKit needs only that.
 */
export function trustStack(): LaunchOptions {
  const cert = new X509Certificate(readFileSync(path.join(process.env.OODI_TEST_TLS!, 'cert.pem')));
  const key = cert.publicKey.export({ format: 'der', type: 'spki' });
  const pin = createHash('sha256').update(key).digest('base64');
  return { args: [`--ignore-certificate-errors-spki-list=${pin}`] };
}

/**
 * WebKit drops some of Vite's thousand module requests over HTTPS, so
 * Playwright makes those; the app's own requests stay the browser's.
 */
export async function fetchModules(context: BrowserContext) {
  await context.route(/^https:[/][/][^/]+[/](src|node_modules|@[^/]+)[/]/, async (route) => {
    // Once more: on a busy machine, some of so many at once fail.
    const response = await route
      .fetch()
      .catch(() => route.fetch())
      .catch(() => undefined);
    // The page may be gone by now.
    await (response ? route.fulfill({ response }) : route.abort()).catch(() => {});
  });
}

/** A new page signed in as `member` with their passkey, showing the app at `url`. */
export async function signInAs(
  browser: Browser,
  url: string,
  member: TeamMember,
  prepare?: (page: Page) => Promise<void>,
): Promise<Page> {
  const ignoreHTTPSErrors = !!process.env.OODI_TEST_TLS;
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, ignoreHTTPSErrors });
  const page = await context.newPage();
  await addAuthenticator(page, member);
  await prepare?.(page);
  await page.goto(url);
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await page.getByLabel('Terminal').first().waitFor({ state: 'attached', timeout: 15_000 });
  return page;
}

/** Check the painted outline against every clipping ancestor, including the epic's scrolling grid. */
export async function expectSectionRing(page: Page, name: string) {
  const section = page.locator(`[data-page-section="${name}"]:focus-visible`);
  const result = await section.evaluate((el: HTMLElement, name) => {
    const frame = el.dataset.pageSection === 'usage' ? el.parentElement! : el;
    const content = el.firstElementChild!;
    const bounds = () => content.getBoundingClientRect().toJSON();
    const focused = bounds();
    // The detail's is above its content, which would cover it.
    const style = getComputedStyle(frame, name === 'detail' ? '::after' : undefined);
    const outline = [style.outlineStyle, style.outlineWidth, style.outlineOffset, style.outlineColor];
    const extent = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    el.blur();
    const blurred = bounds();
    el.focus({ preventScroll: true });

    const clipped: string[] = [];
    // A tall tab panel scrolls with the epic. Reveal each end in turn.
    for (const block of ['start', 'end'] as const) {
      frame.scrollIntoView({ block, behavior: 'instant' });
      const rect = frame.getBoundingClientRect();
      for (let parent = frame.parentElement; parent; parent = parent.parentElement) {
        const css = getComputedStyle(parent);
        if (css.display === 'contents' || css.overflow === 'visible') continue;
        const box = parent.getBoundingClientRect();
        const left = box.left + parent.clientLeft;
        const top = box.top + parent.clientTop;
        // clientWidth and clientHeight round to integer pixels.
        if (rect.left - extent < left - 1 || rect.right + extent > left + parent.clientWidth + 1)
          clipped.push('horizontal ' + parent.className);
        if (block === 'start' && rect.top - extent < top - 1) clipped.push('top ' + parent.className);
        if (block === 'end' && rect.bottom + extent > top + parent.clientHeight + 1)
          clipped.push('bottom ' + parent.className);
      }
    }
    return { focused, blurred, outline, clipped };
  }, name);
  // Flush columns have no gutter for it, so it's inside them.
  const flush = ['list', 'detail', 'timeline'].includes(name);
  assert.deepEqual(result.outline.slice(0, 3), ['solid', '2px', flush ? '-2px' : '6px']);
  assert.notEqual(result.outline[3], 'rgba(0, 0, 0, 0)');
  assert.deepEqual(result.focused, result.blurred, name + ' content moved');
  assert.deepEqual(result.clipped, [], name + ' ring clipped');
}

/** Scroll the epic itself while the outer detail has the keyboard. */
export async function expectEpicScrollClear(page: Page) {
  const detail = page.locator('[data-page-section="detail"]');
  await detail.focus();
  await expectSectionRing(page, 'detail');
  const result = await detail.evaluate((el) => {
    const epic = el.querySelector<HTMLElement>('[data-epic-page]')!;
    const column = epic.querySelector<HTMLElement>('[data-epic-details]')!;
    const scroller = getComputedStyle(column).display === 'contents' ? epic : column;
    // Fill the grid without creating more tasks on the server.
    const row = epic.querySelector('[data-task-row]')!;
    const copies = Array.from({ length: 25 }, () => row.cloneNode(true));
    const saved = scroller.scrollTop;
    row.after(...copies);
    const max = scroller.scrollHeight - scroller.clientHeight;
    const { top, bottom } = el.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const crossed: number[] = [];
    for (const offset of [max / 2, max]) {
      scroller.scrollTop = offset;
      for (const y of [top - 7, top - 1, bottom + 1, bottom + 7]) {
        if (document.elementsFromPoint(x, y).some((node) => epic.contains(node))) crossed.push(y);
      }
    }
    for (const copy of copies) copy.parentNode!.removeChild(copy);
    scroller.scrollTop = saved;
    return { max, crossed };
  });
  assert(result.max > 0, 'epic must scroll');
  assert.deepEqual(result.crossed, [], 'epic paints outside the detail');
}

/** Picks each of a `SegmentedControl`'s options in turn: they stay in the viewport, with no label cut off. */
export async function expectSegmentsFit(group: Locator, what: string) {
  const radios = group.getByRole('radio');
  const chosen = await radios.evaluateAll((all) => all.findIndex((el) => el.getAttribute('aria-checked') === 'true'));
  const count = await radios.count();
  // The chosen one is bolder, so each is checked while chosen. Ends on the original choice.
  for (let i = 1; i <= count; i++) {
    const radio = radios.nth((chosen + i) % count);
    await radio.click();
    await settled(group.page());
    assert.equal(await radio.getAttribute('aria-checked'), 'true', `${what}: a click picks an option`);
    const problem = await group.evaluate((el) => {
      const box = el.getBoundingClientRect();
      if (box.left < 0 || box.right > innerWidth) return `out of the viewport (${box.left}–${box.right})`;
      const cut = [...el.querySelectorAll<HTMLElement>('[role="radio"], [role="radio"] *')].find(
        (part) => part.scrollWidth > part.clientWidth,
      );
      return cut && `"${cut.textContent}" is cut off (${cut.scrollWidth} > ${cut.clientWidth})`;
    });
    assert(!problem, `${what}: ${problem}`);
  }
}

/** A section's row in Settings, or only while it is the one shown. */
export const settingsSection = (settings: Locator | Page, name: string, current = false) => {
  const row = settings.locator('[data-tab-strip]').getByRole('button', { name, exact: true });
  return current ? row.and(settings.locator('[aria-current="page"]')) : row;
};

/** Shows a section of Settings, from the section list in compact layouts. */
export async function openSettingsSection(settings: Locator | Page, name: string) {
  const back = settings.getByRole('button', { name: /^(All settings|Back to Settings)$/ });
  if (await back.isVisible()) await back.click();
  await settingsSection(settings, name).click();
  await settings.getByRole('group', { name, exact: true }).waitFor();
}

export async function setColorScheme(page: Page, colorScheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme });
  // The server follows the last focused client. Every page here counts as
  // focused, so moving between them sends no event.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await waitForAsync(
    page,
    async (scheme) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { terminalColorMode } = await import('/src/ui/tokens.ts' as string);
      return terminalColorMode(useStore.getState().config.theme) === scheme;
    },
    colorScheme,
  );
  await settled(page);
}

/** The keyboard target alone has a leading edge, even with a stationary pointer. */
export async function checkPickerSelection(current: Locator, hovered: Locator) {
  const page = current.page();
  const colors = new Set<string>();
  for (const colorScheme of ['light', 'dark'] as const) {
    await setColorScheme(page, colorScheme);
    assert(await hovered.evaluate((el) => el.matches(':hover')));
    const shadow = (row: Locator) => row.evaluate((el) => getComputedStyle(el).boxShadow);
    const marker = await shadow(current);
    assert.match(marker, /3px 0px 0px 0px inset/);
    assert.doesNotMatch(await shadow(hovered), /3px 0px 0px 0px inset/);
    colors.add(marker);
  }
  assert.equal(colors.size, 2, 'the marker follows the theme');

  await page.emulateMedia({ forcedColors: 'active' });
  await settled(page);
  const outline = (row: Locator) =>
    row.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.outlineStyle, style.outlineWidth, style.outlineOffset];
    });
  assert.deepEqual(await outline(current), ['solid', '2px', '-2px']);
  assert.notDeepEqual(await outline(hovered), ['solid', '2px', '-2px']);
  await page.emulateMedia({ forcedColors: 'none' });
  await settled(page);
}

/** Count full inline Recent rows clear of both scroll fades. */
export async function fullRecentRows(page: Page) {
  return page.locator('nav.btm-side-nav [data-recent-item]').evaluateAll((links) => {
    const body = document.querySelector('.btm-nav-body')!.parentElement!;
    const view = body.getBoundingClientRect();
    const fade = parseFloat(getComputedStyle(body).scrollPaddingBottom) || 0;
    const top = view.top + Math.min(body.scrollTop, fade);
    const bottom = view.bottom - Math.min(body.scrollHeight - body.clientHeight - body.scrollTop, fade);
    return links.filter((link) => {
      const box = link.getBoundingClientRect();
      return box.top >= top && box.bottom <= bottom && box.height >= 32;
    }).length;
  });
}

/**
 * Checks each text in `root` against its fill, at 4.5:1. Composites two pixels side by
 * side, one with ink and one without. The browser resolves CSS colors (including
 * color-mix) into the canvas's sRGB space.
 */
export async function checkContrast(root: Locator, context: string) {
  const samples = await root.evaluate(async (root) => {
    // Popups fade in, from the frame after they open.
    while (document.querySelector('[data-starting-style]')) await new Promise(requestAnimationFrame);
    const fades = document.getAnimations().filter((animation) => animation instanceof CSSTransition);
    await Promise.allSettled(fades.map(({ finished }) => finished));
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const paint = (color: string, width = 2) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width, 1);
    };
    const samples = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!el.checkVisibility({ visibilityProperty: true }) || el.closest(':disabled, [aria-disabled="true"]'))
        continue;
      if (el.closest('label')?.control?.ariaDisabled === 'true') continue;
      const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      if (el.matches('input:is([type=checkbox], [type=radio], [type=range], [type=color])')) continue;
      const placeholder = field && el.matches(':placeholder-shown');
      const text = placeholder
        ? el.placeholder
        : field || el instanceof HTMLSelectElement
          ? el.value
          : Array.from(el.childNodes)
              .filter((n) => n.nodeType === Node.TEXT_NODE)
              .map((n) => n.textContent)
              .join('')
              .trim();
      if (!text) continue;
      const ink = getComputedStyle(el, placeholder ? '::placeholder' : null);
      ctx.clearRect(0, 0, 2, 1);
      ctx.globalCompositeOperation = 'destination-over';
      ctx.globalAlpha = placeholder ? Number(ink.opacity) : 1;
      paint(ink.color, 1);
      ctx.globalAlpha = 1;
      for (let node: Element | null = el; node; node = node.parentElement) {
        const css = getComputedStyle(node);
        const veil = css.backgroundImage.match(/^linear-gradient\(([\w-]+\([^)]+\))/);
        if (veil) paint(veil[1]);
        paint(css.backgroundColor);
        // Opacity applies to the whole subtree, including its own fill.
        if (css.opacity !== '1') {
          ctx.globalCompositeOperation = 'destination-in';
          ctx.globalAlpha = Number(css.opacity);
          paint('black');
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = 'destination-over';
        }
      }
      paint('white');
      const pixels = ctx.getImageData(0, 0, 2, 1).data;
      const hex = (start: number) =>
        '#' + Array.from(pixels.slice(start, start + 3), (n) => n.toString(16).padStart(2, '0')).join('');
      samples.push({ text, ink: hex(0), fill: hex(4) });
    }
    return samples;
  });
  assert(samples.length, context);
  for (const { text, ink, fill } of samples) {
    const ratio = contrastRatio(ink, fill);
    assert(ratio >= 4.5, `${context} "${text}" ${ink} on ${fill}: ${ratio.toFixed(2)} < 4.5`);
  }
}

/**
 * What takes a press at the edges of the 44px around each control's middle, unless it is the control.
 * `wide` also asks for 44px across, such as on phones.
 */
export const touchMisses = (controls: Locator, { wide = false } = {}) =>
  controls.evaluateAll((all, wide) =>
    all.flatMap((el) => {
      if (!el.checkVisibility()) return [];
      el.scrollIntoView({ block: 'center' });
      const { left, right, top, bottom } = el.getBoundingClientRect();
      const middle = (top + bottom) / 2;
      // A field's box and a checkbox's labels count too.
      const area = el.matches('input:not([type="checkbox"]), textarea') ? el.parentElement! : el;
      const center = (left + right) / 2;
      const reach = wide ? Math.max(21, (right - left) / 2 - 2) : (right - left) / 2 - 2;
      // At a label, it is above the field's own.
      const height = el.matches('[data-info-tip="field"]') && wide ? [bottom - 43, bottom - 1] : [middle - 21, middle + 21];
      return [center - reach, center, center + reach].flatMap((x) =>
        height.flatMap((y) => {
          const hit = document.elementFromPoint(x, y);
          if (hit && (area.contains(hit) || hit.closest('label')?.control === el)) return [];
          return [`${el.ariaLabel ?? el.textContent}: ${hit?.closest('button, a')?.ariaLabel ?? hit?.tagName}`];
        }),
      );
    }),
    wide,
  );

/** What taps 2px inside the top and bottom of each control in `root` reach instead. */
export const strayTaps = (root: Locator) =>
  root.evaluate((root) => {
    const controls = root.querySelectorAll<HTMLElement>(
      'a, button, label:has(input), [role="combobox"], input:not([type]), input[type="text"], textarea',
    );
    const missed: string[] = [];
    for (const control of controls) {
      // Base UI's inputs for forms are hidden.
      if (!control.checkVisibility() || control.ariaHidden === 'true') continue;
      // A link in a text that wraps has the text in its box.
      if (control.getClientRects().length > 1) continue;
      control.scrollIntoView({ block: 'center' });
      const box = control.getBoundingClientRect();
      const { left, top, bottom } = box;
      // The visible part of a link that is cut off.
      const right = Math.min(box.right, control.closest('.truncate')?.getBoundingClientRect().right ?? Infinity);
      const reached = [top + 2, bottom - 2].flatMap((y) =>
        [0.1, 0.3, 0.5, 0.7, 0.9].map((x) => document.elementFromPoint(left + (right - left) * x, y)!),
      );
      // An input's box takes its presses too.
      const other = reached.find(
        (hit) => !control.contains(hit) && !(control.matches('input, textarea') && hit.contains(control)),
      );
      if (other)
        missed.push(`${control.ariaLabel ?? (control.textContent || control.tagName)}: ${other.outerHTML.slice(0, 200)}`);
    }
    return missed;
  });

/** Whether anything takes a key that ends a conversion in an input method. Safari says that only by its code. */
export const takesConversion = (field: Locator, init: KeyboardEventInit = {}) =>
  field.evaluate(
    (el, init) =>
      [{ isComposing: true }, { keyCode: 229 }]
        .map((sign) => new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init, ...sign }))
        .map((event) => !el.dispatchEvent(event))
        .some(Boolean),
    init,
  );

/** The box of an element's text, without its padding. Pass it to `evaluate`. */
export const textBox = (el: Element) => {
  const range = document.createRange();
  range.selectNodeContents(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!);
  const { left, right, top } = range.getBoundingClientRect();
  return { left, right, top };
};
