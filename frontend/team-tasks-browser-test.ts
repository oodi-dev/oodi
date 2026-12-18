// browser-test-stack: team
/**
 * Team mode's task and epic owners: a task Bob creates is his, and runs as
 * him, even when Ada starts it. Its agent works in a pane he owns, in his
 * home, without the server's credentials, its commits are his, and the
 * forge CLI opens its pull request on his account. Status polling stays on
 * the server's. His epic's planner likewise runs as him, and its drafts are
 * his.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchBrowser, poll, signInAs, step, teamMembers, writeConfig } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const agents = process.env.OODI_TEST_AGENTS;
const gh = process.env.OODI_TEST_GH;
const configHome = process.env.OODI_TEST_CONFIG_HOME;
assert(agents && gh && configHome, 'run through browser-test-stack.ts');
const home = path.join(path.dirname(configHome), 'homes', 'bob');
const { Ada, Bob } = teamMembers();
// The planner runs the fake agent in a terminal.
writeConfig('[epics]\ninterface = "terminal"\nagent = "claude"\n');

// A repository whose origin is on GitHub, rewritten to a local bare one, so
// the fake `gh` opens the pull request.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-team-tasks-')));
const origin = path.join(parent, 'hello.git');
const originUrl = 'https://github.com/test/hello.git';
const repo = path.join(parent, 'hello');
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
mkdirSync(origin, { recursive: true });
git(origin, 'init', '-q', '--bare', '-b', 'main');
mkdirSync(repo);
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.name', 'Test');
git(repo, 'config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Hello\n');
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'Initial');
git(repo, 'remote', 'add', 'origin', originUrl);
git(repo, 'config', `url.${origin}.insteadOf`, originUrl);
git(repo, 'push', '-q', 'origin', 'main');
// Commits name whoever's Git identity makes them: the repository's own
// would hide Bob's.
git(repo, 'config', '--unset', 'user.name');
git(repo, 'config', '--unset', 'user.email');
mkdirSync(path.join(gh, 'pr'), { recursive: true });
mkdirSync(agents, { recursive: true });

type Pane = { id: string; owner?: string };
const panes = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return (
      useStore.getState().allSessions as { windows: { panes: { id: string; owner?: string }[] }[] }[]
    ).flatMap((s) => s.windows.flatMap((w) => w.panes.map(({ id, owner }) => ({ id, owner }))));
  }) as Promise<Pane[]>;

type Task = {
  id: number;
  owner: string | null;
  phase: string;
  attention: { reason: string; message: string | null } | null;
  steps: { kind: string; pane_id: string | null }[];
  pr: { url: string } | null;
};

const agentFiles = (suffix: string) =>
  readdirSync(agents)
    .filter((name) => name.endsWith(suffix))
    .map((name) => readFileSync(path.join(agents, name), 'utf8').trim());

const browser = await launchBrowser();
try {
  const bob = await signInAs(browser, url, Bob);
  const ada = await signInAs(browser, url, Ada);
  const { id: bobId } = (await bob.evaluate(() =>
    fetch('/api/team/me', { cache: 'no-store' }).then((r) => r.json()),
  )) as { id: string };

  const task = await step('a draft Bob creates stays his when Ada starts it', async () => {
    const response = await bob.request.post(`${url}/api/tasks`, {
      data: {
        title: 'Say hello',
        repo,
        implementer: { cli: 'claude' },
        stages: [],
        outcome: { type: 'pull_request', merge: 'manual' },
        interface: 'tui',
        draft: true,
      },
    });
    assert(response.ok(), await response.text());
    const created = (await response.json()) as { id: number };
    const owner = async () =>
      ((await (await bob.request.get(`${url}/api/tasks/${created.id}`)).json()) as Task).owner;
    assert.equal(await owner(), bobId);
    const started = await ada.request.post(`${url}/api/tasks/${created.id}/action`, {
      data: { type: 'start' },
    });
    assert(started.ok(), await started.text());
    assert.equal(await owner(), bobId);
    return created.id;
  });

  const audit = async (id: number) => {
    const response = await ada.request.get(`${url}/api/server/audit?subject=task:${id}`);
    assert(response.ok(), await response.text());
    const page = await response.json();
    return page.entries as { action: string; actor: string; member: string; name: string; pane: string | null }[];
  };
  await step('only admins see who created and started the task', async () => {
    assert.equal((await bob.request.get(`${url}/api/server/audit`)).status(), 403);
    const entries = await audit(task);
    assert.deepEqual(entries.map(e => [e.action, e.actor, e.name]), [
      ['task.started', 'member', 'Ada'],
      ['task.created', 'member', 'Bob'],
    ]);
    assert(!JSON.stringify(entries).includes('Say hello'));
  });

  const done = await step('its pull request opens', async () => {
    let last: Task | undefined;
    return poll(
      async () => {
        last = (await (await bob.request.get(`${url}/api/tasks/${task}`)).json()) as Task;
        assert(!last.attention || last.attention.reason !== 'error', JSON.stringify(last.attention));
        return last.pr ? last : undefined;
      },
      { timeout: 90_000, interval: 250, message: 'no pull request' },
    ).catch((error) => {
      throw new Error(`${error.message}: ${JSON.stringify(last)}`);
    }) as Promise<Task>;
  });

  await step('its agent ran in a pane Bob owns, in his home', async () => {
    const pane = done.steps[0].pane_id;
    assert(pane, JSON.stringify(done.steps));
    await poll(async () => (await panes(bob)).some((p) => p.id === pane && p.owner === bobId), {
      timeout: 10_000,
    });
    assert.deepEqual(agentFiles('.home'), [home]);
    // Not the server's GH_TOKEN, nor its Git identity.
    assert.deepEqual(agentFiles('.server'), ['']);
  });

  await step('its commit is his, and the fake gh opened the pull request in his home', async () => {
    const branch = git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n');
    const head = branch.find((name) => name !== 'main');
    assert(head, branch.join(','));
    assert.equal(git(origin, 'log', '-1', '--format=%an <%ae>', head), 'Bob <bob@example.com>');
    const created = path.join(gh, 'pr', 'create-home');
    assert(existsSync(created));
    assert.equal(readFileSync(created, 'utf8').trim(), home);
    // Bob's gh opened it, without the server's token, which polls status.
    const tokens = () => readFileSync(path.join(gh, 'tokens'), 'utf8').trim().split('\n');
    assert(tokens().includes('- pr create'), tokens().join('\n'));
    assert(!tokens().some((line) => line.startsWith('server-token pr ')), tokens().join('\n'));
    await poll(() => tokens().some((line) => line.startsWith('server-token api ')), {
      timeout: 30_000,
      message: 'no status poll as the server',
    });
  });

  await step('his epic’s planner runs as him, and its drafts are his', async () => {
    const response = await bob.request.post(`${url}/api/epics`, {
      data: { title: 'Greetings', repo, planner: true },
    });
    assert(response.ok(), await response.text());
    const { id: epic } = (await response.json()) as { id: number };
    // The draft itself, as the planner's output file is there before it's
    // written.
    type Listed = Task & { title: string; epic: number | null };
    const listed = async () => (await (await bob.request.get(`${url}/api/tasks`)).json()) as Listed[];
    const planned = await poll(async () => (await listed()).find((t) => t.epic === epic && t.title === 'Planned'), {
      timeout: 30_000,
      message: 'the planner drafted nothing',
    });
    const pane = readFileSync(path.join(agents, 'epic-planner-pane'), 'utf8').trim();
    assert((await panes(bob)).some((p) => p.id === pane && p.owner === bobId), pane);
    assert.deepEqual([...new Set(agentFiles('.home'))], [home]);
    assert.deepEqual([...new Set(agentFiles('.server'))], ['']);
    const detail = (await (await bob.request.get(`${url}/api/tasks/${planned.id}`)).json()) as Task;
    assert.equal(detail.owner, bobId);
    const [created] = await audit(planned.id);
    assert.equal(created.action, 'task.created');
    assert.equal(created.actor, 'pane');
    assert.equal(created.pane, pane);
    assert.equal(created.member, bobId);
  });
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
