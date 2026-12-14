/** Live panes tiles fit their chrome to narrow terminals. Run with `bun browser-test-stack.ts agents-narrow-tile-browser-test.ts`. */
import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';
import { launchBrowser, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

const expectFocus = async (target: Locator) => {
  assert(await target.evaluate((el) => el === document.activeElement), `expected focus on ${target}`);
};

const openLive = async (page: Page, pane: string, fills = true) => {
  // Leaving Panes freezes the PTY size. Wait for the chat's terminal to fit (and fill the window, if it should).
  await waitForAsync(page, async ({ pane, fills }) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const term = useStore.getState().terminals.get(pane);
    const fit = term?.proposeDimensions();
    return (
      fit &&
      (!fills || term.element.clientWidth > innerWidth / 2) &&
      term.element.parentElement?.style.visibility === 'visible' &&
      term.cols === fit.cols &&
      term.rows === fit.rows
    );
  }, { pane, fills });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('a');
  await page.locator('[data-agents-view]').waitFor();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('l');
  await page.locator('[data-agents-view="live"]:focus').waitFor();
};

// An unsized mirror already has a tile, transparent and outside the packed layout.
const waitForTile = (page: Page, pane: string) =>
  waitForAsync(
    page,
    (pane) => document.querySelector(`[data-agent-tile="${pane}"]`)?.checkVisibility({ opacityProperty: true }),
    pane,
  );

/** The tile's chrome: whether its parts fit inside it and what they read. */
const tileGeometry = (page: Page, pane: string) =>
  page.evaluate((pane) => {
    const tile = document.querySelector<HTMLElement>(`[data-agent-tile="${pane}"]`)!;
    const box = tile.getBoundingClientRect();
    const inside = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.top >= box.top - 0.5;
    };
    const title = tile.querySelector<HTMLElement>('[data-agent-title]')!;
    const state = tile.querySelector<HTMLElement>('[data-agent-state]');
    const mirror = tile.querySelector<HTMLElement>('[data-agent-mirror]')!.getBoundingClientRect();
    // MirrorPane's scaled emulator.
    const term = tile.querySelector<HTMLElement>('[data-agent-mirror] [style*="scale("] > *')?.getBoundingClientRect();
    const buttons = [...tile.querySelectorAll('[data-agent-action], [data-agent-actions]')].filter(
      (el) => el.getBoundingClientRect().width > 0,
    );
    return {
      width: box.width,
      mirrorTop: tile.querySelector('[data-agent-mirror]')!.getBoundingClientRect().top - box.top,
      // CHROME_H in AgentsView.tsx, which packing reserves.
      chrome: tile.clientHeight - tile.querySelector<HTMLElement>('[data-agent-mirror]')!.offsetHeight,
      compact: tile.querySelector('[data-agent-actions]') !== null,
      title: title.innerText,
      titleWidth: title.getBoundingClientRect().width,
      // Not truncated: the title's text fits its box.
      titleFull: title.scrollWidth <= title.clientWidth + 1,
      titleInside: inside(title),
      state: state && {
        text: state.innerText,
        full: state.scrollWidth <= state.clientWidth + 1,
        inside: inside(state),
      },
      mirror: {
        w: mirror.width,
        h: mirror.height,
        inside: mirror.left >= box.left && mirror.right <= box.right + 0.5,
        centered: Math.abs(mirror.left - box.left - (box.right - mirror.right)) <= 1,
      },
      term: term && {
        w: term.width,
        h: term.height,
        // Gaps to the mirror's edges.
        left: term.left - mirror.left,
        right: mirror.right - term.right,
        top: term.top - mirror.top,
        bottom: mirror.bottom - term.bottom,
      },
      buttons: buttons.map((el) => ({
        name: el.getAttribute('aria-label'),
        inside: inside(el),
        width: el.getBoundingClientRect().width,
      })),
    };
  }, pane);

/** Tile rects within the scrolled-to-top tile area, which must not overlap or start out of reach. */
const expectPacked = async (page: Page) => {
  const { area, rects } = await page.locator('[data-agent-tiles]').evaluate((el) => {
    el.scrollTo(0, 0);
    const r = el.getBoundingClientRect();
    return {
      area: { left: r.left, right: r.right, top: r.top, width: el.clientWidth, height: el.clientHeight },
      rects: [...el.querySelectorAll('[data-agent-tile]')].map((tile) => tile.getBoundingClientRect().toJSON() as DOMRect),
    };
  });
  const detail = JSON.stringify({ area, rects });
  for (const [i, a] of rects.entries()) {
    assert(a.left >= area.left - 0.5 && a.right <= area.right + 0.5 && a.top >= area.top - 0.5, `out of reach: ${detail}`);
    for (const b of rects.slice(i + 1))
      assert(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5, `overlap: ${detail}`);
  }
  return area;
};

