import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { settled } from './browser-test-utils';

/** Checks that the stack is in the top right corner, on screen and in reach, and passes presses beside its cards. */
export async function expectStack(page: Page, cards: number, at: string) {
  await settled(page);
  const stack = await page.evaluate(() => {
    const host = document.querySelector<HTMLElement>('.btm-toasts')!;
    const area = document.querySelector('[data-toast-area]')!.getBoundingClientRect();
    const bar = document.querySelector('[data-location-bar]')?.getBoundingClientRect();
    const cards = [...host.querySelectorAll('[data-toast-id]')].map((el) => el.getBoundingClientRect().toJSON() as DOMRect);
    const buttons = [...host.querySelectorAll('[data-toast-controls] button')].map(
      (el) => el.getBoundingClientRect().toJSON() as DOMRect,
    );
    const hit = (x: number, y: number) => host.contains(document.elementFromPoint(x, y));
    const last = cards[cards.length - 1];
    const missed = [...host.querySelectorAll('button')].filter((el) => {
      const r = el.getBoundingClientRect();
      return !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
    return {
      width: innerWidth,
      height: innerHeight,
      area: area.toJSON() as DOMRect,
      bar: bar && bar.height > 0 ? bar.bottom : null,
      cards,
      buttons,
      inModal: [...document.querySelectorAll('dialog:modal')].length === 0 || !!host.closest('dialog:modal'),
      missed: missed.map((el) => el.getAttribute('aria-label') ?? el.textContent),
      // Between two cards, left of the controls, and beside or under them all.
      taken: [
        cards.length > 1 && hit(cards[0].x + cards[0].width / 2, cards[0].bottom + 4),
        buttons.length > 0 && hit(last.x + 4, buttons[0].y + buttons[0].height / 2),
        hit(cards[0].x - 4, cards[0].y + 4),
        hit(innerWidth - 4, cards[0].y + 4),
      ],
    };
  });
  const detail = `${at}: ${JSON.stringify(stack)}`;
  assert.equal(stack.cards.length, cards, detail);
  assert(stack.inModal, detail);
  assert(Math.abs(stack.cards[0].top - stack.area.top - 8) < 1, detail);
  // Nothing but a banner comes between the bar and the content.
  if (stack.bar !== null) assert(Math.abs(stack.cards[0].top - stack.bar - 8) < 3, detail);
  for (const { left, right, top, bottom } of [...stack.cards, ...stack.buttons]) {
    assert(left >= 0 && top >= 0 && right <= stack.width && bottom <= stack.area.bottom + 1, detail);
  }
  for (const { right, width } of stack.cards) {
    assert(Math.abs(stack.width - right - 8) < 1, detail);
    assert(Math.abs(width - Math.min(400, stack.width - 16)) < 1, detail);
  }
  assert.deepEqual(stack.missed, [], detail);
  assert(!stack.taken.some(Boolean), detail);
}
