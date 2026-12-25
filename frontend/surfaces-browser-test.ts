/**
 * Run with `bun browser-test-stack.ts surfaces-browser-test.ts`. `OODI_TEST_SCHEME` and `OODI_TEST_DEVICE` run a
 * part of it, and `OODI_SURFACE_SCREENSHOTS` saves each view at that path prefix.
 */
// The controls of what covers a pane (the editors, the browser, VS Code, search), in both color schemes, in
// Chromium on a desktop and WebKit on a tablet, as phones have none of them: names, contrast, touch areas, keys and focus.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit, type Locator, type WebSocketRoute } from 'playwright';
import {
  checkContrast, command, hasFocus, launchBrowser, poll, schemes, setColorScheme, settled, signIn, step, takesConversion,
  testDevices, touchMisses, waitForAsync, writeConfig,
} from './browser-test-utils';
import type { SurfaceName } from './test-fixtures/surfaces';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
const lspDir = process.env.OODI_TEST_LSP;
assert(token && lspDir, 'run through browser-test-stack.ts');
mkdirSync(lspDir, { recursive: true });
const shots = process.env.OODI_SURFACE_SCREENSHOTS;
const before = !!process.env.OODI_SURFACE_BEFORE;

const api = async (route: string, method = 'GET', body?: unknown) => {
  const response = await fetch(`${url}${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert(response.ok, `${route}: ${response.status}`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
};

writeConfig(
  [
    ...['fake', 'missing'].flatMap((name) => [
      `[language-server.${name}]`,
      `command = "${name === 'fake' ? 'fake-lsp' : 'oodi-missing-lsp'}"`,
    ]),
    '[[language]]',
    'name = "fake"',
    'file-types = ["fake"]',
    'language-servers = ["fake", "missing"]',
    '',
  ].join('\n'),
);

/** A page as the server's Chromium sends it. */
const frame = async (locator: Locator) => {
  const { data, width, height } = await locator.evaluate(async () => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [800, 600];
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 800, 600);
    ctx.fillStyle = '#245';
    ctx.font = '32px sans-serif';
    ctx.fillText('Example page', 40, 80);
    return { data: canvas.toDataURL('image/jpeg').split(',')[1], width: canvas.width, height: canvas.height };
  });
  const header = Buffer.alloc(4);
  header.writeUInt16BE(width, 0);
  header.writeUInt16BE(height, 2);
  return Buffer.concat([header, Buffer.from(data, 'base64')]);
};

const TABLET = { hasTouch: true, viewport: { width: 780, height: 1024 } };
for (const { phone: touch, options } of testDevices) {
  const device = touch ? 'tablet' : 'desktop';
  const browser = await launchBrowser(touch ? webkit : undefined);
  try {
    for (const scheme of schemes) {
      const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-surfaces-')));
      const file = (name: string, text: string) => {
        const target = path.join(dir, name);
        writeFileSync(target, text);
        return target;
      };
      const main = file('main.fake', 'let bad = 1;\nuse thing;\nmore thing\nthing again\n');
      const notes = file('notes.md', '# Notes\n\nA thing to do.\n');
      file('other.fake', 'thing defined here\n');
      const session: { id: string; name: string } = await api('/api/sessions', 'POST', {
        name: `surfaces-${device}-${scheme}`,
        cwd: dir,
      });
      const page = await browser.newPage({ ...(touch ? TABLET : options), colorScheme: scheme });
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const press = (target: Locator) => (touch ? target.tap() : target.click());
      const on = (name: string) => `${name}, ${scheme}, on a ${device}`;
      /** `controls` is false where they don't take touches, such as a program's own. */
      const capture = async (name: string, target: Locator, controls = true) => {
        await target.waitFor();
        await settled(page);
        await page.evaluate(() => document.fonts.ready);
        if (shots) await page.screenshot({ path: `${shots}-${device}-${scheme}-${name}.png`, animations: 'disabled' });
        if (before) return;
        // Not the editor's text, whose colors are the terminal's.
        const parts = (await target.getAttribute('data-editor-pane'))
          ? await target.locator('[role="tablist"], .cm-panels, [data-status], [data-editor-status]').all()
          : [target];
        for (const part of parts) {
          await checkContrast(part, on(name));
          // Nor links in a sentence, nor a language server's dot, whose state wider panes write out.
          const pressed = part.locator('button:not([data-info-tip], [data-lsp-state]), input');
          if (touch && controls) assert.deepEqual(await touchMisses(pressed), [], on(name));
        }
      };
      // The browser's Chromium.
      let chromium: WebSocketRoute | undefined;
      let connections = 0;
      await page.routeWebSocket(/\/ws\/browser(\?|$)/, (ws) => {
        chromium = ws;
        connections++;
        ws.onMessage((message) => {
          sent.push(JSON.parse(String(message)));
        });
      });
      const sent: { type: string; url?: string }[] = [];
      let vscode: object = { state: 'license' };
      await page.route('**/api/vscode', (route) => route.fulfill({ json: vscode }));
      await page.route('**/api/editors', (route) => route.fulfill({ json: { running: ['neovim'] } }));

      // A cold Vite takes a while.
      page.setDefaultNavigationTimeout(30_000);
      await signIn(page, `${url}/s/${encodeURIComponent(session.name)}`);
      await waitForAsync(page, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().terminals.size > 0 && useStore.getState().config !== null;
      });
      await setColorScheme(page, scheme);
      const pane: string = await page.evaluate(async (id) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().getActivePaneId(id);
      }, session.id);
      const openFile = (path: string) =>
        api(`/api/panes/${pane}/open-editor`, 'POST', { path, line: 1, editor: 'native' });
      const setOpen = (surface: 'Browser' | 'Vscode', open: boolean) =>
        page.evaluate(
          async ({ surface, open, pane }) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            useStore.getState()[`set${surface}Open`](open, pane);
          },
          { surface, open, pane },
        );
      const editor = page.locator(`[data-editor-pane="${pane}"]`);
      const text = page.locator(`[data-native-editor][data-pane-id="${pane}"]`);
      const tab = (name: string) => editor.getByRole('tab', { name });
      const menu = page.getByRole('menu').filter({ visible: true });
      const dialog = page.getByRole('dialog').filter({ visible: true });
      const openTabMenu = async (target: Locator) => {
        if (!touch) return target.click({ button: 'right' });
        // Playwright has no long press.
        await target.evaluate((el) => {
          const { x, y } = el.getBoundingClientRect();
          const at = { clientX: x + 20, clientY: y + 10 };
          el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, ...at }));
        });
      };

      await step(on('retry failed editor and Vim downloads'), async () => {
        await page.route('**/nativeEditor/paneEditor.ts*', (route) => route.abort(), { times: 1 });
        await openFile(notes);
        const failure = editor.getByRole('heading', { name: "Couldn't load the editor" });
        await failure.waitFor();
        assert.equal(await editor.getByText('Opening…').count(), 0);
        if (scheme === 'light') {
          // In a short pane the heading must start in view and the button must scroll into reach.
          const size = page.viewportSize()!;
          if (!touch) {
            await page.setViewportSize({ ...size, height: 150 });
            await settled(page);
            assert((await failure.boundingBox())!.y >= (await editor.getByRole('tabpanel').boundingBox())!.y);
          }
          await press(editor.getByRole('button', { name: 'Try again' }));
          if (!touch) await page.setViewportSize(size);
        } else {
          // Files keep the editor mounted even while it is hidden.
          await command(page, { type: 'editor_view', pane_id: pane, op: { kind: 'hide' } });
          await editor.waitFor({ state: 'hidden' });
          await command(page, { type: 'editor_view', pane_id: pane, op: { kind: 'show' } });
        }
        await text.getByText('A thing to do.').waitFor();
        const { pane_id: other } = await api(`/api/panes/${pane}/split`, 'POST', { direction: 'down', select: false });
        await api(`/api/panes/${other}/open-editor`, 'POST', { path: notes, line: 1, editor: 'native' });
        const second = page.locator(`[data-editor-pane="${other}"]`);
        await second.getByText('A thing to do.').waitFor();
        const failureToast = page.locator('[data-btm-toast]').filter({ hasText: "Couldn't load Vim keybindings" });
        let downloads = 0;
        await page.route('**/nativeEditor/vim.ts*', (route) => (++downloads === 1 ? route.abort() : route.continue()));
        const vim = async (vim_mode: boolean) => {
          await command(page, { type: 'update_config', update: { vim_mode } });
          await settled(page);
        };
        await vim(true);
        await failureToast.first().waitFor();
        await settled(page);
        assert.equal(downloads, 1);
        assert.equal(await failureToast.count(), 1);
        await vim(false);
        await failureToast.waitFor({ state: 'detached' });
        await vim(true);
        await editor.getByLabel('Vim mode').getByText('NORMAL').waitFor();
        await second.getByLabel('Vim mode').getByText('NORMAL').waitFor();
        await vim(false);
        await editor.getByLabel('Vim mode').waitFor({ state: 'detached' });
        await api(`/api/panes/${other}`, 'DELETE');
        await second.waitFor({ state: 'detached' });
        assert.deepEqual(errors, []);
      });
      await step(on('editor'), async () => {
        await openFile(main);
        await text.getByText('let bad = 1;').waitFor();
        await editor.locator('[data-lsp-state="ready"]').waitFor();
        await editor.locator('[data-lsp-state="failed"]').waitFor();
        await editor.locator('.cm-lsp-code-lens').first().waitFor();
        await capture('editor', editor);
        if (before) return;
        // Narrow panes show only the dot. A press tells the rest, also on touchscreens.
        const dot = editor.locator('[data-lsp-state="failed"]');
        const details = page.getByRole('tooltip').filter({ hasText: 'oodi-missing-lsp' });
        await press(dot);
        await details.waitFor();
        await press(dot);
        await details.waitFor({ state: 'hidden' });
      });
      await step(on('find and replace'), async () => {
        await text.focus();
        await page.keyboard.press('ControlOrMeta+f');
        const find = editor.getByRole('textbox', { name: 'Find', exact: true });
        await poll(() => hasFocus(find));
        await find.fill('thing');
        await editor.getByRole('status', { name: 'Search results' }).getByText('1 of 3').waitFor();
        for (const key of ['Enter', 'Escape']) assert(before || !(await takesConversion(find, { key })), key);
        await press(editor.getByRole('button', { name: 'Match case' }));
        await editor.getByRole('button', { name: 'Match case', pressed: true }).waitFor();
        await capture('find', editor);
        await press(editor.getByRole('button', { name: 'Use regular expression' }));
        await find.fill('(');
        await capture('find-invalid', editor);
        await find.fill('');
        await press(editor.getByRole('button', { name: 'Use regular expression' }));
        await find.press('Escape');
        await find.waitFor({ state: 'detached' });
        await poll(() => hasFocus(text));
      });
      await step(on('tabs'), async () => {
        await openTabMenu(tab('notes.md'));
        await capture('tab-menu', menu);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        await text.focus();
        await page.keyboard.press('ControlOrMeta+End');
        await page.keyboard.type('mine');
        await tab('main.fake').locator('[aria-label="Unsaved"]').waitFor();
        await tab('main.fake').focus();
        await page.keyboard.press('Delete');
        await capture('save', dialog);
        // Hidden, it must not leave the page behind a modal dialog.
        const view = (kind: 'hide' | 'show') => command(page, { type: 'editor_view', pane_id: pane, op: { kind } });
        await view('hide');
        await page.locator('dialog:modal').waitFor({ state: 'detached' });
        await page.locator(`[data-pane-id="${pane}"] [data-pane-terminal]`).click({ trial: true });
        await view('show');
        await dialog.waitFor();
        await press(dialog.getByRole('button', { name: 'Cancel' }));
        await dialog.waitFor({ state: 'hidden' });
      });
      await step(on('changed on disk'), async () => {
        file('main.fake', `${readFileSync(main, 'utf8')}theirs\n`);
        await editor.getByText('Changed on disk', { exact: true }).waitFor();
        await capture('changed', editor);
        await press(editor.getByRole('button', { name: 'Reload', exact: true }));
        await editor.getByText('Changed on disk', { exact: true }).waitFor({ state: 'detached' });
        await poll(() => hasFocus(text));
      });
      await step(on('other unsaved files'), async () => {
        // Renaming a word changes the file that isn't open too.
        await text.focus();
        await page.keyboard.press('ControlOrMeta+Home');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('End');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('F2');
        await page.getByLabel('New name').fill('item');
        await page.keyboard.press('Enter');
        await press(editor.getByRole('button', { name: 'Other unsaved files' }));
        await capture('unsaved', menu);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
      });
      await step(on('no open files'), async () => {
        await press(tab('notes.md').locator('[data-tab-close]'));
        await tab('notes.md').waitFor({ state: 'detached' });
        await command(page, { type: 'editor_view', pane_id: pane, op: { kind: 'close', path: main } });
        await command(page, { type: 'editor_view', pane_id: pane, op: { kind: 'show' } });
        await editor.getByText('No open files').first().waitFor();
        await capture('empty', editor.getByRole('tabpanel'));
        await command(page, { type: 'editor_view', pane_id: pane, op: { kind: 'hide' } });
      });
      await step(on('search'), async () => {
        const terminal = page.locator(`[data-pane-id="${pane}"] [data-pane-terminal]`);
        await api(`/api/panes/${pane}/input`, 'POST', { text: 'clear; echo needle one; echo needle two', keys: ['Enter'] });
        await terminal.getByText('needle two').last().waitFor();
        await page.evaluate(async (pane) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setSearchPaneId(pane);
        }, pane);
        const bar = page.locator('[data-pane-search]');
        const field = bar.getByLabel('Search scrollback');
        await poll(() => hasFocus(field));
        await field.fill('needle');
        await bar.getByText(/^\d\/\d$/).waitFor();
        await capture('search', bar);
        if (!before) {
          // In a narrow pane the buttons go below the field.
          await bar.evaluate((el) => (el.style.width = '14rem'));
          const top = async (target: Locator) => (await target.boundingBox())!.y;
          const older = bar.getByRole('button', { name: 'Older match' });
          assert((await top(older)) > (await top(field)));
          if (touch) assert.deepEqual(await touchMisses(bar.locator('button, input')), [], on('narrow search'));
          await bar.evaluate((el) => (el.style.width = ''));
        }
        if (!before) {
          const at = await bar.getByText(/^\d\/\d$/).innerText();
          for (const key of ['Enter', 'Escape']) await takesConversion(field, { key });
          await settled(page);
          assert.equal(await bar.getByText(/^\d\/\d$/).innerText(), at);
        }
        await press(bar.getByRole('button', { name: 'Newer match' }));
        assert(await hasFocus(field));
        await field.press('Escape');
        await bar.waitFor({ state: 'detached' });
      });
      await step(on('browser'), async () => {
        await setOpen('Browser', true);
        await poll(() => chromium !== undefined);
        await capture('browser-starting', page.getByText('Starting the browser…').last());
        const address = page.getByRole('textbox', { name: 'Address' });
        await poll(() => hasFocus(address));
        chromium!.send(JSON.stringify({ type: 'page', url: 'https://example.com/', title: 'Example', loading: false }));
        chromium!.send(await frame(address));
        await page.getByLabel('Example', { exact: true }).waitFor();
        await poll(() => sent.some(({ type }) => type === 'ack'));
        await poll(() => hasFocus(page.getByLabel('Browser input')));
        await capture('browser', page.locator('[data-browser-toolbar]'));
        await address.fill('oodi.dev');
        for (const key of ['Enter', 'Escape']) assert(before || !(await takesConversion(address, { key })), key);
        await address.press('Enter');
        await poll(() => sent.some(({ type, url }) => type === 'navigate' && url === 'https://oodi.dev'));
        await poll(() => hasFocus(page.getByLabel('Browser input')));
        const last = connections;
        await chromium!.close();
        await capture('browser-reconnecting', page.getByText('Reconnecting…').last());
        await poll(() => connections > last);
        chromium!.send(JSON.stringify({ type: 'error', message: 'Chromium exited (signal: 9).\nFATAL: out of memory' }));
        await capture('browser-failed', page.locator('[data-surface-status="browser"]'));
        await setOpen('Browser', false);
      });
      await step(on('VS Code'), async () => {
        await setOpen('Vscode', true);
        const status = page.locator('[data-surface-status="vscode"]');
        await status.getByRole('button', { name: 'Accept' }).waitFor();
        await capture('vscode-license', status);
        await setOpen('Vscode', false);
      });

      await page.evaluate(() => import('/test-fixtures/surfaces.tsx' as string));
      await page.waitForFunction(() => window.surfaces !== undefined);
      const surface = page.getByRole('region', { name: 'Surface' });
      const show = (what: SurfaceName | null) => page.evaluate((what) => window.surfaces.show(what), what);
      const log = () => page.evaluate(() => window.surfaces.log.splice(0));
      await step(on("Neovim's widgets"), async () => {
        for (const name of ['completion', 'signature', 'cmdline', 'messages', 'floats'] as const) {
          await show(name);
          await surface.locator('*').first().waitFor();
          await capture(`nvim-${name}`, surface, name === 'messages');
          if (name === 'completion' || name === 'signature') {
            const paragraph = surface.locator('p').first();
            const sizes = await paragraph.evaluate((el) => [
              getComputedStyle(el).fontSize,
              getComputedStyle(document.querySelector('#root')!).fontSize,
            ]);
            assert.equal(sizes[0], sizes[1], on('documentation keeps body type'));
          }
          if (name === 'completion') {
            const [line, expected] = await surface.locator('pre code').first().evaluate((el) => {
              const css = getComputedStyle(el);
              return [parseFloat(css.lineHeight), parseFloat(css.fontSize) * Number(css.getPropertyValue('--text-code-leading'))];
            });
            assert(Math.abs(line - expected) < 0.01, on('code keeps its line height'));
            // A signature gives way to the word.
            for (const name of ['open_pane', 'open_panes']) {
              const word = surface.getByRole('list').getByText(name, { exact: true });
              const fits = await word.evaluate((el) => {
                const text = document.createRange();
                text.selectNodeContents(el);
                // Not `clientWidth`: a fraction of a pixel too little already cuts it off.
                return text.getBoundingClientRect().width <= el.getBoundingClientRect().width + 0.01;
              });
              assert(before || fits, on(`${name} is cut off`));
            }
            await press(surface.getByText('open_panes', { exact: true }));
            assert.deepEqual(await log(), ['select 1']);
          }
          if (name === 'messages') {
            await press(surface.getByRole('button', { name: 'Dismiss output' }));
            assert.deepEqual(await log(), ['dismiss']);
          }
        }
      });
      await step(on("an editor's menu"), async () => {
        await show('menu');
        if (before && touch) {
          await press(surface.getByRole('button', { name: 'Neovim' }));
          await capture('menu', dialog);
          return show(null);
        }
        await press(surface.getByRole('button', { name: 'Neovim' }));
        await menu.getByRole('menuitem', { name: 'Shut down Neovim' }).waitFor();
        await poll(async () => !(await menu.getByRole('menuitem', { name: 'Shut down Neovim' }).isDisabled()));
        await capture('menu', menu);
        await press(menu.getByRole('menuitem', { name: 'Show Neovim' }));
        assert.deepEqual(await log(), ['toggle']);
        await press(surface.getByRole('button', { name: 'Editor', pressed: true }));
        await menu.getByText('Not running').waitFor();
        assert(await menu.getByRole('menuitem', { name: /^Shut down VS Code/ }).isDisabled());
        await capture('menu-shown', menu);
        await press(menu.getByRole('menuitem', { name: 'Hide editor' }));
        assert.deepEqual(await log(), ['hide']);
        await show(null);
      });
      assert.deepEqual(errors, []);
      await page.close();
      await api(`/api/sessions/${session.id}`, 'DELETE');
      rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    await browser.close();
  }
}