/** A compact tile names its pane, shows its whole state and keeps its 28 px menu inside. */
const expectReadable = (geometry: Awaited<ReturnType<typeof tileGeometry>>, area: { width: number }) => {
  const detail = JSON.stringify({ geometry, area });
  assert.equal(geometry.chrome, 84, detail);
  assert(geometry.compact, detail);
  // As wide as the readable minimum, or the whole area if that is narrower.
  assert(geometry.width >= Math.min(240, area.width) - 1, `narrow tile: ${detail}`);
  assert(geometry.titleInside && geometry.titleFull && /codex/i.test(geometry.title), `title: ${detail}`);
  assert(geometry.state && geometry.state.full && geometry.state.inside && geometry.state.text, `state: ${detail}`);
  assert(geometry.buttons.length === 1 && geometry.buttons.every((b) => b.inside && b.width >= 28), `actions: ${detail}`);
  assert(geometry.mirror.inside, `mirror: ${detail}`);
};

const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().terminals.size > 0;
  });
  const first = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return [...useStore.getState().terminals.keys()][0] as string;
  });

  // A Codex chat in the left of three side-by-side panes.
  const chat = await step('a chat in a tall narrow pane', async () => {
    const created = await page.request.post(`${url}/api/chats`, { data: { pane_id: first, agent: 'codex', prompt: 'hello' } });
    assert(created.ok(), await created.text());
    const { pane_id } = (await created.json()) as { pane_id: string };
    for (let i = 0; i < 2; i++) {
      const split = await page.request.post(`${url}/api/panes/${pane_id}/split`, {
        data: { direction: 'right', select: false },
      });
      assert(split.ok(), await split.text());
    }
    await page.locator(`[data-chat-pane="${pane_id}"]`).waitFor({ timeout: 20_000 });
    await page.locator(`[data-chat-pane="${pane_id}"]`).getByText('You said: hello').waitFor({ timeout: 20_000 });
    return pane_id;
  });

  const view = page.locator('[data-agents-view]');
  const row = page.locator(`[data-agent-row="${chat}"]`);
  const tile = page.locator(`[data-agent-tile="${chat}"]`);

  // Fitted to a third of 900 px, the mirror is tall and narrow: short windows scale it to a sliver.
  await step('a tall mirror in short windows keeps a readable title, state and menu', async () => {
    await page.setViewportSize({ width: 900, height: 900 });
    await openLive(page, chat, false);
    await page.keyboard.press('1');
    await page.keyboard.press(' ');
    await waitForTile(page, chat);
    await settled(page);
    const tall = await tileGeometry(page, chat);
    assert(tall.mirror.h > tall.mirror.w * 1.5, `not a tall mirror: ${JSON.stringify(tall)}`);
    const aspect = tall.term!.w / tall.term!.h;
    for (const viewport of [
      { width: 320, height: 540 },
      { width: 568, height: 320 },
    ]) {
      await page.setViewportSize(viewport);
      await settled(page);
      const area = await expectPacked(page);
      const geometry = await tileGeometry(page, chat);
      expectReadable(geometry, area);
      // The terminal keeps its shape; only the card around it widens.
      const detail = JSON.stringify({ viewport, tall, geometry });
      assert(geometry.mirror.w < geometry.width / 2, detail);
      const term = geometry.term!;
      assert(Math.abs(term.w / term.h - aspect) < 0.02, detail);
      // The mirror keeps its packed size, centered in the wider card, with the terminal inside its inset.
      assert(geometry.mirror.centered, detail);
      assert(Math.min(term.left, term.right, term.top, term.bottom) >= 7.5, detail);
      // About height-bound (cells round), so close to the shared scale rather than squeezed by the inset.
      assert(term.w > 0 && term.h >= (geometry.mirror.h - 16) * 0.9, detail);
    }
    const trigger = tile.getByRole('button', { name: 'Agent actions', exact: true });
    await trigger.click();
    await page.keyboard.press('ArrowDown');
    await page.locator('[role="menuitem"]:focus').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem', { name: /^Hide live pane/ }).waitFor({ state: 'hidden' });
    await expectFocus(trigger);
    await trigger.click();
    await page.getByRole('menuitem', { name: /^Hide live pane/ }).click();
    await tile.waitFor({ state: 'detached' });
    await expectFocus(view);
    // Leave for Panes; the chat refits to the narrow window below.
    await page.keyboard.press('i');
    await view.waitFor({ state: 'detached' });
  });

  await page.setViewportSize({ width: 375, height: 660 });
  await openLive(page, chat);
  await row.waitFor();
  await step('one agent is singular', async () => {
    await view.getByText('1 agent', { exact: true }).waitFor();
  });

  await step('Space shows the selected agent in a narrow tile', async () => {
    await page.keyboard.press('1');
    await page.keyboard.press(' ');
    await waitForTile(page, chat);
    await view.getByText('1 of 1 shown', { exact: true }).waitFor();
    await settled(page);
    const geometry = await tileGeometry(page, chat);
    const detail = JSON.stringify(geometry);
    assert.equal(geometry.chrome, 84, detail);
    assert(geometry.compact, `the narrow tile keeps all its actions: ${detail}`);
    assert(geometry.titleInside && geometry.titleWidth >= 40, `no readable title: ${detail}`);
    assert(geometry.title.includes('codex') || geometry.title.length >= 4, `title: ${detail}`);
    assert(
      geometry.buttons.every((b) => b.inside),
      `clipped actions: ${detail}`,
    );
  });

  await step('Space hides it and shows it again', async () => {
    await page.keyboard.press(' ');
    await tile.waitFor({ state: 'detached' });
    await view.getByText('1 agent', { exact: true }).waitFor();
    await page.keyboard.press(' ');
    await tile.waitFor();
  });

  await step('the compact menu reaches its actions', async () => {
    const trigger = tile.getByRole('button', { name: 'Agent actions', exact: true });
    await trigger.click();
    for (const name of ['Open chat', 'Reset agent state', 'Hide live pane', 'Kill agent session'])
      await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem', { name: /^Hide live pane/ }).waitFor({ state: 'hidden' });
    await expectFocus(trigger);
  });

  await step('the menu hides the tile', async () => {
    await tile.getByRole('button', { name: 'Agent actions', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Hide live pane/ }).click();
    await tile.waitFor({ state: 'detached' });
    await page.keyboard.press(' ');
    await tile.waitFor();
  });

  await step('i activates the chat', async () => {
    await page.keyboard.press('i');
    await view.waitFor({ state: 'detached' });
    await page.locator(`[data-chat-pane="${chat}"]`).waitFor();
  });

  const own = await step('at desktop size, a wide agent keeps inline actions beside the narrow one', async () => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const created = await page.request.post(`${url}/api/chats`, { data: { agent: 'codex', pane_id: chat, window: true } });
    assert(created.ok(), await created.text());
    const wide = ((await created.json()) as { pane_id: string }).pane_id;
    await page.locator(`[data-chat-pane="${wide}"]`).waitFor({ timeout: 20_000 });
    await openLive(page, wide);
    // The mirror outlived the visit to the pane.
    await tile.waitFor();
    await view.getByText('1 of 2 shown', { exact: true }).waitFor();
    await view.getByRole('button', { name: 'Show all', exact: true }).click();
    await view.getByText('2 of 2 shown', { exact: true }).waitFor();
    await waitForTile(page, wide);
    await settled(page);
    const narrowTile = await tileGeometry(page, chat);
    const wideTile = await tileGeometry(page, wide);
    const detail = JSON.stringify({ narrowTile, wideTile });
    assert(narrowTile.compact, detail);
    assert(!wideTile.compact && wideTile.width >= 400, detail);
    assert.deepEqual(
      wideTile.buttons.map((b) => b.name),
      ['Open chat', 'Reset agent state', 'Hide live pane', 'Kill agent session'],
      detail,
    );
    for (const t of [narrowTile, wideTile]) assert(t.buttons.every((b) => b.inside) && t.titleInside, detail);
    // Same chrome height, so packing holds for both; side by side, within the area.
    assert(Math.abs(narrowTile.mirrorTop - wideTile.mirrorTop) <= 0.5, detail);
    assert(narrowTile.chrome === 84 && wideTile.chrome === 84, detail);
    const area = await page.locator('[data-agent-tiles]').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    const rects = await page
      .locator('[data-agent-tile]')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
    const [a, b] = rects;
    assert(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `tiles overlap: ${JSON.stringify(rects)}`);
    for (const r of rects)
      assert(r.left >= area.left - 0.5 && r.right <= area.right + 0.5 && r.top >= area.top - 0.5 && r.bottom <= area.bottom + 0.5, `outside: ${JSON.stringify({ area, rects })}`);
    return wide;
  });

  await step('mixed widths keep every control inside their tiles in short windows', async () => {
    for (const viewport of [
      { width: 568, height: 320 },
      { width: 320, height: 540 },
      { width: 900, height: 420 },
    ]) {
      await page.setViewportSize(viewport);
      await settled(page);
      const area = await expectPacked(page);
      for (const pane of [chat, own]) {
        const geometry = await tileGeometry(page, pane);
        const detail = JSON.stringify({ viewport, area, geometry });
        assert.equal(geometry.chrome, 84, detail);
        assert(geometry.titleInside && geometry.titleWidth >= 40, detail);
        assert(geometry.buttons.length > 0 && geometry.buttons.every((b) => b.inside), detail);
        if (geometry.state) assert(geometry.state.inside, detail);
      }
    }
    await page.setViewportSize({ width: 1300, height: 900 });
    await settled(page);
  });

  await step('several agents are plural', async () => {
    await view.getByRole('button', { name: 'Hide all', exact: true }).click();
    await view.getByText('2 agents', { exact: true }).waitFor();
  });

  // A resize that swaps the focused action for the menu, or back, gives the keyboard to the view.
  const ownTile = page.locator(`[data-agent-tile="${own}"]`);
  const trigger = ownTile.getByRole('button', { name: 'Agent actions', exact: true });
  const reset = ownTile.getByRole('button', { name: 'Reset agent state', exact: true });
  const chatItem = page.getByRole('menuitem', { name: /^Open chat/ });
  const narrow = async () => {
    await page.setViewportSize({ width: 375, height: 660 });
    await trigger.waitFor();
  };
  const widen = async () => {
    await page.setViewportSize({ width: 1600, height: 1100 });
    await reset.waitFor();
  };
  const openMenu = async () => {
    await trigger.click();
    await page.locator('[role="menu"]:focus-within').waitFor();
    await page.keyboard.press('ArrowDown');
    await page.locator('[role="menuitem"]:focus').waitFor();
  };
  const escapeThenWiden = async () => {
    await openMenu();
    await page.keyboard.press('Escape');
    await chatItem.waitFor({ state: 'hidden' });
    await expectFocus(trigger);
    await widen();
    await expectFocus(view);
  };
  const toggleWithSpace = async () => {
    await page.keyboard.press(' ');
    await ownTile.waitFor({ state: 'detached' });
    await page.keyboard.press(' ');
    await ownTile.waitFor();
  };

  await step('narrowing leaves an already blurred tile alone', async () => {
    await page.locator(`[data-agent-row="${own}"] [data-agent-eye]`).click();
    await view.getByText('1 of 2 shown', { exact: true }).waitFor();
    await reset.focus();
    await expectFocus(reset);
    await reset.blur();
    await expectFocus(page.locator('body'));
    await narrow();
    await expectFocus(page.locator('body'));
  });

  await step('Escape then widening leaves Space to toggle the selected tile', async () => {
    await escapeThenWiden();
    await toggleWithSpace();
  });

  await step('narrowing removes a focused inline action and keeps Space working', async () => {
    await reset.focus();
    await expectFocus(reset);
    await narrow();
    await expectFocus(view);
    await toggleWithSpace();
  });

  await step('the open menu keeps focus until widening replaces it', async () => {
    await openMenu();
    await expectFocus(chatItem);
    await page.setViewportSize({ width: 390, height: 660 });
    await settled(page);
    await expectFocus(chatItem);
    await widen();
    await chatItem.waitFor({ state: 'detached' });
    await expectFocus(view);
    await toggleWithSpace();
  });

  await step('narrowing behind the broadcast dialog leaves focus in the prompt', async () => {
    await reset.focus();
    await page.keyboard.press('b');
    const broadcast = page.getByRole('dialog', { name: 'Broadcast prompt' });
    const prompt = broadcast.getByRole('textbox', { name: 'Prompt' });
    await broadcast.locator('textarea:focus').waitFor();
    await narrow();
    await expectFocus(prompt);
    await page.keyboard.press('Escape');
    await broadcast.waitFor({ state: 'hidden' });
    await page.locator('[data-agents-view]:focus').waitFor();
  });

  await step('Escape then widening leaves i to open the selected chat', async () => {
    await escapeThenWiden();
    await page.keyboard.press('i');
    await view.waitFor({ state: 'detached' });
    const chat = page.locator(`[data-chat-pane="${own}"]`);
    await chat.locator('[role="combobox"]:focus').waitFor();
    await page.setViewportSize({ width: 375, height: 660 });
    await settled(page);
    await expectFocus(chat.getByRole('combobox', { name: 'Message', exact: true }));
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
console.log('Agents narrow tile browser tests passed.');
process.exit(0);
