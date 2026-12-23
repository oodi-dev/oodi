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
  const show = async (name: string) => {
    await entry.selectOption(name);
    // A modal example can hide the gallery heading from the accessibility tree.
    await main.getByRole('heading', { name, exact: true, level: 2, includeHidden: true }).first().waitFor();
  };
  for (const mode of ['dark', 'light']) {
    await step(`${mode} gallery`, async () => {
      await scheme.selectOption(`oodi-default-${mode}`);
      if (mode === 'light') await phone.click();
      await preview.locator(`html[data-theme="${mode}"]`).waitFor();
      await checkContrast(page.getByRole('banner'), `${mode} toolbar`);
      for (const name of entries) {
        await show(name);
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
        assert.equal(
          await body.locator(':is(button, a) :is(button, a, input)').count(),
          0,
          `${context}: nested controls`,
        );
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
  await step('a loading button keeps its width, focus and name, and ignores presses', async () => {
    await show('Button');
    const save = main.getByRole('button', { name: 'Save', exact: true });
    const finish = main.getByRole('button', { name: 'Finish', exact: true });
    assert.match((await save.getAttribute('title'))!, /^Save the draft \(.+\+Enter\)$/);
    // A shortcut alone is a tooltip too.
    assert.equal(await main.getByRole('button', { name: 'Close', exact: true }).getAttribute('title'), 'Esc');
    const width = () => save.evaluate((el) => el.getBoundingClientRect().width);
    const before = await width();
    await save.focus();
    await page.keyboard.press('Enter');
    await main.getByText('Saved 1×', { exact: false }).waitFor();
    assert.equal(await save.getAttribute('aria-busy'), 'true');
    assert.equal(await width(), before);
    // A press that got through would submit the form.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await save.click({ force: true });
    assert(await save.evaluate((el) => el === document.activeElement));
    await main.getByText('Saved 1×', { exact: false }).waitFor();
    await finish.click();
    assert.equal(await save.getAttribute('aria-busy'), null);
    // Now that nothing loads, it is disabled, with the focus still on it.
    assert.equal(await finish.getAttribute('aria-disabled'), 'true');
    assert(await finish.evaluate((el) => el === document.activeElement));
    await save.click();
    await main.getByText('Saved 2×', { exact: false }).waitFor();
  });
  await step('text gives way to the button or badge beside it', async () => {
    for (const [name, label] of [
      ['Button', 'Reopen epic'],
      ['Badge', 'Epic 44'],
    ]) {
      await show(name);
      const cut = (text: string) =>
        main.getByText(text, { exact: false }).evaluate((el) => el.scrollWidth > el.clientWidth);
      assert(!(await cut(label)), name);
      assert(await cut(name === 'Button' ? 'Text beside a button' : 'A title gives way'), name);
    }
  });
  await step('icon buttons name their key in the tooltip', async () => {
    await show('IconButton');
    const title = (name: string) => main.getByRole('button', { name, exact: true }).getAttribute('title');
    assert.equal(await title('Close'), 'Close (Esc)');
    assert.equal(await title('Close search'), null);
  });
  await step('a row opens beside its own controls, not around them', async () => {
    await show('ListRow');
    const tasks = main.getByRole('list', { name: 'Rows that open' });
    await tasks.getByRole('button', { name: /T434/ }).click();
    assert.match(await tasks.locator('[aria-current="true"]').innerText(), /T434/);
    const agent = main.getByRole('list', { name: 'Agents' }).getByRole('listitem');
    const status = main.getByRole('status');
    const open = agent.getByRole('button', { name: /Implement the core components/ });
    const chat = agent.getByRole('button', { name: 'Chat', exact: true });
    await chat.click();
    assert.match(await status.innerText(), /^Its chat is open/);
    // The scheme's step left the phone width on, where the controls are below.
    const [row, name, control] = await Promise.all([agent, open, chat].map(async (el) => (await el.boundingBox())!));
    assert(control.y >= name.y + name.height);
    await page.mouse.click(row.x + row.width - 4, control.y + control.height / 2);
    assert.match(await status.innerText(), /^Its chat is open/);
    await open.click();
    assert.match(await status.innerText(), /^The agent is open/);
    await phone.click();
    await preview.locator('html').evaluate(() => innerWidth > 768 || new Promise((done) => (onresize = done)));
    const wide = await Promise.all([open, chat].map(async (el) => (await el.boundingBox())!));
    assert(wide[1].x >= wide[0].x + wide[0].width);
    await phone.click();
  });
  await step('identifiers take the terminal font and weight, unless they are emphasized', async () => {
    await show('Text');
    const weights = await main
      .getByText('feature/login', { exact: true })
      .evaluateAll((all) => all.map((el) => getComputedStyle(el).fontWeight));
    assert.deepEqual(weights, [String(CONFIG_DEFAULTS.terminal.fontWeight), '600']);
    // A role with a weight of its own keeps it.
    const mono = CONFIG_DEFAULTS.terminal.fontFamily;
    const look = (text: string) =>
      main.getByText(text, { exact: true }).evaluate((el) => {
        const { fontFamily, fontWeight } = getComputedStyle(el);
        return { family: fontFamily.split(',')[0].replaceAll('"', ''), weight: fontWeight };
      });
    assert.deepEqual(await look('feature/label'), { family: mono, weight: '500' });
    assert.deepEqual(await look('feature/large'), { family: mono, weight: '600' });
    assert.deepEqual(await look('Bold'), { family: 'Geist Variable', weight: '700' });
    const plain = main.getByText('Three tasks need you', { exact: true }).first();
    assert.equal(await plain.evaluate((el) => getComputedStyle(el).fontWeight), '400');
    // The same inside chrome that is mono as a whole.
    await plain.evaluate((el) => el.parentElement!.classList.add('btm-mono'));
    assert.equal(
      await plain.evaluate((el) => getComputedStyle(el).fontWeight),
      String(CONFIG_DEFAULTS.terminal.fontWeight),
    );
    await show('Heading');
    assert.deepEqual(await look('feature/login'), { family: mono, weight: '700' });
  });
  await step('only animations stop with animations = false or reduced motion', async () => {
    const root = preview.locator('html');
    const animation = (selector: string) =>
      main
        .locator(selector)
        .first()
        .evaluate((el) => {
          const { animationName, animationDuration } = getComputedStyle(el);
          return animationName === 'none' ? null : animationDuration;
        });
    for (const [name, selector, reduced] of [
      ['Spinner', '[role="progressbar"] svg', '3s'],
      ['StateDot', '[role="img"][data-state-shape="attention"]', null],
    ] as const) {
      await show(name);
      assert(await animation(selector), name);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await animation(selector), reduced, name);
      await page.emulateMedia({ reducedMotion: null });
      await root.evaluate((el) => el.setAttribute('data-no-animations', ''));
      assert.equal(await animation(selector), null, name);
      await root.evaluate((el) => el.removeAttribute('data-no-animations'));
    }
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
    // Small buttons take presses beyond their edge, and rows are as high as a finger needs.
    await touch.getByRole('combobox', { name: 'Entry' }).selectOption('Button');
    const small = frame.getByRole('button', { name: 'Cancel', exact: true }).first();
    const reach = await small.evaluate((el) => {
      el.scrollIntoView({ block: 'center' });
      const { x, y, width, height } = el.getBoundingClientRect();
      const hit = (dy: number) => document.elementFromPoint(x + width / 2, y + height / 2 + dy) === el;
      return { height, inside: hit(-21) && hit(21), outside: hit(-24) || hit(24) };
    });
    assert.deepEqual(reach, { height: 28, inside: true, outside: false });
    await touch.getByRole('combobox', { name: 'Entry' }).selectOption('ListRow');
    const row = frame.getByRole('list', { name: 'Rows that open' }).getByRole('button').first();
    assert((await row.boundingBox())!.height >= 44);
    // Presses at a small control's edge don't reach the next row's, or the next line's.
    // A wide tablet has the smaller type, and so the lowest rows.
    for (const [list, count, width, type] of [
      ['Agents', 5, 360, '16px'],
      ['Access tokens', 2, 1200, '14px'],
    ] as const) {
      await touch.setViewportSize({ width, height: 720 });
      await frame.getByRole('main').evaluate(async (el, type) => {
        while (getComputedStyle(el).fontSize !== type) await new Promise(requestAnimationFrame);
      }, type);
      const buttons = frame.getByRole('list', { name: list }).getByRole('button');
      assert.equal(await buttons.count(), count);
      const misses = await buttons.evaluateAll((all) => {
        all[0].scrollIntoView({ block: 'center' });
        return all.flatMap((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          const hits = [y + 1, y + height - 1].map((edge) => document.elementFromPoint(x + width / 2, edge));
          return hits.every((hit) => hit && el.contains(hit)) ? [] : [el.textContent || el.ariaLabel];
        });
      });
      assert.deepEqual(misses, [], list);
    }
    await touch.close();
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
