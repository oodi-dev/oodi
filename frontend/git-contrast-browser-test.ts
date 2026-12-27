/** Run with `bun browser-test-stack.ts git-contrast-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { command, launchBrowser, settled, signIn, step, waitForAsync } from './browser-test-utils';
import { contrastRatio, toHex } from './src/ui/color';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-git-contrast-')));
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=oodi', '-c', 'user.email=oodi@example.invalid', ...args], {
    cwd: repo,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).toString();
const write = (name: string, text: string) => writeFileSync(path.join(repo, name), text);
git('init', '--initial-branch=main');
git('commit', '--allow-empty', '-m', 'Initial');
mkdirSync(path.join(repo, 'src'));
const changed = `src/${'component'.repeat(16)}.txt`;
write(changed, 'one\ntwo\nthree\n');
git('add', '.');
git('commit', '-m', 'Add lines');
git('tag', 'v1.0');
git('update-ref', 'refs/remotes/origin/main', 'HEAD');
const hashes = git('log', '--format=%h', '--abbrev=7').trim().split('\n');
write(changed, 'one\nchanged\n');
write('new.txt', 'new\nlines\n');

const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const response = await fetch(`${url}/api/sessions`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ name: `git-contrast-${Date.now()}`, cwd: repo }),
});
assert(response.ok);
const session = await response.json();

interface Mark {
  kind: 'icon' | 'count' | 'grid';
  color: string;
  contrast: number;
}

const viewports = [
  { width: 1280, height: 800 },
  { width: 320, height: 540 },
];
const cases = (['light', 'dark'] as const).flatMap((scheme) => viewports.map((viewport) => ({ scheme, viewport })));
const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const sessionUrl = `${url}/s/${encodeURIComponent(session.name)}`;
  for (const [i, { scheme, viewport }] of cases.entries()) {
    const size = `${scheme} ${viewport.width}x${viewport.height}`;
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: scheme });
    // Each case loads the page afresh, signed in by the first.
    if (i === 0) await signIn(page, sessionUrl);
    else await page.goto(sessionUrl);
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return !!useStore.getState().config;
    });
    await page.locator('[data-pane-terminal]').first().click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('g');
    await waitForAsync(page, async () => {
      const { useFileStore } = await import('/src/state/fileStore.ts' as string);
      const status = useFileStore.getState().gitStatus;
      return status?.unstaged.length === 1 && status.untracked.length === 1;
    });
    await page.locator('[data-git-index]').first().waitFor();

    // Effective sRGB colors: each layer composited onto a canvas, read back.
    const measure = () =>
      page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        const paint = (colors: string[]) => {
          ctx.clearRect(0, 0, 1, 1);
          for (const color of colors) {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
          }
          const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
          return [r, g, b];
        };
        const layers = (element: Element | null) => {
          const out: string[] = [];
          for (let e = element; e; e = e.parentElement) out.unshift(getComputedStyle(e).backgroundColor);
          return ['#808080', ...out];
        };
        const luminance = (rgb: number[]) => {
          const [r, g, b] = rgb.map((v) => {
            const c = v / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a: number[], b: number[]) => {
          const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
          return (hi + 0.05) / (lo + 0.05);
        };
        const fore = (element: Element, background = layers(element)) => {
          const style = getComputedStyle(element);
          const rgb = paint([...background, element instanceof SVGElement ? style.stroke : style.color]);
          return { contrast: ratio(rgb, paint(background)), color: `rgb(${rgb.join(', ')})` };
        };
        const status = [...document.querySelectorAll<HTMLElement>('[data-git-index]')].map((row) => {
          const marks: Mark[] = [];
          for (const icon of row.querySelectorAll('[data-git-status-icon]')) {
            marks.push({ kind: 'icon', ...fore(icon) });
          }
          for (const count of row.querySelectorAll('[data-git-diffstat] > span')) {
            marks.push({ kind: 'count', ...fore(count) });
          }
          for (const segment of row.querySelectorAll('[data-git-diffstat] path')) {
            marks.push({ kind: 'grid', ...fore(segment) });
          }
          const label = row.querySelector('.truncate, .flex-1')!;
          const style = getComputedStyle(row);
          const background = layers(row);
          return {
            index: Number(row.dataset.gitIndex),
            selected: row.ariaCurrent === 'true',
            outline: {
              style: style.outlineStyle,
              width: parseFloat(style.outlineWidth),
              offset: parseFloat(style.outlineOffset),
              contrast: ratio(paint([...background, style.outlineColor]), paint(background)),
            },
            text: fore(label),
            folder: [...row.querySelectorAll('span')]
              .filter((el) => el.textContent === 'src/')
              .map((el) => fore(el).contrast),
            marks,
          };
        });
        const history = [...document.querySelectorAll<HTMLElement>('[data-git-log-index]')].map((row, index) => {
          // Start at the text inside each badge to include its fill.
          const labels = [...row.querySelectorAll<HTMLElement>('span:not(:has(*)), time')].map((el) => ({
            name: el.matches('time') ? 'date' : el.textContent!,
            fits: el.checkVisibility() && el.clientWidth > 0 && el.scrollWidth <= el.clientWidth,
            ...fore(el),
          }));
          // The graph overlays the rows as a sibling.
          const graph = row.parentElement!.querySelector(':scope > svg')!;
          const background = [...layers(row), getComputedStyle(graph).backgroundColor];
          const circles = graph.querySelectorAll(`g:nth-of-type(${index + 1}) > circle`);
          return {
            selected: row.ariaCurrent === 'true',
            labels,
            icon: fore(row.querySelector('svg')!),
            circles: [...circles].map((circle) => fore(circle, background)),
            overflow: row.scrollWidth - row.clientWidth,
          };
        });
        // Signs and text of added and removed lines, with the row's tint.
        const diff = [...document.querySelectorAll<HTMLElement>('[data-diff-change]')].map((row) =>
          [...row.children].map((el) => ({ text: el.textContent!, ...fore(el) })),
        );
        return { status, history, diff };
      });
    const rows = async () => (await measure()).status;
    const waitForDiff = async () => {
      await page.locator('[data-diff-change]').first().waitFor();
      return (await measure()).diff;
    };
    const focused = () =>
      page.evaluate(async () => {
        const { useFileStore } = await import('/src/state/fileStore.ts' as string);
        return useFileStore.getState().gitFocusedIndex as number;
      });

    await step(`${size}: selected marks are legible and follow j`, async () => {
      // Both sections expanded: unstaged header, changed file, untracked header, new.txt.
      const count = await page.locator('[data-git-index]').count();
      assert(count >= 4, `expected 4 rows, got ${count}`);
      for (let n = 0; n < count; n++) {
        const index = await focused();
        const all = await rows();
        const selected = all.filter((row) => row.selected);
        assert.deepEqual(
          selected.map((row) => row.index),
          [index],
          'the accent treatment is on the keyboard selection',
        );
        const row = selected[0];
        assert.equal(row.outline.style, 'none', 'classic selection keeps the accent fill alone');
        assert(
          row.marks.some((mark) => mark.kind === 'count'),
          `row ${index} shows counts`,
        );
        assert(
          row.marks.some((mark) => mark.kind === 'grid'),
          `row ${index} shows a change grid`,
        );
        if (row.index === 1) {
          assert(row.folder.length > 0, 'the focused row shows its folder');
          for (const contrast of row.folder) assert(contrast >= 4.5, `${scheme} folder: ${contrast.toFixed(2)} < 4.5`);
          // Narrow screens show the diff instead of the list.
          const narrow = viewport.width < 768;
          if (narrow) await page.locator('[data-git-index="1"]').click();
          const diff = await waitForDiff();
          const preview = page.getByRole('group', { name: 'Diff', exact: true });
          await preview.getByText(changed, { exact: true }).waitFor();
          assert(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth), 'long path fits the diff');
          assert.deepEqual([...new Set(diff.map(([sign]) => sign.text))].sort(), ['+', '-']);
          for (const [sign, text] of diff) {
            assert.equal(sign.color, text.color, 'a sign has its row’s color');
            assert(sign.contrast >= 4.5, `${scheme} diff ${sign.text}: ${sign.contrast.toFixed(2)} < 4.5`);
          }
          if (narrow) {
            await page.keyboard.press('Escape');
            await page.locator('[data-git-index="1"]').waitFor();
          }
        }
        for (const mark of row.marks) {
          assert.equal(mark.color, row.text.color, `selected ${mark.kind} inherits row ink`);
          const minimum = mark.kind === 'grid' ? 3 : Math.min(4.5, row.text.contrast);
          assert(
            mark.contrast >= minimum,
            `${scheme} row ${index} ${mark.kind} ${mark.color}: ${mark.contrast.toFixed(2)} < ${minimum.toFixed(2)}`,
          );
        }
        // Off selection, the semantic hues remain.
        for (const other of all.filter((other) => !other.selected)) {
          for (const mark of other.marks) {
            assert(mark.color !== row.text.color, `${scheme} row ${other.index} ${mark.kind} keeps its hue`);
          }
        }
        if (n < count - 1) {
          await page.keyboard.press('j');
          await settled(page);
          assert.equal(await focused(), index + 1);
        }
      }
      // Signed counts and labels keep the meaning.
      const stat = page.locator('[data-git-index="1"]').getByRole('img', { name: '1 addition, 2 deletions', exact: true });
      assert.equal(await stat.textContent(), '+1-2');
      await page.locator('[data-git-index="1"]').getByRole('img', { name: 'Modified' }).waitFor();
      await page.locator('[data-git-index="3"]').getByRole('img', { name: 'Added' }).waitFor();
      await page.keyboard.press('k');
      await settled(page);
      assert.equal((await rows()).find((row) => row.selected)?.index, count - 2);
    });
    await step(`${size}: forced colors outline only the current section or file`, async () => {
      await page.emulateMedia({ forcedColors: 'active' });
      for (const [key, index] of [
        ['g', 0],
        ['j', 1],
        ['G', 3],
        ['k', 2],
      ] as const) {
        await page.keyboard.press(key);
        await settled(page);
        const all = await rows();
        for (const row of all) {
          assert.equal(row.selected, row.index === index);
          assert.equal(row.outline.style, row.selected ? 'solid' : 'none', `row ${row.index} after ${key}`);
        }
        const { outline } = all[index];
        assert(outline.width > 0 && outline.offset <= -outline.width, 'outline fits inside the row at scroll edges');
        assert(outline.contrast >= 3, `row ${index} outline contrast: ${outline.contrast.toFixed(2)}`);
      }
      await page.emulateMedia({ forcedColors: 'none' });
    });
    await step(`${size}: history contrast follows j off HEAD and k back`, async () => {
      for (const key of ['o', 'j', 'k']) {
        const index = key === 'j' ? 1 : 0;
        await page.keyboard.press(key);
        await page.locator(`[data-git-log-index="${index}"][aria-current="true"]`).waitFor();
        await settled(page);
        const { history } = await measure();
        assert.deepEqual(
          history.map((row) => row.selected),
          [index === 0, index === 1],
        );
        const row = history[index];
        const summary = row.labels.find((label) => label.name === (index === 0 ? 'Add lines' : 'Initial'));
        assert(summary, `wrong commit after ${key}`);
        const minimum = Math.min(4.5, summary.contrast);
        for (const name of [hashes[index], 'oodi', 'date']) {
          assert(
            row.labels.some((label) => label.name === name),
            `missing ${name}`,
          );
        }
        for (const label of row.labels) {
          assert(label.fits, `${label.name} is hidden or clipped`);
          assert(label.contrast >= minimum, `${label.name}: ${label.contrast.toFixed(2)} < ${minimum.toFixed(2)}`);
        }
        assert.equal(row.circles.length, index === 0 ? 2 : 1);
        for (const mark of [row.icon, ...row.circles]) {
          assert(mark.contrast >= 3, `commit indicator ${mark.color}: ${mark.contrast.toFixed(2)} < 3`);
        }
        const head = history[0];
        assert.equal(head.overflow, 0, 'references and metadata fit the row');
        const badges = ['HEAD', 'main', 'origin/main', 'tag: v1.0'].map((name) => {
          const label = head.labels.find((label) => label.name === name);
          assert(label, `missing ${name}`);
          return label.color;
        });
        assert.equal(new Set(badges).size, badges.length, 'HEAD, branch, remote and tag retain distinct colors');
      }
    });
    await step(`${size}: forced colors outline the current commit across the graph`, async () => {
      const appearance = scheme === 'light' ? 'dark' : 'light';
      await command(page, { type: 'update_config', update: { appearance } });
      await page.emulateMedia({ forcedColors: 'active' });
      await page.locator(`html[data-theme="${appearance}"]`).waitFor();
      const graph = page.getByRole('list', { name: 'Git commit history' }).locator(':scope > svg');
      for (const key of ['j', 'k']) {
        await page.keyboard.press(key);
        await settled(page);
        // The SVG and rows are siblings. Sample the painted result through each commit marker.
        const image = await graph.screenshot({ scale: 'css' });
        const samples = await graph.evaluate(async (svg, png) => {
          const blob = await (await fetch(`data:image/png;base64,${png}`)).blob();
          const bitmap = await createImageBitmap(blob);
          const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
          ctx.drawImage(bitmap, 0, 0);
          const top = svg.getBoundingClientRect().top;
          return [...svg.parentElement!.querySelectorAll('[data-git-log-index]')].map((row) => {
            const box = row.getBoundingClientRect();
            const y = Math.floor(box.top + box.height / 2 - top);
            const data = ctx.getImageData(0, y, bitmap.width, 1).data;
            const pixels = Array.from(
              { length: bitmap.width },
              (_, x) => [data[4 * x], data[4 * x + 1], data[4 * x + 2]] as const,
            );
            return { selected: row.ariaCurrent === 'true', pixels };
          });
        }, image.toString('base64'));
        assert.deepEqual(
          samples.map((row) => row.selected),
          [key === 'k', key === 'j'],
        );
        for (const { selected, pixels } of samples) {
          // The first two pixels are inside the outline. The next few precede the first lane.
          const colors = pixels.map((rgb) => toHex(...rgb));
          const fill = colors[4];
          assert(
            colors.slice(5).some((ink) => contrastRatio(ink, fill) >= 3),
            'commit marker stays visible',
          );
          if (selected) assert(contrastRatio(colors[1], fill) >= 3, 'outline contrasts with the graph');
          else assert.equal(colors[1], fill, 'the previous commit has no outline');
        }
      }
      await page.emulateMedia({ forcedColors: 'none' });
      await command(page, { type: 'update_config', update: { appearance: 'auto' } });
    });
    assert.deepEqual(errors, []);
  }
} finally {
  await browser.close();
  rmSync(repo, { recursive: true, force: true });
}
