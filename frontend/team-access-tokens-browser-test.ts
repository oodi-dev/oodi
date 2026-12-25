// browser-test-stack: team
/**
 * Personal access tokens: a member makes one in Settings → Account, and uses
 * the `oodi` CLI, REST, and MCP with it as from their own machine, until
 * revoking it ends what it keeps open.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import {
  command,
  launchBrowser,
  openSettingsSection,
  poll,
  signInAs,
  step,
  teamMembers,
  testBinary,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const server = process.env.OODI_TEST_BACKEND_URL;
assert(server, 'OODI_TEST_BACKEND_URL is required');
const { Ada, Bob } = teamMembers();
const oodi = testBinary();
// "Their own machine": another home and directory, and a local oodi's pane.
const laptop = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-laptop-')));
mkdirSync(path.join(laptop, 'src'));
const otherPane = '00000000-0000-4000-8000-000000000001';

function start(token: string, ...args: string[]) {
  const child = spawn(oodi, args, {
    cwd: path.join(laptop, 'src'),
    env: {
      PATH: process.env.PATH,
      HOME: laptop,
      LAPTOP_SECRET: 'stays-here',
      OODI_API_URL: `${server}/`,
      OODI_AUTH_TOKEN: token,
      OODI_PANE_ID: otherPane,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const result = { out: '', code: undefined as number | null | undefined };
  child.stdout.on('data', (data) => (result.out += data));
  child.stderr.on('data', (data) => (result.out += data));
  const exited = new Promise<typeof result>((resolve) =>
    child.on('close', (code) => {
      result.code = code;
      resolve(result);
    }),
  );
  return { result, exited, child };
}
const run = (token: string, ...args: string[]) => start(token, ...args).exited;

const rest = (token: string, path: string, init: RequestInit = {}) =>
  fetch(`${server}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });

async function accountSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await openSettingsSection(dialog, 'Account');
  return dialog.locator('[data-access-tokens]');
}

async function create(page: Page, name: string) {
  const section = await accountSettings(page);
  await section.getByLabel('Token name').fill(name);
  await section.getByRole('button', { name: 'Create token' }).click();
  const token = (await section.locator('[data-access-token]').innerText()).trim();
  assert.match(token, /^oodi_pat_[\w-]{43}$/);
  await section.getByRole('list', { name: 'Your access tokens' }).getByText(name).waitFor();
  return token;
}

const browser = await launchBrowser();
const children: ReturnType<typeof start>['child'][] = [];
try {
  const bob = await signInAs(browser, url, Bob);
  const { id: bobId } = (await bob.evaluate(() => fetch('/api/team/me').then((r) => r.json()))) as { id: string };

  let token = '';
  await step('a member creates a token, shown once', async () => {
    token = await create(bob, 'Laptop');
    await bob.keyboard.press('Escape');
    const section = await accountSettings(bob);
    await section.getByText('never used').waitFor();
    assert.equal(await section.locator('[data-access-token]').count(), 0);
    const listed = await bob.evaluate(() => fetch('/api/team/account/tokens').then((r) => r.text()));
    assert(listed.includes('Laptop') && !listed.includes(token), listed);
    await bob.keyboard.press('Escape');
  });

  let pane = '';
  await step('the CLI works from another machine, as the member', async () => {
    const listed = await run(token, 'list-panes', '-a', '-F', '#{pane_id}');
    assert.equal(listed.code, 0, listed.out);
    pane = listed.out.trim().split('\n')[0];
    assert.match(pane, /^[0-9a-f-]{36}$/);
    const me = (await (await rest(token, '/api/team/me')).json()) as { id: string };
    assert.equal(me.id, bobId);

    const made = await run(token, 'split-window', '-t', pane);
    assert.equal(made.code, 0, made.out);
    // The CLI reply can beat the state broadcast to Bob's tab.
    const split = await waitForAsync(
      bob,
      async (id) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        type Session = { windows: { panes: { id: string; owner?: string }[] }[] };
        return (useStore.getState().allSessions as Session[])
          .flatMap((s) => s.windows.flatMap((w) => w.panes))
          .find((p) => p.id === id);
      },
      made.out.trim(),
    );
    assert.equal(split?.owner, bobId);
  });

  await step("commands run in the server's environment, not the laptop's", async () => {
    const script = 'echo "dir=$PWD home=$HOME secret=${LAPTOP_SECRET-unset}"';
    const ran = await run(token, 'new-window', '-t', pane, '--keep-open', '--wait', '--', 'sh', '-c', script);
    assert.equal(ran.code, 0, ran.out);
    const printed = await run(token, 'capture-pane', '-p', '-t', ran.out.trim());
    assert.match(printed.out, /secret=unset/);
    assert.match(printed.out, /homes\/bob/);
    assert(!printed.out.includes(laptop), printed.out);

    for (const [args, reason] of [
      [['new-window', '-t', pane, '-c', 'src'], /absolute path there/],
      [['new-window', '-t', pane, '-e', 'A=b', 'true'], /-e doesn't work/],
      [['popup', '-t', pane, '-e', 'A=b', 'true'], /-e doesn't work/],
      [['task', 'create', '--draft', 'From a laptop', 'A draft.'], /give --repo/],
      [['split-window'], /not in an oodi pane/],
      [['upgrade'], /on another machine/],
    ] as const) {
      const refused = await run(token, ...args);
      assert.notEqual(refused.code, 0, `${args.join(' ')}: ${refused.out}`);
      assert.match(refused.out, reason);
    }
  });

  await step('a popup that no tab shows never runs on the laptop instead', async () => {
    const hidden = (await run(token, 'new-window', '-d', '-t', pane)).out.trim();
    const refused = await run(token, 'popup', '-t', hidden, 'touch ran-here');
    assert.notEqual(refused.code, 0);
    assert.match(refused.out, /nothing ran/);
    const unnamed = await run(token, 'popup', 'echo ran-$((40+2))');
    assert.notEqual(unnamed.code, 0);
    assert.match(unnamed.out, /name one with -t/);
    assert(!unnamed.out.includes('ran-42'), unnamed.out);
    assert.equal((await run(token, 'kill-pane', '-t', hidden)).code, 0);
  });

  let events!: ReturnType<typeof start>;
  let mcp!: Response;
  await step('MCP clients connect with it', async () => {
    const post = (body: object, session?: string) =>
      rest(token, '/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(session ? { 'Mcp-Session-Id': session } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', ...body }),
      });
    const clientInfo = { name: 'test', version: '1' };
    const initialized = await post({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo },
    });
    assert.equal(initialized.status, 200, await initialized.clone().text());
    const session = initialized.headers.get('mcp-session-id');
    assert(session);
    await initialized.text();
    await post({ method: 'notifications/initialized' }, session);
    const listed = await post({ id: 2, method: 'tools/call', params: { name: 'list_sessions', arguments: {} } }, session);
    const reply = await listed.text();
    assert(reply.includes('"content"') && !/"isError":true/.test(reply), reply);
    mcp = await rest(token, '/mcp', { headers: { Accept: 'text/event-stream', 'Mcp-Session-Id': session } });
    assert.equal(mcp.status, 200);
  });

  await step("an admin's token manages nobody's access", async () => {
    const ada = await signInAs(browser, url, Ada);
    const adas = await create(ada, 'Admin laptop');
    for (const [path, method] of [
      ['/api/team/members', 'GET'],
      [`/api/team/members/${bobId}`, 'DELETE'],
      ['/api/team/invites', 'GET'],
      ['/api/team/account/passkeys/start', 'POST'],
      ['/api/team/account/tokens', 'GET'],
    ]) {
      assert.equal((await rest(adas, path, { method })).status, 403, `${method} ${path}`);
    }
    const invite = await run(adas, 'invite');
    assert.match(invite.out, /Personal access tokens can't manage members or invites/);
    await ada.context().close();
  });

  await step('what fails after its section of Settings closed is in a toast', async () => {
    const failed = (what: string) => bob.locator('[data-toast-id]').filter({ hasText: what }).filter({ hasText: 'Nope' });
    /** Holds the request until what asked is gone. */
    const hold = async (route: string, method: string) => {
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await bob.route(route, async (request) => {
        if (request.request().method() !== method) return request.continue();
        await held;
        await request.fulfill({ status: 500, contentType: 'text/plain', body: 'Nope' });
      });
      return async () => {
        const answered = bob.waitForResponse((response) => response.status() === 500);
        release();
        await answered;
      };
    };
    const section = await accountSettings(bob);
    const settings = bob.getByRole('dialog', { name: 'Settings' });
    const save = await hold('**/api/team/account', 'POST');
    const email = settings.getByRole('textbox', { name: 'Email' });
    const before = await email.inputValue();
    await email.fill('bob@laptop.test');
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await openSettingsSection(settings, 'Appearance');
    await save();
    await failed("Couldn't save your profile").waitFor();
    await openSettingsSection(settings, 'Account');
    // The edit is still there. Undone, Settings close without asking.
    assert.equal(await email.inputValue(), 'bob@laptop.test');
    await email.fill(before);

    const revoke = await hold('**/api/team/account/tokens/*', 'DELETE');
    await section.getByRole('button', { name: 'Revoke Laptop' }).click();
    const confirm = bob.getByRole('alertdialog');
    await confirm.getByRole('button', { name: 'Revoke token' }).click();
    await bob.keyboard.press('Escape');
    await confirm.waitFor({ state: 'hidden' });
    await bob.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    await revoke();
    await failed("Couldn't revoke the access token Laptop").waitFor();
    await bob.unrouteAll({ behavior: 'wait' });
  });

  await step('revoking it ends its streams and refuses it', async () => {
    events = start(token, 'events', '--json');
    children.push(events.child);
    // Streaming, once a change shows up in it.
    const sessionId = await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return (useStore.getState().allSessions as { id: string }[])[0].id;
    });
    await poll(
      async () => {
        await command(bob, { type: 'create_window', session_id: sessionId });
        return events.result.out.includes('{');
      },
      { timeout: 15_000 },
    );
    const section = await accountSettings(bob);
    await section.getByText(/last used/).waitFor();
    await section.getByRole('button', { name: 'Revoke Laptop' }).click();
    await bob.getByRole('alertdialog').getByRole('button', { name: 'Revoke token' }).click();
    await section.getByRole('list', { name: 'Your access tokens' }).waitFor({ state: 'detached' });
    await mcp.text().catch(() => {});
    const ended = await events.exited;
    assert.notEqual(ended.code, 0);
    assert.match(ended.out, /revoked or has expired/);
    const refused = await run(token, 'list-sessions');
    assert.equal(refused.code, 1);
    assert.match(refused.out, /revoked or has expired/);
  });
} finally {
  for (const child of children) child.kill();
  await browser.close();
  rmSync(laptop, { recursive: true, force: true });
}
