/** Run with `bun browser-test-stack.ts git-contrast-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser, settled, step, waitForAsync } from './browser-test-utils';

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
write('a.txt', 'one\ntwo\nthree\n');
git('add', '.');
git('commit', '-m', 'Initial');
write('a.txt', 'one\nchanged\n');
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
  kind: 'icon' | 'count' | 'bar';
  color: string;
  contrast: number;
}
interface Row {
  index: number;
  selected: boolean;
  text: number;
  marks: Mark[];
}

const browser = await launchBrowser();
try {
  for (const scheme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${url}/s/${encodeURIComponent(session.name)}`);
    await page.getByLabel('Access token').fill(token);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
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
    const rows = () =>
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
        return [...document.querySelectorAll<HTMLElement>('[data-git-index]')].map((row) => {
          const background = layers(row);
          const back = paint(background);
          const fore = (color: string) => {
            const rgb = paint([...background, color]);
            return { rgb, contrast: ratio(rgb, back), color: `rgb(${rgb.join(', ')})` };
          };
          const marks: { kind: string; color: string; contrast: number }[] = [];
          for (const icon of row.querySelectorAll('[data-git-status-icon]')) {
            const { color, contrast } = fore(getComputedStyle(icon).color);
            marks.push({ kind: 'icon', color, contrast });
          }
          for (const count of row.querySelectorAll('[data-git-diffstat] > span:not([aria-hidden])')) {
            const { color, contrast } = fore(getComputedStyle(count).color);
            marks.push({ kind: 'count', color, contrast });
          }
          const bar = row.querySelector('[data-git-change-bar]');
          const segment = bar?.firstElementChild;
          if (bar && segment) {
            const rgb = paint([...background, getComputedStyle(bar).backgroundColor, getComputedStyle(segment).backgroundColor]);
            marks.push({ kind: 'bar', color: `rgb(${rgb.join(', ')})`, contrast: ratio(rgb, back) });
          }
          const label = row.querySelector('.truncate, .flex-1')!;
          return {
            index: Number(row.dataset.gitIndex),
            selected: row.classList.contains('bg-accent-bg'),
            text: fore(getComputedStyle(label).color).contrast,
            marks,
          };
        });
      }) as Promise<Row[]>;
    const focused = () =>
      page.evaluate(async () => {
        const { useFileStore } = await import('/src/state/fileStore.ts' as string);
        return useFileStore.getState().gitFocusedIndex as number;
      });

    await step(`${scheme}: selected marks are legible and follow j`, async () => {
      // Both sections expanded: unstaged header, a.txt, untracked header, new.txt.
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
        assert(row.marks.some((mark) => mark.kind === 'count'), `row ${index} shows counts`);
        assert(row.marks.some((mark) => mark.kind === 'bar'), `row ${index} shows a change bar`);
        for (const mark of row.marks) {
          const minimum = mark.kind === 'bar' ? 3 : Math.min(4.5, row.text);
          assert(
            mark.contrast >= minimum,
            `${scheme} row ${index} ${mark.kind} ${mark.color}: ${mark.contrast.toFixed(2)} < ${minimum.toFixed(2)}`,
          );
        }
        // Off selection, the semantic hues remain: a count differs from the row's selected ink.
        const ink = new Set(row.marks.filter((mark) => mark.kind !== 'bar').map((mark) => mark.color));
        for (const other of all.filter((other) => !other.selected)) {
          for (const mark of other.marks.filter((mark) => mark.kind !== 'bar')) {
            assert(!ink.has(mark.color), `${scheme} row ${other.index} ${mark.kind} keeps its hue`);
          }
        }
        if (n < count - 1) {
          await page.keyboard.press('j');
          await settled(page);
          assert.equal(await focused(), index + 1);
        }
      }
      // Signed counts and labels keep the meaning.
      const stat = page.locator('[data-git-index="1"] [data-git-diffstat]');
      assert.match((await stat.getAttribute('aria-label')) ?? '', /^\d+ additions, \d+ deletions$/);
      assert.match(await stat.innerText(), /\+\d+/);
      await page.locator('[data-git-index="1"]').getByRole('img', { name: 'Modified' }).waitFor();
      await page.locator('[data-git-index="3"]').getByRole('img', { name: 'Added' }).waitFor();
      await page.keyboard.press('k');
      await settled(page);
      assert.equal((await rows()).find((row) => row.selected)?.index, count - 2);
    });
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await browser.close();
}
