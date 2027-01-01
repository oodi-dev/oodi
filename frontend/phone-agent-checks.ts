import assert from 'node:assert/strict';
import type { Page, WebSocketRoute } from 'playwright';
import { checkContrast, poll, schemes, setColorScheme, settled, step, touchMisses } from './browser-test-utils';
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
  function sendRequests(socket: WebSocketRoute, base: ChatSnapshot, pending: SeqEvent[]) {
    const snapshot: ChatSnapshot = {
      ...base,
      partial: false,
      events: pending,
      last_seq: pending.at(-1)?.seq ?? 0,
      state: { ...base.state, pending },
    };
    socket.send(JSON.stringify({ type: 'snapshot', chat: snapshot }));
  }
  const show = (...pending: SeqEvent[]) => sendRequests(chat(), original, pending);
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
  let mode: 'empty' | 'asking' | 'pair' | 'remaining' | 'mixed' | 'many' = 'asking';
  const firstLoad = Promise.withResolvers<void>();
  const reconnect = Promise.withResolvers<void>();
  let selected = false;
  let select: (() => void) | undefined;
  let refresh: () => void;
  let control: WebSocketRoute;
  await page.routeWebSocket(/\/ws\/control/, (socket) => {
    const owners = control ? reconnect : firstLoad;
    control = socket;
    const server = socket.connectToServer();
    socket.onMessage((data) => {
      const command = JSON.parse(String(data));
      if (command.type !== 'select_pane' || command.pane_id !== shell) return server.send(data);
      select = () => {
        selected = true;
        server.send(data);
      };
    });
    server.onMessage(async (data) => {
      if (String(data).startsWith('{"type":"members"'))
        return socket.send(JSON.stringify({ type: 'members', members: [{ id: 'sam', name: 'Sam Lee' }] }));
      if (String(data).startsWith('{"type":"workspaces"')) await owners.promise;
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
        if (mode === 'asking') {
          state.agent_panes.push(pane);
          real.owner = 'sam';
        }
        if (mode === 'pair' || mode === 'remaining' || mode === 'mixed') {
          state.agent_panes = mode === 'remaining' ? ['approval-b'] : ['approval-a', 'approval-b'];
          if (mode === 'mixed') state.agent_panes = ['flaky-tests', 'orders'];
          for (const id of state.agent_panes) {
            const agent = id === 'orders' ? 'claude' : 'codex';
            lab.windows.push({
              ...win,
              id,
              name: id,
              active_pane: 0,
              layout: { type: 'leaf', pane_id: id },
              panes: [
                {
                  ...real,
                  id,
                  chat: { id, agent, session_id: null },
                  agent_status: { ...real.agent_status, agent, state: 'blocked', message: 'Waiting' },
                },
              ],
            });
          }
        }
        if (mode === 'many' || mode === 'mixed') {
          // Always start on the other side, including in the second browser.
          if (!selected) win.active_pane = win.panes.findIndex((p) => p.id !== shell);
          for (let i = mode === 'mixed' ? 4 : 19; i > 0; i--) {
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
  await step(name + ': wait for owners before showing agent names', async () => {
    await settled(page);
    await page.getByText('Loading agents…', { exact: true }).waitFor();
    assert.equal(await asking.count(), 0);
    firstLoad.resolve();
    await asking.getByText('What people type', { exact: true }).waitFor();
    await asking.getByText(/Sam Lee/).waitFor();
    mode = 'empty';
    refresh();
  });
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
    title: 'Bash: cd web',
    detail: 'cd web\ncargo test',
    tool_call_id: null,
    options: [
      { label: 'Allow once', id: 'allow', kind: 'allow_once' },
      { label: 'Always allow', id: 'allow_always', kind: 'allow_always' },
      { label: 'Deny', id: 'deny', kind: 'reject_once' },
    ],
  };
  const codex = (edit: boolean): Extract<SeqEvent, { type: 'permission' }> => ({
    ...permit,
    title: edit ? 'Edit files' : 'Run cargo fmt',
    detail: edit ? 'Update the tests.' : null,
    options: [
      { id: 'accept', label: 'Allow once', kind: 'allow_once' },
      {
        id: 'acceptForSession',
        label: edit ? 'Allow these files for this session' : 'Allow for this session',
        kind: 'allow_always',
      },
      { id: 'decline', label: 'Deny', kind: 'reject_once' },
      { id: 'cancel', label: 'Deny and stop', kind: 'reject_always' },
    ],
  });
  const allow = button('Allow once');
  const bash = asking.getByText('Bash cd web cargo test', { exact: true });
  const pick = button('Amber Warm');
  await step(name + ': only a simple chat choice can be answered here', async () => {
    const count = sockets.length;
    mode = 'asking';
    refresh();
    await poll(() => sockets.length > count);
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
    for (const request of [codex(false), codex(true)]) {
      show(request);
      await button(request.options[1].label).waitFor();
      for (const option of request.options) await button(option.label).waitFor();
      for (const size of [
        { width: 320, height: 568 },
        { width: 568, height: 320 },
      ]) {
        await page.setViewportSize(size);
        await settled(page);
        assert.deepEqual(await touchMisses(page.locator('[data-phone-page]').getByRole('button'), { wide: true }), []);
        assert(await scroll.evaluate((el) => el.scrollWidth === el.clientWidth));
      }
    }
    show(permit, question(q));
    await asking.getByText(/1 more after this/).waitFor();
    await bash.waitFor();
    assert(await allow.isDisabled());
    assert.equal(await pick.count(), 0);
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
  await step(name + ': holding Space cannot bypass the wait or approve a replacement request', async () => {
    show(permit);
    await bash.waitFor();
    await allow.focus();
    assert(await allow.isDisabled());
    await page.keyboard.down('Space');
    await poll(() => allow.isEnabled());
    await page.keyboard.up('Space');
    await settled(page);
    assert.equal(answers.length, 2);
    await allow.focus();
    await page.keyboard.down('Space');
    show({ ...permit, seq: 3, title: 'Run something else?' });
    await asking.getByText(/Run something else/).waitFor();
    await poll(() => allow.isEnabled());
    await page.keyboard.up('Space');
    await settled(page);
    assert.equal(answers.length, 2);
  });
  await step(name + ': losing a request or connection during a press', async () => {
    await page.setViewportSize({ width: 320, height: 568 });
    show(permit);
    // The previous request has the same detail but a different title.
    await bash.waitFor();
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
    mode = 'empty';
    await poll(() => control !== old);
    await settled(page);
    await asking.getByText('What people type', { exact: true }).waitFor();
    assert(await allow.isDisabled());
    reconnect.resolve();
    await page.getByRole('heading', { name: 'No live agents' }).waitFor();
    assert.equal(answers.length, 2);
    assert.deepEqual(captures, []);
    assert.deepEqual(terminals, []);
  });
  await step(name + ': a second tap in the same place never answers another agent', async () => {
    const sent: string[] = [];
    let firstChat: WebSocketRoute;
    await page.routeWebSocket('**/ws/chat/approval-*', (socket) => {
      const id = new URL(socket.url()).pathname.split('/').at(-1)!;
      if (id === 'approval-a') firstChat = socket;
      socket.onMessage((data) => {
        const message = JSON.parse(String(data));
        if (message.type === 'answer') sent.push(id + '/' + message.option_id);
      });
      sendRequests(socket, { ...original, id, agent: 'codex' }, [
        { ...codex(false), title: id === 'approval-a' ? 'Run cargo test' : 'Run git status' },
      ]);
    });
    const approvals = asking.getByRole('button', { name: 'Allow once', exact: true });
    for (const local of [true, false]) {
      mode = 'pair';
      refresh();
      await approvals.nth(1).waitFor();
      await poll(async () => (await approvals.first().isEnabled()) && (await approvals.nth(1).isEnabled()));
      const box = (await approvals.first().boundingBox())!;
      const tap = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      if (local) {
        await tap();
        await poll(() => sent.length === 1);
      }
      mode = 'remaining';
      refresh();
      await page.clock.fastForward(300);
      await poll(async () => (await approvals.count()) === 1);
      assert.deepEqual(await approvals.boundingBox(), box);
      assert(await approvals.isDisabled());
      await tap();
      await poll(() => approvals.isEnabled());
      assert.deepEqual(sent, ['approval-a/accept']);
    }

    // The first agent stays blocked while the chat removes its buttons.
    mode = 'pair';
    refresh();
    await approvals.nth(1).waitFor();
    await poll(() => approvals.nth(1).isEnabled());
    firstChat!.send(JSON.stringify({ type: 'request_done', request_id: 'run' }));
    await poll(async () => (await approvals.count()) === 1);
    assert(await approvals.isDisabled());
    await settled(page);
    await page.clock.fastForward(300);
    assert(await approvals.isDisabled());
    await poll(() => approvals.isEnabled());
  });
  await step(name + ': a permission and a question fit together on Agents', async () => {
    await page.routeWebSocket('**/ws/chat/flaky-tests*', (socket) =>
      sendRequests(socket, { ...original, id: 'flaky-tests', agent: 'codex' }, [
        { ...codex(false), title: 'Run cargo test --workspace?' },
      ]),
    );
    await page.routeWebSocket('**/ws/chat/orders*', (socket) =>
      sendRequests(socket, { ...original, id: 'orders', agent: 'claude' }, [
        question({
          id: 'canceled',
          header: null,
          multi_select: false,
          question: 'Include canceled orders?',
          options: [{ label: 'Include them', description: null }, { label: 'Leave them out', description: null }],
        }),
      ]),
    );
    mode = 'mixed';
    refresh();
    await asking.getByText('Run cargo test --workspace?').waitFor();
    const include = button('Include them');
    await include.waitFor();
    const shots = process.env.OODI_AGENT_SCREENSHOTS;
    for (const scheme of schemes) {
      await setColorScheme(page, scheme);
      for (const size of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(size);
        await settled(page);
        await poll(async () => (await allow.isEnabled()) && (await include.isEnabled()));
        assert.deepEqual(await touchMisses(asking.getByRole('button'), { wide: true }), []);
        assert(await scroll.evaluate((el) => el.scrollWidth === el.clientWidth));
        await scroll.evaluate((el) => (el.scrollTop = 0));
        await settled(page);
        const viewport = (await scroll.boundingBox())!;
        const list = (await asking.boundingBox())!;
        assert(list.y + list.height <= viewport.y + viewport.height, `Requests at ${size.width}px, ${scheme}`);
        await checkContrast(asking, `Agents at ${size.width}px, ${scheme}`);
        if (shots) await page.screenshot({ path: `${shots}requests-${name}-${size.width}-${scheme}.png` });
      }
    }
    await page.setViewportSize({ width: 320, height: 568 });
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
    const finish = await poll(() => select);
    await settled(page);
    assert.deepEqual(terminals, []);
    assert.equal(page.url(), live);
    finish();
    await back.waitFor();
    await page.locator(`[data-pane-id="${shell}"] [data-pane-terminal]:visible`).waitFor();
    assert.deepEqual(terminals, [`/ws/pane/${shell}`]);
    await back.tap();
    await working.waitFor();
    await poll(async () => Math.abs((await top()) - position) < 2);
    select = undefined;
    await last.tap();
    const late = await poll(() => select);
    await bar.getByRole('button', { name: 'Find' }).tap();
    await working.waitFor({ state: 'hidden' });
    late();
    await settled(page);
    assert.equal(new URL(page.url()).pathname, '/find');
    const away = captures.length;
    await page.clock.fastForward(5100);
    await settled(page);
    assert.equal(captures.length, away);
  });
  await page.close();
  assert.deepEqual(errors, []);
}
