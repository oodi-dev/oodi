/** Run with `just test-browser-files gallery-browser-test.ts` or Vite alone. */
import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import { launchBrowser, step } from './browser-test-utils';
import { CONFIG_DEFAULTS } from './src/state/configDefaults';
import { contrastRatio } from './src/ui/color';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';

// Composite two pixels side by side, one with ink and one without. The browser
// resolves CSS colors (including color-mix) into the canvas's sRGB space.
async function checkContrast(root: Locator, context: string) {
  const samples = await root.evaluate((root) => {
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

async function checkNames(root: Locator, context: string) {
  for (const role of [
    'button',
    'textbox',
    'searchbox',
    'spinbutton',
    'combobox',
    'listbox',
    'option',
    'checkbox',
    'radio',
    'switch',
    'link',
    'slider',
    'progressbar',
    'img',
    'tab',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'dialog',
    'alertdialog',
  ] as const) {
    assert.equal(await root.getByRole(role, { name: /^$/ }).count(), 0, `${context}: unnamed ${role}`);
  }
}

const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (/^\/(api|ws)\b/.test(new URL(request.url()).pathname)) errors.push('Unexpected backend request');
  });
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname.startsWith('/ws')) errors.push('Unexpected app socket');
  });
  await page.goto(`${url}/gallery.html`);
  const entry = page.getByRole('combobox', { name: 'Entry' });
  const scheme = page.getByRole('combobox', { name: 'Scheme' });
  const phone = page.getByRole('button', { name: 'Phone width' });
  const preview = page.getByTitle('Preview').contentFrame();
  const body = preview.locator('body');
  const main = preview.locator('#root > main');
  await preview.getByRole('heading', { name: 'Colors', exact: true }).waitFor();
  const entries = await entry.getByRole('option').allTextContents();
  assert.deepEqual(entries.slice(0, 4), ['Colors', 'Type', 'Spacing', 'Radius']);
  assert(entries.includes('States'));
  assert.equal(new Set(entries).size, entries.length, 'each entry needs a distinct preview');
  for (const mode of ['dark', 'light']) {
    await step(`${mode} gallery`, async () => {
      await scheme.selectOption(`oodi-default-${mode}`);
      if (mode === 'light') await phone.click();
      await preview.locator(`html[data-theme="${mode}"]`).waitFor();
      await checkContrast(page.getByRole('banner'), `${mode} toolbar`);
      for (const name of entries) {
        await entry.selectOption(name);
        // A modal example can hide the gallery heading from the accessibility tree.
        await main.getByRole('heading', { name, exact: true, level: 2, includeHidden: true }).first().waitFor();
        const context = `${mode} ${name}`;
        const { width, size, overflow } = await main.evaluate((el) => ({
          width: innerWidth,
          size: getComputedStyle(el).fontSize,
          overflow: document.documentElement.scrollWidth > innerWidth,
        }));
        assert(!overflow, context);
        assert(mode === 'light' ? width === 384 && size === '16px' : width > 768 && size === '14px', context);
        if (name === 'Colors') {
          const primary = main.locator('summary').filter({ hasText: 'primary' }).first();
          assert.match(await primary.innerText(), /\d+\.\d+:1/);
          await primary.click();
          await page.mouse.move(0, 0);
          await main.getByText('body, hovered', { exact: false }).first().waitFor();
        }
        if (name === 'Type') {
          const identifier = main.getByText('type-body', { exact: true });
          const [family, weight] = await identifier.evaluate((el) => {
            const css = getComputedStyle(el);
            return [css.fontFamily, css.fontWeight];
          });
          assert(family.includes(CONFIG_DEFAULTS.terminal.fontFamily));
          assert.equal(weight, String(CONFIG_DEFAULTS.terminal.fontWeight));
        }
        if (name === 'States') {
          const fields = main.getByRole('textbox', { name: 'Session name', exact: true });
          assert.equal(await fields.count(), 7);
          const [rest, hover, focus, pressed] = await fields.evaluateAll((fields) =>
            fields.map((field) => {
              const css = getComputedStyle(field);
              return {
                veil: css.backgroundImage,
                outline: css.outlineStyle,
                border: css.borderColor,
                label: getComputedStyle((field as HTMLInputElement).labels![0]).color,
              };
            }),
          );
          assert.notEqual(hover.veil, rest.veil);
          assert.notEqual(pressed.veil, hover.veil);
          assert.notEqual(pressed.veil, rest.veil);
          assert.equal(focus.outline, 'solid');
          assert.notEqual(focus.label, rest.label);
          assert.notEqual(hover.border, rest.border);
          await fields.first().hover();
          assert.equal(await fields.first().evaluate((el) => getComputedStyle(el).borderColor), hover.border);
          await fields.first().focus();
          assert.equal(
            await fields.first().evaluate((el) => getComputedStyle((el as HTMLInputElement).labels![0]).color),
            focus.label,
          );
          await fields.first().blur();
          await page.mouse.move(0, 0);
          assert(await fields.nth(4).isDisabled());
          assert.equal(await fields.nth(5).getAttribute('aria-busy'), 'true');
          assert.equal(await fields.nth(6).getAttribute('aria-invalid'), 'true');
        }
        await checkNames(body, context);
        await checkContrast(body, context);
      }
    });
  }
  await step('only switching entries resets preview scroll', async () => {
    await entry.selectOption('Colors');
    await main.getByRole('heading', { name: 'Colors', exact: true }).waitFor();
    await main.evaluate(() => window.scrollTo(0, 300));
    await scheme.selectOption('oodi-default-dark');
    await preview.locator('html[data-theme="dark"]').waitFor();
    assert.equal(await main.evaluate(() => window.scrollY), 300);
    await entry.selectOption('States');
    await main.getByRole('heading', { name: 'States' }).waitFor();
    assert.equal(await main.evaluate(() => window.scrollY), 0);
    await scheme.selectOption('oodi-default-light');
  });
  await step('gallery links survive reload and reject unknown choices', async () => {
    await entry.selectOption('States');
    await page.reload();
    await preview.getByRole('heading', { name: 'States' }).waitFor();
    assert.equal(await entry.inputValue(), 'States');
    assert.equal(await scheme.inputValue(), 'oodi-default-light');
    assert.equal(await phone.getAttribute('aria-pressed'), 'true');
    await page.goto(`${url}/gallery.html?entry=constructor&scheme=unknown&phone=no`);
    await preview.getByRole('heading', { name: 'Colors', exact: true }).waitFor();
    assert.equal(await scheme.inputValue(), 'oodi-default-dark');
    assert.equal(await phone.getAttribute('aria-pressed'), 'false');
  });
  await step('checks include portaled controls, faded text and placeholders', async () => {
    await body.evaluate((el) => {
      const portal = document.createElement('div');
      portal.id = 'probe';
      el.append(portal);
    });
    const probe = preview.locator('#probe');
    for (const role of ['img', 'option', 'searchbox', 'dialog']) {
      await probe.evaluate((el, role) => el.setAttribute('role', role), role);
      await assert.rejects(checkNames(body, 'portal'), new RegExp('unnamed ' + role));
    }
    await probe.evaluate((el) => {
      el.removeAttribute('role');
      el.innerHTML = '<span role="img" aria-hidden="true"></span>';
    });
    await checkNames(body, 'decorative icon');
    for (const html of [
      '<p style="opacity:0.2">Faded</p>',
      '<div style="opacity:0.2"><span style="background:var(--color-background-body)">Faded</span></div>',
      '<style>#probe input::placeholder {color:var(--color-text-disabled)}</style><input placeholder="Faded">',
      '<span style="color:color(srgb 0.95 0.95 0.95); background:white">Faded</span>',
    ]) {
      await probe.evaluate((el, html) => {
        el.innerHTML = html;
      }, html);
      await assert.rejects(checkContrast(body, 'portal'), /"Faded"/);
    }
    await probe.evaluate((el) => el.remove());
  });
  await step('bundled palettes and touch type on a narrow device', async () => {
    const touch = await browser.newPage({ hasTouch: true, viewport: { width: 360, height: 720 } });
    await touch.goto(`${url}/gallery.html`);
    const frame = touch.getByTitle('Preview').contentFrame();
    const schemes = touch.getByRole('combobox', { name: 'Scheme' });
    for (const name of ['kauz-light', 'kauz-dark']) {
      await schemes.selectOption(name);
      await frame.locator(`html[data-theme="${name.split('-')[1]}"]`).waitFor();
      const value = await frame
        .getByRole('main')
        .evaluate((el) => getComputedStyle(el).getPropertyValue('--color-background-body').trim());
      assert.equal(value, name === 'kauz-dark' ? '#0e333e' : '#ffffff');
    }
    await touch.getByRole('combobox', { name: 'Entry' }).selectOption('Type');
    const bodyType = frame.getByText('type-body', { exact: true });
    assert.equal(await bodyType.evaluate((el) => el.nextElementSibling!.textContent), '1rem · 400');
    await touch.close();
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
