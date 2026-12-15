/** A pane's corner badges cover no terminal output. Run with `bun browser-test-stack.ts pane-corner-browser-test.ts`. */
import assert from 'node:assert/strict';
import { launchBrowser, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}` };
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();

  const shownPanes = (count: number) =>
    waitForAsync(
      page,
      async (count) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { terminals } = useStore.getState();
        const ids = [...document.querySelectorAll<HTMLElement>('[data-pane-id]')]
          .filter((el) => el.offsetWidth > 0 && el.querySelector('[data-pane-terminal]'))
          .map((el) => el.dataset.paneId!);
        const fitted = ids.every((id) => {
          const term = terminals.get(id);
          const fit = term?.proposeDimensions();
          return fit && term.cols === fit.cols && term.rows === fit.rows;
        });
        return ids.length === count && fitted && ids;
      },
      count,
    ) as Promise<string[]>;
  const size = (pane: string) =>
    page.evaluate(async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { cols, rows } = useStore.getState().terminals.get(pane);
      return { cols, rows } as { cols: number; rows: number };
    }, pane);
  const run = async (pane: string, text: string) => {
    const response = await page.request.post(`${url}/api/panes/${pane}/input`, { headers, data: { text: `${text}\r` } });
    assert(response.ok(), await response.text());
  };
  /** Fills the first row through its last column. Retried: macOS's sh drops input typed as it resizes. */
  const fill = async (pane: string, after = '') => {
    const { cols } = await size(pane);
    for (let attempt = 1; ; attempt++) {
      await run(pane, `\x15clear; printf '%0${cols}d\\n' 0; ${after}`);
      try {
        return await waitForAsync(
          page,
          ({ pane, cols }) =>
            document.querySelector(`[data-pane-id="${pane}"] .term-row:not(.term-scrollback-row)`)?.textContent ===
            '0'.repeat(cols),
          { pane, cols },
          5000,
        );
      } catch (error) {
        if (attempt === 4) throw error;
      }
    }
  };
  /** The shown badges' labels, after checking none overlaps the first row's text or leaves the pane. */
  const expectClear = async (pane: string) => {
    await page.mouse.move(0, 0);
    await settled(page);
    const { text, box, badges, numberVisible } = await page.evaluate((pane) => {
      const rect = (target: Element | Range) => {
        const { left, top, right, bottom } = target.getBoundingClientRect();
        return { left, top, right, bottom };
      };
      const root = [...document.querySelectorAll(`[data-pane-id="${pane}"]`)].find((el) =>
        el.querySelector('[data-pane-terminal]'),
      )!;
      const range = document.createRange();
      range.selectNodeContents(root.querySelector('.term-row:not(.term-scrollback-row)')!);
      const number = root.querySelector('[aria-label^="Pane "]')!;
      return {
        numberVisible: number.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        text: rect(range),
        box: rect(root),
        badges: [...number.parentElement!.querySelectorAll('*')]
          .map((el) => ({ label: el.getAttribute('aria-label') ?? el.textContent, ...rect(el) }))
          .filter((badge) => badge.right > badge.left && badge.bottom > badge.top),
      };
    }, pane);
    assert(numberVisible, 'the pane number is visible without hover');
    assert(text.right > text.left && text.bottom > text.top, 'the first row has text');
    for (const badge of badges) {
      const overlaps =
        badge.left < text.right && badge.right > text.left && badge.top < text.bottom && badge.bottom > text.top;
      assert(!overlaps, `${badge.label} covers the first row: ${JSON.stringify({ badge, text })}`);
      assert(
        badge.left >= box.left && badge.right <= box.right && badge.top >= box.top,
        `${badge.label} leaves the pane: ${JSON.stringify({ badge, box })}`,
      );
    }
    return badges.map((badge) => badge.label);
  };
  const setStatus = async (pane: string, data: object) => {
    const response = await page.request.post(`${url}/api/panes/${pane}/agent-status`, { headers, data });
    assert(response.ok(), await response.text());
  };

  const [first] = await shownPanes(1);
  await step('a narrow pane shows its number clear of a full first row', async () => {
    await fill(first!);
    assert((await expectClear(first!)).includes('Pane 0'));
  });

  await step('agent status and LaTeX badges stay clear without resizing the terminal', async () => {
    const before = await size(first!);
    await setStatus(first!, { state: 'working', agent: 'codex' });
    await fill(first!, `printf '%s\\n' '$$\\frac{a}{b} = c$$'`);
    const root = page.locator(`[data-pane-id="${first}"]`);
    await root.getByText('working', { exact: true }).waitFor();
    const latex = root.getByRole('button', { name: /∑/ });
    await latex.waitFor();
    await expectClear(first!);
    assert.deepEqual(await size(first!), before);
    await latex.click();
    await latex.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Close LaTeX overlay' }).click();
    // Long labels truncate rather than push the number out.
    const agent = 'an-agent-with-a-name-wider-than-the-pane';
    await setStatus(first!, { state: 'working', agent });
    await root.getByText(`${agent} working`, { exact: true }).waitFor();
    assert((await expectClear(first!)).includes('Pane 0'));
    assert.deepEqual(await size(first!), before);
  });

  await step('wide and split panes show their numbers clear of full first rows', async () => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await settled(page);
    await shownPanes(1);
    await fill(first!);
    await expectClear(first!);
    await page.locator(`[data-pane-id="${first}"] [data-pane-terminal]`).click();
    for (const [key, count] of [['%', 2], ['"', 3], ['%', 4]] as const) {
      await page.keyboard.press('Control+a');
      await page.keyboard.press(key);
      await shownPanes(count);
      await settled(page);
    }
    const panes = await shownPanes(4);
    const numbers = new Set<string>();
    for (const pane of panes) {
      await fill(pane);
      for (const label of await expectClear(pane)) if (/^Pane \d$/.test(label ?? '')) numbers.add(label!);
    }
    assert.deepEqual([...numbers].sort(), ['Pane 0', 'Pane 1', 'Pane 2', 'Pane 3']);
  });

  await step('every badge at once fits narrow panes', async () => {
    // Set in the page: no one stack has an owner, a pull request, and a hidden chat together.
    await page.evaluate(async () => {
      const { useStore, forgeKey } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      const git = { repo_id: 'repo', repo_name: 'repo', worktree_root: '/repo', branch: 'topic' };
      const forge = {
        forge: 'github',
        repo_id: 'repo',
        branch: 'topic',
        url: 'https://example.com/',
        pr: { number: 12345, title: 'Title', state: 'open', review: 'changes_requested' },
        checks: { state: 'failure', total: 12, failed: 10, pending: 0, failed_names: [], pending_names: [] },
      };
      const chat = { id: 'chat', agent: 'codex', session_id: null };
      const agent_status = { state: 'working', agent: 'codex' };
      const panes = state.allSessions.flatMap((s: any) => s.windows.flatMap((w: any) => w.panes));
      useStore.setState({
        forges: new Map([[forgeKey('repo', 'topic'), forge]]),
        memberNames: new Map([['ada', 'Ada with a very long name']]),
        chatHidden: new Set(panes.map((pane: any) => pane.id)),
        allSessions: state.allSessions.map((session: any) => ({
          ...session,
          windows: session.windows.map((window: any) => ({
            ...window,
            panes: window.panes.map((pane: any) => ({ ...pane, git, chat, agent_status, owner: 'ada' })),
          })),
        })),
      });
    });
    const panes = await shownPanes(4);
    for (const width of [1400, 800, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      for (const pane of await shownPanes(width === 360 ? 1 : 4)) {
        await fill(pane, `printf '%s\\n' '$$x^2$$'`);
        await page.locator(`[data-pane-id="${pane}"]`).getByRole('button', { name: /∑/ }).waitFor();
        await expectClear(pane);
      }
    }
    await page.setViewportSize({ width: 1400, height: 900 });
    await settled(page);
    assert.deepEqual(await shownPanes(4), panes);
  });

  await step('display-panes still shows large numbers that select a pane', async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('q');
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('span')].filter(
          (el) => /^[0-3]$/.test(el.textContent!) && parseFloat(getComputedStyle(el).fontSize) >= 24,
        ).length === 4,
    );
    await page.keyboard.press('0');
    await waitForAsync(
      page,
      async (first) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const session = useStore.getState().allSessions[0];
        const window = session.windows[session.active_window];
        return window.panes[window.active_pane].id === first;
      },
      first!,
    );
  });
} finally {
  await browser.close();
}
