import assert from 'node:assert/strict';
import type { Locator } from 'playwright';

/** The directory may disappear, but the filename and its ending need real space. */
export async function checkFilename(container: Locator, name: string) {
  const label = container.locator('[data-basename]');
  await label.waitFor();
  const layout = await label.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const parent = el.parentElement!.getBoundingClientRect();
    const end = el.lastElementChild!;
    return {
      name: el.textContent,
      width: box.width,
      fits:
        box.left >= 0 &&
        box.right <= innerWidth + 0.5 &&
        box.left >= parent.left - 0.5 &&
        box.right <= parent.right + 0.5 &&
        box.height > 0 &&
        end.scrollWidth <= end.clientWidth,
    };
  });
  assert.equal(layout.name, name);
  assert(layout.fits && layout.width >= Math.min(100, name.length * 5), JSON.stringify(layout));
  console.log('Filename width', name, layout.width);
}
