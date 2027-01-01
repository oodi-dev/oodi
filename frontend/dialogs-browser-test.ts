/**
 * Run with `bun browser-test-stack.ts dialogs-browser-test.ts`. `OODI_TEST_SCHEME` and `OODI_TEST_DEVICE` run a
 * part of it, and `OODI_DIALOG_SCREENSHOTS` saves each dialog at that path prefix.
 */
// Sign-in, the smaller dialogs and what floats over a pane, in both color schemes, in Chromium on a desktop
// and WebKit on a phone: names, contrast, touch areas and focus.
import assert from 'node:assert/strict';
import { webkit, type Locator, type Page } from 'playwright';
import {
  checkContrast, command, hasFocus, launchBrowser, poll, schemes, setColorScheme, settled, signIn, step, tabKey, takesConversion, testDevices,
  touchMisses, waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const shots = process.env.OODI_DIALOG_SCREENSHOTS;

const GB = 1024 ** 3;
const INFO = {
  version: '0.0.1', profile: null, config_file: '/home/ada/.config/oodi/config.toml',
  state_file: '/home/ada/.local/state/oodi/state.json', token_file: '/home/ada/.config/oodi/token',
  token_source: 'token file', listen_address: '127.0.0.1:8004', executable: '/usr/local/bin/oodi',
  log_files: '/home/ada/.local/state/oodi/logs', instance: 'test', pid: 1,
};
const SYSTEM = {
  user: 'ada', host_name: 'engine', os: 'Ubuntu 24.04 LTS', os_id: 'ubuntu', arch: 'x86_64', model: 'Analytical 1',
  kernel: '6.8.0', uptime: 93_784, shell: 'fish 4.0.0', cpu: { brand: 'Example CPU', threads: 16, mhz: 3200 },
  memory: { used: 12 * GB, total: 32 * GB }, swap: { used: 3 * GB, total: 4 * GB },
  disks: [{ mount: '/', file_system: 'ext4', usage: { used: 470 * GB, total: 500 * GB }, removable: false }],
  addresses: [{ interface: 'eth0', address: '192.0.2.10/24' }], load: [0.5, 0.75, 1], processes: 321, locale: 'en_US',
};
const check = (name: string, status: string, value: string, note: string | null = null) => ({
  name, status, value, note, path: status === 'ok' ? `/usr/bin/${name.toLowerCase()}` : null, purpose: `What ${name} is for.`,
});
const CHECKS = [
  check('Git', 'ok', '2.51.0'), check('Neovim', 'missing', 'Not found'),
  check('ripgrep', 'warning', '11.0.0', 'Too old for search in files.'), check('fd', 'error', 'Failed', 'It did not start.'),
];
const HEALTH = [
  { type: 'plan', groups: [{ title: 'Programs', checks: CHECKS.map(({ name }) => name) }], path: ['/usr/local/bin', '/usr/bin'] },
  ...CHECKS.map((check, index) => ({ type: 'check', group: 0, index, check })),
];
const SANDBOX = {
  instance: 'oodi-sandbox', state: 'Running', release: '24.04 LTS', cpus: 4, panes: 2,
  memory: { used: 2 * GB, total: 8 * GB }, disk: { used: 9 * GB, total: 40 * GB },
};

const setState = (page: Page, change: object) =>
  page.evaluate(async (change) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.setState(change);
  }, change);
const show = (page: Page, overlay: object | null) => setState(page, { overlay });

