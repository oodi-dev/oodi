// browser-test-stack: team
/**
 * Team mode's pane owners and pane tokens: a member's new pane is theirs,
 * and its shell's `oodi` acts as them, not as an admin, in their own home.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { command, launchBrowser, poll, signInAs, step, teamMembers, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const { Ada, Bob } = teamMembers();
const scratch = mkdtempSync(path.join(tmpdir(), 'oodi-team-panes-'));

type Pane = { id: string; owner?: string };
/** Every pane the page's store holds, with its owner. */
const panes = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return (
      useStore.getState().allSessions as { windows: { panes: { id: string; owner?: string }[] }[] }[]
    ).flatMap((s) => s.windows.flatMap((w) => w.panes.map(({ id, owner }) => ({ id, owner }))));
  }) as Promise<Pane[]>;
const me = (page: Page) =>
  page.evaluate(() => fetch('/api/team/me', { cache: 'no-store' }).then((r) => r.json())) as Promise<{
    id: string;
  }>;

/** Runs `script` in `pane`'s shell and returns what it wrote to its file. */
async function inShell(page: Page, pane: string, name: string, script: string) {
  const out = path.join(scratch, name);
  const text = `{ ${script} ; } > '${out}.tmp' 2>&1; echo "rc=$?" >> '${out}.tmp'; mv '${out}.tmp' '${out}'`;
  const response = await page.request.post(`${url}/api/panes/${pane}/input`, { data: { text, keys: ['Enter'] } });
  assert(response.ok(), await response.text());
  await poll(() => existsSync(out), { timeout: 20_000 });
  return readFileSync(out, 'utf8');
}

