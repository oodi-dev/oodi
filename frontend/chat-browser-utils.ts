import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import { settled } from './browser-test-utils';

// Measure before Playwright scrolls a target into view.
export async function checkChatLayout(chat: Locator, buttons: string[]) {
  await settled(chat.page());
  const layout = await chat.evaluate((root) => {
    const pane = root.getBoundingClientRect();
    const scroller = root.querySelector('[data-chat-scroller]')!;
    const dock = scroller.lastElementChild!.getBoundingClientRect();
    const placeholder = root.querySelector('[data-chat-input] > [aria-hidden="true"]')?.getBoundingClientRect();
    const controls = [
      ...root.querySelectorAll<HTMLElement>(
        '[data-chat-dock] button, [data-chat-requests] input, [data-chat-ended] button, [data-chat-pause] button',
      ),
    ];
    const visible = controls.filter((el) => el.offsetWidth && !el.closest('[hidden]'));
    const misses = visible.filter((el) => {
      if (el.matches(':disabled, [aria-disabled="true"]')) return false;
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return (
        r.left < pane.left || r.top < pane.top || r.right > pane.right || r.bottom > pane.bottom || !el.contains(hit)
      );
    });
    const label = (el: HTMLElement) => el.getAttribute('aria-label') || el.innerText || el.tagName;
    const overlap =
      placeholder &&
      visible.some((el) => {
        const r = el.getBoundingClientRect();
        return (
          r.left < placeholder.right &&
          r.right > placeholder.left &&
          r.top < placeholder.bottom &&
          r.bottom > placeholder.top
        );
      });
    return {
      width: pane.width,
      height: pane.height,
      transcript: dock.top - scroller.getBoundingClientRect().top,
      misses: misses.map(label),
      overlap,
      buttons: visible.map(label),
      trailing:
        pane.right -
        Math.max(
          ...visible
            .filter((el) => el.closest('[data-chat-composer-row]'))
            .map((el) => el.getBoundingClientRect().right),
        ),
    };
  });
  const details = JSON.stringify(layout);
  assert(layout.transcript >= 120, details);
  assert(!layout.overlap, details);
  assert.deepEqual(layout.misses, [], details);
  for (const button of buttons) assert(layout.buttons.includes(button), details);
  return layout.trailing;
}

// Exercise exact split sizes independently of the sidebar and the terminal grid.
export async function checkChatSizes(chat: Locator, buttons: string[]) {
  const original = await chat.evaluate((el) => [el.style.width, el.style.height]);
  const positions = [];
  for (const [width, height] of [[173, 760], [243, 335], [350, 600], [360, 600], original]) {
    await chat.evaluate(
      (el, [w, h]) => {
        el.style.width = typeof w === 'number' ? w + 'px' : w;
        el.style.height = typeof h === 'number' ? h + 'px' : h;
      },
      [width, height],
    );
    positions.push(await checkChatLayout(chat, buttons));
  }
  return positions;
}
