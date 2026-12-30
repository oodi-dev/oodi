import assert from 'node:assert/strict';
import type { Page, WebSocketRoute } from 'playwright';
import { poll, settled, step, touchMisses } from './browser-test-utils';
import type { Answer, ChatSnapshot, Question, SeqEvent, SessionSnapshot } from './src/generated/protocol';

/** A second tab controls what arrives for a real chat, without answering the host. */
export async function checkAgents(source: Page, name: string, pane: string, shell: string) {
  const page = await source.context().newPage();
  page.setDefaultTimeout(10_000);
  await page.clock.install();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const original: ChatSnapshot = await (
    await source.request.get(new URL(`/api/panes/${pane}/chat`, source.url()).href)
  ).json();
  const sockets: WebSocketRoute[] = [];
  const answers: (Answer & { request_id: string })[] = [];
  await page.routeWebSocket(`**/ws/chat/${pane}*`, (socket) => {
    sockets.push(socket);
    socket.onMessage((data) => {
      const message = JSON.parse(String(data));
      if (message.type === 'answer') answers.push(message);
    });
  });
  const chat = () => sockets.at(-1)!;
  const show = (...pending: SeqEvent[]) => {
    const snapshot: ChatSnapshot = {
      ...original,
      partial: false,
      events: pending,
      last_seq: pending.at(-1)?.seq ?? 0,
      state: { ...original.state, pending },
    };
    chat().send(JSON.stringify({ type: 'snapshot', chat: snapshot }));
  };
  const terminals: string[] = [];
  page.on('websocket', (socket) => {
    if (socket.url().includes('/ws/pane/')) terminals.push(new URL(socket.url()).pathname);
  });
  const captures: string[] = [];
  await page.route('**/api/panes/*/capture', (route) => {
    const id = route.request().url().split('/').at(-2)!;
    captures.push(id);
    return route.fulfill({ body: `older\nstart ${id}\n\nchecking\nfinished\n` });
  });
  let mode: 'empty' | 'asking' | 'many' = 'empty';
  let refresh: () => void;
  let control: WebSocketRoute;
  await page.routeWebSocket(/\/ws\/control/, (socket) => {
    control = socket;
    const server = socket.connectToServer();
    server.onMessage((data) => {
      if (!String(data).startsWith('{"type":"state"')) return socket.send(data);
      refresh = () => {
        const state = JSON.parse(String(data));
        const sessions: SessionSnapshot[] = state.all_sessions;
        const lab = sessions.find((s) => s.name === 'homelab')!;
        const win = lab.windows[0];
        const real = win.panes.find((p) => p.id === shell)!;
        state.agent_panes = mode === 'empty' ? [] : [shell];
        real.agent_status = {
          ...real.agent_status,
          state: mode === 'asking' ? 'blocked' : 'working',
          agent: 'codex',
          message: 'Read the terminal',
        };
        real.agent_since = Math.floor(Date.now() / 1000);
        if (mode === 'asking') state.agent_panes.push(pane);
        if (mode === 'many') {
          for (let i = 19; i > 0; i--) {
            const id = 'worker-' + i;
            state.agent_panes.push(id);
            lab.windows.push({
              ...win,
              id,
              name: id,
              active_pane: 0,
              layout: { type: 'leaf', pane_id: id },
              panes: [{ ...real, id, agent_since: real.agent_since - (20 - i) * 60 - 30 }],
            });
          }
        }
        socket.send(JSON.stringify(state));
      };
      refresh();
    });
  });

  const live = new URL('/live', source.url()).href;
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(live);
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
  const bar = page.getByRole('navigation', { name: 'Pages' });
  const back = button('Back to Agents');
  const asking = page.getByRole('list', { name: 'Needs you' });
  const scroll = page.locator('[data-phone-page] [data-keep-scroll="page"]');
  const top = () => scroll.evaluate((el) => el.scrollTop);
  const menu = page.getByRole('menu', { name: 'New' });
  await step(name + ': empty Agents and Chat first', async () => {
    await page.getByRole('heading', { name: 'No live agents' }).waitFor();
    for (const open of ['Start an agent', 'New']) {
      await button(open).tap();
      await menu.waitFor();
      const chats = menu.getByRole('group').first();
      await chats.getByText('New chat', { exact: true }).waitFor();
      assert.equal(
        await menu.getByRole('menuitem').first().innerText(),
        await chats.getByRole('menuitem').first().innerText(),
      );
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
    }
  });

  const q: Question = {
    id: 'color',
    question: 'Which color?',
    header: 'Background',
    multi_select: false,
    options: [
      { label: 'Amber', description: 'Warm' },
      { label: 'Blue', description: null },
    ],
  };
  const question = (...questions: Question[]): Extract<SeqEvent, { type: 'question' }> => ({
    type: 'question',
    at: Date.now(),
    seq: 2,
    request_id: 'pick',
    questions,
  });
  const permit: SeqEvent = {
    type: 'permission',
    at: Date.now(),
    seq: 1,
    request_id: 'run',
    title: 'Run checks?',
    detail: 'cargo test',
    tool_call_id: null,
    options: [
      { label: 'Allow', id: 'allow', kind: 'allow_once' },
      { label: 'Deny', id: 'deny', kind: 'reject_once' },
    ],
  };
  const allow = button('Allow');
  const pick = button('Amber Warm');
  await step(name + ': only a simple chat choice can be answered here', async () => {
    mode = 'asking';
    refresh();
    await poll(() => sockets.length > 0);
    await asking.getByText('What people type', { exact: true }).waitFor();
    const terminal = asking.getByRole('listitem').filter({ hasText: 'Read the terminal' });
    assert.equal(await terminal.getByRole('button').count(), 1);
    for (const request of [
      question({ ...q, options: [] }),
      question({ ...q, question: 'Pick several', multi_select: true }),
      question({ ...q, question: 'First of two' }, { ...q, id: 'second' }),
      question({
        ...q,
        question: 'Read the details',
        options: [{ label: 'Blue', description: 'details '.repeat(40) }],
      }),
      { ...permit, detail: 'cargo test '.repeat(40) },
    ]) {
      show(request);
      await asking
        .getByText(request.type === 'permission' ? request.title : request.questions[0].question, { exact: true })
        .waitFor();
      await settled(page);
      assert.equal(await asking.getByRole('button').count(), 2);
    }
    show(permit, question(q));
    await asking.getByText(/1 more after this/).waitFor();
    assert(await allow.isDisabled());
    assert.equal(await pick.count(), 0);
    for (const size of [
      { width: 320, height: 568 },
      { width: 568, height: 320 },
    ]) {
      await page.setViewportSize(size);
      await settled(page);
      assert.deepEqual(await touchMisses(page.locator('[data-phone-page]').getByRole('button'), { wide: true }), []);
      assert(await scroll.evaluate((el) => el.scrollWidth === el.clientWidth));
    }
    await allow.tap();
    await poll(() => answers.length === 1);
    assert.equal(answers[0].request_id, 'run');
    assert.equal(answers[0].option_id, 'allow');
    assert(await allow.isDisabled());
    chat().send(JSON.stringify({ type: 'request_done', request_id: 'run' }));
    await pick.waitFor();
    assert(await pick.isDisabled());
    await pick.evaluate((el) => (el as HTMLElement).click());
    await pick.tap();
    await poll(() => answers.length === 2);
    assert.equal(answers[1].request_id, 'pick');
    assert.deepEqual(answers[1].answers, { color: 'Amber' });
  });
  await step(name + ': losing a request or connection during a press', async () => {
    await page.setViewportSize({ width: 320, height: 568 });
    show(permit);
    for (const replace of [true, false]) {
      await poll(() => allow.isEnabled());
      await allow.scrollIntoViewIfNeeded();
      const before = (await allow.boundingBox())!;
      await page.mouse.move(before.x + 10, before.y + 10);
      await page.mouse.down();
      if (replace) show({ ...permit, seq: 3, title: 'Run something else?' });
      else chat().send(JSON.stringify({ type: 'request_done', request_id: 'run' }));
      await poll(() => allow.isDisabled());
      assert.deepEqual(await allow.boundingBox(), before);
      await page.mouse.up();
      if (replace) await asking.getByText(/Run something else/).waitFor();
      else await allow.waitFor({ state: 'hidden' });
      assert.equal(answers.length, 2);
    }
    show(permit);
    await poll(() => allow.isEnabled());
    const count = sockets.length;
    await chat().close();
    await poll(() => allow.isDisabled());
    await poll(() => sockets.length > count);
    show(permit);
    await poll(() => allow.isEnabled());
    const old = control;
    await old.close();
    await poll(() => allow.isDisabled());
    await poll(() => control !== old);
    await poll(() => allow.isEnabled());
    assert.equal(answers.length, 2);
    assert.deepEqual(captures, []);
    assert.deepEqual(terminals, []);
  });
  await step(name + ': only visible agents read captures, and Back restores the split row', async () => {
    mode = 'many';
    refresh();
    const working = page.getByRole('list', { name: 'Working' });
    await working.waitFor();
    assert.equal(await working.getByRole('button').count(), 20);
    await working.getByText('19m', { exact: true }).waitFor();
    const first = working.getByRole('listitem').first();
    await first.getByText('start worker-1', { exact: true }).waitFor();
    await first.getByText('checking').waitFor();
    await first.getByText('finished').waitFor();
    assert(!captures.includes(shell));
    assert(!captures.includes('worker-10'));
    assert(!(await working.getByText(/older/).count()));
    const toggle = button('Show output');
    await toggle.tap();
    await page.reload();
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    const before = captures.length;
    await page.clock.fastForward(5100);
    await settled(page);
    assert.equal(captures.length, before);
    await toggle.tap();
    await poll(() => captures.length > before);
    await button('New').tap();
    await menu.waitFor();
    await settled(page);
    const covered = captures.length;
    await page.clock.fastForward(5100);
    await settled(page);
    assert.equal(captures.length, covered);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    const last = working.getByRole('button').last();
    await last.scrollIntoViewIfNeeded();
    await poll(() => captures.includes(shell));
    await settled(page);
    const hide = (hidden: boolean) =>
      page.evaluate((hidden) => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    await hide(true);
    const hidden = captures.length;
    await page.clock.fastForward(5100);
    await settled(page);
    assert.equal(captures.length, hidden);
    await hide(false);
    await poll(() => captures.length > hidden);
    assert(!captures.slice(hidden).includes('worker-1'));
    assert.deepEqual(terminals, []);
    const position = await top();
    assert(position > 500);
    await last.tap();
    await back.waitFor();
    await page.locator(`[data-pane-id="${shell}"] [data-pane-terminal]:visible`).waitFor();
    await back.tap();
    await working.waitFor();
    await poll(async () => Math.abs((await top()) - position) < 2);
    await bar.getByRole('button', { name: 'Find' }).tap();
    await working.waitFor({ state: 'hidden' });
    const away = captures.length;
    await page.clock.fastForward(5100);
    await settled(page);
    assert.equal(captures.length, away);
  });
  await page.close();
  assert.deepEqual(errors, []);
}