const browser = await launchBrowser();
try {
  const bob = await signInAs(browser, url, Bob);
  const { id: bobId } = await me(bob);

  const before = await panes(bob);
  assert(
    before.every((p) => !p.owner),
    'startup panes have no owner',
  );

  const backup = `${url}/api/server/backup`;
  const backupStatus = async () => {
    const response = await bob.request.get(`${url}/api/health`);
    const { groups } = (await response.json()) as { groups: { checks: { name: string; status: string }[] }[] };
    return groups.flatMap((g) => g.checks).find((c) => c.name === 'Backup')?.status;
  };

  const pane = await step("a member's new window is theirs", async () => {
    const sessionId = await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return (useStore.getState().allSessions as { id: string }[])[0].id;
    });
    await command(bob, { type: 'create_window', session_id: sessionId });
    const created = (await panes(bob)).filter((p) => !before.some((b) => b.id === p.id));
    assert.equal(created.length, 1);
    assert.equal(created[0].owner, bobId);
    // Its shell starts once a tab shows it.
    await waitForAsync(bob, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().terminals.size > 0;
    });
    return created[0].id;
  });

  await step("the pane, and its window in Go to, name its owner", async () => {
    await bob.locator('[data-pane-owner="Bob"]').first().waitFor();
    // Renaming the member renames the owner shown.
    const rename = (name: string) =>
      bob.request.post(`${url}/api/team/account`, { data: { name } }).then(async (r) => assert(r.ok(), await r.text()));
    await rename('Robert');
    await bob.locator('[data-pane-owner="Robert"]').first().waitFor();
    await rename('Bob');
    await bob.locator('[data-pane-owner="Bob"]').first().waitFor();
    await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setGoToOpen(true);
    });
    const goTo = bob.getByRole('dialog', { name: 'Go to', exact: true });
    await goTo.getByRole('combobox', { name: 'Go to' }).fill('s Bob');
    // Its window's path names the owner, after its pane count.
    const path = goTo.locator('[data-go-to-row^="window:"] [data-go-to-path]').first();
    await path.filter({ hasText: /^\d+ panes? · .*Bob$/ }).waitFor();
    // A long name is cut short within the row.
    const long = 'B'.repeat(100);
    await rename(long);
    await goTo.getByRole('combobox', { name: 'Go to' }).fill(`s ${long}`);
    await path.filter({ hasText: long }).waitFor();
    const fits = await path.evaluate((el) => {
      const row = el.closest('[role="option"]')!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return box.right <= row.right + 0.5 && el.scrollWidth > el.clientWidth;
    });
    assert(fits, 'the path is cut short within its row');
    await rename('Bob');
    await bob.keyboard.press('Escape');
    await goTo.waitFor({ state: 'hidden' });
  });

  await step("its shell's token is a pane token acting as the member", async () => {
    const out = await inShell(
      bob,
      pane,
      'me',
      `case "$OODI_AUTH_TOKEN" in p1.${pane}.*) echo pane-token;; *) echo other;; esac; ` +
        `curl -sS -H "Authorization: Bearer $OODI_AUTH_TOKEN" "$OODI_API_URL/api/team/me"`,
    );
    assert.match(out, /^pane-token$/m, out);
    assert(out.includes(`"id":"${bobId}"`), out);
    assert.match(out, /rc=0/);
  });

  await step('its shell has his home, made from the skeleton, with his Git identity', async () => {
    const configHome = process.env.OODI_TEST_CONFIG_HOME;
    assert(configHome, 'OODI_TEST_CONFIG_HOME is required');
    const home = path.join(path.dirname(configHome), 'homes', 'bob');
    const out = await inShell(
      bob,
      pane,
      'home',
      `echo "home=$HOME"; echo "config=$XDG_CONFIG_HOME"; cat ~/.skel-marker; ` +
        `ls -ld ~ | cut -c1-10; git config --global user.name; git config --global user.email`,
    );
    assert.match(out, new RegExp(`^home=${home}$`, 'm'), out);
    assert.match(out, new RegExp(`^config=${home}/\\.config$`, 'm'), out);
    assert.match(out, /^from the skeleton$/m, out);
    assert.match(out, /^drwx------$/m, out);
    assert.match(out, /^Bob$/m, out);
    assert.match(out, /^bob@example\.com$/m, out);
    assert.match(out, /rc=0$/m, out);
    // oodi's hooks for the agents found (the stack's fake claude), set up in his home.
    await poll(() => {
      const settings = path.join(home, '.claude', 'settings.json');
      return existsSync(settings) && readFileSync(settings, 'utf8').includes('oodi-notify');
    });
  });

  await step('Settings → Account shows his home and agent setup', async () => {
    await bob.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const dialog = bob.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('tab', { name: 'Account', exact: true }).click();
    await dialog.locator('[data-home-path]', { hasText: /homes\/bob$/ }).waitFor();
    const claude = dialog.locator('[data-agent="claude"]');
    await claude.getByText('Set up', { exact: true }).waitFor();
    assert.equal(await claude.locator('.astryx-badge').count(), 0);
    // Setting up again restores a removed hook.
    const settings = path.join(process.env.OODI_TEST_CONFIG_HOME!, '..', 'homes', 'bob', '.claude', 'settings.json');
    rmSync(settings);
    await dialog.getByRole('tab', { name: 'General', exact: true }).click();
    await dialog.getByRole('tab', { name: 'Account', exact: true }).click();
    await claude.locator('.astryx-badge[data-variant="warning"]', { hasText: 'Needs setup' }).waitFor();
    const setUp = bob.waitForResponse((r) => r.url().endsWith('/api/team/account/agents/setup'));
    await dialog.getByRole('button', { name: 'Set up agents' }).click();
    const response = await setUp;
    assert(response.ok(), await response.text());
    assert(readFileSync(settings, 'utf8').includes('oodi-notify'));
    await claude.getByText('Set up', { exact: true }).waitFor();
    // Never through a link out of his home: refused, with the reason shown.
    const codex = path.join(path.dirname(settings), '..', '.codex');
    const external = mkdtempSync(path.join(tmpdir(), 'oodi-team-external-'));
    rmSync(codex, { recursive: true, force: true });
    symlinkSync(external, codex);
    const refused = bob.waitForResponse((r) => r.url().endsWith('/api/team/account/agents/setup'));
    await dialog.getByRole('button', { name: 'Set up agents' }).click();
    assert.equal((await refused).status(), 500);
    await dialog.getByText(/outside your home/).waitFor();
    assert.deepEqual(readdirSync(external), []);
    rmSync(codex);
    rmSync(external, { recursive: true });
    await bob.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  });

  await step('it can do what the member can, not what only admins can', async () => {
    const agents = await inShell(bob, pane, 'agents', `"$OODI_BIN" agents`);
    assert.match(agents, /rc=0$/m, agents);
    const notify = await inShell(bob, pane, 'notify', `"$OODI_BIN" send-notification 'From Bob'`);
    assert.match(notify, /rc=0$/m, notify);
    await bob.getByText('From Bob').first().waitFor();
    const task = await inShell(
      bob,
      pane,
      'task',
      `d=$(mktemp -d) && git -C "$d" init -q && "$OODI_BIN" task create --draft --repo "$d" 'From Bob' 'A draft.'`,
    );
    assert.match(task, /rc=0$/m, task);
    const shutdown = await inShell(
      bob,
      pane,
      'shutdown',
      `curl -sS -o /dev/null -w '%{http_code}\\n' -X POST -H "Authorization: Bearer $OODI_AUTH_TOKEN" "$OODI_API_URL/api/server/shutdown"`,
    );
    assert.match(shutdown, /^403$/m, shutdown);
  });

  await step('a command started in a new window acts as the member at once', async () => {
    const seen = path.join(scratch, 'command-me');
    const script = `curl -sS -H "Authorization: Bearer $OODI_AUTH_TOKEN" "$OODI_API_URL/api/team/me" > '${seen}.tmp'; mv '${seen}.tmp' '${seen}'`;
    const out = await inShell(bob, pane, 'command', `"$OODI_BIN" new-window -- sh -c '${script.replaceAll("'", "'\\''")}'`);
    assert.match(out, /rc=0$/m, out);
    await poll(() => existsSync(seen), { timeout: 15_000 });
    const body = readFileSync(seen, 'utf8');
    assert(body.includes(`"id":"${bobId}"`), body);
  });

  await step("`oodi upgrade` from the member's pane is refused as theirs", async () => {
    const out = await inShell(bob, pane, 'upgrade', `"$OODI_BIN" upgrade`);
    assert.match(out, /Only an admin can do this/, out);
    assert.match(out, /rc=1$/m, out);
  });

  await step("a member's standalone workspace window is theirs", async () => {
    const out = await inShell(
      bob,
      pane,
      'workspace',
      `d=$(mktemp -d) && git -C "$d" init -q && git -C "$d" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && "$OODI_BIN" workspace new --repo "$d" --interface none`,
    );
    assert.match(out, /rc=0$/m, out);
    const id = out.match(/^\s*W?(\d+)\s*$/m)?.[1];
    assert(id, out);
    const shellPane = await poll(
      async () => {
        const response = await bob.request.get(`${url}/api/workspaces/${id}`);
        if (!response.ok()) return undefined;
        const ws = (await response.json()) as { shell_pane?: string; workspace?: { shell_pane?: string } };
        return ws.shell_pane ?? ws.workspace?.shell_pane;
      },
      { timeout: 20_000 },
    );
    await poll(async () => (await panes(bob)).some((p) => p.id === shellPane && p.owner === bobId), {
      timeout: 10_000,
    });
  });

  await step('panes its CLI creates are the member\'s too', async () => {
    const out = await inShell(bob, pane, 'split', `"$OODI_BIN" split-window -t ${pane}`);
    const id = out.match(/[0-9a-f-]{36}/)?.[0];
    assert(id, out);
    await poll(async () => (await panes(bob)).some((p) => p.id === id && p.owner === bobId), { timeout: 10_000 });
  });

  await step("a popup over it acts as the pane's owner", async () => {
    const seen = path.join(scratch, 'popup-token');
    const out = await inShell(
      bob,
      pane,
      'popup',
      `"$OODI_BIN" popup -e OODI_AUTH_TOKEN=not-this 'echo "$OODI_AUTH_TOKEN" > ${seen}'`,
    );
    assert.match(out, /rc=0$/m, out);
    assert.match(readFileSync(seen, 'utf8'), new RegExp(`^p1\\.${pane}\\.`));
  });

  await step("a command or popup from another HOME still runs in the member's", async () => {
    const home = path.join(path.dirname(process.env.OODI_TEST_CONFIG_HOME!), 'homes', 'bob');
    const seen = (name: string) => path.join(scratch, name);
    const agy = '$AGY_CLI_FORCE_FILE_TOKEN_STORAGE ${GOOGLE_APPLICATION_CREDENTIALS-unset} ${ANTIGRAVITY_GEMINI_DIR-unset}';
    const script = (name: string) =>
      `echo "$HOME $XDG_CONFIG_HOME $KEPT ${agy}" > ${seen(name)}.tmp; mv ${seen(name)}.tmp ${seen(name)}`;
    const elsewhere =
      'HOME=/tmp/elsewhere XDG_CONFIG_HOME=/tmp/elsewhere/.config KEPT=kept ' +
      'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=false GOOGLE_APPLICATION_CREDENTIALS=/tmp/elsewhere/adc.json ANTIGRAVITY_GEMINI_DIR=/tmp/elsewhere';
    const window = await inShell(bob, pane, 'other-home-window', `${elsewhere} "$OODI_BIN" new-window -- sh -c '${script('window-home')}'`);
    assert.match(window, /rc=0$/m, window);
    const popup = await inShell(bob, pane, 'other-home-popup', `${elsewhere} "$OODI_BIN" popup '${script('popup-home')}'`);
    assert.match(popup, /rc=0$/m, popup);
    for (const name of ['window-home', 'popup-home']) {
      await poll(() => existsSync(seen(name)), { timeout: 15_000 });
      assert.equal(readFileSync(seen(name), 'utf8').trim(), `${home} ${home}/.config kept true unset unset`, name);
    }
  });

  await step('a widget from its shell shows to the member', async () => {
    const answered = inShell(bob, pane, 'confirm', `"$OODI_BIN" confirm 'From Bob?'`);
    const widget = bob.locator('[data-pane-widget]:not(.opacity-0)');
    await widget.waitFor();
    await widget.getByRole('button', { name: 'Yes' }).click();
    assert.match(await answered, /rc=0$/m);
  });

  await step("a member and their pane get no backup, which holds everyone's keys", async () => {
    const out = await inShell(bob, pane, 'backup-bob', `"$OODI_BIN" backup '${scratch}/bob.tar.gz'`);
    assert.match(out, /Only an admin can do this/, out);
    assert.match(out, /rc=1$/m, out);
    const left = readdirSync(scratch).filter((name) => name.includes('bob.tar.gz'));
    assert.deepEqual(left, []);
    assert.equal((await bob.request.post(backup)).status(), 403);
    const made = await fetch(backup, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    assert.equal(made.status, 200);
    assert.equal(made.headers.get('content-type'), 'application/gzip');
    await made.arrayBuffer();
    // Nor may he say that one was stored, which Health waits for.
    const saved = await bob.request.post(`${backup}/${made.headers.get('x-oodi-backup')}/saved`);
    assert.equal(saved.status(), 403);
    assert.equal(await backupStatus(), 'warning');
  });

  const ada = await signInAs(browser, url, Ada);
  await step("Needs you names the owner of another member's blocked pane", async () => {
    const status = `${url}/api/panes/${pane}/agent-status`;
    assert((await bob.request.post(status, { data: { state: 'blocked', message: 'Run the tests?' } })).ok());
    await ada.goto(`${url}/needs-you`);
    const row = ada.locator(`[data-blocked-agent="${pane}"]`);
    await row.getByText('Run the tests?').waitFor();
    await row.getByText('Bob').waitFor();
    await ada.goto(`${url}/live`);
    const live = ada.locator(`[data-agent-row="${pane}"]`);
    await live.getByText('Bob').waitFor();
    await live.getByText('Run the tests?').waitFor();
    assert((await bob.request.delete(status)).ok());
    await live.waitFor({ state: 'detached' });
    await ada.goto(`${url}/needs-you`);
    await ada.getByText('Nothing needs you').waitFor();
    await ada.goto(`${url}/s/0`);
  });

  await step("`oodi invite` works from an admin's pane, not a member's", async () => {
    const refused = await inShell(bob, pane, 'invite-bob', `"$OODI_BIN" invite`);
    assert.match(refused, /Only an admin can do this/, refused);
    assert.match(refused, /rc=1$/m, refused);
    const { id: adaId } = await me(ada);
    const known = await panes(ada);
    const sessionId = await ada.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return (useStore.getState().allSessions as { id: string }[])[0].id;
    });
    await command(ada, { type: 'create_window', session_id: sessionId });
    const created = (await panes(ada)).filter((p) => !known.some((k) => k.id === p.id));
    assert.equal(created.length, 1);
    assert.equal(created[0].owner, adaId);
    const adaPane = created[0].id;
    await waitForAsync(ada, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().terminals.size > 0;
    });
    const invited = await inShell(ada, adaPane, 'invite-ada', `"$OODI_BIN" invite`);
    assert.match(invited, new RegExp(`^${url}/team/join#\\S+$`, 'm'), invited);
    assert.match(invited, /rc=0$/m, invited);

    const backedUp = await inShell(ada, adaPane, 'backup-ada', `"$OODI_BIN" backup '${scratch}/ada.tar.gz'`);
    assert.match(backedUp, /rc=0$/m, backedUp);
    assert(existsSync(path.join(scratch, 'ada.tar.gz')));
    assert.equal(await backupStatus(), 'ok');

    // Disabling Bob stops his pane's token too.
    const disabled = await ada.request.post(`${url}/api/team/members/${bobId}`, { data: { disabled: true } });
    assert(disabled.ok(), await disabled.text());
    const after = await inShell(
      ada,
      pane,
      'me-disabled',
      `curl -sS -o /dev/null -w '%{http_code}\\n' -H "Authorization: Bearer $OODI_AUTH_TOKEN" "$OODI_API_URL/api/team/me"`,
    );
    assert.match(after, /^401$/m, after);
  });
} finally {
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
}