for (const { name: device, phone, options } of testDevices) {
  const browser = await launchBrowser(phone ? webkit : undefined);
  try {
    for (const scheme of schemes) {
      const page = await browser.newPage({ ...options, colorScheme: scheme });
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/api/info', (route) => route.fulfill({ json: INFO }));
      await page.route('**/api/system', (route) => route.fulfill({ json: SYSTEM }));
      await page.route('**/api/update', (route) => route.fulfill({ json: { state: 'current', latest: '0.0.1' } }));
      let codes = 0;
      let canPair = true;
      await page.route('**/api/pair', (route) =>
        canPair ? route.fulfill({ json: { code: `c0de${++codes}`, expires_in: 600 } }) : route.fulfill({ status: 500 }),
      );
      await page.route('**/api/multipass', (route) => route.fulfill({ json: SANDBOX }));
      await page.route('**/api/health/stream', (route) =>
        route.fulfill({ body: HEALTH.map((event) => JSON.stringify(event) + '\n').join('') }),
      );
      const press = (target: Locator) => (phone ? target.tap() : target.click());
      /** Where the text is, though its row's control is over it. */
      const pressAt = (text: Locator) => (phone ? text.tap({ force: true }) : text.click({ force: true }));
      const capture = async (name: string, target: Locator) => {
        await target.waitFor();
        await settled(page);
        await page.evaluate(() => document.fonts.ready);
        if (shots) await page.screenshot({ path: `${shots}-${device}-${scheme}-${name}.png`, animations: 'disabled' });
        await checkContrast(target, `${device} ${scheme} ${name}`);
        // A checkbox in a list is its whole row, and a label's tip leaves room to the field below.
        const controls = target.locator('button:not([data-info-tip]), input:not(li input, [aria-hidden]), textarea');
        if (phone) assert.deepEqual(await touchMisses(controls), [], name);
      };
      const on = (name: string) => `${name}, ${scheme}, on a ${device}`;

      await step(on('sign-in'), async () => {
        // A cold Vite takes a while.
        await page.goto(`${url}/s/0`, { timeout: 30_000 });
        const field = page.getByLabel('Access token');
        await field.fill('wrong');
        await press(page.getByRole('button', { name: 'Connect', exact: true }));
        await page.getByRole('alert').getByText('The access token is incorrect.').waitFor();
        assert(await field.isEditable());
        if (shots) await page.screenshot({ path: `${shots}-${device}-${scheme}-sign-in.png` });
        await checkContrast(page.locator('#access-token'), on('sign-in'));
      });
      await signIn(page, `${url}/s/0`);
      await waitForAsync(page, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().terminals.size > 0 && !!useStore.getState().config;
      });
      await setColorScheme(page, scheme);
      await page.evaluate(() => import('/test-fixtures/dialogs.tsx' as string));
      await page.waitForFunction(() => window.dialogs !== undefined);
      const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ visible: true });
      const closed = () => dialog.waitFor({ state: 'hidden' });
      const pane = await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return [...useStore.getState().terminals.keys()][0] as string;
      });

      await step(on('info'), async () => {
        for (const [tab, name] of [['about', 'About'], ['system', 'System'], ['health', 'Health']]) {
          // On a computer.
          if (phone && tab === 'system') continue;
          await show(page, { mode: 'info', title: 'About oodi', tab });
          const panel = page.getByRole('tabpanel', { name });
          await panel.waitFor();
          if (tab === 'about') await panel.getByText('Up to date (latest release: 0.0.1)').waitFor();
          if (tab === 'system') await panel.getByText('This browser').waitFor();
          if (tab === 'health') await panel.getByText(/^Needs attention/).waitFor();
          await capture(`info-${tab}`, dialog);
          await show(page, null);
          await closed();
        }
      });
      await step(on('keys'), async () => {
        await show(page, { mode: 'keys', title: 'Key bindings', view: 'windows' });
        await capture('keys', dialog);
        await press(page.getByRole('tab', { name: 'Editor', exact: true }));
        await page.getByRole('tabpanel', { name: 'Editor' }).waitFor();
        await capture('keys-editor', dialog);
        const tab = page.getByRole('tab', { name: 'Editor', exact: true });
        const panel = page.getByRole('tabpanel', { name: 'Editor' });
        await tab.focus();
        const before = await tab.evaluate((el) => getComputedStyle(el).backgroundColor);
        await page.keyboard.press('ArrowDown');
        assert(await hasFocus(panel));
        assert.equal(await panel.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
        assert.notEqual(await tab.evaluate((el) => getComputedStyle(el).backgroundColor), before);
        await page.keyboard.press('Escape');
        await closed();
      });
      await step(on('confirmations'), async () => {
        await show(page, {
          mode: 'confirm', title: 'Kill window "logs"?', description: 'Its 2 panes close, and anything running in them stops.',
          actionLabel: 'Kill window',
        });
        await capture('confirm', dialog);
        assert(await hasFocus(dialog.getByRole('button', { name: 'Cancel' })));
        // Not with a modifier.
        await page.keyboard.press('Control+n');
        assert(await dialog.isVisible());
        await page.keyboard.press('n');
        await closed();
        await page.evaluate(() => window.dialogs.show('confirm'));
        await page.getByText('Checking what runs…').waitFor();
        await page.evaluate(() => window.dialogs.found([{ pane_id: 'a', window: 'server', program: 'cargo' }]));
        await page.getByText('server: cargo').waitFor();
        await capture('page-confirm', dialog);
        assert(await hasFocus(dialog.getByRole('button', { name: 'Back' })));
        // Its option is required.
        await page.keyboard.press('y');
        assert(await dialog.isVisible());
        await press(dialog.getByRole('checkbox', { name: 'Keep the branch' }));
        await page.keyboard.press('y');
        await closed();
        assert.deepEqual(await page.evaluate(() => window.dialogs.log.splice(0)), ['confirm true 1']);
        // Its Close button and a press outside refuse too, once, and the focus goes back.
        const opener = page.getByRole('button', { name: 'Ask', exact: true });
        for (const refuse of [
          // A phone has Back alone.
          () => press(dialog.getByRole('button', { name: phone ? 'Back' : 'Close', exact: true })),
          () => (phone ? page.touchscreen.tap(5, 5) : page.mouse.click(5, 5)),
        ]) {
          await opener.focus();
          await page.evaluate(() => window.dialogs.show('confirm'));
          await dialog.waitFor();
          assert(await hasFocus(dialog.getByRole('button', { name: 'Back' })));
          await settled(page);
          await refuse();
          await closed();
          assert.deepEqual(await page.evaluate(() => window.dialogs.log.splice(0)), ['close']);
          assert(await hasFocus(opener));
        }
      });
      await step(on('broadcast'), async () => {
        await page.evaluate(() => window.dialogs.show('broadcast'));
        await capture('broadcast', dialog);
        assert(await hasFocus(dialog.getByRole('textbox', { name: 'Prompt' })));
        // A press anywhere in a row counts, but not for an agent that can't take a prompt.
        const first = dialog.getByRole('checkbox', { name: 'Claude Code 1' });
        const heights = await dialog.getByRole('listitem').evaluateAll((rows) => rows.map((row) => row.clientHeight));
        if (phone) assert(Math.min(...heights) >= 44, `${heights}`);
        assert(await first.isChecked());
        await pressAt(dialog.getByText('work › agent-1'));
        assert(!(await first.isChecked()));
        await press(dialog.getByText('idle', { exact: true }));
        assert(await first.isChecked(), 'the state counts as the row');
        await press(dialog.getByText('idle', { exact: true }));
        assert(!(await first.isChecked()));
        await pressAt(dialog.getByText('blocked', { exact: true }));
        await pressAt(dialog.getByText('work › agent-3'));
        assert(!(await dialog.getByRole('checkbox', { name: 'Claude Code 3' }).isChecked()));
        await press(dialog.getByRole('button', { name: 'Select all' }));
        assert(await first.isChecked());
        // A long state goes below the name, and a long place wraps.
        const size = page.viewportSize()!;
        for (const width of phone ? [390, 320] : [size.width]) {
          await page.setViewportSize({ ...size, width });
          await settled(page);
          const row = dialog.getByRole('listitem').filter({ hasText: 'Claude Code 4' });
          const { scrolls, name, inside } = await row.evaluate((row) => {
            const text = [...row.querySelectorAll('span')].find((el) => el.textContent === 'Claude Code 4')!;
            const box = row.getBoundingClientRect();
            return {
              scrolls: row.scrollWidth - row.clientWidth,
              name: text.getBoundingClientRect().height / parseFloat(getComputedStyle(text).lineHeight),
              inside: [...row.querySelectorAll('*')].every((el) => el.getBoundingClientRect().right <= box.right + 1),
            };
          });
          assert(scrolls <= 0 && inside, `the row fits at ${width}px`);
          assert(name < 1.5, `the name has one line at ${width}px, not ${name}`);
          if (shots && phone) await page.screenshot({ path: `${shots}-${device}-${scheme}-broadcast-${width}.png` });
        }
        await page.setViewportSize(size);
        await page.keyboard.press('Escape');
        await closed();
      });
      await step(on('prompt and picker'), async () => {
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { config } = useStore.getState();
          useStore.setState({
            config: { ...config, multipass: true },
            overlay: {
              mode: 'prompt', value: 'work', action: 'new-session',
              sandbox: { enabled: true, mount: '/home/ada/engine', shell: 'fish' },
            },
          });
        });
        await capture('prompt', dialog);
        const name = dialog.getByRole('textbox', { name: 'Name' });
        assert(await hasFocus(name));
        // Enter does nothing without a mount.
        await dialog.getByRole('textbox', { name: 'Mount' }).fill('');
        await name.press('Enter');
        assert(await dialog.isVisible());
        await page.keyboard.press('Escape');
        await closed();
        // Enter that ends an input method's conversion isn't an answer.
        await show(page, { mode: 'prompt', value: '', action: 'new-worktree' });
        const branch = dialog.getByRole('textbox', { name: 'Branch' });
        await branch.waitFor();
        assert(!(await takesConversion(branch)));
        await settled(page);
        assert(await dialog.isVisible());
        await branch.press('Enter');
        await closed();
        await show(page, {
          mode: 'picker', title: 'Choose a font',
          items: ['JetBrains Mono', 'Fira Code', 'Cascadia Code'].map((label, i) => ({ id: label, label, active: !i })),
        });
        await capture('picker', dialog);
        const row = (name: string) => dialog.getByRole('button', { name });
        assert(await hasFocus(row('JetBrains Mono')));
        await page.keyboard.press('j');
        await page.waitForFunction(() => document.activeElement?.textContent === 'Fira Code');
        assert.equal(await row('Fira Code').getAttribute('aria-current'), 'true');
        await page.keyboard.press('Escape');
        await closed();

        const ran = () => page.evaluate(() => window.dialogs.log.splice(0));
        await ran();
        for (const [shown, name, keys, logged] of [
          ['create', 'Name', 'Enter', 'create añejo'], ['commit', 'Subject', 'Control+Enter', 'commit añejo'],
          ['branch', 'Branch name', 'Enter', 'create_branch añejo'],
        ] as const) {
          await page.evaluate((shown) => window.dialogs.show(shown), shown);
          await dialog.waitFor();
          if (shown === 'branch') await page.keyboard.press('c');
          const field = dialog.getByRole('textbox', { name, exact: true });
          await field.fill('añejo');
          assert(!(await takesConversion(field, { ctrlKey: keys !== 'Enter' })));
          await settled(page);
          assert(await field.isVisible());
          assert.deepEqual(await ran(), [], shown);
          await field.press(keys);
          await poll(async () => (await page.evaluate(() => window.dialogs.log.length)) > 0);
          assert.deepEqual(await ran(), [logged]);
          await page.evaluate(() => window.dialogs.show(null));
          await closed();
        }

        const ask = async (pickLabel?: string) => {
          await page.evaluate(async (pickLabel) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            window.dialogs.log.length = 0;
            const items = ['Cancel', 'Apply all changes', 'Later'].map((label) => ({ id: label, label }));
            const onSelect = (id: string) => window.dialogs.log.push(id);
            useStore.setState({ overlay: { mode: 'picker', title: 'Apply?', items, pickLabel, onSelect } });
          }, pickLabel);
          await dialog.waitFor();
          await poll(() => hasFocus(row('Cancel')));
        };
        const picked = () => page.evaluate(() => window.dialogs.log);
        for (const pickLabel of [undefined, 'choose']) {
          // Enter picks the row with the focus, however it got there, and a new question starts at its first.
          await ask(pickLabel);
          await page.keyboard.press('ArrowDown');
          await poll(() => hasFocus(row('Apply all changes')));
          await page.keyboard.press(tabKey(page, true));
          assert(await hasFocus(row('Cancel')));
          await page.keyboard.press('Enter');
          await closed();
          assert.deepEqual(await picked(), ['Cancel']);
          // Closing never picks.
          for (const name of pickLabel ? ['Close'] : ['Close', 'Done'])
            for (const key of ['Enter', 'Space']) {
              await ask(pickLabel);
              await page.keyboard.press('ArrowDown');
              await poll(() => hasFocus(row('Apply all changes')));
              await dialog.getByRole('button', { name, exact: true }).focus();
              await page.keyboard.press(key);
              await closed();
              assert.deepEqual(await picked(), [], `${key} on ${name}`);
            }
          // A tap on a hint does, wherever the focus is.
          await ask(pickLabel);
          await dialog.getByRole('button', { name: 'Close', exact: true }).focus();
          await press(dialog.getByRole('button', { name: /^enter: / }));
          await closed();
          assert.deepEqual(await picked(), ['Cancel']);
        }
      });
      await step(on('config error'), async () => {
        const setError = (error: string | null) =>
          page.evaluate(async (error) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            const { config, serverConfig } = useStore.getState();
            useStore.setState({
              config: { ...config, config_error: error },
              serverConfig: { ...serverConfig, config_error: error },
            });
          }, error);
        await setError('TOML parse error at line 3, column 1\n  |\n3 | fontsize = "big"\n  | ^^^^^^^^\nunknown field `fontsize`');
        const showError = page.getByRole('button', { name: 'Show error' });
        await showError.waitFor();
        await capture('config-banner', page.locator('[data-status="error"]'));
        await press(showError);
        await dialog.getByText('/home/ada/.config/oodi/config.toml').waitFor();
        await capture('config-error', dialog);
        // Fixing the file closes it.
        await setError(null);
        await closed();
      });
      if (!phone) await step(on('Multipass and Tailnet'), async () => {
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.setState({
            sandboxHealth: { instance: 'oodi-sandbox', level: 'ok', summary: 'running', chat_agents: {} },
            tailscale: { state: 'serving', url: 'https://engine.example.ts.net' },
          });
        });
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setOverlay({ mode: 'sandbox' });
        });
        const sandbox = page.getByRole('dialog', { name: 'Multipass sandbox' });
        await sandbox.getByRole('button', { name: 'Restart' }).waitFor();
        await capture('multipass', sandbox);
        await page.keyboard.press('Escape');
        await sandbox.waitFor({ state: 'hidden' });
        await press(page.getByRole('button', { name: 'Tailnet', exact: true }).filter({ visible: true }));
        const tailnet = page.getByRole('dialog', { name: 'Tailnet' });
        await tailnet.getByRole('img', { name: 'QR code' }).waitFor();
        await capture('tailnet', tailnet);
        // Each copy of the link has a code of its own.
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        const copyLink = tailnet.getByRole('button', { name: 'Copy sign-in link' });
        const shownCodes = codes;
        await press(copyLink);
        await tailnet.getByText('Copied', { exact: true }).waitFor({ state: 'attached' });
        assert.equal(codes, shownCodes + 1);
        assert.equal(
          await page.evaluate(() => navigator.clipboard.readText()),
          `https://engine.example.ts.net/pair?code=c0de${codes}`,
        );
        canPair = false;
        await press(copyLink);
        await tailnet.getByText('Couldn’t copy', { exact: true }).waitFor({ state: 'attached' });
        canPair = true;
        await page.keyboard.press('Escape');
        await tailnet.waitFor({ state: 'hidden' });
        await setState(page, { sandboxHealth: null, tailscale: null });
      });
      await step(on('cards'), async () => {
        await page.evaluate(() => window.dialogs.show('cards'));
        await capture('cards', page.getByRole('region', { name: 'Cards' }));
        await page.evaluate(() => window.dialogs.show(null));
      });
      await step(on('pane widgets'), async () => {
        const run = async (text: string) => {
          const response = await page.request.post(`${url}/api/panes/${pane}/input`, { data: { text, keys: ['Enter'] } });
          assert(response.ok());
        };
        const widget = page.locator('[data-pane-widget]:not(.opacity-0)');
        const gone = () => page.locator('[data-pane-widget]').waitFor({ state: 'detached' });
        await run(`clear; printf 'alpha\\tfirst note\\nbeta\\ngamma\\n' | "$OODI_BIN" pick --multi --prompt Choose`);
        await widget.getByText('gamma').waitFor();
        await press(widget.getByText('beta'));
        await widget.getByText(/1 marked/).waitFor();
        await capture('picker-pane', widget);
        assert(await hasFocus(widget.getByRole('textbox', { name: 'Choose' })));
        assert.equal(await widget.getByRole('img', { name: 'Marked' }).count(), 1);
        await page.keyboard.press('Escape');
        await gone();
        await run('clear; "$OODI_BIN" confirm "Deploy the site?"');
        await capture('confirm-pane', widget);
        await page.keyboard.press('Escape');
        await gone();
        await run('clear; "$OODI_BIN" input --prompt Branch');
        await capture('input-pane', widget);
        await page.keyboard.press('Escape');
        await gone();
      });
      await step(on('popup'), async () => {
        await command(page, { type: 'open_popup', pane_id: pane, command: 'echo ready; cat', title: 'Release notes' });
        const popup = page.locator('[data-popup]');
        await dialog.and(page.getByLabel('Release notes')).waitFor();
        await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-popup] [data-pane-terminal]')?.innerText.includes('ready'));
        if (shots) await page.screenshot({ path: `${shots}-${device}-${scheme}-popup.png` });
        await press(popup.getByRole('button', { name: 'Close popup' }));
        await popup.waitFor({ state: 'hidden' });
      });
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
