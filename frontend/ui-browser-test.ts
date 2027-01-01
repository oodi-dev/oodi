/** Run with `just test-browser`, or against a running stack with OODI_TEST_URL and OODI_AUTH_TOKEN. */
// browser-test-stack: built-ui
import assert from 'node:assert/strict';
import { launchBrowser, openSettingsSection, poll, settingsSection, settled, waitForAsync } from './browser-test-utils';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FALLBACK_DARK_THEME } from './src/state/startupTheme';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
// A throwaway repo with a staged change, independent of the user's Git config.
const repo = mkdtempSync(path.join(tmpdir(), 'oodi-git-'));
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=oodi', '-c', 'user.email=oodi@example.invalid', ...args], {
    cwd: repo,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
git('init', '--initial-branch=main');
writeFileSync(path.join(repo, 'README'), 'one\n');
git('add', 'README');
git('commit', '-m', 'Initial');
writeFileSync(path.join(repo, 'README'), 'two\n');
git('add', 'README');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const response = await fetch(`${url}/api/sessions`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ name: `ui-${Date.now()}` }),
});
assert(response.ok);
const session = await response.json();
const snapshot = await (await fetch(`${url}/api/sessions/${session.id}`, { headers })).json();
const pane = snapshot.windows[0].panes[0].id;
const browser = await launchBrowser();
try {
  // The production stylesheet loads before the app can install the palette.
  // A standalone Vite server only serves the CSS through JavaScript.
  const backend = process.env.OODI_TEST_BACKEND_URL;
  if (backend) {
    const initial = await browser.newPage({
      colorScheme: 'dark',
      javaScriptEnabled: false,
      httpCredentials: { username: 'oodi', password: token, origin: backend },
    });
    const response = await initial.goto(backend);
    assert.equal(response?.status(), 200);
    assert.equal(await initial.locator('#root:empty').count(), 1);
    assert.equal(await initial.locator('html').getAttribute('data-theme'), null);
    assert.equal(await initial.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'light dark');
    await initial.close();
  }

  const startup = await browser.newContext({ colorScheme: 'light' });
  await startup.addInitScript(
    (theme) => {
      localStorage.setItem('oodi-appearance', 'dark');
      localStorage.setItem('oodi-theme-dark', JSON.stringify(theme));
    },
    {
      ...FALLBACK_DARK_THEME,
      background: '#273549',
    },
  );
  await startup.route('**/api/sessions', (route) => route.fulfill({ json: [] }));
  await startup.routeWebSocket(/\/ws\/control/, () => {});
  const loadingPage = await startup.newPage();
  await loadingPage.goto(url);
  await loadingPage.getByRole('status').getByText('Connecting to oodi').waitFor();
  assert.equal(await loadingPage.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark');
  assert.equal(
    await loadingPage.locator('.bg-body').evaluate((element) => getComputedStyle(element).backgroundColor),
    'rgb(39, 53, 73)',
  );
  assert.equal(await loadingPage.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(39, 53, 73)');
  await loadingPage.reload();
  await loadingPage.getByRole('status').getByText('Connecting to oodi').waitFor();
  assert.equal(
    await loadingPage.locator('.bg-body').evaluate((element) => getComputedStyle(element).backgroundColor),
    'rgb(39, 53, 73)',
  );
  await startup.close();
  console.log('PASS cached loading-screen palette before config arrives');

  const faviconContext = await browser.newContext({ colorScheme: 'light' });
  const faviconPage = await faviconContext.newPage();
  await faviconPage.goto(url);
  const icons = () =>
    faviconPage.evaluate(() =>
      [...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')].map((link) => ({
        href: link.getAttribute('href'),
        sizes: link.getAttribute('sizes'),
        type: link.getAttribute('type'),
      })),
    );
  // Chrome keeps an SVG favicon's bitmap per URL, across visits: one per scheme.
  const svgLink = (href: string) =>
    faviconPage.locator(`link[type="image/svg+xml"][href="${href}"]`).waitFor({ state: 'attached' });
  await svgLink('/favicon.svg?light');
  // A sized .ico keeps Chrome from preferring it to the scheme-aware SVG.
  assert.deepEqual(await icons(), [
    { href: '/favicon.ico', sizes: '32x32', type: null },
    { href: '/favicon.svg?light', sizes: null, type: 'image/svg+xml' },
  ]);
  await faviconPage.emulateMedia({ colorScheme: 'dark' });
  await svgLink('/favicon.svg?dark');
  await faviconPage.emulateMedia({ colorScheme: 'light' });
  await svgLink('/favicon.svg?light');
  const svg = await faviconPage.request.get(`${url}/favicon.svg?light`);
  assert.equal(svg.headers()['content-type'], 'image/svg+xml');
  await faviconContext.close();
  console.log('PASS favicon prefers the SVG and follows the color scheme');

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-write'],
  });
  await context.addInitScript(() => {
    const Original = window.WebSocket;
    window.WebSocket = class extends Original {
      send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
        if (this.url.includes('/ws/pane/') && typeof data !== 'string') {
          (window as any).paneTestInput = ((window as any).paneTestInput ?? '') + new TextDecoder().decode(data as any);
        }
        super.send(data);
      }
    };
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('401')) errors.push(message.text());
  });
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#access-token'));
  await page.goto(`${url}/s/${encodeURIComponent(session.name)}`);
  await page.locator('.btm-side-nav').waitFor();
  await waitForAsync(
    page,
    async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const term = useStore.getState().terminals.get(id);
      if (!term || !useStore.getState().config) return false;
      (window as any).uiTestTerminal = term;
      return true;
    },
    pane,
  );
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  // The nav mounts collapsed; its rail items still get tooltips.
  await page.getByRole('button', { name: 'Go to', exact: true }).hover();
  await page.getByRole('tooltip').filter({ hasText: 'Go to' }).waitFor();
  await page.mouse.move(0, 0);

  // Stacks set OODI_NO_UPDATE_CHECK, so the server pushes `disabled`.
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().updateStatus?.state === 'disabled';
  });
  let apiUpdate: object = { state: 'disabled' };
  await page.route('**/api/update', async (route) => route.fulfill({ json: await apiUpdate }));
  const setUpdate = (status: object) =>
    page.evaluate(async (status) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setUpdateStatus(status);
    }, status);
  const more = page.locator('nav.btm-side-nav').getByRole('button', { name: /^More( |$)/ });
  const aboutItem = page.getByRole('menuitem', { name: /^About oodi/ });
  const openAbout = async () => {
    await more.click();
    await aboutItem.click();
  };
  const about = page.getByRole('dialog');
  const closeAbout = async () => {
    await page.keyboard.press('Escape');
    await about.waitFor({ state: 'hidden' });
    await settled(page);
    assert(await more.evaluate(el => el === document.activeElement), 'focus returns to More');
  };
  const dot = more.locator('[data-update-dot]');
  const versionIcon = about.locator('[data-update-state]');

  await openAbout();
  await about.getByText('Version', { exact: true }).waitFor();
  assert.equal(await dot.count(), 0, 'no dot while checks are off');
  assert.equal(await versionIcon.count(), 0, 'no version icon while checks are off');
  await closeAbout();

  const available = { state: 'available', latest: '99.0.0', url: 'https://example.invalid/' };
  const updateLabel = 'oodi 99.0.0 is available';
  let finishUpdate!: (status: object) => void;
  apiUpdate = new Promise<object>((resolve) => { finishUpdate = resolve; });
  await setUpdate(available);
  await dot.waitFor();
  assert.equal(await more.getAttribute('aria-label'), `More (${updateLabel})`);
  // It was pressed before, and the pointer is still on it.
  await page.mouse.move(600, 400);
  await more.hover();
  await page
    .getByRole('tooltip')
    .filter({ hasText: `More: ${updateLabel}` })
    .waitFor();
  await more.click();
  await aboutItem.locator('[data-update-dot]').waitFor();
  await aboutItem.getByText(updateLabel).waitFor();
  await aboutItem.click();
  await about.locator('[data-update-state="available"]').waitFor();
  await about.getByText(updateLabel).waitFor();
  const releaseNotes = about.getByRole('link', { name: 'Release notes' });
  await releaseNotes.focus();
  finishUpdate({ ...available, latest: '99.0.1' });
  await about.getByText('oodi 99.0.1 is available').waitFor();
  assert(await releaseNotes.evaluate(el => el === document.activeElement), 'refresh preserves Release notes focus');
  await closeAbout();

  const current = { state: 'current', latest: '0.0.1' };
  apiUpdate = { state: 'error', message: 'test failure' };
  await openAbout();
  const retryUpdate = about.getByRole('button', { name: 'Retry update check' });
  await retryUpdate.focus();
  await setUpdate(current);
  await about.getByText('Up to date (latest release: 0.0.1)').waitFor();
  assert.equal(await retryUpdate.count(), 0);
  assert(await about.evaluate(el => el.contains(document.activeElement)), 'pushed recovery keeps focus in About');
  await closeAbout();

  apiUpdate = current;
  await dot.waitFor({ state: 'detached' });
  await openAbout();
  await about.locator('[data-update-state="current"]').waitFor();
  await about.getByText('Up to date (latest release: 0.0.1)').waitFor();
  await closeAbout();
  await page.mouse.move(0, 0);
  await page.unroute('**/api/update');
  console.log('PASS status bar tooltips and update indicators');
  const theme = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const config = useStore.getState().config;
    const { getTerminalFontFamily } = await import('/src/state/configDefaults.ts' as string);
    const css = getComputedStyle(document.body);
    return {
      background: css.getPropertyValue('--color-background-body').trim(),
      palette: config.theme.background,
      font: css.fontFamily,
      monoFont: css.getPropertyValue('--font-family-code'),
      terminalFont: getTerminalFontFamily(config),
    };
  });
  assert.equal(theme.background, theme.palette);
  assert(theme.font.includes('Geist Variable'));
  assert(theme.monoFont.includes(theme.terminalFont));

  const toastIsOnTop = async (message: string) => {
    await page.waitForFunction((message) => {
      const toast = [...document.querySelectorAll('[data-toast-id]')].find((toast) =>
        toast.textContent?.includes(message),
      );
      const button = toast?.querySelector('button[aria-label="Dismiss notification"]');
      if (!button) return false;
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }, message);
  };
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().showToast('Toast before settings', 'error');
  });
  await toastIsOnTop('Toast before settings');
  const settings = page.getByRole('button', { name: 'Settings', exact: true }).first();
  await settings.click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  const spacing = await dialog.locator('[data-tab-panel]').evaluate((panel) => {
    const dialog = panel.closest('dialog')!;
    return panel.getBoundingClientRect().left - dialog.getBoundingClientRect().left;
  });
  assert(spacing >= 16, 'settings groups need padding');
  await toastIsOnTop('Toast before settings');
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().showToast('Toast in settings');
  });
  await toastIsOnTop('Toast in settings');
  await page
    .locator('[data-toast-id]')
    .filter({ hasText: 'Toast in settings' })
    .getByRole('button', { name: 'Dismiss notification' })
    .click();
  await page.locator('[data-toast-id]').filter({ hasText: 'Toast in settings' }).waitFor({ state: 'detached' });
  await dialog.getByRole('heading', { name: 'Settings', exact: true }).focus();
  const settingsTab = () => dialog.locator('[data-tab-strip] [aria-current="page"]').innerText();
  const firstTab = await settingsTab();
  await page.keyboard.press('Tab');
  assert(await page.evaluate(() => document.activeElement?.closest('dialog')?.open));
  assert.notEqual(await settingsTab(), firstTab, 'Tab selects the next tab');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await settingsTab(), firstTab, 'Shift+Tab selects the previous tab');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await settingsTab(), 'Config file', 'Shift+Tab wraps to the last tab');
  await page.keyboard.press('Tab');
  // ArrowDown enters the panel, where Tab moves between its controls.
  await page.keyboard.press('ArrowDown');
  const inPanel = () => page.evaluate(() => !!document.activeElement?.closest('[data-tab-panel]'));
  assert(await inPanel(), 'ArrowDown enters the panel');
  await page.keyboard.press('Tab');
  assert(await inPanel(), 'Tab stays in the panel');
  assert.equal(await settingsTab(), firstTab, 'Tab in a panel keeps the tab');
  await settingsSection(dialog, firstTab).focus();
  await page.keyboard.press('Tab');
  const focusedTab = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement;
    return active.matches('[data-tab-value]') ? active.innerText : null;
  });
  assert.equal(focusedTab, await settingsTab(), 'focus follows the selected tab');
  await page.keyboard.press('Shift+Tab');
  // Tab walks the footer up to Save instead of cycling tabs.
  await openSettingsSection(dialog, 'Logging');
  const consoleLevel = dialog.getByRole('textbox', { name: 'Console level', exact: true });
  const consoleHelp = dialog.getByRole('button', { name: 'About Console level', exact: true });
  await page.keyboard.press('ArrowRight');
  assert(await consoleLevel.evaluate((input) => input === document.activeElement), 'ArrowRight enters the first field');
  await consoleLevel.fill('debug');
  // Help is behind info tips, not under the fields.
  assert.equal(
    await dialog.getByText('tracing directive').filter({ visible: true }).count(),
    0,
    'level help is hidden',
  );
  const logTip = page.getByRole('tooltip').filter({ hasText: 'What oodi writes to standard error' });
  await consoleHelp.hover();
  await logTip.waitFor();
  await page.mouse.move(0, 0);
  await dialog.getByLabel('File level', { exact: true }).focus();
  const footer: (string | undefined)[] = [];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Tab');
    footer.push(
      await page.evaluate(() => {
        const active = document.activeElement as HTMLInputElement;
        return active.labels?.[0]?.innerText ?? active.innerText;
      }),
    );
  }
  assert.deepEqual(footer, ['Close', 'Apply', 'Save to config.toml']);
  assert.equal(await settingsTab(), 'Logging', 'Tab in the footer keeps the tab');
  // Typing outside a field searches every tab.
  const search = dialog.getByRole('textbox', { name: 'Search settings', exact: true });
  await dialog.getByRole('heading', { name: 'Settings', exact: true }).focus();
  await page.keyboard.type('toolbar');
  assert.equal(await search.inputValue(), 'toolbar', 'typing goes to the search');
  assert.equal(await dialog.locator('[aria-current="page"]').count(), 0, 'no section is shown during a search');
  await dialog.getByRole('button', { name: /^Effects, \d+ found$/ }).waitFor();
  const results = dialog.getByRole('region', { name: 'Search results', exact: true });
  assert.deepEqual(await results.getByRole('heading').allInnerTexts(), ['Effects']);
  await results.getByRole('slider', { name: 'Toolbar blur (px)' }).waitFor();
  await search.fill('status bar');
  await results.getByRole('slider', { name: 'Toolbar opacity' }).waitFor();
  for (const query of ['log levels', 'tracing directive']) {
    await search.fill(query);
    await results.getByRole('textbox', { name: 'Console level', exact: true }).waitFor();
    await results.getByRole('textbox', { name: 'File level', exact: true }).waitFor();
  }
  await search.fill('console level');
  assert.deepEqual(await results.getByRole('heading').allInnerTexts(), ['Logging']);
  await page.keyboard.press('ArrowDown');
  assert.equal(
    await page.evaluate(() => (document.activeElement as HTMLInputElement).labels?.[0]?.innerText),
    'Console level',
    'ArrowDown enters the results',
  );
  await page.keyboard.press('Shift+Tab');
  assert(await consoleHelp.evaluate((button) => button === document.activeElement), 'Tab navigation reaches help');
  await page.keyboard.press('Enter');
  await logTip.waitFor();
  assert.equal(await consoleHelp.getAttribute('aria-expanded'), 'true', 'Enter pins the tip');
  await page.keyboard.press('Escape');
  await logTip.waitFor({ state: 'hidden' });
  assert.equal(await search.inputValue(), 'console level', 'Escape closes the tip first');
  await page.keyboard.press('Tab');
  // Escape from a result clears the search, keeping Settings and the edit.
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('trace');
  await page.keyboard.press('Escape');
  assert.equal(await search.inputValue(), '', 'Escape in a result clears the search');
  assert(await dialog.isVisible(), 'Escape in a result keeps settings open');
  assert(await search.evaluate((input) => input === document.activeElement), 'focus returns to the search');
  assert.equal(await settingsTab(), 'Logging', 'clearing the search restores the tab');
  assert.equal(await dialog.getByLabel('Console level', { exact: true }).inputValue(), 'trace', 'the edit survives');
  // An open selector in the results takes its own Escape.
  await search.fill('minimum level');
  const level = results.locator('[aria-haspopup]').first();
  await level.click();
  await waitForAsync(page, async () => !!document.querySelector('[aria-haspopup][aria-expanded="true"]'));
  await page.keyboard.press('Escape');
  await waitForAsync(page, async () => !document.querySelector('[aria-haspopup][aria-expanded="true"]'));
  assert.equal(await search.inputValue(), 'minimum level', 'Escape closes the selector first');
  // Option names from config.toml find their settings.
  const status = dialog.locator('#settings-search-status');
  for (const [option, label] of [
    ['toolbar-opacity', 'Toolbar opacity'],
    ['toolbar-saturate', 'Toolbar saturation'],
    ['wallpaper-shader-follows-mouse-cursor', 'Follow mouse cursor'],
  ]) {
    await search.fill(option);
    await results.getByLabel(label).first().waitFor();
    assert.equal(await status.innerText(), '1 setting found', `${option} finds only its setting`);
  }
  await search.fill('no such setting');
  await dialog.getByText('No settings match “no such setting”.').first().waitFor();
  assert.equal(await status.innerText(), 'No settings match “no such setting”.', 'no matches are announced');
  await page.keyboard.press('Escape');
  assert.equal(await search.inputValue(), '', 'Escape clears the search');
  assert(await dialog.isVisible(), 'Escape with a search keeps settings open');
  assert.equal(await status.innerText(), '', 'the status empties with the search');
  // Recording a key binding keeps focus on its button, the list's first included.
  await openSettingsSection(dialog, 'Key binds');
  const firstBind = dialog.getByRole('button', { name: /^Change key for / }).first();
  const bindLabel = await firstBind.getAttribute('aria-label');
  await firstBind.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('F9');
  await dialog.getByRole('button', { name: bindLabel!, exact: true }).filter({ hasText: 'F9' }).waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    bindLabel,
    'the edited binding keeps focus',
  );
  // The config file is a tab, and the dialog keeps its size.
  const settingsBox = (await dialog.boundingBox())!;
  await openSettingsSection(dialog, 'Config file');
  // ArrowDown stays in the generated TOML.
  await dialog.getByRole('textbox', { name: 'Generated TOML', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
  // Home Manager users get what Save would write as Nix.
  await dialog.getByRole('radio', { name: 'Home Manager', exact: true }).click();
  const nix = dialog.getByRole('textbox', { name: 'Generated Nix', exact: true });
  await poll(async () => /"F9";$/m.test(await nix.inputValue()), {
    message: 'the Nix preview must show the edited binding',
  });
  const nixText = await nix.inputValue();
  assert(nixText.includes('\nprograms.oodi.settings = {\n'), nixText);
  assert.match(nixText.slice(nixText.indexOf('\n  keys = {\n')), /^ {4}[\w-]+ = "F9";$/m);
  await dialog.getByRole('radio', { name: 'config.toml', exact: true }).click();
  assert.deepEqual(await dialog.boundingBox(), settingsBox, 'the config file tab keeps the size');
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () => document.activeElement !== document.body && !document.activeElement?.closest('dialog'),
  );
  assert(
    await page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().terminals.get(id) === (window as any).uiTestTerminal;
    }, pane),
    'opening settings must preserve the terminal',
  );
  await toastIsOnTop('Toast before settings');

  await settings.click();
  await openSettingsSection(dialog, 'Wallpaper');
  const wallpaper = dialog.getByRole('textbox', { name: 'Wallpaper URL or path', exact: true });
  const wallpaperStatus = async (value: string, status: string, message?: string) => {
    await wallpaper.fill(value);
    const field = dialog.locator('[data-field]').filter({ has: page.getByRole('textbox', { name: 'Wallpaper URL or path' }) });
    if (status === 'success') await field.getByRole('img', { name: 'Valid' }).waitFor();
    else {
      await field.getByText(message!, { exact: true }).waitFor();
      assert.equal(await wallpaper.getAttribute('aria-invalid'), 'true');
    }
  };
  await wallpaperStatus(path.join(repo, 'missing.png'), 'error', 'File not found');
  await wallpaperStatus(path.join(repo, 'README'), 'error', 'Not an image file');
  writeFileSync(path.join(repo, 'bg.png'), 'PNG!');
  await wallpaperStatus(path.join(repo, 'bg.png'), 'success');
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
  await dialog.waitFor({ state: 'hidden' });
  console.log('PASS debounced wallpaper validation');

  await settings.click();
  const shellField = dialog.getByRole('combobox', { name: 'Shell for new panes', exact: true });
  // The stack runs `oodi --shell /bin/sh`, which the setting can't change.
  await shellField.filter({ hasText: '/bin/sh' }).waitFor();
  assert.equal(await shellField.getAttribute('aria-disabled'), 'true');
  const setCliShell = (shell: string | null) =>
    page.evaluate(async (shell) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.setState((state: any) => ({ config: { ...state.config, cli_shell: shell } }));
    }, shell);
  await setCliShell(null);
  const shells = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().config.shells as { label: string; command: string }[];
  });
  assert(shells.length > 0, 'settings must list installed shells');
  await shellField.filter({ hasText: 'Default (' }).waitFor();
  const shellCommand = dialog.getByRole('textbox', { name: 'Shell command', exact: true });
  await shellField.click();
  await page.getByRole('option').filter({ hasText: shells[0].command }).first().click();
  await shellField.filter({ hasText: shells[0].label }).waitFor();
  assert.equal(await shellCommand.count(), 0, 'a listed shell needs no command field');
  await shellField.click();
  await page.getByRole('option', { name: 'Custom…', exact: true }).click();
  assert.equal(await shellCommand.inputValue(), shells[0].command);
  await shellCommand.fill('/bin/sh -l');
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await setCliShell('/bin/sh');
  console.log('PASS shell selection');

  // Connect's relative times follow the clock, and a pushed time reads
  // against the current one, not the one the panel opened with.
  const clocked = await context.newPage();
  await clocked.clock.install();
  await clocked.goto(url);
  const clockedSettings = clocked.getByRole('button', { name: 'Settings', exact: true }).first();
  await clockedSettings.waitFor();
  const pushConnect = (lastUsed: number, renewsAt: number) =>
    clocked.evaluate(
      async ([lastUsed, renewsAt]) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setConnect({
          hostname: 'laptop.test',
          public_url: 'https://laptop.test',
          relay: 'relay.test',
          tunnel: { state: 'up' },
          certificate: { issuer: 'Test CA', self_signed: false, not_after: renewsAt + 86400 },
          acme: { directory: "Let's Encrypt", error: null, renews_at: renewsAt, stopped: false },
          passkeys: [{ id: 'phone', label: 'Phone', created: lastUsed, last_used: lastUsed }],
        });
      },
      [lastUsed, renewsAt],
    );
  const browserNow = () => clocked.evaluate(() => Math.floor(Date.now() / 1000));
  const until = (check: () => Promise<boolean>, message: string) => poll(check, { interval: 100, message });
  const opened = await browserNow();
  await pushConnect(opened, opened + 600);
  await clockedSettings.click();
  const connectPanel = clocked.getByRole('group', { name: 'Connect' });
  await openSettingsSection(clocked, 'Connect');
  const renews = connectPanel.getByText(/^Renews /);
  const renewsBefore = await renews.innerText();
  assert.match(renewsBefore, /^Renews in \d+ minutes$/);
  await clocked.clock.fastForward('02:00');
  await until(async () => (await renews.innerText()) !== renewsBefore, 'the renewal time stayed put');
  const signedIn = await browserNow();
  await pushConnect(signedIn, opened + 600);
  const lastUsed = connectPanel.getByText(/last used/);
  await until(async () => /last used now/.test(await lastUsed.innerText()), 'a new sign-in read as not now');
  assert.doesNotMatch(await lastUsed.innerText(), /last used in /);
  await clocked.close();
  console.log('PASS connect times follow the clock');

  await page.getByRole('button', { name: 'Commands', exact: true }).click();
  await toastIsOnTop('Toast before settings');
  const confirmationLabel = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().config.commands.find((command: any) => command.confirm).label;
  });
  await page.locator('dialog[open] input').fill(confirmationLabel);
  await page.locator('dialog[open]').getByText(confirmationLabel, { exact: true }).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('alertdialog').getByRole('button', { name: confirmationLabel }).waitFor();
  await toastIsOnTop('Toast before settings');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  await page
    .locator('[data-toast-id]')
    .filter({ hasText: 'Toast before settings' })
    .getByRole('button', { name: 'Dismiss notification' })
    .click();
  // A toast dismissed as a dialog opens still goes.
  const noToastRows = () => waitForAsync(page, async () => document.querySelectorAll('[data-toast-id]').length === 0);
  await noToastRows();
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().showToast('Toast dismissed as a dialog opens', 'error');
  });
  await toastIsOnTop('Toast dismissed as a dialog opens');
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    document.querySelector<HTMLButtonElement>('[data-toast-id] button[aria-label="Dismiss notification"]')!.click();
    useStore.getState().setSettingsOpen(true);
  });
  await page.locator('dialog[open]').waitFor();
  await noToastRows();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  console.log('PASS toast stacking and interaction across modal transitions');

  // Typing that keeps the same results must keep the top one highlighted
  // ("ab" also matches "about: system info" and "about: health").
  await page.getByRole('button', { name: 'Commands', exact: true }).click();
  const aboutHighlighted = () =>
    page.waitForFunction(() => {
      const options = document.querySelectorAll('dialog[open] [role="option"]');
      const active = document.querySelector('dialog[open] input')?.getAttribute('aria-activedescendant');
      return options.length === 3 && options[0].getAttribute('data-value') === 'about' && options[0].id === active;
    });
  await page.keyboard.type('ab');
  await aboutHighlighted();
  await page.keyboard.type('o');
  await aboutHighlighted();
  await page.keyboard.press('Backspace');
  await aboutHighlighted();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  console.log('PASS command palette keeps the top result highlighted');

  // The Health tab reports server programs and this browser. Chromium keeps the
  // clipboard API when the permission is denied.
  const clipboardPermission = async (setting: string) =>
    (await page.context().newCDPSession(page)).send('Browser.setPermission', {
      permission: { name: 'clipboard-read' },
      setting,
      origin: new URL(page.url()).origin,
    } as never);
  await clipboardPermission('denied');
  // Hold the fake agy's version, so its row is still checking while others finish.
  const agy = process.env.OODI_TEST_AGY;
  if (agy) {
    mkdirSync(agy, { recursive: true });
    writeFileSync(path.join(agy, 'hold'), '');
  }
  await page.getByRole('button', { name: 'Commands', exact: true }).click();
  await page.keyboard.type('about: health');
  await page.keyboard.press('Enter');
  const health = page.getByRole('tabpanel', { name: 'Health' });
  await health.getByText('Git mode, worktrees, and the branch names on sessions.').waitFor();
  if (agy) {
    const checking = health.getByRole('status').filter({ hasText: 'Checking the server…' });
    assert(await checking.isVisible());
    // Its row says so in text: one spinner for all checks.
    await health.locator('[data-health-checking]').first().waitFor();
    assert.equal(await health.locator('[data-spinner]').count(), 1);
    // The Health spinner is still with animations off.
    assert.equal(
      await checking.locator('[data-spinner]').evaluate((el) => el.getAnimations({ subtree: true }).length),
      0,
    );
    rmSync(path.join(agy, 'hold'));
  }
  await health.getByText('Default shell', { exact: true }).waitFor();
  await health.getByText('Neovim', { exact: true }).waitFor();
  await health.getByText('Claude Code', { exact: true }).waitFor();
  await health.getByText('Antigravity CLI', { exact: true }).waitFor();
  await health.getByText('ripgrep', { exact: true }).waitFor();
  // Results stream in after the list of checks.
  await page.waitForFunction(() => !document.querySelector('[data-health-checking]'));
  await health
    .getByText('No problems found')
    .or(health.getByText(/^Needs attention/))
    .waitFor();
  await health.getByText('This browser', { exact: true }).waitFor();
  await health.getByText('WebGPU', { exact: true }).waitFor();
  await health.getByText("Allow clipboard access in the browser's site settings.").waitFor();
  // Tab wraps past the last tab, even after clicking text.
  await health.getByText('Default shell', { exact: true }).click();
  await page.keyboard.press('Tab');
  await page.getByRole('tabpanel', { name: 'About' }).waitFor();
  await page.keyboard.press('Shift+Tab');
  await health.waitFor();
  // Switching tabs keeps the dialog's height.
  const dialogHeight = () => page.locator('dialog[open]').evaluate((el) => el.getBoundingClientRect().height);
  const healthHeight = await dialogHeight();
  await page.getByRole('tab', { name: 'About', exact: true }).click();
  await page.getByRole('tabpanel', { name: 'About' }).waitFor();
  assert.equal(await dialogHeight(), healthHeight);
  await page.getByRole('tab', { name: 'Health', exact: true }).click();
  await health.waitFor();
  // ArrowDown enters a panel without controls, so the keyboard can scroll it.
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.getByRole('tab', { name: 'System', exact: true }).click();
  const system = page.getByRole('tabpanel', { name: 'System' });
  await system.getByText('Shell', { exact: true }).waitFor();
  await page.keyboard.press('ArrowDown');
  assert(await system.evaluate((panel) => panel === document.activeElement));
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => {
    let scroller = document.activeElement?.parentElement;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
    return scroller && scroller.scrollTop > 0;
  });
  // Tab leaves it, with focus still in the dialog.
  await page.keyboard.press('Tab');
  await health.waitFor();
  assert(await page.evaluate(() => document.activeElement?.closest('dialog')?.open));
  await page.setViewportSize({ width: 1440, height: 900 });
  await clipboardPermission('prompt');
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  console.log('PASS health tab');

  // Ctrl-N/P cycle through the filtered results.
  await page.getByRole('button', { name: 'Commands', exact: true }).click();
  await page.keyboard.type('window');
  const waitForHighlight = (index: number) =>
    page.waitForFunction((index) => {
      const options = [...document.querySelectorAll('dialog[open] [role="option"]')];
      const active = document.querySelector('dialog[open] input')?.getAttribute('aria-activedescendant');
      return options.length > 1 && options.findIndex((option) => option.id === active) === index;
    }, index);
  await waitForHighlight(0);
  const windowCount = await page.locator('dialog[open] [role="option"]').count();
  await page.keyboard.press('Control+n');
  await waitForHighlight(1);
  await page.keyboard.press('Control+p');
  await waitForHighlight(0);
  await page.keyboard.press('Control+p');
  await waitForHighlight(windowCount - 1);
  await page.keyboard.press('Control+n');
  await waitForHighlight(0);
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  console.log('PASS command palette cycles results with Ctrl-N/P');

  // Cmd+Shift+P (Ctrl+Shift+P off macOS) opens it from a terminal, without the prefix.
  await page.locator('[data-pane-terminal]').first().click();
  await page.keyboard.press('ControlOrMeta+Shift+P');
  await page.locator('dialog[open] input').waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 1);
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  // It ends an armed prefix, like a binding would.
  const shownPanes = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      return session.windows[session.active_window].panes.length as number;
    });
  const panesBefore = await shownPanes();
  await page.locator('[data-pane-terminal]').first().click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('ControlOrMeta+Shift+P');
  await page.locator('dialog[open] input').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  await page.keyboard.press('%');
  // A split would be a control command, ahead of settled's ping.
  await settled(page);
  assert.equal(await shownPanes(), panesBefore, 'the prefix was disarmed');
  console.log('PASS Cmd+Shift+P opens the command palette');

  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    state.setOverlay({
      mode: 'picker',
      title: 'Test font picker',
      items: [
        { id: 'one', label: 'First font', active: true },
        { id: 'two', label: 'Second font' },
      ],
      onSelect: (id: string) => {
        (window as any).uiPicked = id;
      },
    });
  });
  await page.getByRole('heading', { name: 'Test font picker' }).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => (window as any).uiPicked), 'two');
  assert.equal(await page.locator('dialog[open]').count(), 1);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => (window as any).uiPicked), 'one');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });

  console.log('PASS UI forms, command confirmation, and picker');

  // Enter in the new-session prompt must not reach the pane it refocuses.
  await page.evaluate(() => ((window as any).paneTestInput = ''));
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().setOverlay({ mode: 'prompt', value: '', action: 'new-session' });
  });
  await page.getByRole('textbox', { name: 'Name' }).fill(`prompt-${Date.now()}`);
  await page.keyboard.press('Enter');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  await settled(page);
  assert.equal(await page.evaluate(() => (window as any).paneTestInput), '');
  console.log('PASS prompt Enter stays out of the pane');
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn('/recent-windows');
  });
  await page.locator('[data-recent-windows]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-recent-windows]').waitFor({ state: 'detached' });

  // Clicking a file focuses it, like moving to it with the keyboard.
  writeFileSync(path.join(repo, 'zz-clicked.txt'), 'clicked\n');
  await page.evaluate(
    async ({ id, path }) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setFileBrowserOpen(true, path, id, 'files');
    },
    { id: pane, path: repo },
  );
  const clicked = page.locator('[data-index]', { hasText: 'zz-clicked.txt' });
  assert.equal(await clicked.getAttribute('aria-current'), null);
  await clicked.click();
  await page.getByText('clicked', { exact: true }).waitFor();
  assert.equal(await clicked.getAttribute('aria-current'), 'true');
  // A selection ends with the browser.
  await page.keyboard.press(' ');
  await page.getByText('1 selected', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Close file browser' }).click();
  await page.getByRole('button', { name: 'Close file browser' }).waitFor({ state: 'hidden' });
  // Off the close button, whose tooltip would cover the toast once the browser reopens.
  await page.mouse.move(0, 0);
  const selected = await page.evaluate(async () => {
    const { useFileStore } = await import('/src/state/fileStore.ts' as string);
    return useFileStore.getState().selectedPaths.size;
  });
  assert.equal(selected, 0);
  console.log('PASS file click moves focus; selection clears on close');

  await page.evaluate(
    async ({ id, path }) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setFileBrowserOpen(true, path, id, 'git');
    },
    { id: pane, path: repo },
  );
  await page.getByText('main', { exact: true }).first().waitFor();
  assert.equal(await page.getByText(/selected$/).count(), 0);
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().showToast('Toast in Git browser', 'error');
  });
  await toastIsOnTop('Toast in Git browser');
  await page
    .getByRole('button', { name: 'Close file browser' })
    .evaluate((button) => (button.closest('[tabindex="-1"]') as HTMLElement).focus());
  await page.keyboard.press('c');
  await page.getByRole('heading', { name: 'Commit staged changes' }).waitFor();
  await toastIsOnTop('Toast in Git browser');
  await page.getByRole('textbox', { name: /^Subject/ }).pressSequentially('q rename c');
  await page.getByRole('textbox', { name: /^Body/ }).fill('Draft only.');
  assert.equal(await page.getByRole('textbox', { name: /^Subject/ }).inputValue(), 'q rename c');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Commit staged changes', exact: true }).waitFor({ state: 'hidden' });
  await toastIsOnTop('Toast in Git browser');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Close file browser' }).waitFor({ state: 'hidden' });
  await toastIsOnTop('Toast in Git browser');
  await page
    .locator('[data-toast-id]')
    .filter({ hasText: 'Toast in Git browser' })
    .getByRole('button', { name: 'Dismiss notification' })
    .click();

  console.log('PASS Git commit dialog input isolation');
  // Live theme changes must update both terminal and UI, including light mode.
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    const probe = document.createElement('span');
    probe.className = 'btm-mono';
    probe.id = 'font-probe';
    document.body.append(probe);
    (window as any).uiOriginalConfig = state.config;
    state.setConfig({
      ...state.config,
      animations: !state.config.animations,
      theme: { ...state.config.theme, background: '#f4f4f4', foreground: '#202020' },
      terminal: { ...state.config.terminal, fontFamily: 'Fira Code' },
    });
  });
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.theme === 'light' &&
      document.documentElement.hasAttribute('data-no-animations') === (window as any).uiOriginalConfig.animations &&
      getComputedStyle(document.querySelector('#font-probe')!).fontFamily.includes('Fira Code') &&
      getComputedStyle(document.body).fontFamily.includes('Geist Variable'),
  );
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    document.getElementById('font-probe')!.remove();
    useStore.getState().setConfig((window as any).uiOriginalConfig);
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'compact shell must not overflow horizontally',
  );
  // No top bar: the status bar's session button opens the drawer.
  await page.getByRole('toolbar', { name: 'Terminal controls' }).getByRole('button').first().click();
  await page.locator('dialog.btm-side-nav').getByRole('button', { name: 'Settings', exact: true }).click();
  const compact = await page.getByRole('dialog', { name: 'Settings', exact: true }).boundingBox();
  assert(compact && compact.x >= 0 && compact.width <= 390);
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  console.log(
    'PASS UI colors, typography, modal focus, command confirmation, picker, recent windows, and compact layout',
  );
} finally {
  await browser.close();
  rmSync(repo, { recursive: true, force: true });
  const removed = await fetch(`${url}/api/sessions/${session.id}`, { method: 'DELETE', headers });
  assert(removed.ok);
}
