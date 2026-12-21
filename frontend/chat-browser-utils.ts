import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import { settled } from './browser-test-utils';

// Measure before Playwright scrolls a target into view.
export async function checkChatLayout(chat: Locator, buttons: string[], minTranscript = 120) {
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
      // The thumbnail's hover-only Remove button is hit-tested separately.
      if (el.closest('.astryx-thumbnail')) return false;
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
      header: root.querySelector('[data-chat-header]')!.getBoundingClientRect().height,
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
  assert(layout.transcript >= minTranscript, details);
  if (layout.width === 400) assert(layout.header <= 36, details);
  assert(!layout.overlap, details);
  assert.deepEqual(layout.misses, [], details);
  for (const button of buttons) assert(layout.buttons.includes(button), details);
  return layout.trailing;
}

// Exercise exact split sizes independently of the sidebar and the terminal grid.
export async function atChatSize<T>(chat: Locator, width: number, height: number, check: () => Promise<T>) {
  const original = await chat.evaluate((el) => [el.style.width, el.style.height]);
  const resize = (size: string[]) =>
    chat.evaluate((el, [w, h]) => {
      el.style.width = w;
      el.style.height = h;
    }, size);
  await resize([width + 'px', height + 'px']);
  try {
    return await check();
  } finally {
    await resize(original);
  }
}

export async function checkChatSizes(chat: Locator, buttons: string[]) {
  const positions = [];
  for (const [width, height, minimum] of [
    [173, 760],
    [173, 335, 24],
    [200, 335, 24],
    [243, 335],
    [350, 600],
    [360, 600],
    [400, 330, 115],
  ]) {
    positions.push(await atChatSize(chat, width, height, () => checkChatLayout(chat, buttons, minimum)));
  }
  positions.push(await checkChatLayout(chat, buttons));
  return positions;
}
